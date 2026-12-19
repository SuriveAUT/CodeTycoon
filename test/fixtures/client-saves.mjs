// Echte Client-Spielstände für die Prüfung des Server-Schemas (Fix-Welle 2, Fund 1).
//
// buildClientSaves() spielt das Spiel headless mit derselben Engine wie der Browser (store/, engine/, data/) durch alle
// Phasen und hält nach jeder Phase snapshotState() fest – genau das Objekt, das der Client per /api/game/save schickt.
// Ressourcen werden dabei großzügig aufgefüllt, alle Zustände (Sprints, Standorte, Aufträge, Events, Entscheidungen,
// Cyber-Events, Börse, Labor, Mandate, Coding, Community, DevOps) entstehen aber über die echten Engine-Aktionen.
// Jede Aktion muss gelingen, sonst bricht der Generator ab – die Fixtures enthalten also wirklich, was ihr Name sagt.
//
// Muss in einem eigenen Prozess laufen (der Store ist ein Singleton): scripts/gen-save-fixtures.mjs schreibt die
// Fixtures nach backend/test/fixtures/client-saves.json, test/save-fixtures.test.mjs erzeugt sie frisch.

export const FIXTURE_CLOCK_START = Date.UTC(2026, 11, 14, 9, 0, 0); // Montag, 14.12.2026 10:00 Wien

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function buildClientSaves() {
  let clock = FIXTURE_CLOCK_START;
  Date.now = () => clock;
  Math.random = mulberry32(4711);
  if (!globalThis.localStorage) {
    const storage = new Map();
    globalThis.localStorage = {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      clear: () => storage.clear(),
    };
  }
  globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}), text: async () => '' });

  const load = (p) => import(new URL(p, import.meta.url));
  const gs = await load('../../src/store/gameState.js');
  const { state, setState, snapshotState } = gs;
  const { processTick, runProgressChecks } = await load('../../src/engine/tick.js');
  const actions = await load('../../src/engine/actions.js');
  const challenges = await load('../../src/engine/challenges.js');
  const weekly = await load('../../src/engine/weekly.js');
  const daily = await load('../../src/engine/daily.js');
  const events = await load('../../src/engine/events.js');
  const cyber = await load('../../src/engine/cyberEvents.js');
  const decisions = await load('../../src/engine/decisions.js');
  const stocks = await load('../../src/engine/stocks.js');
  const lab = await load('../../src/engine/lab.js');
  const mandates = await load('../../src/engine/mandates.js');
  const coding = await load('../../src/engine/coding.js');
  const community = await load('../../src/engine/community.js');
  const devops = await load('../../src/engine/devops.js');
  const mail = await load('../../src/engine/mail.js');
  const { BUILDINGS } = await load('../../src/data/buildings.js');
  const { TECHS } = await load('../../src/data/techs.js');
  const { PROJECTS } = await load('../../src/data/projects.js');
  const { CHAPTERS } = await load('../../src/data/chapters.js');
  const { LAB_PROJECTS } = await load('../../src/data/lab.js');
  const { CHIPS } = await load('../../src/data/chips.js');
  const { STOCKS } = await load('../../src/data/stocks.js');
  const { PACKAGE_TYPES } = await load('../../src/data/community.js');
  const misc = await load('../../src/data/misc.js');

  const saves = {};
  const snap = (name) => { saves[name] = snapshotState(); };
  const must = (ok, what) => { if (!ok) throw new Error(`Fixture-Generator: ${what} fehlgeschlagen`); };
  const advance = (sec, steps = 1) => {
    for (let i = 0; i < steps; i++) {
      clock += sec * 1000;
      processTick(sec, { silent: true });
      runProgressChecks(true);
    }
  };
  const fill = (amount) => {
    for (const res of Object.keys(state.resources)) setState('resources', res, amount);
  };

  // 1. Frischer Spielstand, wie er beim ersten Speichern rausgeht
  snap('fresh');

  // 2. Früher Run: klicken, einstellen, erste Techs, Zeit vergeht
  for (let i = 0; i < 25; i++) actions.handleManualClick();
  fill(1e6);
  must(actions.purchaseBuilding('intern', 10), 'Mitarbeiter einstellen');
  advance(30, 20);
  snap('early');

  // 3. Mittlerer Run: alle Techs/Releases, Standorte, Aufträge, Protokoll, Doktrin, Chips, Börse, Tages-Loop
  fill(1e60);
  for (const b of BUILDINGS) actions.purchaseBuilding(b.id, 25, { quiet: true });
  for (let pass = 0; pass < 6; pass++) {
    for (const t of TECHS) if (!state.techs.includes(t.id)) actions.purchaseTech(t.id, { quiet: true });
    for (const p of PROJECTS) if (!state.projects.includes(p.id)) actions.purchaseProject(p.id, { quiet: true });
    fill(1e60);
    advance(1);  // Bonus-Cache (Standort-Cap, Slots) wie im Spiel nach dem Kauf aktualisieren
  }
  must(state.techs.length >= 4, 'Techs lernen');
  must(actions.foundColony(), 'Standort eröffnen');
  must(actions.foundColony(), 'zweiten Standort eröffnen');
  must(actions.upgradeColony(state.colonies[0].id), 'Standort ausbauen');
  must(actions.setColonyFocus(state.colonies[1].id, misc.FOCI[3].id), 'Standort-Fokus setzen');
  // Auto-Freelance hat die Slots evtl. schon belegt – sonst selbst einen Auftrag starten
  for (const m of misc.MISSIONS) if (!state.expeditions.length) actions.launchMission(m.id);
  must(state.expeditions.length > 0, 'Auftrag läuft');
  actions.setOperationsMode(misc.OPERATIONS_MODES[1].id);
  must(actions.activateProtocol(misc.PROTOCOLS[0].id), 'Protokoll aktivieren');
  const doctrine = actions.availableDoctrines()[0];
  if (doctrine) actions.setDoctrine(doctrine.id);
  setState('ownedChips', CHIPS.slice(0, 2).map((c) => c.id));
  actions.equipChip(CHIPS[0].id);
  for (const s of STOCKS.slice(0, 3)) must(stocks.buyStock(s.id, 1234), `Aktie ${s.id} kaufen`);
  must(stocks.sellStock(STOCKS[0].id, 34), 'Aktie verkaufen');
  daily.tickDaily(Date.now(), true);
  daily.claimStandup();
  daily.setBoost({ name: 'Fixture-Boost', effects: { allMult: 2 }, duration: 10 * 60e3 });
  daily.setBoost({ name: 'Wartender Boost', effects: { scrapMult: 1.5 }, duration: 5 * 60e3 });
  advance(5, 3);
  snap('midgame');

  // 4. Laufende Ereignisse: Cyber-Event, danach Entscheidung, danach Event durch den Bug
  must(!state.event, 'kein Event vor dem Cyber-Event');
  setState('decision', null);
  cyber.spawnCyberEvent();
  must(state.cyberEvent, 'Cyber-Event starten');
  snap('cyberEvent');
  setState('cyberEvent', null);
  must(decisions.spawnDecision(Date.now()), 'Entscheidung starten');
  snap('decision');
  decisions.resolveDecision(0, true);
  setState('event', null);
  setState('asteroidActive', true);
  must(events.clickAnomaly('frenzy'), 'Bug anklicken (Event)');
  advance(5, 1);
  must(state.event, 'Event aktiv');
  snap('event');

  // 5. Nach dem ersten Refactor: Coding, Labor (laufend + eingeplant), Postfach, Community, DevOps
  fill(1e60);
  advance(60, 5);
  must(actions.doPrestigeReset({ allowZero: true }), 'Hard Refactor');
  fill(1e60);
  coding.ensureCodingRun();
  must(coding.completeLevel(1), 'Coding-Level lösen');
  // Laborprojekte mehrfach durchlaufen (DevOps-Regeln, wiederholbare Stufen), danach eines laufend + eines eingeplant
  setState('roadmap', 'chapter', 2);
  for (let pass = 0; pass < 12; pass++) {
    fill(1e60);
    for (const p of LAB_PROJECTS) if (lab.canStartLab(p.id)) lab.startLab(p.id);
    clock += 72 * 3600e3;
    for (const r of [...state.lab.running]) lab.claimLab(r.id, Date.now(), true);
  }
  must(Object.keys(state.lab.levels).length > 0, 'wiederholbares Laborprojekt');
  fill(1e60);
  for (const p of LAB_PROJECTS) if (lab.canStartLab(p.id)) lab.startLab(p.id);
  must(state.lab.running.length > 0, 'Laborprojekt starten');
  setState('chronicle', 1e30);
  for (const u of misc.CHRONICLE_UPGRADES) actions.buyChronicle(u.id);
  must(Object.keys(state.chronicleUpgrades).length > 0, 'XP-Upgrades kaufen');
  const queueable = LAB_PROJECTS.find((p) => lab.canQueueLab(p.id));
  if (queueable) lab.queueLab(queueable.id);
  mail.checkMail(true);
  const answerable = state.mail.inbox.find((m) => m.choice === null && mail.mailOpenDecisions() > 0 && mail.answerMail(m.id, 0));
  must(answerable || state.mail.inbox.some((m) => m.choice !== null), 'Mail beantworten');
  must(community.beginContribution(PACKAGE_TYPES[0].id, 1, community.newRequestId()), 'Community-Paket vormerken');
  devops.setReserve('scrap', 15);
  const target = PROJECTS.find((p) => !state.projects.includes(p.id) && devops.canTarget('project', p.id));
  must(target && devops.setTarget('project', target.id) !== false, 'Sparziel setzen');
  devops.setMissionFocus('power');
  devops.switchProfile(1);
  advance(30, 4);
  // Sparziel erst nach den Ticks setzen (pursueTarget kauft es bei vollen Kassen sofort)
  const target2 = PROJECTS.find((p) => !state.projects.includes(p.id) && devops.canTarget('project', p.id))
    || TECHS.find((t) => !state.techs.includes(t.id) && devops.canTarget('tech', t.id));
  if (target2) devops.setTarget(PROJECTS.includes(target2) ? 'project' : 'tech', target2.id);
  must(state.devops.target && state.devops.profiles.some(Boolean), 'DevOps-Ziel und -Profil');
  snap('afterRefactor');

  // 6. Regulärer Sprint läuft (Codex-Reproduktion: challenge ist eine String-ID)
  must(challenges.startChallenge('sp_manual'), 'Sprint sp_manual starten');
  advance(10, 2);
  must(state.challenge === 'sp_manual', 'Sprint sp_manual aktiv');
  snap('sprintManual');
  must(challenges.abortChallenge(), 'Sprint abbrechen');

  // 7. Wochen-Sprint läuft (ID wk:<Montag>)
  setState('stats', 'parMarks', [2.5e9]);
  const wk = weekly.weeklySprintNow();
  must(wk && challenges.startChallenge(wk.id), 'Wochen-Sprint starten');
  advance(10, 2);
  snap('weeklySprint');
  must(challenges.abortChallenge(), 'Wochen-Sprint abbrechen');

  // 8. Vorstandsmandat mit laufendem Vorstands-Sprint ms_sovereign (letzte Finanzierungsrunde erreicht)
  setState('roadmap', 'chapter', CHAPTERS.length - 1);
  setState('roadmap', 'seen', CHAPTERS.length - 1);
  must(mandates.mandatesUnlocked(), 'Mandate freigeschaltet');
  must(mandates.selectMandate('open_infrastructure'), 'erstes Mandat übernehmen');
  for (const step of ['lab', 'sprint', 'release']) mandates.completeMandateStep('open_infrastructure', step, true);
  must(state.mandates.levels.open_infrastructure === 1 && state.mandates.last, 'Mandat abschließen');
  must(mandates.selectMandate('sovereign_cloud'), 'Mandat übernehmen');
  mandates.completeMandateStep('sovereign_cloud', 'lab', true);
  fill(1e60);
  mandates.depositMandate('sovereign_cloud', true);
  must(challenges.startChallenge('ms_sovereign'), 'Vorstands-Sprint ms_sovereign starten');
  advance(10, 2);
  must(state.challenge === 'ms_sovereign', 'Vorstands-Sprint aktiv');
  snap('mandateSprint');

  // 9. Spätes Spiel: viele Refactors, riesige Zahlen
  challenges.abortChallenge();
  for (let i = 0; i < 5; i++) {
    fill(1e250);
    advance(60, 2);
    actions.doPrestigeReset({ allowZero: true });
  }
  fill(1e300);
  advance(60, 3);
  snap('lateGame');

  return saves;
}
