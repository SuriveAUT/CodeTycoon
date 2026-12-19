const env = (typeof import.meta !== "undefined" && import.meta.env) ? import.meta.env : {};
const configuredBase = env.VITE_API_BASE_URL;
export const API_BASE_URL = (configuredBase || (env.PROD ? "/api" : "http://localhost:3005/api")).replace(/\/+$/, "");
const REQUEST_TIMEOUT_MS = Number(env.VITE_API_TIMEOUT_MS || 10000);
const RETRY_DELAY_MS = 400;

export const AstraforgeAPI = {
    // Current logged-in user state
    token: localStorage.getItem('astraforge_token'),
    username: localStorage.getItem('astraforge_username'),
    // Konto-ID: Schlüssel der lokalen Sicherung bei fehlgeschlagenem Logout-Sync (lib/logoutFlow.js)
    userId: localStorage.getItem('astraforge_user_id'),
    flagged: localStorage.getItem('astraforge_flagged') === '1',
    flagReason: localStorage.getItem('astraforge_flag_reason') || '',
    // Only shows the admin UI; the server checks admin rights on every admin request.
    isAdmin: localStorage.getItem('astraforge_admin') === '1',

    _setUserId(id) {
        const text = String(id ?? '').trim();
        if (!/^[1-9]\d{0,15}$/.test(text)) return;
        this.userId = text;
        localStorage.setItem('astraforge_user_id', text);
    },

    // Konto-ID aus dem Konto-Status, sonst aus dem eigenen Token (Nutzlast, ohne Prüfung – nur zur Zuordnung)
    currentUserId() {
        if (this.userId) return this.userId;
        try {
            const part = String(this.token || '').split('.')[1];
            if (!part) return null;
            const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
            const text = String(json?.id ?? '');
            return /^[1-9]\d{0,15}$/.test(text) ? text : null;
        } catch {
            return null;
        }
    },

    // Alle Konto-Antworten (Login, Save, Load, Status) haben dasselbe Format { id, username, flagged, flagReason,
    // isAdmin } (Fix-Welle 3, Fund 6). Fehlt ein Feld trotzdem, bleibt der bisherige Wert stehen.
    _setAccountStatus(account) {
        if (!account || typeof account !== 'object') return;
        if (account.id !== undefined) this._setUserId(account.id);
        if (account.username) {
            this.username = account.username;
            localStorage.setItem('astraforge_username', account.username);
        }
        if (typeof account.isAdmin === 'boolean') {
            this.isAdmin = account.isAdmin;
            localStorage.setItem('astraforge_admin', this.isAdmin ? '1' : '0');
        }
        this.flagged = Boolean(account.flagged);
        this.flagReason = account.flagReason || account.flag_reason || '';
        localStorage.setItem('astraforge_flagged', this.flagged ? '1' : '0');
        if (this.flagReason) {
            localStorage.setItem('astraforge_flag_reason', this.flagReason);
        } else {
            localStorage.removeItem('astraforge_flag_reason');
        }
    },

    async _fetchWithTimeout(url, config, timeoutMs) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetch(url, { ...config, signal: controller.signal });
        } finally {
            clearTimeout(timeoutId);
        }
    },

    // Helper to make authenticated requests
    // 401 zur Anfrage mit `sentToken`: nur abmelden, wenn das Token noch dasselbe ist (Fix-Welle 5). Hat sich ein
    // anderer Tab inzwischen neu angemeldet, bleibt dessen Token stehen; dieser Seitenaufruf vergisst nur sein altes.
    // logout() entfernt nur das eigene Token aus dem localStorage (Fix-Welle 6).
    _onUnauthorized(sentToken) {
        if (sentToken && this.token === sentToken) this.logout();
    },

    async _request(endpoint, method = 'GET', body = null) {
        const headers = { 'Content-Type': 'application/json' };
        const sentToken = this.token;
        if (sentToken) {
            headers['Authorization'] = `Bearer ${sentToken}`;
        }

        const config = { method, headers };
        if (body) {
            config.body = JSON.stringify(body);
        }

        try {
            const url = `${API_BASE_URL}${endpoint}`;
            let response;
            try {
                response = await this._fetchWithTimeout(url, config, REQUEST_TIMEOUT_MS);
            } catch (firstErr) {
                const canRetry = method === 'GET' && (firstErr?.name === 'AbortError' || firstErr instanceof TypeError);
                if (!canRetry) throw firstErr;
                await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
                response = await this._fetchWithTimeout(url, config, REQUEST_TIMEOUT_MS);
            }
            
            let data;
            const contentType = response.headers.get('content-type');
            if (contentType && contentType.includes('application/json')) {
                data = await response.json();
            } else {
                const text = await response.text();
                data = { error: text || 'Server returned non-JSON response' };
            }

            if (!response.ok) {
                // Nur 401 heißt "Sitzung ungültig" (abgelaufen, widerrufen, Konto weg) -> lokal abmelden.
                // 403 heißt "angemeldet, aber nicht erlaubt" (z. B. Chat-Sperre, Admin-Route): Fehler zeigen,
                // Sitzung behalten (Fix-Welle 2, Fund 6).
                if (response.status === 401) this._onUnauthorized(sentToken);
                const error = new Error(data.error || 'API Request failed');
                error.status = response.status;
                // Antwortdaten mitgeben (z. B. 409 mit aktuellem Cloud-Stand und Revision)
                error.data = data;
                throw error;
            }
            return data;
        } catch (err) {
            console.error('API Error:', err);
            throw err;
        }
    },

    // User Registration
    async register(username, password) {
        return this._request('/auth/register', 'POST', { username, password });
    },

    // User Login
    async login(username, password) {
        const data = await this._request('/auth/login', 'POST', { username, password });
        // Save session
        this.token = data.token;
        this.username = data.username;
        localStorage.setItem('astraforge_token', data.token);
        localStorage.setItem('astraforge_username', data.username);
        this.userId = null;
        localStorage.removeItem('astraforge_user_id');
        this._setUserId(data.userId);
        this._setAccountStatus(data.account);
        return data;
    },

    // Serverseitig abmelden: erhöht token_version, alle Tokens dieses Kontos werden ungültig (Fund 7).
    // Best effort – ohne Netz bleibt nur das lokale Abmelden; das Token läuft dann regulär ab.
    async revokeSession() {
        if (!this.token) return false;
        try {
            await this._request('/auth/logout', 'POST');
            return true;
        } catch {
            return false;
        }
    },

    // User Logout (lokal). Entfernt die Anmeldung im localStorage nur, wenn dort noch das eigene Token steht – hat sich
    // ein anderer Tab inzwischen neu angemeldet, bleibt dessen Anmeldung stehen (Fix-Welle 6).
    logout() {
        const own = this.token;
        let stored = null;
        try { stored = localStorage.getItem('astraforge_token'); } catch (_) { stored = null; }
        this.token = null;
        this.username = null;
        this.userId = null;
        this.flagged = false;
        this.flagReason = '';
        this.isAdmin = false;
        if (stored !== null && stored !== own) return;
        localStorage.removeItem('astraforge_token');
        localStorage.removeItem('astraforge_username');
        localStorage.removeItem('astraforge_user_id');
        localStorage.removeItem('astraforge_flagged');
        localStorage.removeItem('astraforge_flag_reason');
        localStorage.removeItem('astraforge_admin');
    },

    // Check if user is logged in
    isLoggedIn() {
        return !!this.token;
    },

    // Save game state. baseRevision = Cloud-Revision, auf der der Stand aufbaut (Compare-and-Swap, Fix-Welle 6).
    // Konto-Status nur übernehmen, wenn noch dasselbe Token aktiv ist (verspätete Antwort nach Token-Wechsel).
    async saveGame(gameStateObject, baseRevision) {
        const sentToken = this.token;
        const data = await this._request('/game/save', 'POST', { gameData: gameStateObject, baseRevision });
        if (this.token === sentToken) this._setAccountStatus(data.account);
        return data;
    },

    // Load game state
    async loadGame() {
        const sentToken = this.token;
        const data = await this._request('/game/load', 'GET');
        if (this.token === sentToken) this._setAccountStatus(data.account);
        return data;
    },

    async getAccountStatus() {
        const data = await this._request('/game/status', 'GET');
        this._setAccountStatus(data);
        return data;
    },

    // Load leaderboard
    async getLeaderboard() {
        return this._request('/game/leaderboard', 'GET');
    },

    // Community: Wochenwertung und Open-Source-Projekt (mit Token zusätzlich der eigene Stand unter `me`)
    async getCommunity() {
        return this._request('/community/state', 'GET');
    },

    // Paket buchen. Wirft nie: { status, data } – 200 gebucht, 4xx mit data.refund abgelehnt (Kosten erstatten),
    // 0/5xx/429 ohne refund → später mit derselben requestId erneut. Eigener Aufruf mit eigener Fehlerauswertung
    // (geflaggte Accounts bekommen hier 403 und bleiben angemeldet).
    async contribute(body) {
        const headers = { 'Content-Type': 'application/json' };
        const sentToken = this.token;
        if (sentToken) headers['Authorization'] = `Bearer ${sentToken}`;
        try {
            const response = await this._fetchWithTimeout(`${API_BASE_URL}/community/contribute`, {
                method: 'POST', headers, body: JSON.stringify(body)
            }, REQUEST_TIMEOUT_MS);
            let data = null;
            try { data = await response.json(); } catch (_) { data = null; }
            if (response.status === 401) this._onUnauthorized(sentToken);
            return { status: response.status, data };
        } catch (_) {
            return { status: 0, data: null };
        }
    },

    // Get user profile
    async getProfile(username) {
        return this._request(`/game/profile/${encodeURIComponent(username)}`, 'GET');
    },

    // Chat: fetch messages (sinceId=null → last 50; sinceId=number → new since that id)
    async getChatMessages(sinceId) {
        const param = sinceId !== null && sinceId !== undefined ? `?since=${sinceId}` : '';
        return this._request(`/chat/messages${param}`, 'GET');
    },

    // Chat: send a message (requires login)
    async sendChatMessage(text) {
        return this._request('/chat/send', 'POST', { message: text });
    },

    // Admin: list all flagged users
    async getFlaggedUsers() {
        return this._request('/game/admin/flagged', 'GET');
    },

    // Admin: clear a user's flag
    async unflagUser(username) {
        return this._request(`/game/admin/unflag/${encodeURIComponent(username)}`, 'POST');
    },

    // Admin: manually flag a user
    async flagUser(username, reason) {
        return this._request(`/game/admin/flag/${encodeURIComponent(username)}`, 'POST', { reason });
    },

    // Admin: delete a user account
    async deleteUser(username) {
        return this._request(`/game/admin/user/${encodeURIComponent(username)}`, 'DELETE');
    },

    // Admin: rename a user account
    async renameUser(username, newUsername) {
        return this._request(`/game/admin/user/${encodeURIComponent(username)}/rename`, 'PATCH', { newUsername });
    },

    // Admin: get full user data (game_save, scores, flags, etc.)
    async getAdminUserData(username) {
        return this._request(`/game/admin/user/${encodeURIComponent(username)}/data`, 'GET');
    },

    // Admin: update any user fields (prestige_score, total_scrap, flagged, flag_reason, game_save, new_password)
    async updateAdminUserData(username, data) {
        return this._request(`/game/admin/user/${encodeURIComponent(username)}/data`, 'PATCH', data);
    },

    // Shared stock market: fetch current prices + history for all stocks
    async getStockPrices() {
        return this._request('/stocks/prices', 'GET');
    },

    // Gemeinsame Börse: Handel melden, damit er den nächsten Kurs-Tick beeinflusst (Fix-Welle 3, Fund 7).
    // Wirft nie. { status: 'local' } = Gast, nur lokal; 'confirmed' = Server hat den Kurseinfluss angenommen;
    // 'rejected' = Server hat mit einem HTTP-Fehler geantwortet (Limit, Depot) – der lokale Handel bleibt, der Kurs aber
    // unbeeinflusst; 'unknown' = keine Antwort (Netz, Zeitüberschreitung): ob der Server den Handel verbucht hat, ist
    // offen (Fix-Welle 4, Fund B3).
    async recordStockTrade(stockId, shares, direction) {
        if (!this.token) return { status: 'local' };
        try {
            await this._request('/stocks/trade', 'POST', { stockId, shares, direction });
            return { status: 'confirmed' };
        } catch (err) {
            const httpStatus = Number(err?.status) || 0;
            if (!httpStatus) return { status: 'unknown', error: 'Keine Antwort vom Server – ob der Kurseinfluss verbucht wurde, ist unbekannt.', httpStatus: 0 };
            return { status: 'rejected', error: err?.message || 'Vom Server abgelehnt.', httpStatus };
        }
    },
};
