import { createStore, reconcile, unwrap } from 'solid-js/store';
import { rand } from '../lib/format.js';
import { AstraforgeAPI } from '../lib/api-client.js';
import { BUILDINGS } from '../data/buildings.js';
import { TECHS, TECH_TIERS } from '../data/techs.js';
import { PROJECTS } from '../data/projects.js';
import { ARTIFACTS } from '../data/artifacts.js';
import { zeroResources, chronicleCostFor, RESOURCES, OPERATIONS_MODES, WORLDS, FOCI, MISSIONS, COLONY_MAX_LEVEL } from '../data/misc.js';
import { RESERVE_MINUTES, MISSION_FOCI } from '../data/devops.js';
import { QUESTS } from '../data/quests.js';
import { COFFEE_INTERVAL_MS } from '../data/daily.js';
import { CHALLENGES, getChallenge } from '../data/challenges.js';
import { PACKAGE_TYPES, COMMUNITY_MAX_PENDING, COMMUNITY_MAX_CLAIMED } from '../data/community.js';
import { CHAPTERS, previewTechId, previewReached } from '../data/chapters.js';
import { MAX_DIVIDEND_BONUS, DIVIDEND_PER_SHARE } from '../data/stocks.js';
import { LAB_PROJECTS } from '../data/lab.js';
import { MANDATES, MANDATE_STEPS } from '../data/mandates.js';
import { getMail } from '../data/mails.js';
import { CODE_LEVELS, getCodeTask } from '../data/codeTasks.js';
import { emitToast } from '../lib/toast.js';
import { createSaveSession } from '../lib/saveSession.js';
import { getTabLock } from '../lib/tabLock.js';
// Gemeinsame Grenzen mit der Server-Validierung (backend/lib/saveValidation.js, Fix-Welle 3 Fund 8)
import SHARED_LIMITS from '../../backend/lib/sharedLimits.json' with { type: 'json' };

export const BOOST_QUEUE_MAX = SHARED_LIMITS.BOOST_QUEUE_MAX;

export const BUY_AMOUNTS = [1, 10, 100, 'max'];
// Kennungen im Spielstand (wie backend/lib/saveValidation.js ID_PATTERN)
const SAFE_ID = /^[A-Za-z0-9_:.\-]{1,64}$/;
const VERSION = 13;

// Sehr alte Saves (Astraforge-Weltraum-Thema) auf die aktuellen IDs mappen.
const ID_MAP = {
  salvage: 'intern', mining_outpost: 'junior_dev', planetary_cracker: 'mid_dev', nebula_harvester: 'senior_dev',
  void_dredge: 'tech_lead', asteroid_devourer: 'principal_eng', singularity_siphon: 'ai_copilot', reality_weaver: 'ten_x_dev',
  solar: 'google_ads', geothermal: 'freemium_model', fusion_reactor: 'subscription_trap', antimatter_condenser: 'b2b_licenses',
  dyson: 'data_mining', starforge: 'crypto_scam', quasar_tap: 'gov_contracts', vacuum_extractor: 'tech_monopoly',
  smelter: 'qa_tester', mega_smelter: 'auto_testing', stellar_forge: 'chaos_monkey',
  fabricator: 'npm_install', quantum_fabricator: 'microservices_conv', analyzer: 'seo_expert',
  dataweave: 'growth_hacker', planetary_datacenter: 'viral_campaign', lab: 'brainstorming_lab',
  galactic_lab: 'agile_workshop', relay: 'tech_blogger', void_relais: 'keynote_speaker',
  observatory: 'code_archeologist', dimension_scanner: 'stackoverflow_api',
  expeditionHub: 'freelance_portal', archiveCore: 'scrum_master', terraformer: 'hr_department',
  quantumGate: 'vpn_gateway', bastion: 'legal_team',
  adaptive_logistics: 'frontend_basics', power_grid: 'javascript_core', smelting_protocols: 'backend_node',
  automated_sorting: 'typescript_static', data_compression: 'react_framework', fabrication_ai: 'docker_containers',
  lab_protocols: 'agile_scrum', relay_network: 'seo_optimization', expedition_training: 'freelance_platform',
  orbital_survey: 'stackoverflow_access', relic_studies: 'cobol_legacy', colony_charter: 'remote_work_policy',
  terraform_codes: 'cicd_pipelines', gate_theory: 'vpn_networking', deep_archive: 'microservices_arch',
  quantum_instrumentation: 'kubernetes_orch', diplomacy_protocols: 'linkedin_networking', dyson_shell_design: 'big_data_analytics',
  self_replicating: 'machine_learning', automation_suite: 'autogpt_agents', chrono_mechanics: 'time_tracking',
  strategic_doctrine: 'company_culture', archive_sovereignty: 'monorepo_strategy', pan_trade: 'venture_capital',
  blacksite_calibration: 'dark_web_scraping', living_libraries: 'web3_blockchain', singularity_math: 'generative_ai',
  stellar_cartography: 'global_cdn', ascension_studies: 'agi_completion',
  orbital_ring: 'todo_app', deep_archive_project: 'tech_blog', gate_array: 'freelance_portal',
  stellar_cathedral: 'social_network', dyson_bloom: 'crypto_exchange', quantum_foundry: 'b2b_saas',
  planetary_concord: 'metaverse_project', infinite_library: 'stackoverflow_clone', world_engine: 'operating_system',
  singularity_loom: 'internet_three',
  echo_lens: 'floppy_disk', sun_fragments: 'coffee_supply', alloy_heart: 'rubber_duck',
  relic_compass: 'stackoverflow_book', silent_choir: 'mechanical_keyboard', clockwork_seed: 'monitor_setup',
  void_prism: 'premium_laptop', archive_bone: 'vim_config', prism_vault: 'framework_cache',
  starglass_map: 'git_cheat_sheet', memory_engine: 'ssd_upgrade', crown_of_dust: 'seniority_badge'
};

// DevOps-Reserven: 0 Minuten Produktion je Ressource
function zeroReserves() { return Object.fromEntries(RESOURCES.map(res => [res, 0])); }

export function defaultState() {
  const buildings = {};
  BUILDINGS.forEach(b => buildings[b.id] = 0);
  return {
    version: VERSION,
    resources: zeroResources(),
    buildings,
    techs: [],
    projects: [],
    artifacts: [],
    colonies: [],
    expeditions: [],
    achievements: [],
    prestigeMilestones: [],
    questIndex: 0,
    chronicle: 0,
    chronicleUpgrades: {},
    doctrine: null,
    operationsMode: 'balanced',
    activeProtocol: null,
    activeProtocolEndsAt: 0,
    protocolCooldowns: {},
    converterThrottle: 1,
    buyAmount: 1,
    auto: { build: true, research: true, expeditions: true, projects: true },
    stats: {
      lifetime: 0,
      total: zeroResources(),
      totalAtLastPrestige: zeroResources(),
      max: zeroResources(),
      projectsBuilt: 0,
      expeditionsDone: 0,
      prestigeCount: 0,
      manualClicks: 0,
      protocolsUsed: 0,
      questsDone: 0,
      decisionsMade: 0,
      fleetXP: 0,
      fleetLevel: 0,
      hiresTotal: 0,
      techsLearned: 0,
      bugsFixed: 0,
      stockTrades: 0,
      sprintsDone: 0,
      xpEarned: 0,
      releasedEver: [],
      // Code des besten Runs (beim Refactor festgehalten) – Maßstab für die Vorstands-Sprints
      bestRunScrap: 0,
      // Rückkehr nach mehr als 24 h Pause (App.jsx, Offline-Nachholen) – für die „Willkommen zurück“-Mail
      longAbsences: 0,
      // Wochenwertung (engine/weekly.js): Nennstunden abgeholter Laborprojekte (Lebenszeit), Code bei Minute 30
      // der letzten normalen Runs (Normalwert des Wochen-Sprints), Messung im laufenden Run
      labHours: 0,
      parMarks: [],
      run30: { run: 0, at: 0, scrap: 0, done: false },
      // Prognose im Roadmap-Tab (engine/roadmap.js): verdiente XP nach jedem Refactor { t, xp }
      xpLog: [],
      // Tech-Baum der Runde komplett (engine/roadmap.js): Anzahl Meldungen, Run der letzten Meldung
      treeDone: 0,
      treeDoneRun: 0,
      runStartedAt: Date.now(),
      lastSave: Date.now(),
      firstSeen: Date.now()
    },
    // Tages-Loop (engine/daily.js): Streak, Tickets, Kaffee, temporärer Boost
    daily: { lastClaimDay: -1, streak: 0, bestStreak: 0, claimsTotal: 0, ticketsDay: -1, tickets: [], rerolls: 0, allDoneDay: -1, ticketsDone: 0 },
    coffee: { beans: 1, nextBeanAt: Date.now() + COFFEE_INTERVAL_MS, used: 0 },
    boost: null,
    // Wartende Boosts {name, effects, duration}: starten nacheinander, sobald keiner mehr läuft (engine/tick.js)
    boostQueue: [],
    // Sprints (engine/challenges.js)
    challenge: null,
    challengesDone: [],
    // Finanzierungsrunden (engine/roadmap.js): aktuelle Runde, reachedAt[i] = Zeitpunkt, an dem Runde i begann,
    // seen = zuletzt gefeierte Runde (App.jsx zeigt für jede neue Runde einen Dialog),
    // startXp = verdiente XP beim Eintritt in die aktuelle Runde (Startpunkt des logarithmischen XP-Balkens)
    roadmap: { chapter: 0, reachedAt: [], seen: 0, startXp: 0, previews: [] },
    // Vorstandsmandate (engine/mandates.js): aktives Mandat, erfüllte Durchgänge je Mandat, Schritte des laufenden
    // Durchgangs, Sprint-Ziel beim Übernehmen, zuletzt gefeierte Abschlüsse (App.jsx)
    mandates: { active: null, levels: {}, progress: {}, sprintGoals: {}, budget: {}, seen: 0, last: null },
    // Story-Postfach (engine/mail.js): zugestellte Mails { id, at, read, choice }
    mail: { inbox: [], initialized: false },
    // Community (engine/community.js): Stand vom Server (Mitwirkende*r, fertige Projekte, eigene Pakete,
    // Wochen-Abzeichen), abgeholte Meilenstein-Belohnungen und noch nicht bestätigte Pakete (bezahlt, Buchung offen)
    community: { contributor: false, projectsDone: 0, packagesTotal: 0, badges: 0, claimed: [], pending: [] },
    // Wochenwertung (engine/weekly.js): bester Wochen-Sprint der Woche `week`, Versuche, aktuelle Labor-Slots
    weekly: { week: '', sprintBest: 0, attempts: 0, labSlots: 1 },
    // DevOps-Regeln der Automatisierung (engine/devops.js): Sparziel, Reserven (Minuten Produktion je Ressource),
    // Auftrags-Fokus, aktives Profil; profiles[i] hält den Stand des gerade inaktiven Profils
    devops: { target: null, reserves: zeroReserves(), missionFocus: 'power', profile: 0, profiles: [null, null] },
    // R&D-Labor (engine/lab.js): laufende Projekte mit Endzeit, abgeholte Projekte, Stufen endloser Projekte,
    // eingeplante (vorab bezahlte) Folgeprojekte
    lab: { running: [], done: [], levels: {}, queued: [] },
    // Coding-Tab (engine/coding.js): Run der gezogenen Aufgaben, Aufgabe je Level, Wiederholungen (¼ Belohnung),
    // im Run gelöste Level, je Aufgabe der letzte Löse-Zeitpunkt, zuletzt im Tab angesehener Run (Nav-Punkt)
    coding: { run: 0, tasks: {}, repeat: {}, solved: [], solvedEver: {}, seenRun: 0 },
    event: null,
    eventEnds: 0,
    nextEventAt: Date.now() + rand(4 * 60e3, 8 * 60e3),
    lastEventAt: 0,
    asteroidActive: false,
    nextAsteroidAt: Date.now() + rand(90e3, 180e3),
    cyberEvent: null,
    nextCyberEventAt: Date.now() + rand(4 * 60e3, 9 * 60e3),
    decision: null,
    nextDecisionAt: Date.now() + rand(6 * 60e3, 10 * 60e3),
    lastDecisionId: null,
    stocks: {},
    stockMarket: { prices: {}, history: {}, lastUpdate: 0 },
    mainframeSlots: 3,
    equippedChips: [],
    ownedChips: [],
    log: [{ text: 'System init. Hello World.', time: Date.now() }],
    selectedTab: 'overview',
    cache: {}
  };
}

function asFiniteNumber(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num) || Number.isNaN(num)) return fallback;
  return num;
}

function migrateState(candidate) {
  if (!candidate || typeof candidate !== 'object') return candidate;
  if (candidate.version >= VERSION) return candidate;
  if (candidate.buildings) {
    Object.entries(ID_MAP).forEach(([oldId, newId]) => {
      if (candidate.buildings[oldId] !== undefined) {
        candidate.buildings[newId] = (candidate.buildings[newId] || 0) + candidate.buildings[oldId];
        delete candidate.buildings[oldId];
      }
    });
  }
  ['techs', 'projects', 'artifacts'].forEach(key => {
    if (Array.isArray(candidate[key])) candidate[key] = candidate[key].map(id => ID_MAP[id] || id);
  });
  // v4 → v5: Tabs wurden zusammengelegt, alte Felder entfernt
  if (candidate.selectedTab === 'colonies' || candidate.selectedTab === 'expeditions') candidate.selectedTab = 'expansion';
  delete candidate.market;
  delete candidate.tutorialDone;
  // v5 → v6 (Rework-Balance): offenes Run-Guthaben alter Saves für die neue XP-Formel auf 1 Mrd. Code deckeln
  if ((candidate.version || 0) < 6) {
    const total = candidate.stats?.total?.scrap || 0;
    const baseline = candidate.stats?.totalAtLastPrestige?.scrap || 0;
    if (total - baseline > 1e9) {
      candidate.stats.totalAtLastPrestige = { ...(candidate.stats.totalAtLastPrestige || {}), scrap: total - 1e9 };
    }
  }
  // v6 → v7: neue Aufgaben wurden in die Reihenfolge eingefügt – questIndex entsprechend verschieben
  if ((candidate.version || 0) < 7 && Number.isFinite(candidate.questIndex)) {
    let idx = Math.max(0, Math.floor(candidate.questIndex));
    QUESTS.forEach((q, pos) => { if (q.since === 7 && idx >= pos) idx++; });
    candidate.questIndex = idx;
  }
  if ((candidate.version || 0) < 8) migrateToV8(candidate);
  if ((candidate.version || 0) < 9) migrateToV9(candidate);
  return candidate;
}

// v8 → v9 (Runden mit Labor und Release-Zielen)
function migrateToV9(candidate) {
  // Releases, die schon einmal veröffentlicht wurden: aktuelle plus die, die Errungenschaften belegen
  const achievements = candidate.achievements || [];
  const ever = new Set(candidate.projects || []);
  if (achievements.includes('world_engine')) ever.add('operating_system');
  if (achievements.includes('singularity')) ever.add('internet_three');
  candidate.stats = { ...(candidate.stats || {}), releasedEver: [...ever] };
  // Bestehende Runden nicht nachträglich feiern
  candidate.roadmap = { ...(candidate.roadmap || {}), seen: Number(candidate.roadmap?.chapter) || 0 };
}

// v7 → v8 (Finanzierungsrunden, XP-basierte Meilensteine, neuer 10x Typist)
function migrateToV8(candidate) {
  const levels = { ...(candidate.chronicleUpgrades || {}) };
  // Bis v7 kostete jede Stufe base · 1,32^Stufe – so viel XP wurden tatsächlich ausgegeben
  const LEGACY_GROWTH = 1.32;
  const spentOn = (id) => {
    const base = chronicleCostFor(id, 0);
    if (!Number.isFinite(base)) return 0;
    let sum = 0;
    for (let lvl = 0; lvl < (levels[id] || 0); lvl++) sum += Math.floor(base * Math.pow(LEGACY_GROWTH, lvl));
    return sum;
  };
  // Verdiente XP = Guthaben + alles, was in Chronicle-Upgrades steckt
  const spent = Object.keys(levels).reduce((sum, id) => sum + spentOn(id), 0);
  candidate.stats = { ...(candidate.stats || {}), xpEarned: Math.max(0, Number(candidate.chronicle) || 0) + spent };
  // 10x Typist wirkt jetzt anders: bisher investierte XP zurückgeben
  if (levels.quantum_click > 0) {
    candidate.chronicle = (Number(candidate.chronicle) || 0) + spentOn('quantum_click');
    candidate.chronicleUpgrades = { ...levels, quantum_click: 0 };
  }
  // Startrunde aus dem bisherigen Fortschritt: vorhandene Techs und Releases bleiben immer erhalten
  const techTier = (id) => TECHS.find(t => t.id === id)?.tier || 0;
  const maxTier = (candidate.techs || []).reduce((m, id) => Math.max(m, techTier(id)), 0);
  const achievements = candidate.achievements || [];
  const projects = candidate.projects || [];
  let chapter = 0;
  if (maxTier >= 4 || achievements.includes('tech_25')) chapter = 1;
  if (maxTier >= 5 || ['world_engine', 'singularity'].some(a => achievements.includes(a))
    || ['operating_system', 'internet_three'].some(p => projects.includes(p))) chapter = 2;
  candidate.roadmap = { chapter: Math.max(chapter, Number(candidate.roadmap?.chapter) || 0), reachedAt: [] };
  // Aktien kosteten bisher nur den Basispreis. Zum neuen, skalierten Kurs wären alte Bestände ein Vermögen:
  // auf den Dividenden-Cap kürzen (die volle Dividende bleibt bis zum nächsten Refactor erhalten)
  const capShares = Math.ceil(MAX_DIVIDEND_BONUS / DIVIDEND_PER_SHARE);
  if (candidate.stocks && typeof candidate.stocks === 'object') {
    for (const id of Object.keys(candidate.stocks)) {
      candidate.stocks[id] = Math.min(capShares, Math.max(0, Math.floor(Number(candidate.stocks[id]) || 0)));
    }
  }
}

export function normalizeState(candidate) {
  candidate = migrateState(candidate);
  const base = defaultState();
  if (!candidate || typeof candidate !== 'object') return base;

  const merged = {
    ...base,
    ...candidate,
    resources: { ...base.resources, ...(candidate.resources || {}) },
    buildings: { ...base.buildings, ...(candidate.buildings || {}) },
    chronicleUpgrades: { ...base.chronicleUpgrades, ...(candidate.chronicleUpgrades || {}) },
    protocolCooldowns: { ...base.protocolCooldowns, ...(candidate.protocolCooldowns || {}) },
    auto: { ...base.auto, ...(candidate.auto || {}) },
    daily: { ...base.daily, ...(candidate.daily || {}) },
    coffee: { ...base.coffee, ...(candidate.coffee || {}) },
    roadmap: { ...base.roadmap, ...(candidate.roadmap || {}) },
    lab: { ...base.lab, ...(candidate.lab || {}) },
    stats: {
      ...base.stats,
      ...(candidate.stats || {}),
      total: { ...base.stats.total, ...(candidate.stats?.total || {}) },
      totalAtLastPrestige: { ...base.stats.totalAtLastPrestige, ...(candidate.stats?.totalAtLastPrestige || {}) },
      max: { ...base.stats.max, ...(candidate.stats?.max || {}) }
    }
  };

  Object.keys(merged.resources).forEach(res => {
    merged.resources[res] = Math.max(0, asFiniteNumber(merged.resources[res], 0));
  });
  BUILDINGS.forEach((b) => {
    merged.buildings[b.id] = Math.max(0, Math.floor(asFiniteNumber(merged.buildings[b.id], 0)));
  });
  // Nur bekannte IDs behalten
  const knownTech = new Set(TECHS.map(t => t.id));
  const knownProj = new Set(PROJECTS.map(p => p.id));
  const knownArt = new Set(ARTIFACTS.map(a => a.id));
  merged.techs = Array.isArray(merged.techs) ? merged.techs.filter(id => knownTech.has(id)) : [];
  merged.projects = Array.isArray(merged.projects) ? merged.projects.filter(id => knownProj.has(id)) : [];
  merged.artifacts = Array.isArray(merged.artifacts) ? merged.artifacts.filter(id => knownArt.has(id)) : [];

  merged.chronicle = Math.max(0, asFiniteNumber(merged.chronicle, 0));
  merged.questIndex = Math.max(0, Math.floor(asFiniteNumber(merged.questIndex, 0)));
  merged.buyAmount = BUY_AMOUNTS.includes(merged.buyAmount) ? merged.buyAmount : 1;
  merged.operationsMode = typeof merged.operationsMode === 'string' ? merged.operationsMode : 'balanced';
  merged.activeProtocol = typeof merged.activeProtocol === 'string' ? merged.activeProtocol : null;
  merged.activeProtocolEndsAt = asFiniteNumber(merged.activeProtocolEndsAt, 0);
  merged.converterThrottle = Math.min(1, Math.max(0.25, asFiniteNumber(merged.converterThrottle, 1)));
  merged.stats.lastSave = asFiniteNumber(merged.stats.lastSave, Date.now());
  merged.stats.firstSeen = asFiniteNumber(merged.stats.firstSeen, Date.now());
  merged.stats.manualClicks = Math.max(0, Math.floor(asFiniteNumber(merged.stats.manualClicks, 0)));
  merged.stats.protocolsUsed = Math.max(0, Math.floor(asFiniteNumber(merged.stats.protocolsUsed, 0)));
  merged.stats.questsDone = Math.max(0, Math.floor(asFiniteNumber(merged.stats.questsDone, 0)));
  ['hiresTotal', 'techsLearned', 'bugsFixed', 'stockTrades', 'sprintsDone'].forEach(k => { merged.stats[k] = Math.max(0, Math.floor(asFiniteNumber(merged.stats[k], 0))); });
  merged.stats.xpEarned = Math.max(0, asFiniteNumber(merged.stats.xpEarned, 0));
  merged.roadmap.chapter = Math.min(CHAPTERS.length - 1, Math.max(0, Math.floor(asFiniteNumber(merged.roadmap.chapter, 0))));
  merged.roadmap.reachedAt = Array.isArray(merged.roadmap.reachedAt) ? merged.roadmap.reachedAt.map(t => (t == null ? t : asFiniteNumber(t, 0))) : [];
  merged.roadmap.seen = Math.min(merged.roadmap.chapter, Math.max(0, Math.floor(asFiniteNumber(merged.roadmap.seen, merged.roadmap.chapter))));
  // Ältere Saves kennen startXp nicht: dann das XP-Ziel der Vorrunde, höchstens der aktuelle Stand
  const prevXpGoal = CHAPTERS[merged.roadmap.chapter - 1]?.goals.find(g => g.type === 'xpEarned')?.value || 0;
  // Zwischenziele: Runden, deren Vorab-Tech schon gemeldet wurde
  merged.roadmap.previews = [...new Set((Array.isArray(merged.roadmap.previews) ? merged.roadmap.previews : [])
    .filter(i => Number.isInteger(i) && i >= 0 && i <= merged.roadmap.chapter))];
  merged.stats.treeDone = Math.max(0, Math.floor(asFiniteNumber(merged.stats.treeDone, 0)));
  merged.stats.treeDoneRun = asFiniteNumber(merged.stats.treeDoneRun, 0);
  merged.stats.xpLog = (Array.isArray(merged.stats.xpLog) ? merged.stats.xpLog : [])
    .filter(p => p && Number.isFinite(p.t) && Number.isFinite(p.xp) && p.xp >= 0)
    .map(p => ({ t: p.t, xp: p.xp })).sort((a, z) => a.t - z.t).slice(-40);
  merged.roadmap.startXp = Math.min(merged.stats.xpEarned, Math.max(0, asFiniteNumber(candidate.roadmap?.startXp, prevXpGoal)));
  // Vorstandsmandate: nur bekannte Mandate und Schritte, Zahlen endlich
  const knownMandates = new Set(MANDATES.map(m => m.id));
  const md = merged.mandates && typeof merged.mandates === 'object' ? merged.mandates : {};
  const byMandate = (obj, fn) => Object.fromEntries(Object.entries(obj && typeof obj === 'object' ? obj : {})
    .filter(([id]) => knownMandates.has(id)).map(([id, v]) => [id, fn(v)]));
  const mandateLevels = byMandate(md.levels, v => Math.max(0, Math.floor(asFiniteNumber(v, 0))));
  merged.mandates = {
    active: knownMandates.has(md.active) ? md.active : null,
    levels: mandateLevels,
    progress: byMandate(md.progress, v => Object.fromEntries(MANDATE_STEPS.filter(st => v && v[st] === true).map(st => [st, true]))),
    sprintGoals: byMandate(md.sprintGoals, v => Math.max(0, asFiniteNumber(v, 0))),
    budget: byMandate(md.budget, v => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {})
      .filter(([res]) => res === 'influence' || res === 'relics').map(([res, n]) => [res, Math.max(0, asFiniteNumber(n, 0))]))),
    seen: Math.min(Object.values(mandateLevels).reduce((a, n) => a + n, 0), Math.max(0, Math.floor(asFiniteNumber(md.seen, 0)))),
    last: knownMandates.has(md.last) ? md.last : null
  };
  merged.stats.bestRunScrap = Math.max(0, asFiniteNumber(merged.stats.bestRunScrap, 0));
  merged.stats.longAbsences = Math.max(0, Math.floor(asFiniteNumber(merged.stats.longAbsences, 0)));
  // Story-Postfach: nur bekannte Mails, jede einmal, Antwort-Index nur wenn die Mail Antworten hat
  const mailIds = new Set();
  const mb = merged.mail && typeof merged.mail === 'object' ? merged.mail : {};
  merged.mail = {
    initialized: mb.initialized === true,
    inbox: (Array.isArray(mb.inbox) ? mb.inbox : [])
      .filter(m => m && getMail(m.id) && !mailIds.has(m.id) && mailIds.add(m.id))
      .map(m => {
        const choices = getMail(m.id).choices?.length || 0;
        const choice = Number.isInteger(m.choice) && m.choice >= 0 && m.choice < choices ? m.choice : null;
        return { id: m.id, at: asFiniteNumber(m.at, 0), read: m.read === true, choice };
      })
  };
  // Community: Serverstand als Zahlen, gemerkte Belohnungen (Strings), unbestätigte Pakete nur vollständig
  const knownPackages = new Set(PACKAGE_TYPES.map(p => p.id));
  const cm = merged.community && typeof merged.community === 'object' ? merged.community : {};
  merged.community = {
    contributor: cm.contributor === true,
    projectsDone: Math.max(0, Math.floor(asFiniteNumber(cm.projectsDone, 0))),
    packagesTotal: Math.max(0, Math.floor(asFiniteNumber(cm.packagesTotal, 0))),
    badges: Math.max(0, Math.floor(asFiniteNumber(cm.badges, 0))),
    claimed: [...new Set((Array.isArray(cm.claimed) ? cm.claimed : []).filter(id => typeof id === 'string' && id.length <= 24))].slice(-COMMUNITY_MAX_CLAIMED),
    pending: (Array.isArray(cm.pending) ? cm.pending : [])
      .filter(p => p && typeof p.requestId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(p.requestId)
        && Number.isInteger(p.projectId) && p.projectId > 0 && knownPackages.has(p.type))
      .slice(0, COMMUNITY_MAX_PENDING)
      .map(p => ({
        requestId: p.requestId,
        projectId: p.projectId,
        type: p.type,
        at: asFiniteNumber(p.at, 0),
        cost: Object.fromEntries(Object.entries(p.cost && typeof p.cost === 'object' ? p.cost : {})
          .filter(([res, v]) => res in base.resources && Number.isFinite(v) && v >= 0))
      }))
  };
  // Wochenwertung und ihre Messungen (engine/weekly.js)
  const wk = merged.weekly && typeof merged.weekly === 'object' ? merged.weekly : {};
  merged.weekly = {
    week: typeof wk.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(wk.week) ? wk.week : '',
    sprintBest: Math.min(100, Math.max(0, asFiniteNumber(wk.sprintBest, 0))),
    attempts: Math.max(0, Math.floor(asFiniteNumber(wk.attempts, 0))),
    labSlots: Math.min(4, Math.max(1, Math.floor(asFiniteNumber(wk.labSlots, 1))))
  };
  merged.stats.labHours = Math.max(0, asFiniteNumber(merged.stats.labHours, 0));
  merged.stats.parMarks = (Array.isArray(merged.stats.parMarks) ? merged.stats.parMarks : []).filter(v => Number.isFinite(v) && v > 0).slice(-5);
  const r30 = merged.stats.run30 && typeof merged.stats.run30 === 'object' ? merged.stats.run30 : {};
  merged.stats.run30 = { run: asFiniteNumber(r30.run, 0), at: asFiniteNumber(r30.at, 0), scrap: Math.max(0, asFiniteNumber(r30.scrap, 0)), done: r30.done === true };
  // DevOps: Ziel nur mit bekannter ID, Reserven nur mit erlaubten Werten, Profile vollständig oder null
  const dv = merged.devops && typeof merged.devops === 'object' ? merged.devops : {};
  const reservesOf = (r) => Object.fromEntries(RESOURCES.map(res => [res, RESERVE_MINUTES.includes(Number(r?.[res])) ? Number(r[res]) : 0]));
  const focusOf = (f) => (MISSION_FOCI.some(m => m.id === f) ? f : 'power');
  const throttleOf = (t) => Math.min(1, Math.max(0.25, asFiniteNumber(t, 1)));
  const profileOf = (p) => (p && typeof p === 'object' ? {
    auto: Object.fromEntries(['build', 'research', 'expeditions', 'projects'].map(k => [k, p.auto?.[k] !== false])),
    reserves: reservesOf(p.reserves),
    missionFocus: focusOf(p.missionFocus),
    operationsMode: OPERATIONS_MODES.some(m => m.id === p.operationsMode) ? p.operationsMode : 'balanced',
    converterThrottle: throttleOf(p.converterThrottle)
  } : null);
  const tg = dv.target && typeof dv.target === 'object' ? dv.target : null;
  const validTarget = tg && ((tg.kind === 'project' && knownProj.has(tg.id)) || (tg.kind === 'tech' && knownTech.has(tg.id)));
  merged.devops = {
    target: validTarget ? { kind: tg.kind, id: tg.id } : null,
    reserves: reservesOf(dv.reserves),
    missionFocus: focusOf(dv.missionFocus),
    profile: dv.profile === 1 ? 1 : 0,
    profiles: [profileOf(dv.profiles?.[0]), profileOf(dv.profiles?.[1])]
  };
  merged.stats.releasedEver = Array.isArray(merged.stats.releasedEver) ? merged.stats.releasedEver.filter(id => knownProj.has(id)) : [];
  const knownLab = new Set(LAB_PROJECTS.map(p => p.id));
  merged.lab.running = Array.isArray(merged.lab.running)
    ? merged.lab.running.filter(r => r && knownLab.has(r.id) && Number.isFinite(r.endsAt)).map(r => ({
      id: r.id, startedAt: asFiniteNumber(r.startedAt, 0), endsAt: r.endsAt,
      // Nennstunden beim Start (Wochenwertung „Forschung“); fehlen bei Projekten aus älteren Versionen
      ...(Number.isFinite(r.hours) && r.hours > 0 ? { hours: r.hours } : {})
    }))
    : [];
  merged.lab.done = Array.isArray(merged.lab.done) ? [...new Set(merged.lab.done.filter(id => knownLab.has(id)))] : [];
  const repeatable = new Set(LAB_PROJECTS.filter(p => p.repeatable).map(p => p.id));
  // Jedes Projekt läuft höchstens einmal; ein schon abgeschlossenes Einmal-Projekt würde seinen Slot sonst für immer belegen
  const runningIds = new Set();
  merged.lab.running = merged.lab.running.filter(r => {
    if (runningIds.has(r.id) || (!repeatable.has(r.id) && merged.lab.done.includes(r.id))) return false;
    runningIds.add(r.id);
    return true;
  });
  merged.lab.levels = Object.fromEntries(Object.entries(merged.lab.levels && typeof merged.lab.levels === 'object' ? merged.lab.levels : {})
    .filter(([id]) => repeatable.has(id)).map(([id, lvl]) => [id, Math.max(0, Math.floor(asFiniteNumber(lvl, 0)))]));
  // Eingeplante Folgeprojekte (engine/lab.js): je ID höchstens einmal, höchstens so viele wie Slots möglich (3)
  const queuedIds = new Set();
  merged.lab.queued = (Array.isArray(merged.lab.queued) ? merged.lab.queued : [])
    .filter(q => q && knownLab.has(q.id) && !queuedIds.has(q.id) && queuedIds.add(q.id))
    .slice(0, 3)
    .map(q => ({
      id: q.id,
      queuedAt: asFiniteNumber(q.queuedAt, 0),
      cost: Object.fromEntries(Object.entries(q.cost && typeof q.cost === 'object' ? q.cost : {}).filter(([, v]) => Number.isFinite(v) && v >= 0))
    }));
  merged.stats.runStartedAt = asFiniteNumber(merged.stats.runStartedAt, Date.now());
  // Coding: Aufgaben nur mit bekannter ID im passenden Level, gelöste Level und Wiederholungen nur mit Aufgabe
  const cd = merged.coding && typeof merged.coding === 'object' ? merged.coding : {};
  const objOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const codingTasks = Object.fromEntries(Object.entries(objOf(cd.tasks))
    .filter(([lvl, id]) => Number(lvl) >= 1 && Number(lvl) <= CODE_LEVELS && getCodeTask(id)?.level === Number(lvl)));
  merged.coding = {
    run: asFiniteNumber(cd.run, 0),
    tasks: codingTasks,
    repeat: Object.fromEntries(Object.entries(objOf(cd.repeat)).filter(([lvl, v]) => v === true && codingTasks[lvl])),
    solved: [...new Set((Array.isArray(cd.solved) ? cd.solved : []).filter(lvl => Number.isInteger(lvl) && codingTasks[lvl]))],
    solvedEver: Object.fromEntries(Object.entries(objOf(cd.solvedEver)).filter(([id, t]) => getCodeTask(id) && Number.isFinite(t) && t > 0)),
    seenRun: asFiniteNumber(cd.seenRun, 0)
  };
  // Tages-Loop / Sprints
  merged.daily.tickets = Array.isArray(merged.daily.tickets) ? merged.daily.tickets.filter(t => t && typeof t.id === 'string') : [];
  ['lastClaimDay', 'ticketsDay', 'allDoneDay'].forEach(k => { merged.daily[k] = Math.floor(asFiniteNumber(merged.daily[k], -1)); });
  ['streak', 'bestStreak', 'claimsTotal', 'rerolls', 'ticketsDone'].forEach(k => { merged.daily[k] = Math.max(0, Math.floor(asFiniteNumber(merged.daily[k], 0))); });
  merged.coffee.beans = Math.max(0, Math.min(3, Math.floor(asFiniteNumber(merged.coffee.beans, 0))));
  merged.coffee.nextBeanAt = asFiniteNumber(merged.coffee.nextBeanAt, 0);
  merged.coffee.used = Math.max(0, Math.floor(asFiniteNumber(merged.coffee.used, 0)));
  if (!merged.boost || typeof merged.boost !== 'object' || Number(merged.boost.endsAt || 0) <= Date.now()) merged.boost = null;
  merged.boostQueue = (Array.isArray(merged.boostQueue) ? merged.boostQueue : [])
    .filter(q => q && typeof q.name === 'string' && q.effects && typeof q.effects === 'object' && asFiniteNumber(q.duration, 0) > 0)
    .slice(0, BOOST_QUEUE_MAX)
    .map(q => ({
      name: q.name,
      effects: Object.fromEntries(Object.entries(q.effects).filter(([, v]) => Number.isFinite(v))),
      duration: Math.min(24 * 3600e3, asFiniteNumber(q.duration, 0))
    }));
  const knownChallenge = new Set(CHALLENGES.map(c => c.id));
  // Laufender Sprint: regulär, Vorstands- oder Wochen-Sprint (getChallenge kennt alle drei)
  merged.challenge = typeof merged.challenge === 'string' && getChallenge(merged.challenge) ? merged.challenge : null;
  merged.challengesDone = Array.isArray(merged.challengesDone) ? merged.challengesDone.filter(id => knownChallenge.has(id)) : [];

  if (merged.stats.prestigeCount > 0 && !candidate.stats?.totalAtLastPrestige) {
    merged.stats.totalAtLastPrestige = { ...merged.stats.total };
  }

  // Verschachtelte Allowlist auch im Client (Fix-Welle 2, Fund 4): Werte, die der Renderer anzeigt, haben nach dem
  // Laden (lokal, Cloud, Import) immer ihren Typ – IDs als kurze Kennungen, Zahlen endlich, Texte als String.
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const idOf = (v) => (typeof v === 'string' && SAFE_ID.test(v) ? v : null);
  const textOf = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
  const idListOf = (v) => (Array.isArray(v) ? [...new Set(v.filter(x => idOf(x)))] : []);
  const numMapOf = (v, min = -Infinity) => Object.fromEntries(Object.entries(isObj(v) ? v : {})
    .filter(([k, n]) => SAFE_ID.test(k) && Number.isFinite(n) && n >= min));
  const effectsOf = (v) => numMapOf(v);
  merged.colonies = (Array.isArray(merged.colonies) ? merged.colonies : [])
    .filter(c => isObj(c) && idOf(c.id))
    .map(c => ({
      id: c.id,
      name: textOf(c.name, 100) || (WORLDS.find(w => w.id === c.world) || WORLDS[0]).name,
      world: WORLDS.some(w => w.id === c.world) ? c.world : WORLDS[0].id,
      focus: FOCI.some(f => f.id === c.focus) ? c.focus : FOCI[0].id,
      level: Math.min(COLONY_MAX_LEVEL, Math.max(1, Math.floor(asFiniteNumber(c.level, 1)))),
      stability: Math.min(130, Math.max(0, asFiniteNumber(c.stability, 100)))
    }));
  merged.expeditions = (Array.isArray(merged.expeditions) ? merged.expeditions : [])
    .filter(m => isObj(m) && idOf(m.id) && MISSIONS.some(x => x.id === m.missionId))
    .map(m => ({
      id: m.id, missionId: m.missionId, name: MISSIONS.find(x => x.id === m.missionId).name,
      start: asFiniteNumber(m.start, 0), end: asFiniteNumber(m.end, 0), powerUsed: Math.max(0, asFiniteNumber(m.powerUsed, 0))
    }));
  merged.achievements = idListOf(merged.achievements);
  merged.prestigeMilestones = idListOf(merged.prestigeMilestones);
  merged.equippedChips = idListOf(merged.equippedChips);
  merged.ownedChips = idListOf(merged.ownedChips);
  merged.protocolCooldowns = numMapOf(merged.protocolCooldowns);
  merged.chronicleUpgrades = numMapOf(merged.chronicleUpgrades, 0);
  merged.doctrine = idOf(merged.doctrine);
  merged.activeProtocol = idOf(merged.activeProtocol);
  merged.operationsMode = OPERATIONS_MODES.some(m => m.id === merged.operationsMode) ? merged.operationsMode : 'balanced';
  merged.selectedTab = idOf(merged.selectedTab) || 'overview';
  merged.lastDecisionId = idOf(merged.lastDecisionId);
  merged.event = isObj(merged.event) && typeof merged.event.name === 'string'
    ? { name: textOf(merged.event.name, 100), desc: textOf(merged.event.desc), duration: Math.max(0, asFiniteNumber(merged.event.duration, 0)), effects: effectsOf(merged.event.effects) }
    : null;
  merged.eventEnds = asFiniteNumber(merged.eventEnds, 0);
  if (isObj(merged.boost)) merged.boost = { name: textOf(merged.boost.name, 100), effects: effectsOf(merged.boost.effects), endsAt: asFiniteNumber(merged.boost.endsAt, 0) };
  merged.mainframeSlots = Math.max(3, Math.floor(asFiniteNumber(merged.mainframeSlots, 3)));
  merged.log = (Array.isArray(merged.log) ? merged.log : [])
    .filter(e => isObj(e) && typeof e.text === 'string')
    .map(e => ({ text: e.text.slice(0, 500), time: asFiniteNumber(e.time, 0) }))
    .slice(-200);
  if (!merged.log.length) merged.log = base.log;
  merged.stocks = numMapOf(merged.stocks, 0);
  merged.stockMarket = base.stockMarket; // kommt immer vom Server
  if (!merged.nextCyberEventAt) merged.nextCyberEventAt = Date.now() + rand(4 * 60e3, 9 * 60e3);
  if (!merged.nextDecisionAt) merged.nextDecisionAt = Date.now() + rand(6 * 60e3, 10 * 60e3);
  // Flüchtige Zustände: fliegender Bug nie persistieren, abgelaufene Overlays verwerfen
  merged.asteroidActive = false;
  if (!merged.decision || typeof merged.decision !== 'object' || !idOf(merged.decision.id) || Number(merged.decision.endsAt || 0) <= Date.now()) merged.decision = null;
  else merged.decision = { id: merged.decision.id, startedAt: asFiniteNumber(merged.decision.startedAt, 0), endsAt: asFiniteNumber(merged.decision.endsAt, 0) };
  if (!merged.cyberEvent || typeof merged.cyberEvent !== 'object' || !idOf(merged.cyberEvent.id) || Number(merged.cyberEvent.endsAt || 0) <= Date.now()) merged.cyberEvent = null;
  else {
    // Anzeige-Felder kommen beim Rendern aus der Definition (renderers.js); hier nur Typen sichern
    const ce = merged.cyberEvent;
    merged.cyberEvent = {
      id: ce.id, name: textOf(ce.name, 100), desc: textOf(ce.desc), type: ce.type === 'interactive' ? 'interactive' : 'passive',
      color: idOf(ce.color) || 'info', icon: textOf(ce.icon, 16),
      ...(Number.isFinite(ce.clicksRequired) ? { clicksRequired: ce.clicksRequired } : {}),
      clicksDone: Math.max(0, Math.floor(asFiniteNumber(ce.clicksDone, 0))),
      startedAt: asFiniteNumber(ce.startedAt, 0), endsAt: asFiniteNumber(ce.endsAt, 0)
    };
  }
  if (!merged.nextAsteroidAt) merged.nextAsteroidAt = Date.now() + rand(90e3, 180e3);
  merged.version = VERSION;
  return merged;
}

function safeStorage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (_) { return null; }
}

// ── Lokale Spielstände pro Identität (Fix-Welle 4, lib/saveSession.js) ──
// Die Identität (Konto aus dem Token oder Gast) steht beim Laden der Seite fest. Login und Logout laden neu, daher
// schreibt jeder Speicheraufruf dieses Seitenaufrufs – auch aus visibilitychange/beforeunload – nur in den Schlüssel
// dieser Identität. Hochladen ist erst nach erfolgreichem, zur Konto-ID passendem Cloud-Load freigegeben.
// Schreiben und Hochladen nur, solange dieser Tab die Ein-Tab-Sperre hält (Fix-Welle 5, lib/tabLock.js).
export const saveSession = createSaveSession({ api: AstraforgeAPI, isActive: () => getTabLock().isActive() });
export const ACTIVE_SLOT = saveSession.slot;

function loadState() {
  const raw = saveSession.readLocal();
  if (!raw) return null;
  try {
    return normalizeState(raw);
  } catch (e) {
    console.warn('Could not load save', e);
    try { safeStorage()?.setItem(`${saveSession.key}.corrupt.${Date.now()}`, JSON.stringify(raw)); } catch (_) { /* ignore */ }
    return null;
  }
}

const _localSave = loadState();
export const hadLocalSave = _localSave !== null;
const initial = normalizeState(_localSave ?? defaultState());
initial.cache = { leaderboard: null, bonuses: null, rates: {} };

export const [state, setState] = createStore(initial);

export function snapshotState() {
  const snapshot = JSON.parse(JSON.stringify(state));
  delete snapshot.stockMarket;
  delete snapshot.cache;
  return snapshot;
}

function onBackgroundUploadError(e) {
  // Konflikt meldet der Konfliktdialog, verworfene Antworten sind kein Fehler
  if (e?.code === 'conflict' || e?.code === 'stale-response' || e?.code === 'explicit-pending') return;
  console.warn('Cloud sync error:', e);
  // Server lehnt Saves eines veralteten Tabs ab (neueres Save-Format in der Cloud)
  if (/neu laden/.test(e?.message || '')) emitToast(e.message, 'bad');
}

// Gibt zurück, ob der lokale Stand bestätigt geschrieben wurde: Speicher voll oder gesperrt liefert false, ebenso
// ein angehaltenes Speichern (Alles löschen, anderer Tab aktiv). `cloud: 'auto'` lädt im 30-s-Takt im Hintergrund
// hoch, `'off'` nur lokal (wer gleich ausdrücklich hochlädt, nimmt forceCloudSync – derselbe Single-Flight-Upload).
export function saveState({ cloud = 'auto' } = {}) {
  if (saveSession.isSuspended()) return false;
  let localOk = false;
  try {
    setState('stats', 'lastSave', Date.now());
    const snapshot = snapshotState();
    localOk = saveSession.writeLocal(snapshot);
    if (!localOk) console.warn('Could not save locally');
    if (cloud === 'auto') saveSession.maybeUpload(snapshot, onBackgroundUploadError);
  } catch (e) {
    console.warn('Could not save', e);
  }
  return localOk;
}

/**
 * Stand vollständig ersetzen (Fix-Welle 5, B4): kein Zusammenführen mit dem bisherigen Store – Schlüssel, die im
 * neuen Stand fehlen (z. B. Aktien im Depot), verschwinden. Börsenkurse und Cache bleiben.
 * Ohne `force` nur, wenn der neue Stand neuer ist. @returns {boolean} übernommen
 */
export function replaceState(save, { force = false } = {}) {
  if (!save || typeof save !== 'object') return false;
  const normalized = normalizeState(save);
  const remoteLastSave = Number(normalized?.stats?.lastSave || 0);
  if (!(force === true || remoteLastSave > Number(state?.stats?.lastSave || 0))) return false;
  const current = unwrap(state);
  const next = { ...normalized, stockMarket: current.stockMarket, cache: current.cache };
  setState(reconcile(next, { merge: false }));
  return true;
}

// Ausdrücklicher Upload. Lehnt ab (statt still zu „gelingen“), wenn kein Token da ist, das Token zu einem anderen
// Konto gehört oder der Cloud-Stand in dieser Sitzung nicht geladen wurde.
export function forceCloudSync() {
  return saveSession.upload(snapshotState());
}

// Genau diesen Stand hochladen (Import, Übernahme eines Gast- oder Altstands). Gleiche Freigabe wie forceCloudSync;
// erfolgreich erst, wenn der Server genau diesen Stand mit einer neuen Revision bestätigt (Fix-Welle 6).
export function uploadSave(save) {
  return saveSession.uploadExplicit(save);
}

// Konflikt mit dem Cloud-Stand (409, Fix-Welle 6): Handler bekommt { revision, cloud, corrupt }
export function onSaveConflict(handler) { saveSession.setConflictHandler(handler); }
export function pendingSaveConflict() { return saveSession.conflict(); }
// Cloud-Stand übernehmen bzw. diesen Stand mit der aktuellen Revision erneut senden
export function resolveConflictWithCloud(apply) { return saveSession.takeCloud(apply); }
export function resolveConflictKeepLocal() { return saveSession.keepLocal(snapshotState()); }
// App abgebaut: keine Antwort mehr verarbeiten, nichts mehr schreiben
export function disposeSaving() { saveSession.dispose(); }

// Cloud-Stand laden und abgleichen (siehe saveSession.reconcile)
export function reconcileCloud(apply, opts = {}) {
  return saveSession.reconcile(apply, opts);
}

export function canUploadToCloud() { return saveSession.canUpload(); }
export function isCloudReady() { return saveSession.isCloudReady(); }
export function sessionEnded() { return saveSession.sessionEnded(); }
// Vor einem Reload, der den aktiven Stand bewusst verwirft
export function suspendSaving() { saveSession.suspend(); }
export function savingSuspended() { return saveSession.isSuspended(); }

// --- Helpers ---
export function totalBuildings(s = state) { return BUILDINGS.reduce((acc, b) => acc + (s.buildings[b.id] || 0), 0); }
export function techCount(s = state) { return s.techs.length; }
export function projectCount(s = state) { return s.projects.length; }
export function artifactCount(s = state) { return s.artifacts.length; }
export function colonyCount(s = state) { return s.colonies.length; }

export function hasTech(id) { return state.techs.includes(id); }
export function hasProject(id) { return state.projects.includes(id); }
export function hasArtifact(id) { return state.artifacts.includes(id); }
export function buildingCount(id, s = state) { return s.buildings?.[id] || 0; }
export function upgradeLevel(id, s = state) { return s.chronicleUpgrades?.[id] || 0; }

export function getBuilding(id) { return BUILDINGS.find(b => b.id === id); }
export function getTech(id) { return TECHS.find(t => t.id === id); }
export function getProject(id) { return PROJECTS.find(p => p.id === id); }

export function canAfford(cost) {
  return Object.entries(cost).every(([res, amt]) => (state.resources[res] || 0) >= amt);
}

export function spend(cost) {
  Object.entries(cost).forEach(([res, amt]) => {
    const validAmt = asFiniteNumber(amt, 0);
    setState('resources', res, Math.max(0, asFiniteNumber(state.resources[res], 0) - validAmt));
  });
}

export function add(res, amt) {
  const validAmt = asFiniteNumber(amt, 0);
  if (validAmt <= 0) return;
  const nextValue = asFiniteNumber(state.resources[res], 0) + validAmt;
  setState('resources', res, nextValue);
  setState('stats', 'total', res, asFiniteNumber(state.stats.total[res], 0) + validAmt);
  setState('stats', 'max', res, Math.max(asFiniteNumber(state.stats.max[res], 0), nextValue));
}

export function log(text) {
  const newLog = [{ text, time: Date.now() }, ...state.log].slice(0, 12);
  setState('log', newLog);
}

// Kostenkurve: Stück Nr. lvl kostet base · growth^lvl, ab Stufe SOFTCAP_LEVEL zusätzlich ×SOFTCAP_GROWTH^(lvl-SOFTCAP_LEVEL).
const SOFTCAP_LEVEL = 100;
const SOFTCAP_GROWTH = 1.03;

// Geometrische Summe q^from + … + q^to (inklusive)
function geoSum(q, from, to) {
  if (to < from) return 0;
  const n = to - from + 1;
  if (Math.abs(q - 1) < 1e-12) return n;
  return Math.pow(q, from) * (Math.pow(q, n) - 1) / (q - 1);
}

// Summe der Kostenmultiplikatoren für `amount` Stück ab Stufe `owned` – geschlossene Form statt Schleife.
function costMultiplierSum(growth, owned, amount) {
  if (amount <= 0) return 0;
  const last = owned + amount - 1;
  const plain = geoSum(growth, owned, Math.min(last, SOFTCAP_LEVEL));
  if (last <= SOFTCAP_LEVEL) return plain;
  const from = Math.max(owned, SOFTCAP_LEVEL + 1);
  // growth^lvl · SOFTCAP_GROWTH^(lvl-100) = SOFTCAP_GROWTH^-100 · (growth·SOFTCAP_GROWTH)^lvl
  return plain + Math.pow(SOFTCAP_GROWTH, -SOFTCAP_LEVEL) * geoSum(growth * SOFTCAP_GROWTH, from, last);
}

export function calcBuildingCost(def, owned, amount = 1, bMult = state.cache?.bonuses?.buildingCostMult || 1) {
  const mult = costMultiplierSum(def.growth, owned, amount) * bMult;
  const cost = {};
  for (const res in def.cost) cost[res] = def.cost[res] * mult;
  return cost;
}

export function calcNextBuildingCost(def) { return calcBuildingCost(def, buildingCount(def.id), 1); }

// Wie viele Stück sind mit dem aktuellen Vorrat leistbar? (max 1000) – binäre Suche über die geschlossene Form.
export function maxAffordable(def) {
  const owned = buildingCount(def.id);
  const bMult = state.cache?.bonuses?.buildingCostMult || 1;
  const affordable = (n) => canAfford(calcBuildingCost(def, owned, n, bMult));
  if (!affordable(1)) return 0;
  let lo = 1, hi = 1000;
  if (affordable(hi)) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (affordable(mid)) lo = mid; else hi = mid;
  }
  return lo;
}

export function isBuildingUnlocked(def) {
  if (def.unlock === 'start') return true;
  if (def.unlock.startsWith('tech:')) return hasTech(def.unlock.split(':')[1]);
  if (def.unlock.startsWith('project:')) return hasProject(def.unlock.split(':')[1]);
  return false;
}

export function unlockReason(def) {
  if (def.unlock === 'start') return 'Start';
  if (def.unlock.startsWith('tech:')) {
    const id = def.unlock.split(':')[1];
    return hasTech(id) ? 'Freigeschaltet' : `Benötigt: ${getTech(id)?.name || id}`;
  }
  if (def.unlock.startsWith('project:')) {
    const id = def.unlock.split(':')[1];
    return hasProject(id) ? 'Freigeschaltet' : `Benötigt Release: ${getProject(id)?.name || id}`;
  }
  return 'Gesperrt';
}

// Ab welcher Finanzierungsrunde eine Tech erforscht werden kann (Stufe aus TECH_TIERS, einzeln überschreibbar)
export function techChapter(tech) {
  return tech.chapter ?? TECH_TIERS.find(t => t.tier === tech.tier)?.chapter ?? 0;
}

export function isTechUnlocked(tech) {
  // Spätere Runde gesperrt – außer der Vorab-Tech, sobald das Zwischenziel (halber XP-Balken) erreicht ist
  if (techChapter(tech) > (state.roadmap?.chapter || 0) && !(tech.id === previewTechId(state) && previewReached(state))) return false;
  if (tech.excludes && tech.excludes.some(id => hasTech(id))) return false;
  return tech.prereq.every(id => hasTech(id));
}

export function isProjectRequirementMet(id) { return hasTech(id) || hasProject(id); }

export function projectRequirementLabel(id) {
  return getTech(id)?.name || getProject(id)?.name || id;
}

export function isProjectUnlocked(project) {
  if ((project.chapter || 0) > (state.roadmap?.chapter || 0)) return false;
  return project.prereq.every((id) => isProjectRequirementMet(id));
}
