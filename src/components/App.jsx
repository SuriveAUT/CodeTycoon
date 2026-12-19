import { onMount, onCleanup, createSignal } from 'solid-js';
import { state, setState, saveState, log as gameLog, totalBuildings, techCount, forceCloudSync, snapshotState, getTech, BUY_AMOUNTS, uploadSave, reconcileCloud, canUploadToCloud, isCloudReady, sessionEnded, suspendSaving, savingSuspended, ACTIVE_SLOT, onSaveConflict, pendingSaveConflict, resolveConflictWithCloud, resolveConflictKeepLocal, disposeSaving } from '../store/gameState.js';
import { computeBonuses, estimateRatesSnapshot, currentBonuses, currentRates, clickValue } from '../store/bonuses.js';
import { processTick } from '../engine/tick.js';
import { applyLoadedSave, catchUpOffline, prepareLoadedSave } from '../store/loadedSave.js';
import { startAfterCloudLoad, cloudLoadFailed } from '../lib/mountGuard.js';
import { getTabLock } from '../lib/tabLock.js';
import {
  purchaseBuilding, sellBuilding, purchaseTech, purchaseProject, doPrestigeReset, buyChronicle, foundColony, upgradeColony,
  upgradeAllColonies, setColonyFocus, launchMission, setDoctrine, setOperationsMode, activateProtocol, prestigeGain,
  handleManualClick, equipChip, unequipChip, canPrestige, availableDoctrines
} from '../engine/actions.js';
import { clickAnomaly } from '../engine/events.js';
import { autoExpeditions } from '../engine/automation.js';
import { clickCyberEvent } from '../engine/cyberEvents.js';
import { renderTabContent, renderNav, renderTopbar, renderSidebarFoot, renderCyberEventOverlay, renderKeepReset, doctrineCard, challengeGoalText, setAdminUsers, setAdminSelectedUser, collectAdminSaveEdits, TABS, VALID_TABS, navBadges } from './renderers.js';
import { AstraforgeAPI } from '../lib/api-client.js';
import { logoutFlow, adoptLocalSave } from '../lib/logoutFlow.js';
import { createModalQueue } from '../lib/modalQueue.js';
import { listLocalSaves, readEntrySave, removeEntry, canAdoptEntry, slotKey, slotUserId, writeAccountBackup, GUEST_SLOT } from '../lib/saveSlots.js';
import { RESOURCES, RESOURCE_LABELS } from '../data/misc.js';
import { fmt, fmtSec, fmtRate, rand } from '../lib/format.js';
import { escapeHtml } from '../lib/sanitize.js';
import { onToast } from '../lib/toast.js';
import { fetchServerStockPrices, buyStock, sellStock } from '../engine/stocks.js';
import { resolveDecision } from '../engine/decisions.js';
import { getSetting, toggleSetting } from '../lib/settings.js';
import { claimStandup, useCoffee, rewardText } from '../engine/daily.js';
import { startChallenge, abortChallenge, activeChallenge, challengeStatus } from '../engine/challenges.js';
import { getChallenge, CHALLENGES } from '../data/challenges.js';
import { startLab, claimLab, queueLab, cancelQueuedLab } from '../engine/lab.js';
import { getLabProject } from '../data/lab.js';
import { CHAPTERS } from '../data/chapters.js';
import { MANDATES, getMandate } from '../data/mandates.js';
import { selectMandate, depositMandate, mandatesCompleted, mandateLevel, mandateRound } from '../engine/mandates.js';
import { answerMail, markMailsRead } from '../engine/mail.js';
import { armDesktopNotify, disarmDesktopNotify, toggleDesktopNotify } from '../lib/desktopNotify.js';
import { beginContribution, settleContribution, applyCommunityState, contributionBlock, pendingContributions, newRequestId } from '../engine/community.js';
import { getPackageType } from '../data/community.js';
import { normalPar } from '../engine/weekly.js';
import { setTarget, clearTarget, isTarget, targetInfo, setReserve, setMissionFocus, switchProfile } from '../engine/devops.js';
import { PROFILE_NAMES } from '../data/devops.js';
import { ensureCodingRun, markCodingSeen, codingUnlocked, codingLevelTask, completeLevel } from '../engine/coding.js';
import {
  codingSelectedLevel, selectCodingLevel, codingBusy, setCodingRunning, setCodingOutput, clearCodingOutput,
  saveDraft, clearDraft, handleEditorKeydown, pythonStatusText
} from './codingTab.js';
import { runPython, warmupPython, onPythonStatus } from '../lib/pyRunner.js';

const FRESH_FLAG = 'codetycoon-fresh-start';
// Nach Login (Reload) einmal begrüßen
const LOGIN_WELCOME_KEY = 'codetycoon-login-welcome';

// Tastatur-Shortcuts: Tab-Tasten aus TABS, Kaufmenge 1–4 aus BUY_AMOUNTS
const TAB_KEYS = Object.fromEntries(TABS.filter(t => t.key).map(t => [t.key.toLowerCase(), t.id]));

export default function App() {
  let contentRef, navRef, bottomNavRef, topbarRef, footRef, tooltipRef, cyberEventRef, toastContainerRef;
  let lastFrame = performance.now();
  let lastRender = 0;
  let lastCounterUpdate = 0;
  let currentBugTimeout = null;
  let autosaveIntervalId = null;
  let animationFrameId = null;
  let tooltipHandlers = null;
  let appClickHandler = null;
  let appKeydownHandler = null;
  let beforeUnloadHandler = null;
  let visibilityHandler = null;
  let storageHandler = null;
  let toastUnsubscribe = null;
  let appInputHandler = null;
  let pythonStatusUnsubscribe = null;
  let cloudPollIntervalId = null;
  let accountStatusIntervalId = null;
  let stockPriceIntervalId = null;
  let communityIntervalId = null;
  let communitySyncing = false;
  let lastScrolledTab = null;

  const [modalVisible, setModalVisible] = createSignal(false);
  const [modalTitle, setModalTitle] = createSignal('');
  const [modalMessage, setModalMessage] = createSignal('');
  const [modalButtons, setModalButtons] = createSignal([]);

  const [chatOpen, setChatOpen] = createSignal(false);
  const [chatMessages, setChatMessages] = createSignal([]);
  const [chatUnread, setChatUnread] = createSignal(0);
  let chatMsgsRef, chatInputRef;
  let lastChatId = null;
  let chatIntervalId = null;

  // ── Modal ──
  // Dialoge laufen über eine Queue (lib/modalQueue.js): ein neuer Dialog wartet, bis der offene geschlossen ist,
  // und kann dessen Antwort nie überschreiben. Löst mit der `action` des geklickten Buttons auf ('cancel' bei
  // Esc/Overlay). options.key verhindert Doppelte, options.onClose liest Eingaben, bevor der nächste Dialog kommt.
  const modalQueue = createModalQueue({
    show(spec) {
      setModalTitle(spec.title);
      setModalMessage(spec.message);
      setModalButtons(spec.buttons);
      setModalVisible(true);
    },
    hide() { setModalVisible(false); },
  });
  function showModal(title, message, buttons, options = {}) {
    return modalQueue.open({ title, message, buttons, ...options });
  }
  function closeModal(result) {
    modalQueue.close(result);
  }
  // Ja/Nein-Dialog → Promise<boolean>
  function confirmModal(title, message, okLabel, okCls = 'primary', options = {}) {
    return showModal(title, message, [{ label: 'Abbrechen', action: 'cancel' }, { label: okLabel, action: 'confirm', cls: okCls }], options).then(r => r === 'confirm');
  }
  function showError(title, err) {
    showModal(title, `<p>${escapeHtml(String(err))}</p>`, [{ label: 'Ok', action: 'cancel' }]);
  }
  function showDoctrineModal() {
    showModal('Core Values wählen', `<p class="muted small" style="margin-bottom:8px">Eine Doktrin pro Run. Sie gilt bis zum nächsten Hard Refactor.</p><div class="grid-auto-sm">${availableDoctrines().map(d => doctrineCard(d)).join('')}</div>`, [{ label: 'Später', action: 'cancel' }], { key: 'doctrine' });
  }

  // Neue Finanzierungsrunde feiern (auch nach Offline-Nachholen); die letzte Runde ist das Finale.
  function maybeCelebrateRound() {
    const chapter = state.roadmap?.chapter || 0;
    if (chapter <= (state.roadmap?.seen ?? chapter) || modalVisible()) return;
    setState('roadmap', 'seen', chapter);
    if (chapter >= CHAPTERS.length - 1) { showFinaleModal(); return; }
    const reached = CHAPTERS[chapter];
    const finished = CHAPTERS[chapter - 1];
    showModal(`Finanzierungsrunde ${escapeHtml(reached.name)}`,
      `<p>${escapeHtml(reached.desc)}</p>
       ${finished?.rewardLabel ? `<p style="margin-top:8px">Belohnung für ${escapeHtml(finished.name)}: <strong class="good">${escapeHtml(finished.rewardLabel)}</strong> – für immer.</p>` : ''}
       <div class="tag-list" style="margin-top:10px">${(reached.unlocks || []).map(u => `<span class="badge">${escapeHtml(u)}</span>`).join('')}</div>`,
      [{ label: 'Weiter', action: 'cancel' }, { label: 'Zur Roadmap', action: 'roadmap', cls: 'primary' }]
    ).then(result => { if (result === 'roadmap') { setState('selectedTab', 'roadmap'); renderAll(true); } });
  }

  // Erfülltes Vorstandsmandat feiern (auch nach Offline-Nachholen)
  function maybeCelebrateMandate() {
    const total = mandatesCompleted();
    if (total <= (state.mandates?.seen || 0) || modalVisible()) return;
    setState('mandates', 'seen', total);
    const def = getMandate(state.mandates?.last);
    if (!def) return;
    const first = mandateLevel(def.id) === 1;
    const next = mandateRound() > 0 && MANDATES.every(m => mandateLevel(m.id) === mandateRound())
      ? `Alle drei erfüllt – die Mandate kommen jetzt als Stufe ${mandateRound() + 1} wieder.`
      : 'Wähle im Roadmap-Tab das nächste Mandat.';
    showModal(`🏛️ Mandat erfüllt: ${escapeHtml(def.name)}`,
      `<p>Der Aufsichtsrat ist zufrieden.</p>
       <p style="margin-top:8px">Belohnung: <strong class="good">${escapeHtml(first ? def.rewardLabel : 'Gesamt ×1,15 für immer')}</strong></p>
       <p class="muted small" style="margin-top:8px">${escapeHtml(next)}</p>`,
      [{ label: 'Weiter', action: 'cancel' }, { label: 'Zur Roadmap', action: 'roadmap', cls: 'primary' }]
    ).then(result => { if (result === 'roadmap') { setState('selectedTab', 'roadmap'); renderAll(true); } });
  }

  function showFinaleModal() {
    const s = state.stats;
    const days = Math.max(1, Math.round((Date.now() - (s.firstSeen || Date.now())) / 86400e3));
    const reachedAt = state.roadmap?.reachedAt || [];
    const rounds = CHAPTERS.slice(1).map((c, i) => reachedAt[i + 1] ? `<li>${escapeHtml(c.name)}: ${new Date(reachedAt[i + 1]).toLocaleDateString('de-AT')}</li>` : '').join('');
    const labCount = (state.lab?.done || []).length + Object.values(state.lab?.levels || {}).reduce((a, n) => a + n, 0);
    const rows = [
      ['Hard Refactors', fmt(s.prestigeCount || 0)], ['XP verdient', fmt(s.xpEarned || 0)], ['Code geschrieben', fmt(s.total?.scrap || 0)],
      ['Sprints', fmt((state.challengesDone || []).length)], ['Labor-Projekte', fmt(labCount)], ['Beste Standup-Streak', fmt(state.daily?.bestStreak || 0)]
    ];
    showModal('🔔 Börsengang!',
      `<p>Die Glocke läutet: Deine Firma ist an der Börse. Vom Keller aufs Parkett in <strong>${days} Tag${days > 1 ? 'en' : ''}</strong>.</p>
       <div class="stat-list" style="margin-top:10px">${rows.map(([k, v]) => `<div><span>${k}</span><strong>${v}</strong></div>`).join('')}</div>
       ${rounds ? `<ul class="muted small" style="margin:10px 0 0 18px">${rounds}</ul>` : ''}
       <p class="muted small" style="margin-top:10px">Gesamt ×3 für immer. Jetzt wartet der Aufsichtsrat mit drei Vorstandsmandaten – im Roadmap-Tab.</p>`,
      [{ label: 'Weiterspielen', action: 'confirm', cls: 'primary' }]);
  }

  // passive = Engine-Benachrichtigung (Quests, Errungenschaften …); direkte Aktions-Rückmeldungen bleiben immer sichtbar
  function showToast(message, type = 'good', long = false, passive = false) {
    if (!toastContainerRef) return;
    if (passive && !getSetting('toasts')) return;
    while (toastContainerRef.children.length >= 4) toastContainerRef.firstChild.remove();
    const el = document.createElement('div');
    el.className = `toast toast--${type}${long ? ' toast--long' : ''}`;
    el.textContent = message;
    toastContainerRef.appendChild(el);
    setTimeout(() => el.remove(), long ? 7000 : 3300);
  }

  // Server hat den Kurseinfluss eines (lokal gebuchten) Handels abgelehnt (Fix-Welle 3, Fund 7)
  function onTradeReport(report) {
    if (report.status === 'rejected') {
      showToast(`Handel nur lokal gebucht – der Server hat den Kurseinfluss abgelehnt: ${report.error || 'unbekannter Fehler'}`, 'bad', true);
    } else if (report.status === 'unknown') {
      showToast('Handel lokal gebucht – Bestätigung unbekannt: der Server hat nicht geantwortet.', 'warn', true);
    }
    if (state.selectedTab === 'market') renderAll(true);
  }

  // ── Lokale Spielstände (Fix-Welle 4, lib/saveSlots.js + lib/saveSession.js) ──
  // Speichern mit Rückmeldung (Fund B4): schlägt das lokale Speichern fehl, höchstens einmal pro Minute warnen und
  // den Stand zum Mitnehmen anbieten, statt den Fehler zu verschlucken.
  let lastSaveWarning = 0;
  function persist(opts) {
    const ok = saveState(opts);
    if (!ok && !savingSuspended() && Date.now() - lastSaveWarning > 60000) {
      lastSaveWarning = Date.now();
      offerSaveExport(new Error('Der Spielstand ließ sich auf diesem Gerät nicht speichern (Speicher voll oder gesperrt).'), snapshotState());
    }
    return ok;
  }

  // Alles löschen: nur den Stand der aktiven Identität entfernen. Speichern wird vorher angehalten, damit
  // visibilitychange/beforeunload während des Reloads den gelöschten Stand nicht wieder schreiben.
  function resetActiveSaveAndReload() {
    suspendSaving();
    if (autosaveIntervalId) { clearInterval(autosaveIntervalId); autosaveIntervalId = null; }
    removeEntry(slotKey(ACTIVE_SLOT));
    window.location.reload();
  }

  function exportText(save) {
    return btoa(unescape(encodeURIComponent(JSON.stringify(save))));
  }
  function downloadSave(save, name = 'spielstand') {
    const blob = new Blob([JSON.stringify(save)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `codetycoon-${name.replace(/[^a-z0-9-]+/gi, '-')}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  // Stand als Text und Download anbieten (Export aus der Speicherverwaltung oder wenn Speichern fehlschlägt)
  async function showSaveExport(title, intro, save, name) {
    const text = exportText(save);
    const choice = await showModal(title,
      `${intro}<textarea class="input" readonly style="height:100px;font-size:11px;margin-top:8px">${escapeHtml(text)}</textarea>`,
      [{ label: 'Schließen', action: 'cancel' }, { label: 'Herunterladen', action: 'download', cls: 'primary' }]);
    if (choice === 'download') downloadSave(save, name);
  }
  function offerSaveExport(err, save) {
    return showSaveExport('Spielstand nicht gesichert',
      `<p>Dein Spielstand ließ sich nicht sichern:</p><p class="muted small">${escapeHtml(err?.message || String(err))}</p><p>Lade den Stand herunter oder kopiere den Text (Import unter Account), bevor du den Tab schließt.</p>`,
      save, 'spielstand');
  }

  function findLocalEntry(key) { return listLocalSaves().find(e => e.key === key) || null; }

  function exportLocalEntry(key) {
    const save = readEntrySave(key);
    if (!save) { showToast('Dieser Spielstand ist nicht mehr da.', 'warn'); return; }
    showSaveExport('Spielstand exportieren', `<p class="muted small">${escapeHtml(key)}</p>`, save, key.replace(/^codetycoon_/, ''));
  }

  function deleteLocalEntry(key) {
    const entry = findLocalEntry(key);
    if (!entry) { showToast('Dieser Spielstand ist nicht mehr da.', 'warn'); return; }
    if (entry.key === slotKey(ACTIVE_SLOT)) { showToast('Den gerade aktiven Spielstand löschst du mit „Alles löschen“.', 'warn'); return; }
    confirmModal('Lokalen Spielstand löschen?',
      `<p>Der Spielstand <strong>${escapeHtml(entry.key)}</strong> wird von diesem Gerät gelöscht. Das lässt sich nicht rückgängig machen – exportiere ihn vorher, wenn du ihn noch brauchst.</p>`,
      'Endgültig löschen', 'danger').then(ok => {
      if (!ok) return;
      if (removeEntry(entry.key)) showToast('Lokaler Spielstand gelöscht.', 'good');
      renderAll(true);
    });
  }

  const ADOPT_TITLES = { slot: 'Gastfortschritt in dieses Konto übernehmen?', legacy: 'Alten Spielstand in dieses Konto übernehmen?', backup: 'Sicherung in dieses Konto übernehmen?' };
  // Gast-, Alt- oder Sicherungsstand nur auf ausdrücklichen Klick und nach Bestätigung ins Konto übernehmen
  async function adoptLocalEntry(key) {
    const entry = findLocalEntry(key);
    if (!entry || !canAdoptEntry(entry, ACTIVE_SLOT)) { showToast('Dieser Spielstand kann nicht in dieses Konto übernommen werden.', 'warn'); return; }
    if (!canUploadToCloud()) { showToast('Übernehmen geht erst, wenn der Cloud-Stand dieses Kontos geladen ist.', 'warn', true); return; }
    let prepared = null;
    const r = await adoptLocalSave({
      entry,
      confirm: () => confirmModal(ADOPT_TITLES[entry.kind] || 'Spielstand übernehmen?',
        `<p>Dieser Stand ersetzt den Spielstand von <strong>${escapeHtml(AstraforgeAPI.username || '')}</strong> in der Cloud und auf diesem Gerät.</p><p>Der bisherige Kontostand wird vorher als Sicherung auf diesem Gerät abgelegt (Speicherverwaltung). Nach erfolgreicher Übernahme wird der übernommene Stand an seiner alten Stelle entfernt.</p>`,
        'Übernehmen', 'danger'),
      readSave: readEntrySave,
      // Erst die Abwesenheit des übernommenen Stands nachrechnen, dann genau diesen Stand hochladen und übernehmen
      prepare: (raw) => {
        prepared = prepareLoadedSave(raw);
        if (!prepared) throw new Error('Der Spielstand ist ungültig.');
        return prepared.save;
      },
      backupCurrent: () => Boolean(writeAccountBackup(slotUserId(ACTIVE_SLOT), AstraforgeAPI.username, snapshotState())),
      upload: (save) => uploadSave(save),
      applyLocal: (save) => applyPreparedSave(save, prepared?.offline),
      removeSource: (k) => removeEntry(k),
    }).catch(err => ({ outcome: 'upload-failed', error: err }));
    if (r.outcome === 'adopted') { gameLog('Lokalen Spielstand ins Konto übernommen.'); showToast('Spielstand übernommen und hochgeladen.', 'good'); }
    else if (r.outcome === 'adopted-unsaved') showToast('Übernommen und hochgeladen, aber lokal nicht gespeichert – der alte Stand bleibt vorerst liegen.', 'warn', true);
    else if (r.outcome === 'upload-failed') showError('Übernahme fehlgeschlagen – nichts geändert', r.error?.message || r.error);
    else if (r.outcome === 'backup-failed') showError('Übernahme abgebrochen', r.error?.message || r.error);
    else if (r.outcome === 'missing') showToast('Dieser Spielstand ist nicht mehr da.', 'warn');
    renderAll(true);
  }

  // Vorbereiteten Stand (prepareLoadedSave: Offline-Ertrag schon nachgerechnet) übernehmen und lokal speichern
  function applyPreparedSave(save, offline) {
    const r = applyLoadedSave(save, { force: true, catchUp: false });
    if (!r) return false;
    lastTickWall = Date.now();
    if (offline) reportOffline(offline);
    return r.saved;
  }

  // Import (Fix-Welle 6): erst den Offline-Ertrag des importierten Stands nachrechnen. Im Konto wird genau dieser
  // Stand explizit hochgeladen und erst nach der Bestätigung des Servers übernommen; als Gast nur lokal.
  async function importSave(parsed) {
    let prepared;
    try { prepared = prepareLoadedSave(parsed); } catch (_) { prepared = null; }
    if (!prepared) { showToast('Import fehlgeschlagen: ungültige Daten.', 'bad'); return; }
    if (ACTIVE_SLOT !== GUEST_SLOT) {
      if (!canUploadToCloud()) { showToast('Import geht erst, wenn der Cloud-Stand dieses Kontos geladen ist – nichts geändert.', 'warn', true); return; }
      try {
        await uploadSave(prepared.save);
      } catch (err) {
        if (err?.code !== 'conflict') showError('Import fehlgeschlagen – nichts geändert', err?.message || err);
        else showToast('Import nicht hochgeladen: der Cloud-Stand wurde woanders geändert – nichts geändert.', 'warn', true);
        return;
      }
    }
    if (applyPreparedSave(prepared.save, prepared.offline)) showToast(ACTIVE_SLOT !== GUEST_SLOT ? 'Spielstand importiert und hochgeladen.' : 'Spielstand importiert.', 'good');
    else showToast('Importiert, aber lokal nicht gespeichert.', 'warn', true);
    renderAll(true);
  }

  // ── Konflikt mit dem Cloud-Stand (409, Fix-Welle 6) ──
  // Nie automatisch überschreiben: der Spieler wählt den Cloud-Stand oder behält diesen; beide lassen sich vorher
  // exportieren. Der gewählte Stand gilt ab der aktuellen Cloud-Revision.
  let conflictDialogOpen = false;
  function describeForConflict(save) {
    const st = save?.stats || {};
    const when = Number(st.lastSave) > 0 ? new Date(Number(st.lastSave)).toLocaleString('de-AT') : 'unbekannt';
    return `<div class="stat-list" style="margin-top:6px">
      <div><span>Gespeichert</span><strong>${escapeHtml(when)}</strong></div>
      <div><span>Refactors</span><strong>${fmt(Number(st.prestigeCount) || 0)}</strong></div>
      <div><span>XP</span><strong>${fmt(Number(st.xpEarned) || 0)}</strong></div>
      <div><span>Spielzeit</span><strong>${escapeHtml(fmtSec(Number(st.lifetime) || 0))}</strong></div>
    </div>`;
  }
  async function handleSaveConflict(conflict) {
    if (conflictDialogOpen || !conflict) return;
    conflictDialogOpen = true;
    try {
      for (;;) {
        const current = pendingSaveConflict();
        if (!current) return;
        const local = snapshotState();
        const cloudPart = current.cloud
          ? `<h4>Cloud-Stand (Revision ${current.revision})</h4>${describeForConflict(current.cloud)}`
          : `<h4>Cloud-Stand (Revision ${current.revision})</h4><p class="muted small">Der Cloud-Stand ist beschädigt und kann nicht geladen werden.</p>`;
        const buttons = [
          { label: 'Cloud exportieren', action: 'export-cloud' },
          { label: 'Diesen exportieren', action: 'export-local' },
          ...(current.cloud ? [{ label: 'Cloud-Stand laden', action: 'cloud', cls: 'primary' }] : []),
          { label: 'Diesen Stand behalten', action: 'keep', cls: 'danger' },
        ];
        const choice = await showModal('Cloud-Stand oder diesen Stand behalten?',
          `<p>Dein Spielstand wurde inzwischen auf einem anderen Gerät oder in einem anderen Fenster gespeichert. Es wurde nichts überschrieben – wähle, welcher Stand gilt.</p>${cloudPart}<h4 style="margin-top:10px">Dieser Stand</h4>${describeForConflict(local)}`,
          buttons, { key: 'save-conflict' });
        if (choice === 'export-cloud' && current.cloud) { await showSaveExport('Cloud-Stand exportieren', `<p class="muted small">Revision ${current.revision}</p>`, current.cloud, `cloud-rev-${current.revision}`); continue; }
        if (choice === 'export-local') { await showSaveExport('Diesen Stand exportieren', '', local, 'dieser-stand'); continue; }
        if (choice === 'cloud') {
          if (await resolveConflictWithCloud((save, o) => applyRemoteSave(save, o))) { renderAll(true); showToast(`Cloud-Stand (Revision ${current.revision}) geladen.`, 'good'); }
          return;
        }
        if (choice === 'keep') {
          persist({ cloud: 'off' });
          try {
            const r = await resolveConflictKeepLocal();
            showToast(`Dieser Stand gilt jetzt (Revision ${r.revision}).`, 'good');
          } catch (err) {
            if (err?.code === 'conflict') continue;
            showError('Speichern fehlgeschlagen', err?.message || err);
          }
          return;
        }
        // Geschlossen ohne Wahl: Hochladen bleibt angehalten, der Dialog kommt beim nächsten Speichern wieder
        showToast('Konflikt offen – bis zu deiner Entscheidung wird nichts hochgeladen.', 'warn', true);
        return;
      }
    } finally {
      conflictDialogOpen = false;
    }
  }

  // Ergebnis eines Cloud-Abgleichs melden (Start, Rückkehr in den Tab, Intervall, „Cloud laden“)
  function reportReconcile(r, { quiet = false } = {}) {
    if (r.outcome === 'ready') {
      if (r.applied) gameLog('Cloud-Save geladen.');
      if (listLocalSaves().some(e => canAdoptEntry(e, ACTIVE_SLOT))) {
        showToast('Auf diesem Gerät liegt ein Gast-, Alt- oder Sicherungsstand. Übernehmen kannst du ihn unter Account → Lokale Spielstände.', 'info', true);
      }
    } else if (r.outcome === 'synced') {
      if (r.applied) gameLog('Cloud-Save synchronisiert (anderes Gerät).');
    } else if (r.outcome === 'backup-failed') {
      // Lokaler Stand ließ sich vor der Cloud-Übernahme nicht sichern: nichts übernommen, Export anbieten
      if (!quiet) offerSaveExport(r.error, r.local || snapshotState());
    } else if (!quiet) {
      if (r.outcome === 'load-failed') showToast('Cloud-Stand nicht geladen – Hochladen ist gesperrt, bis das Laden klappt. Lokal wird weiter gespeichert.', 'warn', true);
      else if (r.outcome === 'account-mismatch') showToast('Der Server meldet ein anderes Konto – Hochladen gesperrt. Bitte neu anmelden.', 'bad', true);
      else if (r.outcome === 'session-ended') showToast('Sitzung beendet – dein Stand wird lokal unter deinem Konto gespeichert, aber nicht hochgeladen. Bitte neu anmelden.', 'warn', true);
    }
    return r;
  }

  // ── Offline-Fortschritt ──
  // Ohne Argument: Abwesenheit seit dem letzten Speichern (beim Laden). Mit `elapsedSec`: Lücke nach einem
  // versteckten Tab oder Standby; dann erst ab 5 Minuten ein Dialog, damit kurze Tab-Wechsel nicht stören.
  // Die Rechnung selbst liegt in store/loadedSave.js (dort auch für übernommene Stände: erst nachholen, dann speichern).
  function offlineCatchup(elapsedSec, { resumed = false } = {}) {
    const r = catchUpOffline(elapsedSec);
    if (r) reportOffline(r, { resumed });
  }
  function reportOffline({ elapsed, sim, cap, efficiency, gains: gainsByRes }, { resumed = false } = {}) {
    const gains = RESOURCES.map(r => [r, gainsByRes[r]]).filter(([, d]) => d >= 0.5).sort((a, z) => z[1] - a[1]).slice(0, 4);
    const summary = gains.length ? gains.map(([r, d]) => `+${fmt(d)} ${RESOURCE_LABELS[r]}`).join(', ') : 'nichts Nennenswertes';
    gameLog(`Offline ${fmtSec(sim)} (${Math.round(efficiency * 100)}%): ${summary}.`);
    if (sim > (resumed ? 300 : 60)) {
      setTimeout(() => showModal('Willkommen zurück', `<p>Du warst <strong>${fmtSec(elapsed)}</strong> weg. Berechnet: ${fmtSec(sim)} mit ${Math.round(efficiency * 100)}% Effizienz${elapsed > cap ? ` (Offline-Limit ${fmt(cap / 3600)}h)` : ''}.</p><div class="tag-list" style="margin-top:10px">${gains.map(([r, d]) => `<span class="cost ok">+${fmt(d)} ${escapeHtml(RESOURCE_LABELS[r])}</span>`).join('') || '<span class="muted">Nichts produziert.</span>'}</div>`, [{ label: 'Weiter', action: 'confirm', cls: 'primary' }], { key: 'welcome-back' }), 300);
    }
    setState('nextAsteroidAt', Date.now() + rand(30e3, 90e3));
  }

  // ── Rendering ──
  function renderAll(force) {
    liveNodes = null;
    if (contentRef) {
      // Coding-Tab zeichnet nur bei Aktionen neu (Editor und Testausgabe sollen nicht im Sekundentakt springen)
      const skipContent = (!force && state.selectedTab === 'account' && contentRef.querySelector('#auth-user') && document.activeElement && contentRef.contains(document.activeElement))
        || (!force && state.selectedTab === 'admin' && contentRef.querySelector('#admin-flag-username'))
        || (!force && state.selectedTab === 'coding');
      if (!skipContent) {
        const detailsState = new Map();
        contentRef.querySelectorAll('details[data-cat]').forEach(d => detailsState.set(d.dataset.cat, d.open));
        const scrollY = window.scrollY;
        const editor = editorSnapshot();
        contentRef.innerHTML = renderTabContent();
        restoreEditor(editor);
        contentRef.querySelectorAll('details[data-cat]').forEach(d => { if (detailsState.has(d.dataset.cat)) d.open = detailsState.get(d.dataset.cat); });
        if (!force) window.scrollTo(0, scrollY);
      }
    }
    renderChrome();
    if (cyberEventRef) {
      cyberEventRef.innerHTML = renderCyberEventOverlay();
      cyberEventRef.classList.toggle('hidden', !state.cyberEvent && !state.decision);
    }
    refreshTooltipUnderCursor();
  }

  // Coding-Editor: beim Neuzeichnen Auswahl, Scroll und Fokus behalten (den Inhalt liefert der gespeicherte Entwurf)
  function editorSnapshot() {
    const ed = contentRef.querySelector('#code-editor');
    return ed ? { task: ed.dataset.task, start: ed.selectionStart, end: ed.selectionEnd, scroll: ed.scrollTop, focus: document.activeElement === ed } : null;
  }
  function restoreEditor(snap) {
    const ed = snap && contentRef.querySelector('#code-editor');
    if (!ed || ed.dataset.task !== snap.task) return;
    ed.scrollTop = snap.scroll;
    ed.setSelectionRange(snap.start, snap.end);
    if (snap.focus) ed.focus({ preventScroll: true });
  }

  // Nur neu setzen, wenn sich das HTML geändert hat (spart Layout und erhält Scroll-Position)
  const setHtmlIfChanged = (el, html) => { if (el && el.__html !== html) { el.__html = html; el.innerHTML = html; return true; } return false; };

  function renderChrome() {
    document.title = `${fmt(state.resources.scrap || 0)} Code · CodeTycoon`;
    if (topbarRef) topbarRef.innerHTML = renderTopbar();
    const badges = navBadges();
    setHtmlIfChanged(navRef, renderNav(false, badges));
    if (bottomNavRef) {
      const scrollLeft = bottomNavRef.scrollLeft;
      if (setHtmlIfChanged(bottomNavRef, renderNav(true, badges))) bottomNavRef.scrollLeft = scrollLeft;
      // Nur beim Tab-Wechsel zum aktiven Tab scrollen, nicht bei jedem Sekunden-Render
      if (lastScrolledTab !== state.selectedTab && bottomNavRef.clientWidth > 0) {
        lastScrolledTab = state.selectedTab;
        const active = bottomNavRef.querySelector('.nav-item.active');
        if (active) bottomNavRef.scrollTo({ left: active.offsetLeft - (bottomNavRef.clientWidth - active.offsetWidth) / 2, behavior: 'smooth' });
      }
    }
    setHtmlIfChanged(footRef, renderSidebarFoot());
  }

  // Live-Zähler (10 Hz): Knoten einmal pro Render einsammeln statt bei jedem Update das Dokument zu durchsuchen
  let liveNodes = null;
  function collectLiveNodes() {
    const byRes = attr => Object.fromEntries(RESOURCES.map(r => [r, [...document.querySelectorAll(`[${attr}="${r}"]`)]]));
    return { vals: byRes('data-res-val'), rates: byRes('data-res-rate'), click: document.querySelector('[data-live="click"]') };
  }
  function updateResourceCounters() {
    if (!liveNodes) liveNodes = collectLiveNodes();
    const rates = currentRates();
    RESOURCES.forEach(r => {
      liveNodes.vals[r].forEach(el => { el.textContent = fmt(state.resources[r] || 0); });
      const rate = Number(rates[r] || 0);
      liveNodes.rates[r].forEach(el => {
        el.textContent = fmtRate(rate);
        el.classList.toggle('good', rate > 0.0001);
        el.classList.toggle('bad', rate < -0.0001);
      });
    });
    if (liveNodes.click) liveNodes.click.textContent = fmt(clickValue(currentBonuses(), rates));
  }

  // ── Bug-Anomalie ──
  function spawnBug() {
    setState('asteroidActive', true);
    const el = document.getElementById('bug');
    if (!el) return;
    el.style.top = rand(15, 75) + 'vh';
    const rnd = Math.random();
    let type = 'scrap';
    if (rnd > 0.97) type = 'relics';
    else if (rnd > 0.85) type = 'frenzy';
    else if (rnd > 0.75) type = 'click_frenzy';
    else if (rnd > 0.55) type = 'energy';
    el.dataset.type = type;
    const gold = type === 'frenzy' || type === 'click_frenzy' || type === 'relics';
    el.textContent = gold ? '✨' : '🐛';
    el.className = `bug fly ${gold ? 'gold' : ''}`;
    if (currentBugTimeout) clearTimeout(currentBugTimeout);
    currentBugTimeout = setTimeout(() => {
      if (state.asteroidActive) {
        el.className = 'bug hidden';
        setState('asteroidActive', false);
        setState('nextAsteroidAt', Date.now() + rand(180e3, 480e3));
      }
    }, 15000);
  }

  function handleClickBug() {
    if (!state.asteroidActive) return;
    const el = document.getElementById('bug');
    if (el) el.className = 'bug hidden';
    if (currentBugTimeout) clearTimeout(currentBugTimeout);
    const result = clickAnomaly(el?.dataset?.type || 'scrap');
    if (result) showToast(result.text, result.type);
    renderAll(); persist();
  }

  function isTypingTarget(target) {
    const tag = target?.tagName?.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
  }

  // ── Klick ──
  let clickBurst = 0;
  function runManualClick(sourceEl, fromKeyboard = false) {
    const gained = handleManualClick();
    updateResourceCounters();
    if (Date.now() - lastSaveTs > 3000) { persist(); lastSaveTs = Date.now(); }

    const btn = sourceEl || document.querySelector('.click-btn') || document.querySelector('[data-action="manual-click"]');
    if (!btn) return;
    if (fromKeyboard) { btn.classList.add('pressed'); setTimeout(() => btn.classList.remove('pressed'), 90); }
    if (!getSetting('particles')) return;
    const rect = btn.getBoundingClientRect();
    const x = rect.left + rect.width / 2 + (Math.random() - 0.5) * rect.width * 0.6;
    const y = rect.top + rect.height * 0.35 + (Math.random() - 0.5) * 20;
    const particle = document.createElement('div');
    particle.className = 'click-particle';
    particle.style.left = x + 'px';
    particle.style.top = y + 'px';
    particle.style.fontSize = clickBurst > 8 ? '1.15rem' : '0.95rem';
    particle.textContent = `+${fmt(gained.scrap || 1)}`;
    document.body.appendChild(particle);
    setTimeout(() => particle.remove(), 900);
    clickBurst++;
    setTimeout(() => { clickBurst = Math.max(0, clickBurst - 1); }, 1000);
  }
  let lastSaveTs = 0;

  function selectTab(tab) {
    if (!VALID_TABS.has(tab)) return;
    // Postfach verlassen: gelesen (beim Öffnen sieht man noch, was neu ist)
    if (state.selectedTab === 'mail' && tab !== 'mail') markMailsRead();
    setState('selectedTab', tab);
    if (tab === 'coding') prepareCodingTab();
    renderAll(true);
    window.scrollTo({ top: 0 });
    persist();
    if (tab === 'account') refreshLeaderboard();
    if (tab === 'admin') refreshAdminData();
    if (tab === 'community') syncCommunity();
  }

  // ── Coding (engine/coding.js, components/codingTab.js, lib/pyRunner.js) ──
  // Tab geöffnet: Aufgaben des Runs ziehen, Nav-Punkt weg, Python schon laden
  function prepareCodingTab() {
    if (!codingUnlocked()) return;
    ensureCodingRun();
    markCodingSeen();
    warmupPython();
  }

  function rerenderCoding() {
    if (state.selectedTab !== 'coding') { renderChrome(); return; }
    const y = window.scrollY;
    renderAll(true);
    window.scrollTo(0, y);
  }

  // Code im Worker prüfen: Beispiele oder Abgabe (Beispiele + versteckte Tests). Alles bestanden → Level gelöst.
  async function runCoding(mode) {
    const level = codingSelectedLevel();
    const task = codingLevelTask(level);
    const editor = document.getElementById('code-editor');
    if (!codingUnlocked() || !task || !editor || codingBusy()) return;
    saveDraft(task.id, editor.value);
    setCodingRunning(task.id);
    rerenderCoding();
    const cases = mode === 'submit' ? [...task.examples, ...task.tests] : task.examples;
    const res = await runPython({ code: editor.value, fn: task.fn, cases, approx: task.compare === 'approx' });
    setCodingRunning(null);
    let reward = null;
    // Nur, wenn die Aufgabe noch zum laufenden Run gehört (kein Refactor oder Cloud-Stand dazwischen)
    if (mode === 'submit' && res.ok && codingLevelTask(level)?.id === task.id) {
      reward = completeLevel(level);
      if (reward) persist();
    }
    setCodingOutput(task.id, { mode, res, reward });
    rerenderCoding();
  }

  async function resetCoding() {
    const task = codingLevelTask(codingSelectedLevel());
    if (!task || codingBusy()) return;
    if (!await confirmModal('Code zurücksetzen?', '<p>Dein Code für diese Aufgabe wird durch die leere Vorlage ersetzt.</p>', 'Zurücksetzen', 'danger')) return;
    clearDraft(task.id);
    clearCodingOutput(task.id);
    rerenderCoding();
  }

  // Editor-Eingaben als Entwurf je Aufgabe speichern
  function handleInput(e) {
    const el = e.target;
    if (el?.id === 'code-editor' && el.dataset.task) saveDraft(el.dataset.task, el.value);
  }

  // ── Aktionen ──
  function handleAction(e) {
    // Nach Mausklicks den Fokus von Buttons/Links nehmen, damit die Leertaste weiter Code schreibt
    const focusable = e.target.closest('button, a');
    if (focusable && e.detail > 0) setTimeout(() => focusable.blur(), 0);
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    const done = () => { renderAll(); persist(); };

    switch (action) {
      case 'click-bug': handleClickBug(); return;
      case 'cyber-event-click': clickCyberEvent(); renderAll(); return;
      case 'decide': resolveDecision(Number(btn.dataset.index || 0)); done(); return;
      case 'toggle-setting': toggleSetting(id); renderAll(true); return;
      case 'toggle-desktop-notify':
        toggleDesktopNotify().then(r => { if (r.text) showToast(r.text, r.on ? 'good' : 'warn', true); renderAll(true); });
        return;
      case 'manual-click': runManualClick(btn); return;
      case 'tab': selectTab(btn.dataset.tab); return;
      case 'coding-level': selectCodingLevel(Number(btn.dataset.level)); rerenderCoding(); return;
      case 'coding-test': runCoding('examples'); return;
      case 'coding-submit': runCoding('submit'); return;
      case 'coding-reset': resetCoding(); return;
      case 'set-buy-amount': {
        const v = btn.dataset.value === 'max' ? 'max' : Number(btn.dataset.value);
        setState('buyAmount', v); done(); return;
      }
      case 'buy-building': {
        const qty = btn.dataset.qty === 'max' ? 'max' : Number(btn.dataset.qty || 1);
        const bought = purchaseBuilding(id, qty);
        if (bought) flashButton(btn);
        done(); return;
      }
      case 'sell-building': sellBuilding(id, 1); done(); return;
      case 'buy-tech': {
        if (purchaseTech(id)) showToast(`Gelernt: ${getTech(id)?.name || id}`, 'good');
        done(); return;
      }
      case 'buy-project': { if (purchaseProject(id)) showToast('Release erfolgreich!', 'good'); done(); return; }
      case 'buy-chronicle': buyChronicle(id); done(); return;
      case 'toggle': setState('auto', id, !state.auto[id]); done(); return;
      case 'set-converter-throttle': setState('converterThrottle', Math.min(1, Math.max(0.25, Number(btn.dataset.value || 1)))); done(); return;
      // ── DevOps (engine/devops.js) ──
      case 'devops-target': {
        const kind = btn.dataset.kind;
        const wasTarget = isTarget(kind, id);
        if (setTarget(kind, id)) showToast(wasTarget ? 'Sparziel entfernt.' : `Sparziel: ${targetInfo()?.name || id}`, wasTarget ? 'info' : 'good');
        else showToast('Das geht nicht als Sparziel.', 'warn');
        done(); return;
      }
      case 'devops-clear-target': if (clearTarget()) showToast('Sparziel entfernt.', 'info'); done(); return;
      case 'devops-reserve': setReserve(id, Number(btn.dataset.value)); done(); return;
      case 'devops-focus': setMissionFocus(id); done(); return;
      case 'devops-profile': {
        const index = Number(id);
        if (switchProfile(index)) showToast(`DevOps-Profil „${PROFILE_NAMES[index]}“ aktiv`, 'good');
        done(); return;
      }
      case 'set-operations-mode': setOperationsMode(id); done(); return;
      case 'activate-protocol': {
        const result = activateProtocol(id);
        if (!result.ok) {
          if (result.reason === 'active') showToast('Es läuft bereits ein Protokoll.', 'warn');
          else if (result.reason === 'cooldown') showToast(`Cooldown: noch ${fmtSec((result.remaining || 0) / 1000)}.`, 'warn');
          else if (result.reason === 'cost') showToast('Nicht genug Ressourcen.', 'bad');
        }
        done(); return;
      }
      case 'prestige': {
        if (!canPrestige()) return;
        const gain = prestigeGain();
        const sprint = activeChallenge();
        // Der nächste Run kann direkt als Sprint starten (Handicap, dafür permanente Belohnung)
        const readySprints = CHALLENGES.filter(c => challengeStatus(c) === 'ready' || (sprint && c.id !== sprint.id && challengeStatus(c) === 'busy'));
        const sprintSelect = readySprints.length
          ? `<label class="lbl" style="margin-top:12px">Nächster Run<select id="prestige-next-run" class="input"><option value="">Normaler Run</option>${readySprints.map(c => `<option value="${c.id}">Sprint: ${escapeHtml(c.name)} – ${escapeHtml(c.modLabel)} → ${escapeHtml(c.rewardLabel)}</option>`).join('')}</select></label>`
          : '';
        confirmModal('Hard Refactor',
          `<p>Du bekommst <strong class="good">+${fmt(gain)} XP</strong> (Guthaben danach: ${fmt(state.chronicle + gain)}).</p>${sprint ? `<p class="bad" style="margin-top:6px">Der laufende Sprint „${escapeHtml(sprint.name)}“ endet dabei ohne Belohnung.</p>` : ''}${sprintSelect}<div style="margin-top:12px">${renderKeepReset()}</div>`,
          `Refactor (+${fmt(gain)} XP)`
        ).then(confirmed => {
          const sprintId = document.getElementById('prestige-next-run')?.value || '';
          if (!confirmed) return;
          if (sprintId) {
            if (sprint) abortChallenge();
            if (!startChallenge(sprintId)) return;
            showToast(`Hard Refactor: +${fmt(gain)} XP – Sprint ${getChallenge(sprintId)?.name} läuft`, 'good', true);
          } else {
            if (!doPrestigeReset()) return;
            showToast(`Hard Refactor abgeschlossen: +${fmt(gain)} XP`, 'good', true);
          }
          setState('selectedTab', 'prestige');
          done();
          if (currentBonuses().doctrineUnlock && !state.doctrine) setTimeout(showDoctrineModal, 400);
        });
        return;
      }
      case 'found-colony': if (foundColony()) showToast('Standort eröffnet!', 'good'); done(); return;
      case 'upgrade-colony': upgradeColony(id); done(); return;
      case 'upgrade-all-colonies': upgradeAllColonies(); done(); return;
      case 'set-focus': setColonyFocus(id, btn.dataset.focus); done(); return;
      case 'send-mission': if (launchMission(id)) showToast('Auftrag angenommen.', 'good'); done(); return;
      case 'fill-missions': {
        const before = state.expeditions.length;
        autoExpeditions(currentBonuses());
        const started = state.expeditions.length - before;
        showToast(started > 0 ? `${started} Auftrag${started > 1 ? 'e' : ''} gestartet.` : 'Kein Auftrag startbar (Slots/Power).', started > 0 ? 'good' : 'warn');
        done(); return;
      }
      case 'doctrine': if (modalQueue.currentKey() === 'doctrine') closeModal(null); setDoctrine(id); done(); return; // auch aus dem Doktrin-Modal
      // ── Tages-Loop ──
      case 'daily-claim': {
        const info = claimStandup();
        if (info?.queueFull) { showToast(`Standup noch nicht abgeholt: ${info.text}`, 'warn', true); done(); return; }
        if (info) showToast(`Daily Standup, Tag ${info.streak}:${rewardText(info.reward)}${info.week ? ` + Retro-Bonus ×2${info.boostQueued ? ' (nach dem laufenden Boost)' : ''}` : ''}${info.labSped ? ` · Labor ${info.week ? '2 h' : '30 min'} schneller` : ''}`, 'good', true);
        done(); return;
      }
      // ── Labor ──
      case 'lab-start': {
        if (startLab(id)) showToast(`Labor: ${getLabProject(id)?.name} gestartet.`, 'good');
        else showToast('Projekt kann gerade nicht starten (Slot oder Ressourcen).', 'warn');
        done(); return;
      }
      case 'lab-claim': {
        const def = getLabProject(id);
        if (claimLab(id)) showToast(`Labor fertig: ${def?.name}${def?.label ? ` – ${def.label}` : ''}`, 'good', true);
        done(); return;
      }
      case 'lab-queue': {
        if (queueLab(id)) showToast(`Labor: ${getLabProject(id)?.name} eingeplant – startet, sobald ein Projekt fertig ist.`, 'good');
        else showToast('Einplanen geht gerade nicht (Warteschlange voll oder Ressourcen).', 'warn');
        done(); return;
      }
      case 'lab-unqueue': {
        if (cancelQueuedLab(id)) showToast(`Labor: ${getLabProject(id)?.name} aus der Planung genommen, Kosten erstattet.`, 'info');
        done(); return;
      }
      // ── Aufsichtsrat ──
      case 'mandate-select': {
        if (selectMandate(id)) showToast(`Vorstandsmandat übernommen: ${getMandate(id)?.name}`, 'good');
        else showToast('Das Mandat kann gerade nicht übernommen werden.', 'warn');
        done(); return;
      }
      // ── Community ──
      case 'community-contribute': {
        const server = state.cache.community;
        if (!AstraforgeAPI.isLoggedIn()) { showToast('Zum Mitmachen einloggen.', 'warn'); return; }
        if (AstraforgeAPI.flagged) { showToast('Dein Account ist geflaggt – Beiträge sind gesperrt.', 'bad'); return; }
        const block = contributionBlock(id, server);
        if (block) { showToast(block, 'warn'); return; }
        const entry = beginContribution(id, server.project.id, newRequestId());
        if (!entry) { showToast('Nicht genug Vorrat.', 'warn'); return; }
        done();
        AstraforgeAPI.contribute({ projectId: entry.projectId, type: entry.type, requestId: entry.requestId }).then(res => {
          const outcome = handleContributionResult(entry, res);
          if (outcome === 'booked') showToast(`${getPackageType(entry.type)?.name || 'Paket'} beigetragen – danke!`, 'good');
          else if (outcome === 'retry') showToast('Paket bezahlt – gebucht wird, sobald der Server erreichbar ist.', 'warn');
          persist();
          renderAll(true);
        });
        return;
      }
      // ── Postfach ──
      case 'mail-answer': {
        const parts = answerMail(id, Number(btn.dataset.index || 0));
        if (parts?.queueFull) { showToast(`Antwort nicht gesendet: ${parts.text}`, 'warn', true); done(); return; }
        if (parts) showToast(`Antwort gesendet${parts.length ? `: ${parts.join(', ')}` : ''}`, 'good');
        done(); return;
      }
      case 'mandate-deposit': {
        const paid = depositMandate(id);
        if (paid) showToast(`Budget „${getMandate(id)?.release.name}“:${rewardText(paid)} eingezahlt`, 'good');
        else showToast('Gerade nichts einzuzahlen.', 'warn');
        done(); return;
      }
      case 'coffee-use': {
        const result = useCoffee(id);
        showToast(result.text, result.ok ? 'good' : 'warn');
        done(); return;
      }
      // ── Sprints ──
      case 'sprint-start': {
        const def = getChallenge(id);
        if (!def) return;
        if (def.weekly && !AstraforgeAPI.isLoggedIn()) { showToast('Der Wochen-Sprint zählt für die Wochenwertung – dafür einloggen.', 'warn'); return; }
        const gain = prestigeGain();
        const goalLine = def.weekly
          ? `<li>Wertung: dein Code bei Minute 30 gegen deinen Normalwert (${fmt(normalPar())} Code). Beliebig oft – der beste Versuch der Woche zählt. Offline-Zeit zählt nicht.</li>`
          : `<li>Ziel: ${escapeHtml(challengeGoalText(def))}${def.timeLimit ? ` in ${fmtSec(def.timeLimit / 1000)}` : ''}</li>`;
        confirmModal(escapeHtml(def.weekly ? def.name : `Sprint: ${def.name}`),
          `<p>Startet einen neuen Run wie ein Hard Refactor${gain > 0 ? ` (<strong class="good">+${fmt(gain)} XP</strong>)` : ' (aktuell 0 XP)'}.</p>
           <ul class="muted small" style="margin:8px 0 0 18px"><li>Handicap: ${escapeHtml(def.modLabel)}</li>${goalLine}<li>Belohnung: ${escapeHtml(def.rewardLabel)}${def.mandate || def.weekly ? '' : ' (permanent)'}</li></ul>
           <div style="margin-top:12px">${renderKeepReset()}</div>`,
          'Sprint starten'
        ).then(ok => {
          if (!ok || !startChallenge(id)) return;
          showToast(`Sprint gestartet: ${def.name} – ${def.modLabel}`, 'good', true);
          setState('selectedTab', 'overview');
          done();
        });
        return;
      }
      case 'sprint-abort':
        confirmModal('Sprint beenden?', '<p>Das Handicap fällt weg und der Run läuft normal weiter. Eine Belohnung gibt es dann nicht.</p>', 'Sprint beenden', 'danger').then(ok => {
          if (ok && abortChallenge()) { showToast('Sprint beendet.', 'warn'); done(); }
        });
        return;
      case 'equip-chip': equipChip(id); done(); return;
      case 'unequip-chip': unequipChip(id); done(); return;
      case 'buy-stock': buyStock(id, Number(btn.dataset.shares || 1), onTradeReport); done(); return;
      case 'sell-stock': sellStock(id, Number(btn.dataset.shares || 1), onTradeReport); done(); return;
      case 'export-save': {
        const text = btoa(unescape(encodeURIComponent(JSON.stringify(snapshotState()))));
        navigator.clipboard?.writeText(text).then(() => showToast('Spielstand in Zwischenablage kopiert.', 'good')).catch(() => {
          showModal('Export', `<textarea class="input" style="height:120px;font-size:11px">${escapeHtml(text)}</textarea>`, [{ label: 'Schließen', action: 'cancel' }]);
        });
        return;
      }
      case 'import-save': {
        let importRaw = '';
        confirmModal('Import', '<p class="muted small">Exportierten Spielstand einfügen. Der aktuelle lokale Stand wird überschrieben.</p><textarea id="import-text" class="input" style="height:120px;font-size:11px;margin-top:8px"></textarea>', 'Laden', 'danger', {
          onClose: () => { importRaw = document.getElementById('import-text')?.value?.trim() || ''; },
        }).then(ok => {
          if (!ok) return;
          let parsed;
          try {
            const raw = importRaw;
            const json = raw.startsWith('{') ? raw : decodeURIComponent(escape(atob(raw)));
            parsed = JSON.parse(json);
          } catch (err) { showToast('Import fehlgeschlagen: ungültige Daten.', 'bad'); return; }
          importSave(parsed);
        });
        return;
      }
      case 'hard-reset': {
        confirmModal('Alles löschen?', `<p>Kompletter Neustart – auch XP, Funde und Chips gehen verloren.${AstraforgeAPI.isLoggedIn() ? ' Der Cloud-Save wird dabei ebenfalls überschrieben.' : ''}</p>`, 'Ja, alles löschen', 'danger').then(ok => {
          if (!ok) return;
          try { localStorage.setItem(FRESH_FLAG, '1'); } catch (_) { /* ignore */ }
          resetActiveSaveAndReload();
        });
        return;
      }
      case 'view-profile': {
        AstraforgeAPI.getProfile(id).then(data => {
          showModal(`Profil: ${escapeHtml(id)}`, `<div class="stat-list" style="margin-top:8px">
            <div><span>Refactors</span><strong>${fmt(data.prestige)}</strong></div>
            <div><span>Code gesamt</span><strong>${fmt(data.totalScrap)}</strong></div>
            <div><span>Spielzeit</span><strong>${fmtSec(data.lifetime)}</strong></div>
            <div><span>Releases</span><strong>${fmt(data.projects)}</strong></div>
            <div><span>Aufträge</span><strong>${fmt(data.expeditions)}</strong></div>
            <div><span>Funde</span><strong>${fmt(data.artifacts)}</strong></div>
            <div><span>Standorte</span><strong>${fmt(data.colonies)}</strong></div>
          </div>`, [{ label: 'Schließen', action: 'cancel' }]);
        }).catch(() => showToast('Profil konnte nicht geladen werden.', 'bad'));
        return;
      }
      // ── Auth / Cloud ──
      case 'auth-register': {
        const u = document.getElementById('auth-user')?.value?.trim();
        const p = document.getElementById('auth-pass')?.value;
        if (!u || !p) { showToast('Name und Passwort eingeben.', 'warn'); return; }
        // Registrieren meldet nicht an und löscht nichts: der Gaststand bleibt unter „guest“ (Fix-Welle 4)
        AstraforgeAPI.register(u, p).then(() => {
          showModal('Account erstellt', '<p>Melde dich jetzt mit dem neuen Account an. Das Konto startet frisch; dein bisheriger Fortschritt bleibt als Gast-Spielstand auf diesem Gerät.</p><p>Nach dem Login kannst du ihn unter Account → Lokale Spielstände ausdrücklich ins Konto übernehmen.</p>', [{ label: 'Ok', action: 'confirm', cls: 'primary' }]);
        }).catch(err => showError('Fehler', err));
        return;
      }
      case 'auth-login': {
        const u = document.getElementById('auth-user')?.value?.trim();
        const p = document.getElementById('auth-pass')?.value;
        if (!u || !p) { showToast('Name und Passwort eingeben.', 'warn'); return; }
        // Erst den Stand der aktuellen Identität sichern (Gast oder abgelaufene Konto-Sitzung), dann anmelden und als
        // Konto neu laden. Der Start lädt den Cloud-Stand; der Gaststand bleibt unberührt unter „guest“.
        if (!persist()) return;
        AstraforgeAPI.login(u, p).then(() => {
          try { sessionStorage.setItem(LOGIN_WELCOME_KEY, u); } catch (_) { /* ignore */ }
          window.location.reload();
        }).catch(err => showError('Login fehlgeschlagen', err));
        return;
      }
      case 'auth-logout':
        // Logout löscht nie einen Spielstand: Kontostand lokal sichern, letzter Upload, dann als Gast neu laden
        logoutFlow({
          // Nur lokal speichern; der einzige Upload ist forceCloudSync (Single-Flight, wartet auf einen laufenden)
          saveLocal: () => saveState({ cloud: 'off' }),
          snapshot: () => snapshotState(),
          upload: () => forceCloudSync(),
          askOnSyncFailure: (err) => showModal('Cloud-Speichern fehlgeschlagen',
            `<p>Dein Spielstand konnte nicht in der Cloud gesichert werden:</p><p class="muted small">${escapeHtml(err?.message || String(err))}</p><p>Er bleibt auf diesem Gerät unter deinem Konto gespeichert und wird beim nächsten Login hier mit dem Cloud-Stand abgeglichen.</p>`,
            [{ label: 'Angemeldet bleiben', action: 'cancel' }, { label: 'Trotzdem abmelden', action: 'logout', cls: 'danger' }]),
          offerExport: offerSaveExport,
          revokeSession: () => AstraforgeAPI.revokeSession(),
          logoutLocal: () => AstraforgeAPI.logout(),
          reload: () => window.location.reload(),
        }).then(r => {
          if (r.outcome === 'cancelled') showToast('Abmelden abgebrochen – du bist weiter angemeldet.', 'warn');
          else if (r.outcome === 'save-failed') showToast('Nicht abgemeldet: der Spielstand ließ sich nicht speichern.', 'bad', true);
        });
        return;
      case 'force-sync':
        forceCloudSync().then(() => showToast('In der Cloud gespeichert.', 'good')).catch(err => {
          // Konflikt: der Konfliktdialog fragt nach
          if (err?.code === 'conflict') { handleSaveConflict(pendingSaveConflict()); return; }
          showError('Sync-Fehler', err?.message || err);
        });
        return;
      case 'load-cloud':
        // Ausdrücklich: Cloud-Stand übernimmt den lokalen Kontostand. Ohne Cloud-Stand bleibt alles, wie es ist.
        reconcileCloud(applyRemoteSave, { force: true }).then(r => {
          if (r.outcome !== 'ready' && r.outcome !== 'synced') { reportReconcile(r); return; }
          if (r.applied) { renderAll(true); showToast('Cloud-Save geladen.', 'good'); }
          else showToast(r.cloudEmpty ? 'Kein Cloud-Save gefunden – der lokale Stand bleibt.' : 'Cloud-Save nicht übernommen.', 'warn');
        }).catch(err => showError('Fehler', err?.message || err));
        return;
      case 'save-adopt': adoptLocalEntry(btn.dataset.key || ''); return;
      case 'save-export': exportLocalEntry(btn.dataset.key || ''); return;
      case 'save-delete': deleteLocalEntry(btn.dataset.key || ''); return;
      case 'refresh-lb': refreshLeaderboard(); return;
      // ── Admin ──
      case 'admin-refresh': refreshAdminData(); return;
      case 'admin-unflag': adminCall(AstraforgeAPI.unflagUser(btn.dataset.username), `${btn.dataset.username} entflaggt.`); return;
      case 'admin-ban': {
        const uname = btn.dataset.username;
        const reason = prompt(`Grund für "${uname}":`) || 'Manuell geflaggt von Admin';
        adminCall(AstraforgeAPI.flagUser(uname, reason), `${uname} geflaggt.`);
        return;
      }
      case 'admin-rename-user': {
        const uname = (btn.dataset.username || document.getElementById('admin-rename-old-username')?.value || '').trim();
        const newName = (btn.dataset.username ? (prompt(`Neuer Name für "${uname}":`) || '') : (document.getElementById('admin-rename-new-username')?.value || '')).trim();
        if (!uname || !newName) return;
        confirmModal('Account umbenennen', `<p>${escapeHtml(uname)} → <strong>${escapeHtml(newName)}</strong>?</p>`, 'Umbenennen').then(ok => {
          if (ok) adminCall(AstraforgeAPI.renameUser(uname, newName), `${uname} → ${newName}.`);
        });
        return;
      }
      case 'admin-delete-user': {
        const uname = (btn.dataset.username || document.getElementById('admin-delete-username')?.value || '').trim();
        if (!uname) return;
        confirmModal('Account löschen', `<p>Account <strong>${escapeHtml(uname)}</strong> endgültig löschen?</p>`, 'Löschen', 'danger').then(ok => {
          if (ok) adminCall(AstraforgeAPI.deleteUser(uname), `${uname} gelöscht.`);
        });
        return;
      }
      case 'admin-flag-submit': {
        const uname = (document.getElementById('admin-flag-username')?.value || '').trim();
        const reason = (document.getElementById('admin-flag-reason')?.value || '').trim() || 'Manuell geflaggt von Admin';
        if (!uname) return;
        adminCall(AstraforgeAPI.flagUser(uname, reason), `${uname} geflaggt.`);
        return;
      }
      case 'admin-load-user': {
        const uname = (document.getElementById('admin-editor-username')?.value || '').trim();
        if (!uname) return;
        AstraforgeAPI.getAdminUserData(uname).then(data => { setAdminSelectedUser(data); renderAll(true); }).catch(err => showToast(`Fehler: ${err.message}`, 'bad'));
        return;
      }
      case 'admin-clear-editor': setAdminSelectedUser(null); renderAll(true); return;
      case 'admin-save-user-data': {
        const uname = (btn.dataset.username || '').trim();
        if (!uname) return;
        const payload = {
          prestige_score: Number(document.getElementById('admin-editor-prestige')?.value || 0),
          total_scrap: Number(document.getElementById('admin-editor-scrap')?.value || 0),
          flagged: Boolean(document.getElementById('admin-editor-flagged')?.checked),
          flag_reason: document.getElementById('admin-editor-flag-reason')?.value ?? '',
          game_save: collectAdminSaveEdits()
        };
        const newPw = (document.getElementById('admin-editor-new-password')?.value || '').trim();
        if (newPw) payload.new_password = newPw;
        confirmModal('Daten speichern', `<p>Daten von <strong>${escapeHtml(uname)}</strong> überschreiben?</p>`, 'Speichern').then(ok => {
          if (!ok) return;
          adminCall(AstraforgeAPI.updateAdminUserData(uname, payload).then(() => {
            if (uname === AstraforgeAPI.username && payload.game_save) {
              try { applyRemoteSave(JSON.parse(payload.game_save), { force: true }); renderAll(true); } catch (_) { /* ignore */ }
            }
          }), `${uname} aktualisiert.`);
        });
        return;
      }
      default: return;
    }
  }

  function flashButton(btn) {
    btn.style.transform = 'scale(0.94)';
    setTimeout(() => { btn.style.transform = ''; }, 90);
  }

  function handleKeydown(e) {
    // Coding-Editor: Einrückung, Strg+Enter testet (vor dem Tipp-Filter, auch bei gehaltener Taste)
    if (e.target?.id === 'code-editor') { if (handleEditorKeydown(e) === 'test') runCoding('examples'); return; }
    if (e.repeat || isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape' && modalVisible()) { closeModal('cancel'); return; }
    if (modalVisible()) return; // Modal: Tastatur gehört den Modal-Buttons
    const activeTag = document.activeElement?.tagName?.toLowerCase();
    if (e.code === 'Space') {
      if (activeTag === 'button' || activeTag === 'a') return; // native Aktivierung nicht blockieren
      e.preventDefault(); runManualClick(null, true); return;
    }
    const tab = TAB_KEYS[e.key?.toLowerCase()];
    if (tab) { e.preventDefault(); selectTab(tab); return; }
    const buyAmount = BUY_AMOUNTS[Number(e.key) - 1];
    if (buyAmount !== undefined && state.selectedTab === 'buildings') { setState('buyAmount', buyAmount); renderAll(); persist(); }
  }

  // Admin-Aufruf: Erfolg → Toast + Liste neu laden, Fehler → Toast
  function adminCall(promise, okMsg) {
    promise.then(() => { showToast(okMsg); refreshAdminData(); }).catch(err => showToast(`Fehler: ${err.message}`, 'bad'));
  }

  function refreshAdminData() {
    if (state.selectedTab !== 'admin') return;
    AstraforgeAPI.getFlaggedUsers().then(data => { setAdminUsers(Array.isArray(data) ? data : []); renderAll(true); }).catch(err => console.error('Admin fetch error:', err));
  }

  // ── Community (engine/community.js, Server /api/community) ──
  // Antwort auf eine Buchung: gebucht → zählt; abgelehnt mit refund → Kosten zurück; sonst (Netz, Server,
  // Rate-Limit) bleibt das Paket offen und wird mit derselben requestId erneut gesendet
  function handleContributionResult(entry, res) {
    if (res.status === 200) {
      settleContribution(entry.requestId, 'booked');
      if (res.data?.state) { setState('cache', { community: res.data.state }); announceCommunityRewards(applyCommunityState(res.data.state)); }
      return 'booked';
    }
    if (res.status >= 400 && res.status < 500 && res.data?.refund) {
      settleContribution(entry.requestId, 'refund');
      showToast(`${res.data.error || 'Paket nicht gebucht.'} Kosten erstattet.`, 'warn');
      return 'refund';
    }
    return 'retry';
  }

  let communityQueueFullNoted = 0;
  function announceCommunityRewards(fresh) {
    if (fresh.queueFull && Date.now() - communityQueueFullNoted > 10 * 60e3) {
      communityQueueFullNoted = Date.now();
      showToast(`${fresh.queueFull} Community-Schub wartet – die Boost-Warteschlange ist voll. Er wird nachgeholt, sobald Platz ist.`, 'warn', true);
    }
    if (fresh.length) showToast(`Open-Source-Meilenstein erreicht: Community-Schub, Gesamt ×2 für 20 min${fresh.length > 1 ? ` (${fresh.length}×, nacheinander)` : ''}.`, 'good', true);
  }

  // Offene Pakete erneut senden, dann den Stand holen: Rangliste, Projekt, eigenes Kontingent und Belohnungen
  async function syncCommunity() {
    if (communitySyncing) return;
    communitySyncing = true;
    try {
      if (AstraforgeAPI.isLoggedIn()) {
        for (const entry of [...pendingContributions()]) {
          const res = await AstraforgeAPI.contribute({ projectId: entry.projectId, type: entry.type, requestId: entry.requestId });
          if (handleContributionResult(entry, res) === 'retry') break;   // Server nicht erreichbar: Rest beim nächsten Mal
        }
      }
      const data = await AstraforgeAPI.getCommunity();
      setState('cache', { community: data, communityError: false });
      announceCommunityRewards(applyCommunityState(data));
      persist();
    } catch (_) {
      setState('cache', 'communityError', true);
    } finally {
      communitySyncing = false;
      renderAll(true);
    }
  }

  function refreshLeaderboard() {
    if (state.selectedTab !== 'account') return;
    AstraforgeAPI.getLeaderboard().then(data => { setState('cache', 'leaderboard', data || []); renderAll(true); }).catch(err => console.error('Leaderboard fetch error:', err));
  }

  function refreshAccountStatus() {
    if (!AstraforgeAPI.isLoggedIn()) return;
    const wasFlagged = Boolean(AstraforgeAPI.flagged);
    const wasAdmin = AstraforgeAPI.isAdmin;
    AstraforgeAPI.getAccountStatus().then(() => {
      const isFlagged = Boolean(AstraforgeAPI.flagged);
      if (AstraforgeAPI.isAdmin !== wasAdmin) renderAll(true);
      if (isFlagged === wasFlagged) return;
      renderAll(true);
      showToast(isFlagged ? 'Account wurde geflaggt.' : 'Account-Flag wurde entfernt.', isFlagged ? 'bad' : 'good');
    }).catch(() => {});
  }

  // ── Chat ──
  async function fetchChat() {
    try {
      const data = await AstraforgeAPI.getChatMessages(lastChatId);
      if (!data.messages) return;
      const msgs = data.messages;
      if (msgs.length === 0) { if (lastChatId === null) lastChatId = 0; return; }
      const latestId = msgs[msgs.length - 1].id;
      let clearIndex = -1;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].username === 'System' && msgs[i].message === 'Chat wurde geleert.') { clearIndex = i; break; }
      }
      const visibleMsgs = clearIndex >= 0 ? msgs.slice(clearIndex) : msgs;
      if (lastChatId === null) setChatMessages(visibleMsgs);
      else {
        setChatMessages(prev => (clearIndex >= 0 ? visibleMsgs : [...prev, ...visibleMsgs]).slice(-50));
        if (!chatOpen()) setChatUnread(n => n + visibleMsgs.length);
      }
      lastChatId = latestId;
      if (chatOpen() && chatMsgsRef) requestAnimationFrame(() => { chatMsgsRef.scrollTop = chatMsgsRef.scrollHeight; });
    } catch { /* offline */ }
  }

  function addLocalChatMsg(username, message) {
    setChatMessages(prev => [...prev, { id: `local-${Date.now()}-${Math.random()}`, username, message, local: true, created_at: new Date().toISOString() }]);
    requestAnimationFrame(() => { if (chatMsgsRef) chatMsgsRef.scrollTop = chatMsgsRef.scrollHeight; });
  }

  function showChatHelp() {
    const isAdmin = AstraforgeAPI.isAdmin;
    ['— Befehle —', '/help — Hilfe', '/me <aktion> — Emote', '/stats — Deine Statistiken', '/top — Top 5', '/ping — Latenz', '/version — Version'].forEach(m => addLocalChatMsg('System', m));
    if (isAdmin) ['— Moderation —', '/announce <text>', '/warn <user> [grund]', '/clear', '/ban <user> [grund]', '/unban <user>', '/users'].forEach(m => addLocalChatMsg('System', m));
  }

  function showChatStats() {
    const s = state.stats;
    addLocalChatMsg('System', `— ${AstraforgeAPI.username || 'Dein'} Status —`);
    addLocalChatMsg('System', `Refactors ${s.prestigeCount || 0} · Spielzeit ${fmtSec(s.lifetime || 0)}`);
    addLocalChatMsg('System', `Team ${totalBuildings()} · Techs ${techCount()} · Releases ${s.projectsBuilt || 0} · Aufträge ${s.expeditionsDone || 0}`);
  }

  async function sendChat() {
    if (!chatInputRef) return;
    const text = chatInputRef.value.trim();
    if (!text) return;
    if (text === '/help') { chatInputRef.value = ''; showChatHelp(); return; }
    if (text === '/stats') { chatInputRef.value = ''; showChatStats(); return; }
    if (text === '/version') { chatInputRef.value = ''; addLocalChatMsg('System', 'CodeTycoon v2 (Rework)'); return; }
    chatInputRef.value = '';
    const sentAt = Date.now();
    try {
      const result = await AstraforgeAPI.sendChatMessage(text);
      if (result?.command === 'clear') { setChatMessages([]); lastChatId = null; }
      else if (result?.command === 'ping') addLocalChatMsg('System', `Pong! ${Date.now() - sentAt}ms`);
      else if (result?.command === 'top') {
        const rows = result.rows || [];
        addLocalChatMsg('System', '— Top 5 —');
        if (!rows.length) addLocalChatMsg('System', 'Noch keine Einträge.');
        rows.forEach((r, i) => addLocalChatMsg('System', `${['🥇', '🥈', '🥉', '4.', '5.'][i]} ${r.username} · ${fmt(r.xp_earned || 0)} XP`));
      } else if (result?.command === 'users') addLocalChatMsg('System', `👥 ${result.total} Accounts · ${result.active} aktiv (7d) · ${result.flagged} geflaggt`);
      await fetchChat();
      if (chatMsgsRef) chatMsgsRef.scrollTop = chatMsgsRef.scrollHeight;
    } catch (err) {
      showToast(String(err).replace('Error: ', ''), 'bad');
    }
  }

  function toggleChat() {
    const willOpen = !chatOpen();
    setChatOpen(willOpen);
    if (willOpen) { setChatUnread(0); requestAnimationFrame(() => { if (chatMsgsRef) chatMsgsRef.scrollTop = chatMsgsRef.scrollHeight; }); }
  }

  // Geladenen Stand übernehmen: Store vollständig ersetzen, Abwesenheit nachrechnen, dann speichern (store/loadedSave.js)
  function applyRemoteSave(remoteSave, options = {}) {
    const r = applyLoadedSave(remoteSave, options);
    if (!r) return false;
    lastTickWall = Date.now();
    if (r.offline) reportOffline(r.offline);
    return true;
  }

  // ── Tooltip ──
  let tooltipEl = null;
  let mouseX = 0, mouseY = 0;
  function positionTooltip() {
    if (!tooltipRef) return;
    const w = window.innerWidth, h = window.innerHeight;
    const ttW = tooltipRef.offsetWidth, ttH = tooltipRef.offsetHeight;
    let x = mouseX + 14, y = mouseY + 14;
    if (x + ttW > w - 8) x = mouseX - ttW - 14;
    if (y + ttH > h - 8) y = h - ttH - 8;
    if (x < 8) x = 8;
    tooltipRef.style.left = x + 'px';
    tooltipRef.style.top = y + 'px';
  }
  function showTooltipFor(el) {
    try {
      const payload = el.dataset.tt;
      if (!payload) return;
      tooltipRef.innerHTML = payload;
      tooltipRef.classList.add('visible');
      tooltipEl = el;
      positionTooltip();
    } catch (_) { /* ignore */ }
  }
  function hideTooltip() { tooltipRef?.classList.remove('visible'); tooltipEl = null; }
  function refreshTooltipUnderCursor() {
    if (!tooltipRef || !tooltipRef.classList.contains('visible')) return;
    const el = document.elementFromPoint(mouseX, mouseY)?.closest('[data-tt]');
    if (el) showTooltipFor(el); else hideTooltip();
  }
  function initTooltipLogic() {
    if (!tooltipRef) return;
    let touchTimer = null, touchHideTimer = null;
    const onMouseOver = (e) => { const el = e.target.closest('[data-tt]'); if (el && el !== tooltipEl) showTooltipFor(el); };
    const onMouseMove = (e) => { mouseX = e.clientX; mouseY = e.clientY; if (tooltipRef.classList.contains('visible')) positionTooltip(); };
    const onMouseOut = (e) => { const el = e.target.closest('[data-tt]'); if (el && !el.contains(e.relatedTarget)) hideTooltip(); };
    const onTouchStart = (e) => {
      if (touchTimer) clearTimeout(touchTimer);
      const el = e.target.closest('[data-tt]');
      if (!el) { hideTooltip(); return; }
      const t = e.touches[0];
      touchTimer = setTimeout(() => {
        mouseX = t.clientX; mouseY = Math.max(60, t.clientY - 40);
        showTooltipFor(el);
        if (touchHideTimer) clearTimeout(touchHideTimer);
        touchHideTimer = setTimeout(hideTooltip, 2500);
      }, 450);
    };
    const onTouchEnd = () => { if (touchTimer) { clearTimeout(touchTimer); touchTimer = null; } };
    const onTouchMove = () => { if (touchTimer) { clearTimeout(touchTimer); touchTimer = null; } hideTooltip(); };
    document.addEventListener('mouseover', onMouseOver);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseout', onMouseOut);
    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: true });
    tooltipHandlers = { onMouseOver, onMouseMove, onMouseOut, onTouchStart, onTouchEnd, onTouchMove };
  }

  // ── Game Loop ──
  let mountedAt = 0;
  // Wanduhrzeit, bis zu der das Spiel gerechnet ist. Lücken über RESUME_GAP_MS (Tab im Hintergrund,
  // Standby) laufen über die Offline-Regeln, statt verloren zu gehen.
  const RESUME_GAP_MS = 10000;
  let lastTickWall = Date.now();
  function catchUpGap() {
    const elapsedMs = Date.now() - lastTickWall;
    lastTickWall = Date.now();
    if (elapsedMs > RESUME_GAP_MS) offlineCatchup(elapsedMs / 1000, { resumed: true });
  }
  function gameLoop(now) {
    if (Date.now() - lastTickWall > RESUME_GAP_MS) { catchUpGap(); lastFrame = now; }
    const dt = Math.min(2, (now - lastFrame) / 1000);
    lastFrame = now;
    lastTickWall = Date.now();
    // Die ersten Sekunden nach dem Laden still halten (keine Toast-Flut bei alten Saves)
    processTick(dt, { silent: now - mountedAt < 2000, auto: true });
    if (!state.asteroidActive && Date.now() > (state.nextAsteroidAt || 0) && state.stats.lifetime > 60) spawnBug();
    if (now - lastCounterUpdate > 100) { updateResourceCounters(); lastCounterUpdate = now; }
    if (now - lastRender > 1000) { renderAll(); lastRender = now; maybeCelebrateRound(); maybeCelebrateMandate(); }
    animationFrameId = requestAnimationFrame(gameLoop);
  }

  // Montiert UND Tab hält die Sperre: nach jedem await prüfen (Fix-Welle 6)
  let alive = true;
  const isAlive = () => alive && getTabLock().isActive();

  onMount(() => {
    let freshStart = false;
    try { freshStart = localStorage.getItem(FRESH_FLAG) === '1'; if (freshStart) localStorage.removeItem(FRESH_FLAG); } catch (_) { /* ignore */ }
    onSaveConflict((c) => { if (isAlive()) handleSaveConflict(c); });
    // Konto: Cloud-Stand laden und abgleichen; erst danach ist Hochladen freigegeben (lib/saveSession.js)
    startAfterCloudLoad({
      isAccount: ACTIVE_SLOT !== GUEST_SLOT,
      reconcile: () => reconcileCloud(applyRemoteSave, { fresh: freshStart }),
      isAlive,
      onResult: (r) => {
        reportReconcile(r);
        // Bewusster Neustart: frischen Stand hochladen (Server drosselt Saves < 8s → Retry)
        if (freshStart && r.outcome === 'ready') uploadFresh(0);
      },
      finish: finishMount,
    }).catch(err => console.warn('Start fehlgeschlagen', err));

    function uploadFresh(attempt) {
      forceCloudSync().then(() => showToast('Cloud-Save zurückgesetzt.', 'good')).catch((err) => {
        if (!isAlive() || err?.code === 'conflict') return;
        if (attempt < 4) setTimeout(() => { if (isAlive()) uploadFresh(attempt + 1); }, 10000);
        else showToast('Cloud-Save konnte nicht überschrieben werden – bitte unter Account „Jetzt speichern“.', 'bad', true);
      });
    }

    // Cloud-Abgleich nach dem Start (Intervall, Rückkehr in den Tab): holt einen fehlgeschlagenen ersten Load nach
    function syncFromCloud() {
      if (ACTIVE_SLOT === GUEST_SLOT || !AstraforgeAPI.isLoggedIn()) return Promise.resolve({ outcome: 'guest' });
      const wasReady = isCloudReady();
      return reconcileCloud(applyRemoteSave).then(r => {
        reportReconcile(r, { quiet: true });
        if (!wasReady && r.outcome === 'ready') showToast('Cloud-Stand geladen – Synchronisation aktiv.', 'good');
        return r;
      });
    }

    function finishMount(startResult) {
      setState('cache', 'bonuses', computeBonuses());
      setState('cache', 'rates', estimateRatesSnapshot());
      // Start-Load gescheitert: lokalen Stand nicht nachrechnen und nicht speichern (lastSave bliebe sonst künstlich neu)
      const loadFailed = cloudLoadFailed(startResult);
      if (!loadFailed) offlineCatchup();
      lastTickWall = Date.now();
      setState('cache', 'rates', estimateRatesSnapshot());
      if (state.selectedTab === 'coding') prepareCodingTab();
      renderAll(true);
      if (state.selectedTab === 'account') refreshLeaderboard();
      if (!state.doctrine && currentBonuses().doctrineUnlock && state.stats.prestigeCount > 0) setTimeout(showDoctrineModal, 600);
      if (!loadFailed) persist();
      initTooltipLogic();
      toastUnsubscribe = onToast((msg, type) => showToast(msg, type, false, true));

      let loginWelcome = null;
      try { loginWelcome = sessionStorage.getItem(LOGIN_WELCOME_KEY); sessionStorage.removeItem(LOGIN_WELCOME_KEY); } catch (_) { /* ignore */ }
      if (loginWelcome && AstraforgeAPI.isLoggedIn()) showToast(`Willkommen, ${loginWelcome}!`, 'good');
      if (!AstraforgeAPI.isLoggedIn() && !localStorage.getItem('astraforge_welcomed')) {
        localStorage.setItem('astraforge_welcomed', '1');
        setTimeout(() => showToast('Willkommen bei CodeTycoon! Tipp: Unter „Account“ kannst du deinen Fortschritt in der Cloud sichern.', 'info', true), 1500);
      }
      fetchServerStockPrices();
      stockPriceIntervalId = setInterval(fetchServerStockPrices, 30000);
      fetchChat();
      chatIntervalId = setInterval(fetchChat, 5000);
      refreshAccountStatus();
      accountStatusIntervalId = setInterval(refreshAccountStatus, 30000);
      // Community: eingeloggt minütlich (Kontingent, Meilenstein-Belohnungen, offene Pakete), als Gast nur im Tab
      if (AstraforgeAPI.isLoggedIn() || state.selectedTab === 'community') syncCommunity();
      communityIntervalId = setInterval(() => {
        if (!document.hidden && (AstraforgeAPI.isLoggedIn() || state.selectedTab === 'community')) syncCommunity();
      }, 60000);
      // Im versteckten Tab ruht das Spiel: nicht speichern, sonst rückt lastSave ohne Fortschritt vor
      let sessionEndNoticed = false;
      autosaveIntervalId = setInterval(() => {
        if (!document.hidden && Date.now() - state.stats.lastSave > 10000) persist();
        // Token weg (401, Logout in anderem Tab): Stand bleibt im Kontoschlüssel, nichts wird hochgeladen
        if (!sessionEndNoticed && sessionEnded()) { sessionEndNoticed = true; reportReconcile({ outcome: 'session-ended' }); renderAll(true); }
      }, 5000);
      cloudPollIntervalId = setInterval(() => {
        if (document.hidden) return;
        syncFromCloud().then(r => { if (r.applied) renderAll(); }).catch(() => {});
      }, 5 * 60 * 1000);
      mountedAt = performance.now();
      animationFrameId = requestAnimationFrame(gameLoop);
      appClickHandler = handleAction;
      appKeydownHandler = handleKeydown;
      appInputHandler = handleInput;
      document.addEventListener('input', appInputHandler);
      // Python-Status im Coding-Tab: während eines Tests die Ausgabe, sonst nur die Statuszeile aktualisieren
      pythonStatusUnsubscribe = onPythonStatus(() => {
        if (state.selectedTab !== 'coding') return;
        if (codingBusy()) { rerenderCoding(); return; }
        const el = document.getElementById('py-status');
        if (el) el.textContent = pythonStatusText();
      });
      // Versteckter Tab wird geschlossen: Stand vom Verstecken behalten, damit der nächste Start die Zeit nachholt
      beforeUnloadHandler = () => { if (!document.hidden) saveState({ cloud: 'off' }); };
      document.addEventListener('click', appClickHandler);
      document.addEventListener('keydown', appKeydownHandler);
      window.addEventListener('beforeunload', beforeUnloadHandler);

      // Versteckter Tab: speichern und pausieren. Beim Zurückkommen erst prüfen, ob ein anderes Gerät
      // weitergespielt hat, dann die Lücke nach den Offline-Regeln nachholen.
      function onVisibilityChange() {
        if (document.hidden) {
          if (animationFrameId) { cancelAnimationFrame(animationFrameId); animationFrameId = null; }
          // Ein Speichervorgang: lokal, dann der Single-Flight-Upload (kein zweiter Hintergrund-Upload daneben)
          persist({ cloud: 'off' });
          if (canUploadToCloud()) forceCloudSync().catch(() => {});
          armDesktopNotify();
          return;
        }
        disarmDesktopNotify();
        const resume = () => {
          if (document.hidden) return;
          catchUpGap();
          lastFrame = performance.now();
          if (!animationFrameId) animationFrameId = requestAnimationFrame(gameLoop);
        };
        if (ACTIVE_SLOT === GUEST_SLOT || !AstraforgeAPI.isLoggedIn()) { resume(); return; }
        // Ein übernommener Stand ist schon nachgerechnet (applyRemoteSave setzt lastTickWall)
        syncFromCloud().catch(() => {}).finally(resume);
      }
      visibilityHandler = onVisibilityChange;
      document.addEventListener('visibilitychange', visibilityHandler);

      // Anmeldung in einem anderen Tab geändert (Token, Konto): Stand dieser Identität lokal sichern, dann neu laden.
      // Die Identität eines Seitenaufrufs ändert sich nie (lib/saveSession.js), der Reload wählt die neue.
      let tokenAtLoad = null;
      try { tokenAtLoad = localStorage.getItem('astraforge_token'); } catch (_) { /* ignore */ }
      storageHandler = (e) => {
        if (e.key !== null && e.key !== 'astraforge_token') return;
        let current = null;
        try { current = localStorage.getItem('astraforge_token'); } catch (_) { /* ignore */ }
        if (current === tokenAtLoad) return;
        saveState({ cloud: 'off' });
        suspendSaving();
        window.location.reload();
      };
      window.addEventListener('storage', storageHandler);
    }
  });

  onCleanup(() => {
    alive = false;
    onSaveConflict(null);
    disposeSaving();
    [autosaveIntervalId, cloudPollIntervalId, accountStatusIntervalId, stockPriceIntervalId, chatIntervalId, communityIntervalId].forEach(id => { if (id) clearInterval(id); });
    if (currentBugTimeout) clearTimeout(currentBugTimeout);
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    if (appClickHandler) document.removeEventListener('click', appClickHandler);
    if (appKeydownHandler) document.removeEventListener('keydown', appKeydownHandler);
    if (appInputHandler) document.removeEventListener('input', appInputHandler);
    if (pythonStatusUnsubscribe) pythonStatusUnsubscribe();
    if (beforeUnloadHandler) window.removeEventListener('beforeunload', beforeUnloadHandler);
    if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler);
    if (storageHandler) window.removeEventListener('storage', storageHandler);
    if (toastUnsubscribe) toastUnsubscribe();
    if (tooltipHandlers) {
      document.removeEventListener('mouseover', tooltipHandlers.onMouseOver);
      document.removeEventListener('mousemove', tooltipHandlers.onMouseMove);
      document.removeEventListener('mouseout', tooltipHandlers.onMouseOut);
      document.removeEventListener('touchstart', tooltipHandlers.onTouchStart);
      document.removeEventListener('touchend', tooltipHandlers.onTouchEnd);
      document.removeEventListener('touchmove', tooltipHandlers.onTouchMove);
    }
  });

  return (
    <div class="app">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-logo">{'</>'}</div>
          <div><strong>CodeTycoon</strong><small>Idle Dev Empire</small></div>
        </div>
        <nav ref={navRef} class="nav"></nav>
        <div ref={footRef} class="sidebar-foot"></div>
      </aside>
      <div class="main">
        <header ref={topbarRef} class="topbar"></header>
        <main ref={contentRef} class="content"></main>
      </div>
      <nav ref={bottomNavRef} class="bottomnav"></nav>

      <div ref={tooltipRef} id="tooltip"></div>

      <div class={`modal-overlay ${modalVisible() ? '' : 'hidden'}`} onClick={() => closeModal('cancel')}></div>
      <div class={`modal-box ${modalVisible() ? '' : 'hidden'}`} role="dialog" aria-modal="true">
        <div innerHTML={`<h3>${modalTitle()}</h3><div>${modalMessage()}</div>`}></div>
        <div class="modal-buttons">
          {modalButtons().map(b => <button class={`btn ${b.cls || ''}`} onClick={() => closeModal(b.action)}>{b.label}</button>)}
        </div>
      </div>

      <div id="bug" class="bug hidden" data-action="click-bug" title="Bug fixen!"></div>
      <div ref={cyberEventRef} class="cyber-event-overlay hidden"></div>
      <div ref={toastContainerRef} id="toast-container"></div>

      <div id="chat-widget">
        <div class={`chat-panel ${chatOpen() ? 'open' : ''}`}>
          <div class="chat-header"><span>Global Chat</span><button onClick={toggleChat} title="Schließen">×</button></div>
          <div class="chat-messages" ref={chatMsgsRef}>
            {chatMessages().length === 0
              ? <p class="chat-empty">Noch keine Nachrichten. Sei der Erste!</p>
              : chatMessages().map(msg => {
                const isEmote = typeof msg.message === 'string' && msg.message.startsWith('\x01');
                const isSystem = msg.username === 'System';
                const displayMessage = isEmote ? msg.message.slice(1) : msg.message;
                const timeStr = !msg.local && msg.created_at
                  ? new Date(msg.created_at + (msg.created_at.endsWith('Z') ? '' : 'Z')).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' })
                  : null;
                return (
                  <div class={`chat-msg${isEmote ? ' chat-msg--emote' : ''}${isSystem ? ' chat-msg--system' : ''}`}>
                    <span class={`chat-user${isEmote ? ' chat-user--emote' : ''}`}>{isEmote ? `* ${msg.username}` : msg.username}</span>
                    <span class="chat-text">{displayMessage}</span>
                    {timeStr && <span class="chat-time">{timeStr}</span>}
                  </div>
                );
              })}
          </div>
          <div class="chat-input-row">
            {AstraforgeAPI.isLoggedIn()
              ? <>
                <input ref={chatInputRef} class="chat-input" placeholder="Nachricht…" maxLength={200} onKeyDown={(e) => { if (e.key === 'Enter') sendChat(); }} />
                <button class="btn primary sm" onClick={sendChat} title="Senden">→</button>
              </>
              : <p class="chat-login-hint">Zum Schreiben einloggen (Tab Account)</p>}
          </div>
        </div>
        <button class={`btn sm chat-toggle ${chatUnread() > 0 && !chatOpen() ? 'primary' : ''}`} onClick={toggleChat} title="Chat">
          💬 Chat {chatUnread() > 0 && !chatOpen() ? <span class="chat-badge">{chatUnread()}</span> : null}
        </button>
      </div>
    </div>
  );
}
