// Headless-Lebenszyklus (Fix-Welle 4/5): echter Build + echtes Backend, nicht Teil von `npm test`.
// Gast spielt → Login A → Logout → Reload → Login B → Logout → Login A → Gastfortschritt übernehmen →
// zweiter Tab (gesperrt) → „Hier weiterspielen“ hin und zurück → Token-Wechsel in einem anderen Tab lädt neu.
//
//   npm run build
//   (cd backend && PORT=3928 DB_PATH=/tmp/smoke.db JWT_SECRET=<zufällig, ≥ 32 Zeichen> node server.js) &
//   SMOKE_DB=/tmp/smoke.db PLAYWRIGHT=<Pfad zu node_modules/playwright> CHROME_BIN=<optional> \
//     node scripts/smoke-lifecycle.cjs http://127.0.0.1:3928
//
// Frische DB pro Lauf (die Konten anna/bert werden angelegt). Liest den Cloud-Stand direkt aus der DB, weil
// API-Logins das Auth-Rate-Limit aufbrauchen würden.
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('node:path');
const BASE = process.argv[2] || 'http://127.0.0.1:3928';
const checks = [];
const modalLog = [];
function check(name, ok, detail = '') { checks.push({ name, ok: Boolean(ok), detail }); }

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('dialog', d => d.dismiss());

  const api = ctx.request;
  const users = { anna: 'pw-anna-123456', bert: 'pw-bert-123456' };
  for (const [u, p] of Object.entries(users)) {
    const r = await api.post(`${BASE}/api/auth/register`, { data: { username: u, password: p } });
    check(`register ${u}`, r.ok(), await r.text());
  }
  // Cloud-Stand direkt aus der Wegwerf-DB lesen (API-Logins würden das Auth-Rate-Limit aufbrauchen)
  const sqlite3 = require(path.join(__dirname, '../backend/node_modules/sqlite3'));
  function cloudClicks(u) {
    return new Promise((resolve, reject) => {
      const db = new sqlite3.Database(process.env.SMOKE_DB, sqlite3.OPEN_READONLY, (e) => { if (e) reject(e); });
      db.get('SELECT game_save FROM users WHERE username = ?', [u], (err, row) => {
        db.close();
        if (err) return reject(err);
        resolve(row?.game_save ? JSON.parse(row.game_save).stats.manualClicks : null);
      });
    });
  }
  const ls = (k) => page.evaluate((key) => localStorage.getItem(key), k);
  const slotClicks = async (slot) => { const raw = await ls(`codetycoon_save:${slot}`); return raw ? JSON.parse(raw).stats.manualClicks : null; };
  async function gotoAccount() {
    await page.evaluate(() => { const b = document.querySelector('.nav-item[data-tab="account"]'); if (b) b.click(); });
    await page.waitForSelector('[data-panel="local-saves"]', { timeout: 10000 });
  }
  async function clickModal(label) {
    await page.waitForSelector('.modal-box:not(.hidden)', { timeout: 10000 });
    await page.locator('.modal-box:not(.hidden) button', { hasText: label }).first().click();
  }
  async function login(u) {
    await closeModals();
    await gotoAccount();
    await page.fill('#auth-user', u);
    await page.fill('#auth-pass', users[u]);
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('[data-action="auth-login"]')]);
    await page.waitForFunction(() => document.querySelector('[data-action="manual-click"]'));
    await page.waitForTimeout(1500);
  }
  async function logout() {
    await closeModals();
    await page.waitForTimeout(8500);   // Server-Drossel: höchstens ein Save pro 8 s
    await gotoAccount();
    await Promise.all([page.waitForNavigation({ waitUntil: 'load', timeout: 20000 }), page.click('[data-action="auth-logout"]')]);
    await page.waitForFunction(() => document.querySelector('[data-action="manual-click"]'));
    await page.waitForTimeout(800);
  }
  async function closeModals() {
    for (let i = 0; i < 5; i++) {
      const open = await page.$('.modal-box:not(.hidden)');
      if (!open) return;
      const txt = await open.innerText();
      modalLog.push(txt.slice(0, 160).replace(/\s+/g, ' '));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }
  }
  async function forceSync() {
    await closeModals();
    await page.waitForTimeout(8500);
    await page.click('[data-action="force-sync"]');
    await page.waitForTimeout(1500);
    await closeModals();
  }
  async function clickN(n) {
    await closeModals();
    for (let i = 0; i < n; i++) await page.click('[data-action="manual-click"] >> nth=0');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  }
  const manualClicks = () => page.evaluate(() => {
    const raw = localStorage.getItem(Object.keys(localStorage).find(k => k === 'codetycoon_save:guest') || '');
    return raw;
  });

  await page.goto(BASE + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('[data-action="manual-click"]'));
  await page.waitForTimeout(1200);
  // Ein Dialog (Willkommen/Onboarding) darf nicht stören
  await clickN(5);
  await page.waitForTimeout(300);
  // Speichern erzwingen (beforeunload-Pfad): Reload
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1000);
  const guestAfterReload = await slotClicks('guest');
  check('Gast: Stand unter codetycoon_save:guest, Reload behält ihn', guestAfterReload >= 5, `guest=${guestAfterReload}`);

  await login('anna');
  const annaId = await ls('astraforge_user_id');
  check('Login A: Seite als Konto neu geladen', annaId && (await slotClicks(`account:${annaId}`)) !== null, `annaId=${annaId}`);
  check('Login A: Gaststand unverändert', (await slotClicks('guest')) === guestAfterReload);
  await gotoAccount();
  const ready = await page.getAttribute('[data-cloud-ready]', 'data-cloud-ready');
  check('Login A: Cloud geladen, Sync freigegeben', ready === '1', `ready=${ready}`);
  const adoptBtn = await page.$(`[data-action="save-adopt"][data-key="codetycoon_save:guest"]`);
  check('Login A: Übernahme des Gaststands wird angeboten (nicht automatisch)', Boolean(adoptBtn));
  check('Login A: Gastfortschritt nicht hochgeladen', ((await cloudClicks('anna')) ?? 0) < 5, `cloud=${await cloudClicks('anna')}`);
  await page.click('.nav-item[data-tab="overview"] >> nth=0').catch(() => {});
  await clickN(3);
  await page.click('.nav-item[data-tab="account"] >> nth=0').catch(() => {});
  await gotoAccount();
  await forceSync();
  const annaCloud = await cloudClicks('anna');
  check('A: „Jetzt speichern“ lädt nur A hoch', annaCloud === 3, `annaCloud=${annaCloud}`);

  await logout();
  check('Logout A: als Gast neu geladen, Gaststand zurück', (await ls('astraforge_token')) === null && (await slotClicks('guest')) === guestAfterReload);
  check('Logout A: Kontostand A nicht gelöscht', (await slotClicks(`account:${annaId}`)) === 3);
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(800);
  check('Reload nach Logout: weiter Gast, nichts gelöscht', (await slotClicks('guest')) === guestAfterReload && (await slotClicks(`account:${annaId}`)) === 3);

  await login('bert');
  const bertId = await ls('astraforge_user_id');
  await clickN(2);
  await gotoAccount();
  await forceSync();
  check('B: lädt nur eigenen Stand hoch', (await cloudClicks('bert')) === 2 && (await cloudClicks('anna')) === 3, `bert=${await cloudClicks('bert')}`);
  await logout();

  await login('anna');
  check('Zurück zu A: A-Stand wieder da', (await page.evaluate(() => JSON.parse(localStorage.getItem('codetycoon_save:account:' + localStorage.getItem('astraforge_user_id'))).stats.manualClicks)) === 3);
  // Gastfortschritt ausdrücklich übernehmen (mit Bestätigung)
  await closeModals();
  await page.waitForTimeout(8500);   // Server-Drossel nach dem Start-Upload
  await gotoAccount();
  await page.click('[data-action="save-adopt"][data-key="codetycoon_save:guest"]');
  await clickModal('Übernehmen');
  await page.waitForTimeout(1500);
  await closeModals();
  const annaAfterAdopt = await cloudClicks('anna');
  check('Übernahme: Gastfortschritt jetzt in A (Cloud)', annaAfterAdopt === guestAfterReload, `anna=${annaAfterAdopt}`);
  check('Übernahme: Gastschlüssel verschoben, alter A-Stand gesichert', (await ls('codetycoon_save:guest')) === null
    && (await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('codetycoon_account_backup:')))));
  check('B unberührt', (await cloudClicks('bert')) === 2);

  // ── Ein-Tab-Sperre (Fix-Welle 5) ──
  const page2 = await ctx.newPage();
  page2.on('pageerror', e => pageErrors.push(`tab2: ${e.message}`));
  await page2.goto(BASE + '/', { waitUntil: 'load' });
  await page2.waitForSelector('[data-tab-blocked]', { timeout: 10000 });
  check('Zweiter Tab: gesperrt, Spiel nicht geladen', !(await page2.$('[data-action="manual-click"]')));
  check('Zweiter Tab: Hinweistext', /in einem anderen Tab geöffnet/.test(await page2.innerText('[data-tab-blocked]')));
  check('Erster Tab spielt weiter', Boolean(await page.$('[data-action="manual-click"]')));
  await Promise.all([page2.waitForNavigation({ waitUntil: 'load' }), page2.click('#tab-takeover')]);
  await page2.waitForFunction(() => document.querySelector('[data-action="manual-click"]'), null, { timeout: 15000 });
  await page.waitForSelector('[data-tab-blocked]', { timeout: 10000 });
  check('Übernahme: zweiter Tab spielt, erster friert ein', !(await page.$('[data-action="manual-click"]')));
  const slotKeyA = `codetycoon_save:account:${annaId}`;
  await page2.waitForTimeout(1500);
  const beforeFrozen = await page2.evaluate((k) => localStorage.getItem(k), slotKeyA);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.evaluate(() => window.dispatchEvent(new Event('beforeunload')));
  const afterFrozen = await page2.evaluate((k) => localStorage.getItem(k), slotKeyA);
  check('Eingefrorener Tab speichert nicht (visibilitychange/beforeunload)', beforeFrozen === afterFrozen);
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('#tab-takeover')]);
  await page.waitForFunction(() => document.querySelector('[data-action="manual-click"]'), null, { timeout: 15000 });
  await page2.waitForSelector('[data-tab-blocked]', { timeout: 10000 });
  check('Zurück übernommen: erster Tab spielt, zweiter gesperrt', !(await page2.$('[data-action="manual-click"]')));
  // Token-Wechsel aus einem anderen Tab: der aktive Tab lädt neu (neue Identität)
  await page.waitForTimeout(1000);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'load', timeout: 15000 }),
    page2.evaluate(() => localStorage.removeItem('astraforge_token')),
  ]);
  await page.waitForFunction(() => document.querySelector('[data-action="manual-click"]'), null, { timeout: 15000 });
  check('Token-Wechsel in anderem Tab: aktiver Tab lädt als Gast neu', (await ls('astraforge_token')) === null
    && (await slotClicks(`account:${annaId}`)) !== null);
  await page2.close();

  check('Keine Seitenfehler', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  void bertId; void manualClicks;

  console.log(JSON.stringify(checks.filter(c => !c.ok), null, 1));
  console.log('MODALS', JSON.stringify(modalLog));
  console.log(`SMOKE ${checks.every(c => c.ok) ? 'OK' : 'FAIL'} ${checks.filter(c => c.ok).length}/${checks.length}`);
  await browser.close();
})().catch((e) => { console.error(e.message.split('\n')[0]); console.log(JSON.stringify(checks.map(c => `${c.ok ? 'ok' : 'FAIL'} ${c.name} ${c.detail}`), null, 1)); console.log('MODALS', JSON.stringify(modalLog)); process.exit(1); });
