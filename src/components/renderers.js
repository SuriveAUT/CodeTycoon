// renderers.js – HTML-Renderer für Navigation, Ressourcenleiste und alle Tabs.
import {
  state, canAfford, buildingCount, calcNextBuildingCost, calcBuildingCost, maxAffordable, isBuildingUnlocked, unlockReason,
  isTechUnlocked, hasTech, hasProject, hasArtifact, totalBuildings, techCount, projectCount, artifactCount, colonyCount,
  isProjectRequirementMet, isProjectUnlocked, projectRequirementLabel, getTech, getBuilding, BUY_AMOUNTS, techChapter,
  ACTIVE_SLOT, canUploadToCloud, isCloudReady
} from '../store/gameState.js';
import { listLocalSaves, canAdoptEntry, slotKey, GUEST_SLOT } from '../lib/saveSlots.js';
import { currentBonuses as bonuses, currentRates as rates, buildingOutputPerSecond, buildingInputPerSecond, clickValue, colonyBaseBonus, MODIFIER_CAP, STARVED_UTILIZATION } from '../store/bonuses.js';
import {
  nextResearchCost, nextProjectCost, chronicleCost, colonyFoundCost, canFoundColony, colonyUpgradeCost, COLONY_MAX_LEVEL,
  prestigeGain, prestigeGainRaw, scrapForNextXp, runScrap, missionPowerReq, prestigeStructBonus, PRESTIGE_XP_BASE, canPrestige, minPrestigeGain,
  chipSlots, availableDoctrines
} from '../engine/actions.js';
import { currentQuest, questProgress } from '../engine/quests.js';
import { chapterIndex, currentChapter, nextChapter, goalProgress, goalFraction, goalLabel, goalTab, goalDone, roundPreview, xpGrowthPerDay, xpEta, treeComplete } from '../engine/roadmap.js';
import { CHAPTERS, previewTechId, previewReached } from '../data/chapters.js';
import { labUnlocked, labSlots, labFreeSlots, labRunning, labReady, labLevel, labDurationMs, labCost, labStatus, canStartLab, labQueue, labQueued, labQueueFree, labQueueCost, canQueueLab } from '../engine/lab.js';
import { LAB_PROJECTS, getLabProject } from '../data/lab.js';
import { MANDATES, MANDATE_STEPS, MANDATE_STEP_LABELS } from '../data/mandates.js';
import { MAILS, MAIL_SENDERS, getMail } from '../data/mails.js';
import { mailInbox, mailUnread, mailOpenDecisions, mailEffectLabel } from '../engine/mail.js';
import { PACKAGE_TYPES, WEEKLY_CATEGORIES, COMMUNITY_BONUS_PER_PROJECT } from '../data/community.js';
import { packageCost, contributionBlock, pendingContributions, freeQuota } from '../engine/community.js';
import { normalPar, weeklyBest, weeklyAttempts, weeklySprintNow } from '../engine/weekly.js';
import { devopsUnlocked, targetState, canTarget, isTarget, reserveAmount, currentMissionFocus } from '../engine/devops.js';
import { codingUnseen, codingXpFactor } from '../engine/coding.js';
import { renderCoding } from './codingTab.js';
import { DEVOPS_RULES, RULE_LABELS, RESERVE_MINUTES, MISSION_FOCI, PROFILE_NAMES, SAVE_HORIZON_MIN } from '../data/devops.js';
import {
  mandatesUnlocked, mandateLevel, mandatesCompleted, mandateAvailable, mandateUnlocked, mandateStepDone, mandateSprintGoal, activeMandate,
  mandateBudgetTarget, mandateBudget, mandateDepositPreview, canDepositMandate
} from '../engine/mandates.js';
import { bestInvestmentId } from '../engine/advisor.js';
import { missionSuccessChance, getDynamicMissionRewards } from '../engine/events.js';
import { currentDecisionDef } from '../engine/decisions.js';
import { dailyUnlocked, canClaimStandup, standupReward, ticketProgress, ticketLabel, ticketPayout, coffeeUseAvailable, ticketsDoneToday } from '../engine/daily.js';
import { activeChallenge, challengeStatus, challengeProgress, challengeTimeLeft, challengesDone } from '../engine/challenges.js';
import { COFFEE_USES, COFFEE_MAX, STREAK_CYCLE, STANDUP_MINUTES, TICKETS_PER_DAY, TICKET_OFFERS } from '../data/daily.js';
import { CHALLENGES, getChallenge } from '../data/challenges.js';
import { getSetting } from '../lib/settings.js';
import { desktopNotifyOn } from '../lib/desktopNotify.js';
import { BUILDINGS, CATEGORIES, milestoneMult, nextMilestone } from '../data/buildings.js';
import { TECHS, TECH_TIERS } from '../data/techs.js';
import { PROJECTS } from '../data/projects.js';
import { ARTIFACTS } from '../data/artifacts.js';
import { QUESTS } from '../data/quests.js';
import {
  RESOURCES, RESOURCE_LABELS, RESOURCE_LORE, MISSIONS, WORLDS, FOCI, DOCTRINES, OPERATIONS_MODES, PROTOCOLS,
  ACHIEVEMENTS, CHRONICLE_UPGRADES, PRESTIGE_MILESTONES
} from '../data/misc.js';
import { CHIPS, getChip } from '../data/chips.js';
import { STOCKS, BROKER_FEE, getStockPrice, rawStockPrice, getOwnedShares, portfolioValue, totalDividendBonus, dividendBonus, sharesToCap, timeUntilNextPriceUpdate, DIVIDEND_PER_SHARE, MAX_DIVIDEND_BONUS, MAX_SHARES_PER_TRADE } from '../engine/stocks.js';
import { AstraforgeAPI } from '../lib/api-client.js';
import { fmt, fmtSec, fmtRate, clamp } from '../lib/format.js';
import { getIcon, resIcon, CATEGORY_ICONS } from '../lib/icons.js';
import { escapeHtml, safeInt, safeNum } from '../lib/sanitize.js';
import { cyberEventDef } from '../engine/cyberEvents.js';

export const TABS = [
  { id: 'overview', label: 'Büro', icon: 'home', key: 'O', blurb: 'Klicken, Aufgaben, Überblick.' },
  { id: 'buildings', label: 'Team', icon: 'team', key: 'B', blurb: 'Mitarbeiter einstellen.' },
  { id: 'research', label: 'Tech', icon: 'tech', key: 'R', blurb: 'Technologien lernen.' },
  { id: 'projects', label: 'Releases', icon: 'rocket', key: 'P', blurb: 'Produkte launchen, Funde.' },
  { id: 'expansion', label: 'Expansion', icon: 'globe', key: 'E', blurb: 'Freelance-Aufträge und Standorte.' },
  { id: 'market', label: 'Börse', icon: 'market', key: 'M', blurb: 'Aktien handeln.' },
  { id: 'prestige', label: 'Prestige', icon: 'prestige', key: 'S', blurb: 'Hard Refactor, XP, Chips.' },
  { id: 'roadmap', label: 'Roadmap', icon: 'flag', key: 'F', blurb: 'Finanzierungsrunden und Labor.' },
  { id: 'coding', label: 'Coding', icon: 'code', key: 'K', blurb: 'Python-Aufgaben lösen: Produktion und XP-Bonus.' },
  { id: 'mail', label: 'Postfach', icon: 'mail', key: 'N', blurb: 'Nachrichten vom Team.' },
  { id: 'community', label: 'Community', icon: 'community', key: 'G', blurb: 'Wochenwertung und Open-Source-Projekt.' },
  { id: 'codex', label: 'Codex', icon: 'codex', key: 'C', blurb: 'Errungenschaften und Hilfe.' },
  { id: 'account', label: 'Account', icon: 'account', key: 'A', blurb: 'Cloud-Save, Leaderboard.' }
];
export const VALID_TABS = new Set([...TABS.map(t => t.id), 'admin']);

// ── Admin-Daten (werden von App.jsx gesetzt) ──
let adminUsers = [];
export function setAdminUsers(rows) { adminUsers = rows || []; }
let adminSelectedUser = null;
export function setAdminSelectedUser(user) { adminSelectedUser = user || null; }

// ── "Neu"-Markierungen (pro Sitzung): was seit dem letzten Tab-Besuch freigeschaltet wurde ──
const seenBuildings = new Set();
const seenTechs = new Set();
let seenInitialized = false;
function initSeen() {
  if (seenInitialized) return;
  seenInitialized = true;
  BUILDINGS.filter(isBuildingUnlocked).forEach(b => seenBuildings.add(b.id));
  TECHS.filter(t => isTechUnlocked(t) || hasTech(t.id)).forEach(t => seenTechs.add(t.id));
}
function newBuildings() { initSeen(); return BUILDINGS.filter(b => isBuildingUnlocked(b) && !seenBuildings.has(b.id)); }
function newTechs() { initSeen(); return TECHS.filter(t => !hasTech(t.id) && isTechUnlocked(t) && !seenTechs.has(t.id)); }

// ── Helfer ──
// Tooltip-Payload als HTML-Attribut; App.jsx liest el.dataset.tt (Browser dekodiert die Entities).
const escapeAttr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const buyAmountLabel = v => (v === 'max' ? 'Max' : `×${v}`);

function tt(title, body, options = {}) {
  const chunks = [`<h4>${options.icon || ''}${escapeHtml(title)}</h4>`];
  if (options.meta) chunks.push(`<div class="tt-meta">${escapeHtml(options.meta)}</div>`);
  if (body) chunks.push(`<p>${escapeHtml(body)}</p>`);
  if (options.sectionTitle && options.sectionBody) {
    chunks.push(`<div class="tt-section"><div class="tt-section-title">${escapeHtml(options.sectionTitle)}</div>${options.sectionBody}</div>`);
  }
  if (options.requirement) chunks.push(`<div class="tt-req">${getIcon('lock')} ${escapeHtml(options.requirement)}</div>`);
  return `data-tt="${escapeAttr(chunks.join(''))}"`;
}

function ttCosts(cost) {
  return `<div class="tt-costs">${Object.entries(cost).map(([res, amt]) => `<div><span>${resIcon(res)} ${escapeHtml(RESOURCE_LABELS[res] || res)}</span><span>${fmt(amt)}</span></div>`).join('')}</div>`;
}

function costChips(cost) {
  return `<div class="cost-row">${Object.entries(cost).map(([res, amt]) => {
    const ok = (state.resources[res] || 0) >= amt;
    return `<span class="cost ${ok ? 'ok' : 'no'}" ${tt(RESOURCE_LABELS[res] || res, `Vorrat: ${fmt(state.resources[res] || 0)}`)}>${resIcon(res)}${fmt(amt)}</span>`;
  }).join('')}</div>`;
}

// Kosten als Text (Tooltips): „1.20 B Hype, 3.40 M Legacy Code“
function fmtCost(cost) {
  return Object.entries(cost).map(([res, amt]) => `${fmt(amt)} ${RESOURCE_LABELS[res] || res}`).join(', ');
}

function rewardChips(rewards) {
  return `<div class="cost-row">${Object.entries(rewards).filter(([, v]) => v > 0).map(([res, amt]) => `<span class="cost ok">${resIcon(res)}+${fmt(amt)}</span>`).join('')}</div>`;
}

// Sekunden bis Kosten leistbar sind (Infinity wenn eine Rate ≤ 0)
function etaSeconds(cost) {
  const r = rates();
  let eta = 0;
  for (const [res, amt] of Object.entries(cost)) {
    const missing = amt - (state.resources[res] || 0);
    if (missing <= 0) continue;
    const rate = Number(r[res] || 0);
    if (rate <= 0) return Infinity;
    eta = Math.max(eta, missing / rate);
  }
  return eta;
}

function etaLabel(cost) {
  const eta = etaSeconds(cost);
  if (eta <= 0) return '';
  if (!Number.isFinite(eta)) {
    const onlyScrap = Object.keys(cost).every(res => res === 'scrap' || (state.resources[res] || 0) >= cost[res]);
    return onlyScrap ? '<span class="b-eta">→ Code schreiben</span>' : '<span class="b-eta bad">kein Zufluss</span>';
  }
  if (eta > 86400 * 3) return '<span class="b-eta">&gt; 3 Tage</span>';
  return `<span class="b-eta">in ${fmtSec(Math.ceil(eta))}</span>`;
}

function kpi(label, value, sub = '', extra = '') {
  return `<div class="kpi" ${extra}><div class="kpi-label">${escapeHtml(label)}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ''}</div>`;
}

function statRow(label, value, attrs = '') {
  return `<div ${attrs}><span>${escapeHtml(label)}</span><strong>${value}</strong></div>`;
}

function progress(cur, max, cls = '') {
  const pct = clamp(max > 0 ? (cur / max) * 100 : 0, 0, 100);
  return `<div class="progress ${cls}"><span style="width:${pct.toFixed(1)}%"></span></div>`;
}

function emptyState(icon, title, text) {
  return `<div class="empty">${getIcon(icon)}<strong>${escapeHtml(title)}</strong><span>${escapeHtml(text)}</span></div>`;
}

function visibleResources() {
  return RESOURCES.filter(res => res === 'scrap' || res === 'energy' || (state.stats.max[res] || 0) > 0 || (state.resources[res] || 0) > 0);
}

// ── Navigation ──
export function navBadges() {
  const b = bonuses();
  const badges = {};
  const affordableTechs = TECHS.filter(t => !hasTech(t.id) && isTechUnlocked(t) && state.resources.research >= nextResearchCost(t, b)).length;
  if (affordableTechs) badges.research = affordableTechs;
  const affordableProjects = PROJECTS.filter(p => !hasProject(p.id) && isProjectUnlocked(p) && canAfford(nextProjectCost(p, b))).length;
  if (affordableProjects) badges.projects = affordableProjects;
  const affordableChronicle = CHRONICLE_UPGRADES.filter(u => state.chronicle >= chronicleCost(u.id) && !(u.max && (state.chronicleUpgrades[u.id] || 0) >= u.max)).length;
  if (affordableChronicle) badges.prestige = affordableChronicle;
  // Ein Refactor würde die verdienten XP mindestens verdoppeln: Hinweis am Prestige-Tab
  else if (canPrestige() && prestigeGain() >= Math.max(1, state.stats.xpEarned || 0)) badges.prestige = 'dot';
  const freeSlot = hasTech('freelance_platform') && b.availableExpeditionSlots > 0 && MISSIONS.some(m => b.availableExpeditionPower >= missionPowerReq(m));
  if (freeSlot || canFoundColony()) badges.expansion = 'dot';
  const fresh = newBuildings().length;
  if (fresh && state.selectedTab !== 'buildings') badges.buildings = fresh;
  if (dailyUnlocked() && canClaimStandup()) badges.overview = 'dot';
  // Labor: fertige Projekte abholen, sonst Hinweis auf freien Slot
  const ready = labReady().length;
  if (ready) badges.roadmap = ready;
  else if (labUnlocked() && labFreeSlots() > 0 && LAB_PROJECTS.some(def => canStartLab(def.id))) badges.roadmap = 'dot';
  // Postfach: ungelesene Mails, sonst Hinweis auf offene Entscheidungen
  const unread = mailUnread();
  if (unread) badges.mail = unread;
  else if (mailOpenDecisions()) badges.mail = 'dot';
  // Community: Hinweis nur, wenn das Paket-Kontingent voll ist (weitere Tagesgutschriften würden verfallen)
  const me = state.cache?.community?.me;
  if (me && AstraforgeAPI.isLoggedIn() && freeQuota(state.cache.community) >= me.quotaMax) badges.community = 'dot';
  // Coding: neue Aufgaben seit dem letzten Blick (jeder Run zieht neu)
  if (codingUnseen() && state.selectedTab !== 'coding') badges.coding = 'dot';
  return badges;
}

export function renderNav(mobile = false, badges = navBadges()) {
  const tabs = [...TABS];
  if (AstraforgeAPI.isAdmin) tabs.push({ id: 'admin', label: 'Admin', icon: 'shield', blurb: 'Moderation.' });
  return tabs.map(tab => {
    const badge = badges[tab.id];
    const badgeHtml = badge === 'dot' ? '<span class="nav-badge dot"></span>' : badge ? `<span class="nav-badge">${badge > 9 ? '9+' : badge}</span>` : (tab.key && !mobile ? `<span class="nav-key">${tab.key}</span>` : '');
    return `<button class="nav-item ${state.selectedTab === tab.id ? 'active' : ''}" data-action="tab" data-tab="${tab.id}" ${tt(tab.label, tab.blurb, { meta: tab.key ? `Taste ${tab.key}` : '' })}>${getIcon(tab.icon)}<span>${escapeHtml(tab.label)}</span>${badgeHtml}</button>`;
  }).join('');
}

export function renderSidebarFoot() {
  const b = bonuses();
  const loggedIn = AstraforgeAPI.isLoggedIn();
  const flag = AstraforgeAPI.flagged ? `<div class="status-line bad">${getIcon('warning')} Account geflaggt</div>` : '';
  return `
    <div class="status-line"><span class="status-dot ${loggedIn ? '' : 'off'}"></span>${loggedIn ? `Cloud: ${escapeHtml(AstraforgeAPI.username || '')}` : 'Lokaler Spielstand'}</div>
    <div class="status-line">${getIcon('time')} Autosave ${new Date(state.stats.lastSave).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
    <div class="status-line">Offline-Limit ${fmt(b.offlineCapHours)}h · ${Math.round((b.offlineEfficiency || 0) * 100)}%</div>
    ${flag}
  `;
}

// ── Ressourcenleiste ──
export function renderTopbar() {
  const r = rates();
  const b = bonuses();
  const pills = visibleResources().map(res => {
    const rate = Number(r[res] || 0);
    const cons = Number(r.__consumed?.[res] || 0);
    const prod = Number(r.__produced?.[res] || 0);
    const rateCls = rate > 0.0001 ? 'good' : rate < -0.0001 ? 'bad' : '';
    return `<div class="res-pill" ${tt(RESOURCE_LABELS[res], RESOURCE_LORE[res], {
      icon: resIcon(res) + ' ',
      sectionTitle: 'Fluss pro Sekunde',
      sectionBody: `<div class="tt-costs"><div><span>Produktion</span><span>+${fmt(prod)}</span></div><div><span>Verbrauch</span><span>−${fmt(cons)}</span></div><div><span>Netto</span><span>${fmtRate(rate)}</span></div></div>`
    })}>
      ${resIcon(res)}<span class="res-val" data-res-val="${res}">${fmt(state.resources[res] || 0)}</span><span class="res-rate ${rateCls}" data-res-rate="${res}">${fmtRate(rate)}</span>
    </div>`;
  }).join('');
  const click = clickValue(b, r);
  return `${pills}<div class="topbar-spacer"></div><button class="topbar-click" data-action="manual-click" ${tt('Code schreiben', `+${fmt(click)} Code pro Klick. Leertaste funktioniert überall.`, { icon: getIcon('keyboard') + ' ' })}>${getIcon('keyboard')} +${fmt(click)}</button>`;
}

// ═══════════════════════════ BÜRO ═══════════════════════════
function renderQuestCard() {
  const quest = currentQuest();
  if (!quest) {
    return `<section class="panel"><div class="panel-head"><div><div class="eyebrow">Aufgaben</div><h3>${getIcon('trophy')} Alle Aufgaben erledigt</h3></div></div><p class="muted">Du hast alle ${QUESTS.length} Aufgaben abgeschlossen. Jetzt zählt nur noch das Leaderboard.</p></section>`;
  }
  const [cur, target] = questProgress(quest);
  const idx = state.questIndex;
  const rewards = quest.reward ? rewardChips(quest.reward) : '<span class="muted small">Keine Belohnung – nur Ruhm.</span>';
  const goto = quest.tab && quest.tab !== state.selectedTab ? `<button class="btn sm" data-action="tab" data-tab="${quest.tab}">Zum Tab ${escapeHtml(TABS.find(t => t.id === quest.tab)?.label || '')} →</button>` : '';
  return `
    <section class="panel quest">
      <div class="panel-head" style="margin-bottom:0">
        <div><div class="eyebrow">Aufgabe ${idx + 1} von ${QUESTS.length}</div>
          <div class="quest-title"><span class="quest-num">${idx + 1}</span>${escapeHtml(quest.title)}</div>
        </div>
        <span class="badge accent">${escapeHtml(TABS.find(t => t.id === quest.tab)?.label || 'Büro')}</span>
      </div>
      <p class="muted">${escapeHtml(quest.desc)}</p>
      <div class="quest-progress">${progress(cur, target, cur >= target ? 'good' : '')}<span class="num">${fmt(Math.min(cur, target))} / ${fmt(target)}</span></div>
      <div class="quest-foot"><div class="row"><span class="muted small">Belohnung:</span>${rewards}</div>${goto}</div>
    </section>`;
}

function renderActiveEffects() {
  const b = bonuses();
  const now = Date.now();
  const fx = [];
  if (state.event) {
    const left = Math.max(0, (state.eventEnds - now) / 1000);
    const bad = Object.values(state.event.effects || {}).some(v => v < 1 && v > 0 && v !== 0);
    fx.push(`<span class="fx ${bad ? 'bad' : 'good'}" ${tt(state.event.name, state.event.desc || 'Zufallsereignis', { meta: 'Ereignis' })}>${getIcon('zap')} ${escapeHtml(state.event.name)} <span class="fx-t">${fmtSec(left)}</span></span>`);
  }
  if (state.boost && state.boost.endsAt > now) {
    fx.push(`<span class="fx good" ${tt(state.boost.name, 'Temporärer Boost aus dem Tages-Loop (Tickets, Kaffee, Standup).', { meta: 'Boost' })}>${getIcon('zap')} ${escapeHtml(state.boost.name)} <span class="fx-t">${fmtSec((state.boost.endsAt - now) / 1000)}</span></span>`);
  }
  (state.boostQueue || []).forEach((q, i) => {
    fx.push(`<span class="fx" ${tt(q.name, 'Wartet und startet, sobald der Boost davor endet. Boosts laufen nacheinander, keiner geht verloren.', { meta: `Boost, Platz ${i + 1} in der Warteschlange` })}>${getIcon('time')} ${escapeHtml(q.name)} <span class="fx-t">danach ${fmtSec(q.duration / 1000)}</span></span>`);
  });
  const sprint = activeChallenge();
  if (sprint?.weekly) {
    fx.push(`<span class="fx bad" ${tt(sprint.name, `${sprint.desc} Gewertet wird dein Code bei Minute 30 gegen deinen Normalwert.`, { meta: sprint.modLabel })}>${getIcon(sprint.icon)} ${escapeHtml(sprint.name)} <span class="fx-t">${fmtSec(challengeTimeLeft(sprint, state, now) / 1000)}</span></span>`);
  } else if (sprint) {
    const [cur, target] = challengeProgress(sprint);
    fx.push(`<span class="fx bad" ${tt(`Sprint: ${sprint.name}`, sprint.desc, { meta: sprint.modLabel })}>${getIcon(sprint.icon)} Sprint: ${escapeHtml(sprint.name)} <span class="fx-t">${Math.min(100, Math.floor(cur / target * 100))}%</span></span>`);
  }
  const ts = devopsUnlocked('target') ? targetState(state, b) : null;
  if (ts && ts.status !== 'none' && ts.status !== 'done') {
    const label = { locked: 'gesperrt', growing: 'wächst', saving: fmtSec(ts.eta), ready: 'bereit' }[ts.status];
    fx.push(`<span class="fx ${ts.status === 'saving' || ts.status === 'ready' ? 'good' : ''}" ${tt(`Sparziel: ${ts.info.name}`, targetStatusText(ts), { meta: 'DevOps' })}>🎯 ${escapeHtml(ts.info.name)} <span class="fx-t">${label}</span></span>`);
  }
  const proto = PROTOCOLS.find(p => p.id === state.activeProtocol && state.activeProtocolEndsAt > now);
  if (proto) fx.push(`<span class="fx good">${getIcon('star')} ${escapeHtml(proto.name)} <span class="fx-t">${fmtSec((state.activeProtocolEndsAt - now) / 1000)}</span></span>`);
  const mode = OPERATIONS_MODES.find(m => m.id === state.operationsMode);
  if (mode && mode.id !== 'balanced') fx.push(`<span class="fx">${getIcon('settings')} ${escapeHtml(mode.name)}</span>`);
  if (state.doctrine) fx.push(`<span class="fx">${getIcon('flag')} ${escapeHtml(DOCTRINES.find(d => d.id === state.doctrine)?.name || '')}</span>`);
  (state.equippedChips || []).forEach(id => { const c = getChip(id); if (c) fx.push(`<span class="fx">${getIcon('chip')} ${escapeHtml(c.name)}</span>`); });
  const synergy = b.teamSynergy || 1;
  fx.push(`<span class="fx" ${tt('Team-Synergie', 'Jeder Mitarbeiter gibt +0,2% auf die Gesamtproduktion (max +200%).')}>${getIcon('team')} Synergie <span class="fx-t">×${fmt(synergy)}</span></span>`);
  fx.push(`<span class="fx" ${tt('Gesamtmultiplikator', 'Alle Boni zusammen (Techs, Releases, Standorte, Chronicle, Ereignisse).')}>${getIcon('star')} Gesamt <span class="fx-t">×${fmt(b.allMult)}</span></span>`);
  return `<div class="fx-list">${fx.join('')}</div>`;
}

function renderProtocols() {
  const now = Date.now();
  const active = PROTOCOLS.find(p => p.id === state.activeProtocol && state.activeProtocolEndsAt > now);
  return PROTOCOLS.map(protocol => {
    const missing = (protocol.prereq || []).filter(id => !hasTech(id));
    const locked = missing.length > 0;
    const cooldownUntil = Number(state.protocolCooldowns?.[protocol.id] || 0);
    const cooldownLeft = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));
    const running = active?.id === protocol.id;
    const affordable = canAfford(protocol.cost || {});
    const disabled = locked || running || !!active || cooldownLeft > 0 || !affordable;
    const status = running ? `<span class="badge accent">${fmtSec((state.activeProtocolEndsAt - now) / 1000)}</span>`
      : cooldownLeft > 0 ? `<span class="badge">Cooldown ${fmtSec(cooldownLeft)}</span>`
      : locked ? `<span class="badge">${getIcon('lock')} ${escapeHtml(missing.map(id => getTech(id)?.name || id).join(', '))}</span>`
      : `<span class="badge mono">${protocol.duration}s · CD ${fmtSec(protocol.cooldown)}</span>`;
    return `<div class="proto ${running ? 'running' : ''}" ${tt(protocol.name, protocol.desc, { meta: `Dauer ${protocol.duration}s · Cooldown ${fmtSec(protocol.cooldown)}`, sectionTitle: 'Kosten', sectionBody: ttCosts(protocol.cost || {}) })}>
      <div class="proto-head"><strong>${escapeHtml(protocol.name)}</strong>${status}</div>
      <div class="muted small">${escapeHtml(protocol.desc)}</div>
      <div class="row-between">${locked ? '' : costChips(protocol.cost || {})}<button class="btn sm ${!disabled ? 'primary' : ''}" data-action="activate-protocol" data-id="${protocol.id}" ${disabled ? 'disabled' : ''}>${running ? 'Läuft' : 'Aktivieren'}</button></div>
    </div>`;
  }).join('');
}

// ── Daily Standup / Tickets / Kaffee ──
function renderDaily() {
  const now = Date.now();
  const d = state.daily;
  const claimable = canClaimStandup(state, now);
  const info = standupReward(state, now);
  // Tage der aktuellen Streak im 7er-Zyklus; bei verlorener Streak ist der nächste Claim Tag 1
  const claimed = claimable ? info.streak - 1 : d.streak;
  const filled = claimed > 0 && claimed % STREAK_CYCLE === 0 ? STREAK_CYCLE : claimed % STREAK_CYCLE;
  const dots = STANDUP_MINUTES.map((m, i) => {
    const day = i + 1;
    const cls = day <= filled ? 'on' : (claimable && day === filled + 1 ? 'next' : '');
    return `<span class="${cls} ${i === STREAK_CYCLE - 1 ? 'big' : ''}" ${tt(`Tag ${day}`, `${m} Minuten deiner Produktion${i === STREAK_CYCLE - 1 ? ' + Legacy Code + Retro-Bonus ×2 für 15 min' : ''}.`)}>${day}</span>`;
  }).join('');
  const claimRow = claimable
    ? `<div class="row-between"><div class="row" style="flex-wrap:wrap"><span class="muted small">Belohnung:</span>${rewardChips(info.reward)}${info.week ? '<span class="badge good">+ Retro-Bonus ×2</span>' : ''}</div><button class="btn primary" data-action="daily-claim" ${tt('Daily Standup', `${info.minutes} Minuten deiner aktuellen Produktion geschenkt. Streak-Tag ${info.streak}.`)}>${getIcon('check')} Standup abhalten · Tag ${info.streak}</button></div>`
    : `<div class="row-between"><span class="badge good">${getIcon('check')} Heute erledigt</span><span class="muted small">Morgen: Tag ${d.streak + 1} · ${STANDUP_MINUTES[d.streak % STREAK_CYCLE]} min Produktion${(d.streak + 1) % STREAK_CYCLE === 0 ? ' + Retro-Bonus' : ''}</span></div>`;
  const doneCount = ticketsDoneToday();
  const allDone = doneCount >= TICKETS_PER_DAY;
  const tickets = d.tickets.map(t => {
    const [cur, target] = ticketProgress(t);
    return `<div class="ticket ${t.done ? 'done' : ''}">
      <div class="ticket-label">${getIcon(t.done ? 'check' : 'flag')} ${escapeHtml(ticketLabel(t))}</div>
      ${t.done ? '' : rewardChips(ticketPayout(t))}
      ${progress(Math.min(cur, target), target, t.done ? 'good thin' : 'thin')}
      <span class="num muted">${t.done ? 'erledigt' : `${fmt(Math.min(cur, target))} / ${fmt(target)}`}</span>
    </div>`;
  }).join('');
  const c = state.coffee;
  const beans = `${'☕'.repeat(c.beans)}<span class="muted">${'○'.repeat(Math.max(0, COFFEE_MAX - c.beans))}</span>`;
  const nextIn = c.beans >= COFFEE_MAX ? 'Vorrat voll' : `nächste Bohne in ${fmtSec(Math.max(0, (c.nextBeanAt - now) / 1000))}`;
  const uses = COFFEE_USES.map(u => `<button class="btn sm" data-action="coffee-use" data-id="${u.id}" ${coffeeUseAvailable(u.id) ? '' : 'disabled'} ${tt(u.name, u.desc, { meta: 'Kostet 1 Kaffee' })}>${getIcon(u.icon)} ${escapeHtml(u.name)}</button>`).join('');
  return `
    <section class="panel daily">
      <div class="panel-head"><div><div class="eyebrow">Daily Standup</div><h3>${getIcon('time')} Tages-Loop</h3><div class="sub">Einmal am Tag vorbeischauen lohnt sich: Standup, Tickets, Kaffee.</div></div><span class="badge ${d.streak > 0 ? 'accent' : ''}" ${tt('Streak', 'Tage in Folge mit Standup. Ein verpasster Tag setzt die Streak auf 0. Tag 7 gibt den großen Bonus.')}>${getIcon('zap')} Streak ${d.streak}${d.bestStreak > d.streak ? ` · Best ${d.bestStreak}` : ''}</span></div>
      <div class="streak">${dots}</div>
      <div style="margin-top:10px">${claimRow}</div>
      <div class="row-between" style="margin-top:14px;margin-bottom:6px"><div class="eyebrow" style="margin:0">Tages-Tickets</div>${allDone ? '<span class="badge good">Tagesziel erreicht · Tages-Bonus ×1,5</span>' : `<span class="muted small" ${tt('Tages-Tickets', `Jeden Tag ${TICKET_OFFERS} Angebote, jedes mit Belohnung. Die ersten ${TICKETS_PER_DAY} erledigten bringen zusätzlich 30 min ×1,5 Produktion.`)}>Beliebige ${TICKETS_PER_DAY} von ${d.tickets.length} · ${doneCount}/${TICKETS_PER_DAY} → 30 min ×1,5</span>`}</div>
      <div class="stack">${tickets || '<span class="muted small">Tickets werden gerade verteilt…</span>'}</div>
      <div class="row-between" style="margin-top:14px"><div><div class="eyebrow" ${tt('Kaffee', 'Reift alle 6 Stunden in Echtzeit – auch wenn du nicht spielst. Maximal 3 auf Vorrat.')}>Kaffee</div><div class="coffee">${beans}<span class="muted small" style="letter-spacing:0">${nextIn}</span></div></div><div class="toggle-row">${uses}</div></div>
    </section>`;
}

function renderFlowTable() {
  const r = rates();
  const produced = r.__produced || {};
  const consumed = r.__consumed || {};
  const starved = r.__starved || [];
  const rows = visibleResources().map(res => {
    const prod = Number(produced[res] || 0), cons = Number(consumed[res] || 0), net = Number(r[res] || 0);
    return `<div class="flow-row">
      <div class="r-name">${resIcon(res)} ${escapeHtml(RESOURCE_LABELS[res])}</div>
      <strong class="good">+${fmt(prod)}</strong>
      <strong class="${cons > 0 ? 'warn' : 'muted'}">−${fmt(cons)}</strong>
      <strong class="${net >= 0 ? 'good' : 'bad'}">${fmtRate(net, '')}</strong>
    </div>`;
  }).join('');
  const starvedNote = starved.length
    ? `<div class="notice warn" style="margin-top:10px">${getIcon('warning')}<div><strong>Konverter laufen gedrosselt:</strong> ${starved.map(id => escapeHtml(getBuilding(id)?.name || id)).join(', ')}. Ihnen fehlt Input – bau mehr Basisproduktion oder senk die Drossel.</div></div>`
    : '';
  return `<div class="flow"><div class="flow-row head"><div>Ressource</div><strong>Produktion</strong><strong>Verbrauch</strong><strong>Netto /s</strong></div>${rows}</div>${starvedNote}`;
}

// ═══════════════════════════ DEVOPS (Automatisierung + Regeln, engine/devops.js) ═══════════════════════════
const RESERVE_LABELS = { 0: 'aus', 15: '15 min', 60: '1 h', 240: '4 h' };

// Karte zeigen, sobald eine Regel frei ist oder eines ihrer Laborprojekte in Reichweite
function devopsVisible() {
  return Object.keys(DEVOPS_RULES).some(rule => devopsUnlocked(rule))
    || (labUnlocked() && LAB_PROJECTS.some(p => p.devops && labStatus(p) !== 'locked'));
}

// 🎯 an Release- und Tech-Karten
function targetButton(kind, id) {
  if (!canTarget(kind, id)) return '';
  const active = isTarget(kind, id);
  const choice = kind === 'tech' && getTech(id)?.excludes?.length ? ' Das Ziel legt die Entweder-oder-Wahl fest.' : '';
  const body = active ? 'Nochmal klicken löscht das Ziel.' : `Die Automatisierung spart darauf, sobald es in ${SAVE_HORIZON_MIN} Minuten erreichbar ist, und kauft es dann – auch offline.`;
  return `<button class="btn xs ${active ? 'primary' : ''}" data-action="devops-target" data-kind="${kind}" data-id="${escapeHtml(id)}" ${tt(active ? 'Sparziel (aktiv)' : 'Als Sparziel setzen', body + choice)}>🎯</button>`;
}

function targetStatusText(ts) {
  const unproduced = (ts.rows || []).filter(r => r.missing > 0 && !(r.net > 0)).map(r => RESOURCE_LABELS[r.res] || r.res);
  switch (ts.status) {
    case 'locked': return 'Noch gesperrt – pausiert und hält nichts zurück.';
    case 'growing': return unproduced.length
      ? `${unproduced.join(', ')} wird gerade nicht produziert – die Firma wächst normal weiter.`
      : `Noch etwa ${fmtSec(ts.eta)} entfernt – die Firma wächst weiter, gespart wird ab ${SAVE_HORIZON_MIN} min.`;
    case 'saving': return `Spart – automatische Käufe lassen die Kosten liegen, noch etwa ${fmtSec(ts.eta)}.`;
    case 'ready': return 'Bezahlbar – wird gleich automatisch gekauft.';
    default: return '';
  }
}

// Gesperrte Regel: Hinweis auf ihr Laborprojekt (nur wenn das Labor offen ist)
function lockedRule(rule) {
  const def = getLabProject(DEVOPS_RULES[rule]);
  if (!def || !labUnlocked()) return '';
  const st = labStatus(def);
  const where = st === 'running' ? 'läuft im Labor' : st === 'ready' ? 'fertig – im Labor abholen' : st === 'queued' ? 'im Labor eingeplant'
    : st === 'locked' ? `im Labor ab Runde ${CHAPTERS[def.chapter]?.name || '?'}` : 'im Labor freischalten';
  return `<div class="muted small">${getIcon('lock')} ${escapeHtml(RULE_LABELS[rule])}: „${escapeHtml(def.name)}“ ${where}</div>`;
}

function devopsTargetBlock(b) {
  if (!devopsUnlocked('target')) return lockedRule('target');
  const ts = targetState(state, b);
  if (ts.status === 'none' || ts.status === 'done') {
    return `<div class="devops-block"><div class="eyebrow">🎯 Sparziel</div><p class="muted small">Kein Ziel. Setze eins mit 🎯 an einem Release (Tab Releases) oder einer Tech (Tab Tech).</p></div>`;
  }
  const badge = { locked: '<span class="badge">gesperrt</span>', growing: '<span class="badge">wächst</span>', saving: '<span class="badge warn">spart</span>', ready: '<span class="badge good">bereit</span>' }[ts.status] || '';
  const chips = (ts.rows || []).map(r => {
    const need = r.cost + r.reserve;
    return `<span class="badge ${r.missing <= 0 ? 'good' : ''}" ${tt(RESOURCE_LABELS[r.res] || r.res, `Vorrat ${fmt(r.have)} · Kosten ${fmt(r.cost)}${r.reserve ? ` · plus Reserve ${fmt(r.reserve)}` : ''} · netto ${fmtRate(r.net)}`)}>${resIcon(r.res)} ${fmt(Math.min(r.have, need))} / ${fmt(need)}</span>`;
  }).join('');
  return `<div class="devops-block">
    <div class="row-between"><div class="eyebrow">🎯 Sparziel</div><button class="btn xs" data-action="devops-clear-target">Ziel löschen</button></div>
    <div class="row-between"><strong>${getIcon(ts.info.kind === 'tech' ? 'tech' : 'rocket')} ${escapeHtml(ts.info.name)}</strong>${badge}</div>
    ${chips ? `<div class="tag-list">${chips}</div>` : ''}
    <p class="muted small">${escapeHtml(targetStatusText(ts))}</p>
  </div>`;
}

function devopsReserveBlock() {
  if (!devopsUnlocked('reserves')) return lockedRule('reserves');
  const rows = RESOURCES.map(res => {
    const cur = state.devops?.reserves?.[res] || 0;
    const tip = cur ? `Automatische Käufe lassen gerade ${fmt(reserveAmount(res))} liegen (${RESERVE_LABELS[cur]} Produktion).` : 'Keine Reserve.';
    return `<div class="reserve-row"><span class="truncate" ${tt(RESOURCE_LABELS[res], tip)}>${resIcon(res)} ${escapeHtml(RESOURCE_LABELS[res])}</span><div class="seg">${RESERVE_MINUTES.map(v => `<button class="btn ${cur === v ? 'active' : ''}" data-action="devops-reserve" data-id="${res}" data-value="${v}">${RESERVE_LABELS[v]}</button>`).join('')}</div></div>`;
  }).join('');
  return `<div class="devops-block"><div class="eyebrow" ${tt('Reserven', 'So viel Produktion lässt die Automatisierung je Ressource immer liegen – der Mindestvorrat wächst mit der Firma. Manuelle Käufe sind frei.')}>Reserven (Minuten Produktion)</div><div class="reserve-grid">${rows}</div></div>`;
}

function devopsFocusBlock() {
  if (!devopsUnlocked('missionFocus')) return lockedRule('missionFocus');
  const cur = currentMissionFocus();
  return `<div class="devops-block"><div class="eyebrow">Auftrags-Fokus (Auto-Freelance)</div><div class="seg seg-wrap">${MISSION_FOCI.map(f => `<button class="btn ${cur === f.id ? 'active' : ''}" data-action="devops-focus" data-id="${f.id}" ${tt(f.name, f.desc)}>${escapeHtml(f.name)}</button>`).join('')}</div></div>`;
}

function renderDevops(b) {
  const profiles = devopsUnlocked('profiles')
    ? `<div class="seg">${PROFILE_NAMES.map((name, i) => `<button class="btn ${state.devops.profile === i ? 'active' : ''}" data-action="devops-profile" data-id="${i}" ${tt(`Profil „${name}“`, 'Speichert Schalter, Reserven, Auftrags-Fokus, Arbeitsmodus und Drossel. Das Sparziel gilt für beide Profile.')}>${escapeHtml(name)}</button>`).join('')}</div>`
    : '';
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">DevOps</div><h3>${getIcon('settings')} Automatisierung</h3></div>${profiles}</div>
    <div class="stack">
      <div class="toggle-row">
        ${[['build', 'Auto-Hire', b.autoBuild, 'Kauft Mitarbeiter automatisch (Tech: Auto-Hire Skript).'], ['research', 'Auto-Learn', b.autoResearch, 'Lernt die günstigste Tech automatisch (Tech: Auto-Tutorials).'], ['expeditions', 'Auto-Freelance', b.autoExpeditions, 'Startet Aufträge automatisch (Tech: Auto-Freelance).'], ['projects', 'Auto-Deploy', b.autoProjects, 'Kauft Releases automatisch (Tech: Auto-Deploy).']].map(([key, label, unlocked, desc]) =>
          `<button class="btn sm ${state.auto[key] && unlocked ? 'good' : ''}" data-action="toggle" data-id="${key}" ${unlocked ? '' : 'disabled'} ${tt(label, desc, { requirement: unlocked ? '' : 'Noch nicht freigeschaltet.' })}>${unlocked ? (state.auto[key] ? getIcon('check') : '') : getIcon('lock')} ${label}</button>`).join('')}
      </div>
      ${devopsTargetBlock(b)}
      ${devopsReserveBlock()}
      ${devopsFocusBlock()}
      ${devopsUnlocked('profiles') ? '' : lockedRule('profiles')}
      <div class="row-between">
        <span class="muted small" ${tt('Konverter-Drossel', 'Begrenzt alle Konverter auf einen Anteil ihrer Kapazität – hilfreich, wenn sie zu viel Basisressourcen fressen.')}>Konverter-Drossel</span>
        <div class="seg">${[0.25, 0.5, 0.75, 1].map(v => `<button class="btn ${state.converterThrottle === v ? 'active' : ''}" data-action="set-converter-throttle" data-value="${v}">${Math.round(v * 100)}%</button>`).join('')}</div>
      </div>
    </div>
  </section>`;
}

function renderOverview() {
  const b = bonuses();
  const r = rates();
  const click = clickValue(b, r);
  const gain = prestigeGain();
  const isNew = state.stats.lifetime < 90 && totalBuildings() < 3;
  const anyAuto = b.autoBuild || b.autoResearch || b.autoExpeditions || b.autoProjects;

  return `
    <div class="overview-top">
      <section class="panel accent clicker">
        <div class="eyebrow" style="justify-self:start">Dein Schreibtisch</div>
        <button class="click-btn ${isNew ? 'pulse' : ''}" data-action="manual-click" ${tt('Code schreiben', 'Klick oder Leertaste. Jeder Klick gibt Code – später auch einen Anteil deiner Produktion.', { icon: getIcon('keyboard') + ' ' })}>
          ${getIcon('keyboard', 'click-icon')}
          <span>Code schreiben</span>
          <span class="click-sub">+<span data-live="click">${fmt(click)}</span> Code · Leertaste</span>
        </button>
        <div class="click-stats">
          <span>Klicks <strong>${fmt(state.stats.manualClicks || 0)}</strong></span>
          <span>Klick-Kraft <strong>×${fmt(b.clickPowerMult)}</strong></span>
          <span>Produktions-Anteil <strong>${Math.round((b.clickRateFraction || 0) * 100)}%</strong></span>
        </div>
        ${isNew ? `<div class="notice" style="text-align:left">${getIcon('help')}<div>Klick auf den Button, bis du 15 Code hast. Dann stell im Tab <strong>Team</strong> deinen ersten Praktikanten ein.</div></div>` : ''}
      </section>
      <div class="stack">
        ${renderQuestCard()}
        ${dailyUnlocked() ? renderRoundCard() : ''}
        <div class="kpis">
          ${kpi('Code / s', `<span class="res-scrap">${fmt(r.__produced?.scrap || 0)}</span>`, `netto ${fmtRate(r.scrap)}`)}
          ${kpi('Revenue / s', `<span class="res-energy">${fmt(r.__produced?.energy || 0)}</span>`, `netto ${fmtRate(r.energy)}`)}
          ${kpi('Team', fmt(totalBuildings()), `${techCount()} Techs · ${projectCount()} Releases`)}
          ${kpi('XP bei Refactor', gain > 0 ? `+${fmt(gain)}` : '–', gain > 0 ? `Run: ${fmt(runScrap())} Code` : `ab ${fmt(scrapForNextXp())} Code`, tt('Hard Refactor', 'Setzt den Run zurück und gibt XP für permanente Upgrades (Tab Prestige).'))}
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="stack" style="gap:14px">
        ${dailyUnlocked() ? renderDaily() : ''}
        <section class="panel">
          <div class="panel-head"><div><div class="eyebrow">Status</div><h3>${getIcon('zap')} Aktive Effekte</h3></div></div>
          ${renderActiveEffects()}
          <div style="margin-top:14px">
            <div class="eyebrow">Arbeitsmodus</div>
            <div class="toggle-row">${OPERATIONS_MODES.map(mode => `<button class="btn sm ${state.operationsMode === mode.id ? 'primary' : ''}" data-action="set-operations-mode" data-id="${mode.id}" ${tt(mode.name, mode.desc)}>${escapeHtml(mode.name)}</button>`).join('')}</div>
            <p class="muted small" style="margin-top:6px">${escapeHtml(OPERATIONS_MODES.find(m => m.id === state.operationsMode)?.desc || '')}</p>
          </div>
        </section>
        ${anyAuto || state.converterThrottle !== 1 || BUILDINGS.some(bd => bd.type === 'converter' && buildingCount(bd.id) > 0) || devopsVisible() ? renderDevops(b) : ''}
        <section class="panel">
          <div class="panel-head"><div><div class="eyebrow">Wirtschaft</div><h3>${getIcon('market')} Ressourcenfluss</h3></div></div>
          ${renderFlowTable()}
        </section>
      </div>
      <div class="stack" style="gap:14px">
        <section class="panel">
          <div class="panel-head"><div><div class="eyebrow">Boosts</div><h3>${getIcon('star')} Protokolle</h3><div class="sub">Temporäre Boosts mit Cooldown. Nur eines gleichzeitig.</div></div></div>
          <div class="stack">${renderProtocols()}</div>
        </section>
        <section class="panel">
          <div class="panel-head"><div><div class="eyebrow">Git Log</div><h3>${getIcon('codex')} Letzte Ereignisse</h3></div></div>
          <div class="log">${state.log.map(entry => `<div class="log-item"><span class="t">${new Date(entry.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span>${escapeHtml(entry.text)}</span></div>`).join('')}</div>
        </section>
      </div>
    </div>
  `;
}

// ═══════════════════════════ TEAM ═══════════════════════════
function buildingRow(def, b, bestId) {
  const owned = buildingCount(def.id);
  const unlocked = isBuildingUnlocked(def);
  const qty = state.buyAmount;
  const maxN = qty === 'max' && unlocked ? maxAffordable(def) : 0;
  const amount = qty === 'max' ? Math.max(1, maxN) : qty;
  const cost = calcBuildingCost(def, owned, amount);
  const affordable = unlocked && canAfford(cost);
  const single = calcNextBuildingCost(def);
  const icon = CATEGORY_ICONS[def.category] || 'components';
  const utilization = rates().__utilization?.[def.id];
  const starved = def.type === 'converter' && owned > 0 && utilization !== undefined && utilization < STARVED_UTILIZATION;

  if (!unlocked) {
    return `<div class="b-row locked" ${tt(def.name, def.desc, { meta: def.category, requirement: unlockReason(def) })}>
      <div class="b-icon">${getIcon('lock')}</div>
      <div><div class="b-name">${escapeHtml(def.name)}</div><div class="b-desc">${escapeHtml(def.desc)}</div></div>
      <div class="b-lock">${getIcon('lock')} ${escapeHtml(unlockReason(def))}</div>
      <div></div><div></div>
    </div>`;
  }

  const out = buildingOutputPerSecond(def, state, b);
  const inp = buildingInputPerSecond(def, state, b);
  const ms = milestoneMult(owned);
  const next = nextMilestone(owned);
  let flow = '';
  if (def.type === 'modifier') {
    flow = `<span class="lbl">Passiver Bonus${owned >= MODIFIER_CAP ? ' (Max-Effekt erreicht)' : ''}</span>`;
  } else {
    flow = Object.entries(out).map(([res, v]) => `<span class="out">+${fmt(v * Math.max(1, owned))} ${escapeHtml(RESOURCE_LABELS[res])}/s</span>`).join('')
      + Object.entries(inp).map(([res, v]) => `<span class="in">−${fmt(v * Math.max(1, owned))} ${escapeHtml(RESOURCE_LABELS[res])}/s</span>`).join('')
      + `<span class="lbl">${owned ? 'gesamt' : 'pro Stück'}${owned ? ` · ${Object.entries(out).map(([res, v]) => `+${fmt(v)}`).join(' ')} je` : ''}${starved ? ` · <span class="warn">läuft bei ${Math.round(utilization * 100)}%</span>` : ''}</span>`;
  }
  const milestone = def.type === 'modifier'
    ? `<div class="lbl"><span>Wirkt bis ${MODIFIER_CAP} Stück</span><span>${owned}/${MODIFIER_CAP}</span></div>${progress(owned, MODIFIER_CAP)}`
    : next
      ? `<div class="lbl"><span>×${ms * 2} bei ${next}</span><span>${owned}/${next}</span></div>${progress(owned, next)}`
      : `<div class="lbl"><span>Max-Meilenstein</span><span>×${ms}</span></div>${progress(1, 1, 'good')}`;
  const buyLabel = qty === 'max' ? `Max (${maxN})` : `+${qty}`;
  const sell = owned > 0 ? `<button class="btn xs ghost" data-action="sell-building" data-id="${def.id}" ${tt('Entlassen', `1× ${def.name} entlassen. 50% der letzten Kosten zurück.`)}>${getIcon('minus')}</button>` : '';
  const isNew = !seenBuildings.has(def.id);
  return `<div class="b-row ${affordable ? 'affordable' : ''} ${starved ? 'starved' : ''} ${isNew ? 'new' : ''}" ${tt(def.name, def.desc, {
    icon: getIcon(icon) + ' ',
    meta: `${def.category} · ${def.type === 'producer' ? 'Producer' : def.type === 'converter' ? 'Konverter' : 'Modifier'}`,
    sectionTitle: `Nächstes Stück`,
    sectionBody: ttCosts(single) + (def.type !== 'modifier' ? `<div class="tt-section"><div class="tt-section-title">Pro Stück</div><div class="tt-costs">${Object.entries(out).map(([res, v]) => `<div><span>${escapeHtml(RESOURCE_LABELS[res])}</span><span>+${fmt(v)}/s</span></div>`).join('')}${Object.entries(inp).map(([res, v]) => `<div><span>${escapeHtml(RESOURCE_LABELS[res])}</span><span>−${fmt(v)}/s</span></div>`).join('')}</div></div>` : '')
  })}>
    <div class="b-icon">${getIcon(icon, `res-${def.outputs && Object.keys(def.outputs)[0] || 'components'}`)}</div>
    <div>
      <div class="b-name">${escapeHtml(def.name)}<span class="b-count">×${fmt(owned)}</span>${isNew ? '<span class="badge accent">Neu</span>' : ''}${bestId === def.id ? `<span class="badge good" ${tt('Beste Investition', 'Bestes Verhältnis von Output zu Kosten unter allen freigeschalteten Gebäuden (nächster Meilenstein eingerechnet).')}>💡 Tipp</span>` : ''}${ms > 1 ? `<span class="badge accent">×${ms}</span>` : ''}${def.type === 'converter' ? '<span class="badge">Konverter</span>' : ''}</div>
      <div class="b-desc">${escapeHtml(def.desc)}</div>
    </div>
    <div class="b-flow">${flow}</div>
    <div class="b-milestone">${milestone}</div>
    <div class="b-actions">
      ${costChips(cost)}
      ${!affordable ? etaLabel(cost) : ''}
      <button class="btn sm ${affordable ? 'affordable' : ''}" data-action="buy-building" data-id="${def.id}" data-qty="${qty}" ${affordable ? '' : 'disabled'}>${buyLabel}</button>
      ${sell}
    </div>
  </div>`;
}

function renderBuildings() {
  const b = bonuses();
  const qty = state.buyAmount;
  initSeen();
  const fresh = newBuildings();
  // Nach ~4s Anzeige als gesehen markieren
  if (fresh.length) setTimeout(() => fresh.forEach(d => seenBuildings.add(d.id)), 4000);
  const bestId = bestInvestmentId(b);
  const seg = BUY_AMOUNTS.map(v => `<button class="btn ${qty === v ? 'active' : ''}" data-action="set-buy-amount" data-value="${v}">${buyAmountLabel(v)}</button>`).join('');
  const sections = CATEGORIES.map(cat => {
    const defs = BUILDINGS.filter(d => d.category === cat.id);
    const unlocked = defs.filter(isBuildingUnlocked);
    // Gesperrte Gebäude nur zeigen, wenn ihre Tech gerade erforschbar ist (nächster Schritt)
    const upcoming = defs.filter(d => !isBuildingUnlocked(d)).filter(d => {
      const techId = d.unlock.startsWith('tech:') ? d.unlock.split(':')[1] : null;
      const tech = techId ? getTech(techId) : null;
      return tech ? isTechUnlocked(tech) : false;
    });
    const hiddenCount = defs.length - unlocked.length - upcoming.length;
    if (!unlocked.length && !upcoming.length) return '';
    const owned = defs.reduce((a, d) => a + buildingCount(d.id), 0);
    return `<section class="panel"><details class="cat" data-cat="${escapeHtml(cat.id)}" open>
      <summary><div class="cat-head"><div><h3>${getIcon(cat.icon)} ${escapeHtml(cat.id)}</h3><div class="sub">${escapeHtml(cat.desc)} ${owned ? `· ${fmt(owned)} eingestellt` : ''}</div></div><span class="row"><span class="muted small">${unlocked.length}/${defs.length} freigeschaltet</span>${getIcon('chevron', 'chev')}</span></div></summary>
      <div class="rows" style="margin-top:8px">${[...unlocked, ...upcoming].map(d => buildingRow(d, b, bestId)).join('')}${hiddenCount > 0 ? `<div class="muted small" style="padding:4px 12px">+${hiddenCount} weitere durch Forschung.</div>` : ''}</div>
    </details></section>`;
  }).join('');

  return `
    <section class="panel tight">
      <div class="row-between">
        <div class="row" style="gap:14px">
          <div class="kpi" style="padding:6px 10px"><div class="kpi-label">Team</div><div class="kpi-value" style="font-size:0.95rem">${fmt(totalBuildings())}</div></div>
          <div class="kpi" style="padding:6px 10px" ${tt('Team-Synergie', '+0,2% Gesamtproduktion pro Mitarbeiter, max +200%.')}><div class="kpi-label">Synergie</div><div class="kpi-value" style="font-size:0.95rem">×${fmt(b.teamSynergy)}</div></div>
          <div class="kpi" style="padding:6px 10px" ${tt('Kostenfaktor', 'Alle Gebäudekosten werden damit multipliziert (Techs, Releases, Chronicle).')}><div class="kpi-label">Kosten</div><div class="kpi-value" style="font-size:0.95rem">×${fmt(b.buildingCostMult)}</div></div>
        </div>
        <div class="row"><span class="muted small">Kaufmenge</span><div class="seg">${seg}</div></div>
      </div>
    </section>
    ${sections}
  `;
}

// ═══════════════════════════ TECH ═══════════════════════════
function techUnlockChips(techId) {
  const chips = [];
  BUILDINGS.forEach(bd => { if (bd.unlock === 'tech:' + techId) chips.push(`<span class="badge">${getIcon(CATEGORY_ICONS[bd.category] || 'components')} ${escapeHtml(bd.name)}</span>`); });
  PROJECTS.forEach(p => { if (p.prereq.includes(techId)) chips.push(`<span class="badge">${getIcon('rocket')} ${escapeHtml(p.name)}</span>`); });
  PROTOCOLS.forEach(p => { if ((p.prereq || []).includes(techId)) chips.push(`<span class="badge">${getIcon('star')} ${escapeHtml(p.name)}</span>`); });
  TECHS.forEach(t => { if (t.prereq.includes(techId)) chips.push(`<span class="badge">${getIcon('tech')} ${escapeHtml(t.name)}</span>`); });
  return chips.join('');
}

// Faktor bis zum Ziel: ×2,5 · ×36 · ×1.950
function fmtFactor(f) {
  return f < 10 ? (Math.ceil(f * 10) / 10).toLocaleString('de-DE') : Math.ceil(f).toLocaleString('de-DE');
}

// Ziele einer Finanzierungsrunde als Fortschrittszeilen (Tech-, Prestige- und Roadmap-Tab).
// links: offene Ziele bekommen einen Button zum Tab, in dem man sie vorantreibt.
// XP-Ziele: Balken in Größenordnungen (goalFraction), dazu der Faktor, der noch fehlt.
// Restzeit einer Prognose: „ca. 7 h“, „ca. 2½ Tagen (etwa Do.)“
function fmtEta(ms, now = Date.now()) {
  if (ms < 3600e3) return 'unter einer Stunde';
  if (ms < 86400e3) return `ca. ${Math.round(ms / 3600e3)} h`;
  const halfDays = Math.round(ms / 43200e3) / 2;
  const whole = Math.floor(halfDays);
  const label = `${whole || ''}${halfDays % 1 ? '½' : ''}`;
  const weekday = new Date(now + ms).toLocaleDateString('de-AT', { weekday: 'short' });
  return `ca. ${label} ${halfDays === 1 ? 'Tag' : 'Tagen'} (etwa ${weekday})`;
}

// Zusatzzeilen unter dem XP-Ziel der laufenden Runde: Zwischenziel (Vorab-Tech) und Prognose aus dem bisherigen Tempo
function xpGoalNotes(target, done) {
  const preview = roundPreview();
  const notes = [];
  if (preview?.tech) {
    const name = escapeHtml(preview.tech.name);
    const learned = hasTech(preview.tech.id);
    if (preview.reached) {
      notes.push(`${getIcon('check')} Zwischenziel erreicht: <strong>${name}</strong> ${learned ? 'gelernt' : 'vorab freigeschaltet (Tab Tech)'}`);
    } else {
      const eta = xpEta(preview.xp);
      notes.push(`${getIcon('lock')} Zwischenziel bei halbem Balken (${fmt(preview.xp)} XP): <strong>${name}</strong> vorab${eta ? ` – ${fmtEta(eta)}` : ''}`);
    }
  }
  if (!done) {
    const growth = xpGrowthPerDay();
    const eta = xpEta(target);
    notes.push(eta
      ? `📈 Bei deinem Tempo (×${fmtFactor(growth)} pro Tag) ist das XP-Ziel in ${fmtEta(eta)} erreicht.`
      : '📈 Prognose folgt, sobald dein Tempo messbar ist (einige Stunden nach dem nächsten Refactor).');
  }
  return notes.map(n => `<div class="goal-note muted">${n}</div>`).join('');
}

function chapterGoalRows(chapter, { links = false } = {}) {
  const isCurrent = chapter === currentChapter();
  return `<div class="stack" style="gap:8px">${chapter.goals.map(g => {
    const [cur, target] = goalProgress(g);
    const done = cur >= target;
    const tab = goalTab(g);
    const link = links && !done && tab !== state.selectedTab ? ` <button class="btn xs" data-action="tab" data-tab="${tab}">Zum Tab</button>` : '';
    const factor = g.type === 'xpEarned' && !done && cur > 0
      ? ` · <span ${tt('Noch nötig', 'XP wachsen mit jedem Refactor um ein Vielfaches. Der Balken zählt deshalb Größenordnungen ab Rundenbeginn: Jede Verdopplung füllt gleich viel.')}>noch ×${fmtFactor(target / cur)}</span>`
      : '';
    const head = `<div class="row-between"><span>${getIcon(done ? 'check' : 'flag')} ${escapeHtml(goalLabel(g))}</span><span class="muted small mono">${fmt(Math.min(cur, target))} / ${fmt(target)}${factor}${link}</span></div>`;
    if (g.type !== 'xpEarned' || !isCurrent) return `<div>${head}${progress(goalFraction(g), 1, done ? 'thin good' : 'thin')}</div>`;
    // XP-Ziel der laufenden Runde: Balken mit Markierung fürs Zwischenziel, darunter Zwischenziel und Prognose
    const pct = clamp(goalFraction(g) * 100, 0, 100);
    const preview = roundPreview();
    const tick = preview ? `<i class="mid-tick ${preview.reached ? 'done' : ''}" style="left:50%" ${tt('Zwischenziel', `Bei halbem Balken wird ${preview.tech?.name || 'eine Tech der nächsten Runde'} vorab freigeschaltet.`)}></i>` : '';
    return `<div>${head}<div class="progress thin xp-bar ${done ? 'good' : ''}"><span style="width:${pct.toFixed(1)}%"></span>${tick}</div>${xpGoalNotes(target, done)}</div>`;
  }).join('')}</div>`;
}

// ═══════════════════════════ ROADMAP & LABOR ═══════════════════════════
function fmtHours(ms) {
  return ms >= 3600e3 ? `${Math.round(ms / 360e3) / 10} h` : `${Math.max(1, Math.ceil(ms / 60e3))} min`;
}

function labCard(def) {
  const status = labStatus(def);
  const run = labRunning(def.id);
  const now = Date.now();
  const tags = [
    def.key ? `<span class="badge accent" ${tt('Rundenziel', `Schlüsselprojekt der Runde ${CHAPTERS[def.chapter]?.name || ''}.`)}>${getIcon('flag')} Rundenziel</span>` : '',
    def.repeatable ? `<span class="badge">Stufe ${labLevel(def.id)}</span>` : '',
    def.label ? `<span class="badge good">${escapeHtml(def.label)}</span>` : ''
  ].join('');
  const queueTip = 'Startet automatisch, sobald ein laufendes Projekt fertig ist – auch offline. Das fertige wird dabei abgeholt. Bezahlt wird jetzt, Abbrechen erstattet alles.';
  // „Danach nochmal“ für laufende wiederholbare Projekte (nächste Stufe)
  const againBtn = () => {
    if (!def.repeatable || labQueued(def.id)) return '';
    const can = canQueueLab(def.id);
    return `<button class="btn xs" data-action="lab-queue" data-id="${def.id}" ${can ? '' : 'disabled'} ${tt('Danach nochmal', `${queueTip} Kosten: ${fmtCost(labQueueCost(def))}.`)}>Danach nochmal</button>`;
  };
  const queuedBadge = () => {
    const i = labQueue().findIndex(q => q.id === def.id);
    return i < 0 ? '' : `<span class="badge accent">${getIcon('time')} Geplant · Platz ${i + 1}</span><button class="btn xs" data-action="lab-unqueue" data-id="${def.id}" ${tt('Aus der Planung nehmen', 'Die Kosten werden voll erstattet.')}>Abbrechen</button>`;
  };
  let foot;
  if (status === 'ready') {
    foot = `<span class="badge good">${getIcon('check')} Fertig</span>${queuedBadge()}<button class="btn sm primary" data-action="lab-claim" data-id="${def.id}">Abholen</button>`;
  } else if (status === 'running') {
    foot = `<div class="sprint-progress">${progress(now - run.startedAt, run.endsAt - run.startedAt, 'good')}<div class="row-between"><span class="muted small mono">noch ${fmtSec((run.endsAt - now) / 1000)}</span><span class="row">${queuedBadge() || againBtn()}</span></div></div>`;
  } else if (status === 'queued') {
    foot = `<div class="row-between" style="width:100%">${queuedBadge()}</div>`;
  } else if (status === 'locked') {
    foot = `<span class="badge">${getIcon('lock')} Ab ${escapeHtml(CHAPTERS[def.chapter]?.name || '?')}</span>`;
  } else if (labFreeSlots() <= 0) {
    // Alle Slots belegt: einplanen statt starten
    const cost = labQueueCost(def);
    const can = canQueueLab(def.id);
    const reason = labQueueFree() <= 0 ? 'Warteschlange voll – je Slot ein Folgeprojekt.' : !canAfford(cost) ? 'Nicht genug Hype bzw. Legacy Code.' : queueTip;
    foot = `<div class="stack" style="gap:6px;width:100%">${costChips(cost)}<div class="row-between"><span class="muted small">${getIcon('time')} ${fmtHours(labDurationMs(def))}</span><button class="btn sm ${can ? 'primary' : ''}" data-action="lab-queue" data-id="${def.id}" ${can ? '' : 'disabled'} ${tt('Einplanen', reason)}>Einplanen</button></div></div>`;
  } else {
    const cost = labCost(def);
    const can = canStartLab(def.id);
    const reason = !canAfford(cost) ? 'Nicht genug Hype bzw. Legacy Code.' : '';
    foot = `<div class="stack" style="gap:6px;width:100%">${costChips(cost)}<div class="row-between"><span class="muted small">${getIcon('time')} ${fmtHours(labDurationMs(def))}</span><button class="btn sm ${can ? 'primary' : ''}" data-action="lab-start" data-id="${def.id}" ${can ? '' : 'disabled'} ${reason ? tt('Labor', reason) : ''}>Starten</button></div></div>`;
  }
  return `<article class="item ${status === 'ready' ? 'affordable' : ''} ${status === 'locked' ? 'locked' : ''}">
    <div class="item-head"><strong>${getIcon('research')} ${escapeHtml(def.name)}</strong></div>
    <p>${escapeHtml(def.desc)}</p>
    <div class="tag-list">${tags}</div>
    <div class="item-foot">${foot}</div>
  </article>`;
}

function renderLab() {
  if (!labUnlocked()) return `<section class="panel">${emptyState('lock', 'Labor gesperrt', 'Das R&D-Labor öffnet mit deinem ersten Hard Refactor.')}</section>`;
  const cur = chapterIndex();
  const order = { ready: 0, running: 1, queued: 2, available: 3, locked: 4 };
  const visible = LAB_PROJECTS
    .filter(def => { const st = labStatus(def); return st !== 'done' && st !== 'skipped' && (st !== 'locked' || (def.chapter === cur + 1 && !def.mandate && !def.unlockMandate)); })
    .sort((a, z) => order[labStatus(a)] - order[labStatus(z)] || Number(!!z.key) - Number(!!a.key) || a.chapter - z.chapter);
  const done = LAB_PROJECTS.filter(def => labStatus(def) === 'done');
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">R&amp;D-Labor</div><h3>${getIcon('research')} Projekte</h3><div class="sub">Projekte laufen in Echtzeit weiter, auch offline. Starte sie, bevor du gehst, und hol sie beim nächsten Besuch ab. Sind alle Slots belegt, plane je Slot ein Folgeprojekt ein – es startet automatisch, sobald eins fertig ist. Daily Standup und Kaffee „Überstunden“ machen sie schneller. Kosten: Minuten deiner Produktion, höchstens die Hälfte des Vorrats.</div></div><span class="meta">${(state.lab?.running || []).length}/${labSlots()} Slots belegt${labQueue().length ? ` · ${labQueue().length} geplant` : ""}</span></div>
    <div class="grid-auto-sm">${visible.map(labCard).join('')}</div>
    ${done.length ? `<div class="eyebrow" style="margin-top:14px">Abgeschlossen</div><div class="tag-list">${done.map(def => `<span class="chip done" ${tt(def.name, def.label || def.desc)}>${getIcon('check')} ${escapeHtml(def.name)}</span>`).join('')}</div>` : ''}
  </section>`;
}

// ═══════════════════════════ POSTFACH (engine/mail.js) ═══════════════════════════
function mailCard(item) {
  const def = getMail(item.id);
  if (!def) return '';
  const who = MAIL_SENDERS[def.from] || { name: def.from, role: '', avatar: '✉️' };
  const when = new Date(item.at).toLocaleString('de-AT', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  let answer = '';
  if (def.choices?.length && item.choice === null) {
    answer = `<div class="toggle-row" style="margin-top:8px">${def.choices.map((c, i) => `<button class="btn sm ${i === 0 ? 'primary' : ''}" data-action="mail-answer" data-id="${def.id}" data-index="${i}" ${tt(c.label, mailEffectLabel(c))}>${escapeHtml(c.label)}</button>`).join('')}</div>`;
  } else if (def.choices?.length) {
    const c = def.choices[item.choice];
    answer = `<p class="muted small" style="margin-top:8px">${getIcon('check')} ${escapeHtml(c.label)}${c.reply ? ` – ${escapeHtml(c.reply)}` : ''}</p>`;
  }
  return `<article class="item ${item.read ? '' : 'affordable'}">
    <div class="item-head"><strong>${who.avatar} ${escapeHtml(def.subject)}</strong><span class="badge">${escapeHtml(who.name)}${who.role ? ` · ${escapeHtml(who.role)}` : ''}</span></div>
    <p class="muted small">${escapeHtml(when)}</p>
    <p>${escapeHtml(def.body)}</p>
    ${answer}
  </article>`;
}

function renderMail() {
  // Neueste zuerst; gleiche Zeit (still archivierte Mails eines alten Spielstands) → spätere Geschichte zuerst
  const order = id => MAILS.findIndex(m => m.id === id);
  const inbox = [...mailInbox()].sort((a, z) => (z.at - a.at) || (order(z.id) - order(a.id)));
  const open = mailOpenDecisions();
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Postfach</div><h3>${getIcon('mail')} Nachrichten</h3><div class="sub">Das Team, dein Business Angel und später der Aufsichtsrat melden sich bei wichtigen Momenten. Manche Mails wollen eine Entscheidung – sie warten, bis du antwortest.</div></div><span class="meta">${inbox.length} Mails${open ? ` · ${open} offen` : ''}</span></div>
    ${inbox.length ? `<div class="stack">${inbox.map(mailCard).join('')}</div>` : emptyState('mail', 'Noch keine Post', 'Die erste Mail kommt gleich – Lena tippt schon.')}
  </section>`;
}

// ═══════════════════════════ COMMUNITY (Wochenwertung + Open-Source-Projekt) ═══════════════════════════
const pctText = (v) => `${Math.round(v * 100)} %`;
const dayMonth = (id) => { const [, m, d] = String(id).split('-'); return `${d}.${m}.`; };
function weeklyValueText(category, value) {
  if (category === 'growth') return `+${pctText(value)}`;
  if (category === 'sprint') return pctText(value);
  return `${value.toFixed(1)} h/Slot-Tag`;
}
function fmtUntil(ms) {
  const s = Math.max(0, ms / 1000);
  const days = Math.floor(s / 86400);
  return days >= 1 ? `${days} T ${Math.floor((s % 86400) / 3600)} h` : fmtSec(s);
}

function rankingRows(category, rows) {
  if (!rows?.length) return '<p class="muted small">Noch keine Werte in dieser Woche.</p>';
  const me = AstraforgeAPI.username;
  return `<div class="stack" style="gap:4px">${rows.slice(0, 8).map((r, i) => `<div class="lb-row${r.username === me ? ' lb-me' : ''}"><span class="rank">#${i + 1}</span><strong class="truncate">${escapeHtml(r.username)}</strong><span class="mono small">${weeklyValueText(category, r.value)}</span></div>`).join('')}</div>`;
}

// Wochen-Sprint der laufenden Woche: Handicap, Normalwert, eigener Bestwert, Start – im Community-Tab und oben im
// Sprints-Panel (compact)
function weeklySprintCard(compact = false) {
  const def = weeklySprintNow();
  if (!def) return '';
  const status = challengeStatus(def);
  const par = normalPar();
  const best = weeklyBest();
  const attempts = weeklyAttempts();
  let foot;
  if (status === 'active') {
    foot = `<span class="muted small mono">läuft · noch ${fmtSec(challengeTimeLeft(def) / 1000)} · ${fmt(runScrap())} Code</span><button class="btn xs danger" data-action="sprint-abort">Abbrechen</button>`;
  } else if (status === 'locked') {
    foot = `<span class="badge">${getIcon('lock')} ${(state.stats.prestigeCount || 0) < 1 ? 'Ab dem ersten Hard Refactor' : 'Erst einen normalen Run 30 Minuten aktiv spielen'}</span>`;
  } else if (!AstraforgeAPI.isLoggedIn()) {
    foot = '<span class="muted small">Zählt für die Wochenwertung – dafür einloggen.</span>';
  } else {
    foot = `<span class="muted small">${status === 'busy' ? 'Ein anderer Sprint läuft.' : 'Startet einen neuen Run.'}</span><button class="btn sm ${status === 'ready' ? 'primary' : ''}" data-action="sprint-start" data-id="${def.id}" ${status === 'ready' ? '' : 'disabled'}>Wochen-Sprint starten</button>`;
  }
  return `<article class="item sprint ${status === 'active' ? 'active' : ''}">
    <div class="item-head"><strong>${getIcon(def.icon)} ${escapeHtml(def.name)}</strong>${status === 'active' ? '<span class="badge accent">Läuft</span>' : `<span class="badge">${attempts} Versuch${attempts === 1 ? '' : 'e'}</span>`}</div>
    <p>${escapeHtml(compact ? 'Jede Woche ein neues Handicap, 30 Minuten. Gewertet: dein Code bei Minute 30 gegen deinen Normalwert.' : `${def.desc} 30 Minuten Zeit; gewertet wird dein Code bei Minute 30 gegen deinen Normalwert. Beliebig oft – der beste Versuch der Woche zählt.`)}</p>
    <div class="tag-list"><span class="badge warn" ${tt('Handicap dieser Woche', def.desc)}>${getIcon('warning')} ${escapeHtml(def.modLabel)}</span><span class="badge" ${tt('Normalwert', 'Dein bester Code bei Minute 30 aus den letzten 5 normalen Runs. Gemessen wird nur, wenn du bei Minute 30 online warst.')}>${getIcon('flag')} Normal: ${par > 0 ? fmt(par) : '–'}</span><span class="badge good">${getIcon('star')} Bestwert: ${best > 0 ? pctText(best) : '–'}</span></div>
    <div class="item-foot">${foot}</div>
  </article>`;
}

function communityProjectPanel(data) {
  const p = data.project;
  const loggedIn = !!data.me && AstraforgeAPI.isLoggedIn();
  const done = p.goal > 0 ? (p.progress / p.goal) * 100 : 0;
  const milestones = [25, 50, 75, 100].map(m => `<span class="badge ${done >= m ? 'good' : ''}">${done >= m ? getIcon('check') : ''} ${m} % · ${m < 100 ? 'Schub' : '+3 %'}</span>`).join('');
  const me = AstraforgeAPI.username;
  const contributors = p.contributors.length
    ? p.contributors.map(c => `<span class="badge${c.username === me ? ' accent' : ''}">${escapeHtml(c.username)} · ${fmt(c.packages)}</span>`).join('')
    : '<span class="muted small">Noch niemand – mach den Anfang!</span>';
  const pending = pendingContributions().length;
  const buttons = PACKAGE_TYPES.map(t => {
    const cost = packageCost(t.id);
    const block = loggedIn ? contributionBlock(t.id, data) : 'Nur mit Account.';
    const costText = cost ? Object.entries(cost).map(([res, amt]) => `${resIcon(res)} ${fmt(amt)}`).join(' ') : '–';
    return `<button class="btn sm ${block ? '' : 'primary'}" data-action="community-contribute" data-id="${t.id}" ${block ? 'disabled' : ''} ${tt(t.name, `${t.desc} Kostet 15 Minuten deiner ${RESOURCE_LABELS[t.res]}-Produktion (höchstens die Hälfte des Vorrats).`, { meta: block || 'Zählt als 1 Paket' })}>${escapeHtml(t.name)} · ${costText}</button>`;
  }).join('');
  const quotaLine = loggedIn
    ? `${fmt(freeQuota(data))} von ${fmt(data.me.quotaMax)} Paketen frei${data.me.nextQuotaAt ? ` · +3 in ${fmtUntil(data.me.nextQuotaAt - Date.now())}` : ' · Kontingent voll'}${pending ? ` · ${pending} wird gebucht …` : ''}`
    : 'Zum Mitmachen einloggen (Tab Account).';
  const doneCount = data.projectsDone || 0;
  const bonusLine = state.community?.contributor
    ? `Dein Community-Bonus: +${Math.round(doneCount * COMMUNITY_BONUS_PER_PROJECT * 100)} % Gesamtproduktion (${doneCount} fertige${doneCount === 1 ? 's' : ''} Projekt${doneCount === 1 ? '' : 'e'}).`
    : `Mit deinem ersten Paket gilt der Bonus aller fertigen Projekte: +3 % je Projekt${doneCount ? `, aktuell +${doneCount * 3} %` : ''}.`;
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Open-Source-Projekt</div><h3>${getIcon('community')} ${escapeHtml(p.name)}</h3><div class="sub">${escapeHtml(p.desc)}</div></div><span class="meta">${fmt(p.progress)} / ${fmt(p.goal)} Pakete</span></div>
    ${progress(p.progress, p.goal, 'good')}
    <div class="tag-list" style="margin-top:8px">${milestones}</div>
    <div class="eyebrow" style="margin-top:12px">Mitwirkende</div>
    <div class="tag-list">${contributors}</div>
    <div class="eyebrow" style="margin-top:12px">Paket beitragen</div>
    <div class="toggle-row">${buttons}</div>
    <p class="muted small" style="margin-top:6px">${quotaLine}</p>
    <div class="notice" style="margin-top:10px">${getIcon('star')}<div>${bonusLine} Bei 25, 50 und 75 % bekommen alle Beteiligten einen Community-Schub (Gesamt ×2 für 20 min). Keine Frist – das Projekt wartet auf euch.</div></div>
  </section>`;
}

function honorBoard(awards) {
  if (!awards?.length) return emptyState('trophy', 'Noch keine Abzeichen', 'Die erste Wertung endet am Sonntag um Mitternacht.');
  const weeks = [...new Set(awards.map(a => a.week))];
  return `<div class="stack" style="gap:4px">${weeks.map(w => {
    const rows = awards.filter(a => a.week === w);
    const parts = WEEKLY_CATEGORIES.map(c => {
      const winners = rows.filter(a => a.category === c.id);
      return winners.length ? `${getIcon(c.icon)} ${winners.map(a => escapeHtml(a.username)).join(', ')} <span class="muted mono small">${weeklyValueText(c.id, winners[0].value)}</span>` : '';
    }).filter(Boolean);
    return `<div class="honor-row"><span class="mono muted small">ab ${dayMonth(w)}</span><span>${parts.join(' · ')}</span></div>`;
  }).join('')}</div>`;
}

function renderCommunity() {
  const data = state.cache?.community;
  if (!data?.project) {
    return `<section class="panel">${state.cache?.communityError
      ? emptyState('community', 'Community gerade nicht erreichbar', 'Der Server antwortet nicht – gleich nochmal versuchen.')
      : emptyState('community', 'Lade Community …', 'Einen Moment.')}</section>`;
  }
  const loggedIn = !!data.me && AstraforgeAPI.isLoggedIn();
  const guest = loggedIn ? '' : `<div class="notice" style="margin-bottom:12px">${getIcon('account')}<div><strong>Mitmachen mit Account.</strong> Wochenwertung und Open-Source-Projekt zählen nur eingeloggt.</div><button class="btn sm" data-action="tab" data-tab="account">Zum Account</button></div>`;
  const cards = WEEKLY_CATEGORIES.map(c => `<article class="item">
      <div class="item-head"><strong>${getIcon(c.icon)} ${escapeHtml(c.name)}</strong></div>
      <p class="muted small">${escapeHtml(c.desc)}</p>
      ${rankingRows(c.id, data.ranking?.[c.id])}
    </article>`).join('');
  const completed = data.completed?.length
    ? `<div class="stack" style="gap:4px">${data.completed.map(p => `<div class="lb-row"><span class="rank">${getIcon('check')}</span><strong class="truncate">${escapeHtml(p.name)}</strong><span class="muted small">${fmt(p.contributors)} Mitwirkende · ${new Date(p.completedAt).toLocaleDateString('de-DE')}</span></div>`).join('')}</div>`
    : '<p class="muted small">Noch kein Projekt fertig – das erste ist in Arbeit.</p>';
  return `${guest}
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Wochenwertung · Woche ab ${dayMonth(data.week.id)}</div><h3>${getIcon('trophy')} Wer legt diese Woche am meisten zu?</h3><div class="sub">Drei Wertungen, jede relativ zum eigenen Stand – es zählt dein Fortschritt, nicht dein Vorsprung. Wer eine Kategorie gewinnt, bekommt ein Abzeichen. Neue Runde jeden Montag um 00:00.</div></div><span class="meta">noch ${fmtUntil(data.week.end - Date.now())}${loggedIn ? ` · ${fmt(data.me.badges)} Abzeichen` : ''}</span></div>
      <div class="grid-3">${cards}</div>
      <div style="margin-top:12px">${weeklySprintCard()}</div>
    </section>
    ${communityProjectPanel(data)}
    <div class="grid-2">
      <section class="panel">
        <div class="panel-head"><div><div class="eyebrow">Ehrentafel</div><h3>${getIcon('trophy')} Abzeichen der letzten Wochen</h3></div></div>
        ${honorBoard(data.awards)}
      </section>
      <section class="panel">
        <div class="panel-head"><div><div class="eyebrow">Open Source</div><h3>${getIcon('check')} Fertige Projekte</h3></div><span class="meta">${fmt(data.projectsDone || 0)}</span></div>
        ${completed}
      </section>
    </div>`;
}

// ═══════════════════════════ AUFSICHTSRAT (Vorstandsmandate) ═══════════════════════════
function mandateStepRow(def, step) {
  const done = mandateStepDone(def.id, step);
  let detail = 'erledigt';
  let action = '';
  if (!done && step === 'lab') {
    const lp = getLabProject(def.lab);
    const st = labStatus(lp);
    const run = labRunning(lp.id);
    detail = st === 'running' ? `läuft, noch ${fmtSec((run.endsAt - Date.now()) / 1000)}` : st === 'ready' ? 'fertig, unten im Labor abholen'
      : st === 'queued' ? 'im Labor eingeplant' : `${lp.name} · ${fmtHours(labDurationMs(lp))} im Labor (unten)`;
  } else if (!done && step === 'sprint') {
    const sp = getChallenge(def.sprint);
    const status = challengeStatus(sp);
    const [cur, target] = challengeProgress(sp);
    detail = status === 'active' ? `läuft: ${fmt(cur)} / ${fmt(target)} Code` : `${sp.name}: ${fmt(mandateSprintGoal(def.id))} Code · ${sp.modLabel}`;
    if (status === 'ready') action = `<button class="btn xs primary" data-action="sprint-start" data-id="${sp.id}">Sprint starten</button>`;
    if (status === 'busy') action = '<span class="muted small">erst den laufenden Sprint beenden</span>';
  } else if (!done && step === 'release') {
    // Budget: überlebt Refactors, Einzahlung höchstens die Hälfte des Vorrats
    const target = mandateBudgetTarget();
    const paid = mandateBudget(def.id);
    const pay = mandateDepositPreview(def.id);
    detail = `${def.release.name} · Budget ${Object.entries(target).map(([res, amt]) => `${fmt(paid[res] || 0)} / ${fmt(amt)} ${RESOURCE_LABELS[res] || res}`).join(' · ')}`;
    const can = canDepositMandate(def.id);
    action = `<button class="btn xs ${can ? 'primary' : ''}" data-action="mandate-deposit" data-id="${def.id}" ${can ? '' : 'disabled'} ${tt('Einzahlen', `Zahlt höchstens die Hälfte deines Vorrats ein, jetzt: ${fmtCost(pay)}. Bei jedem Refactor fließt der übrige Hype und Legacy Code automatisch ins Budget. Es bleibt über Refactors erhalten; ist es voll, steht das Release.`)}>Einzahlen</button>`;
  }
  const bar = !done && step === 'release'
    ? progress(Object.entries(mandateBudgetTarget()).reduce((sum, [res, amt]) => sum + Math.min(1, (mandateBudget(def.id)[res] || 0) / amt), 0), Object.keys(mandateBudgetTarget()).length, 'thin')
    : '';
  return `<div><div class="row-between"><span>${getIcon(done ? 'check' : 'flag')} ${escapeHtml(MANDATE_STEP_LABELS[step])} <span class="muted small">${escapeHtml(detail)}</span></span><span>${action}</span></div>${bar}</div>`;
}

function mandateCard(def) {
  const active = state.mandates?.active === def.id;
  const avail = mandateAvailable(def.id);
  const sprintRunning = !!getChallenge(state.challenge)?.mandate;
  const stepsDone = MANDATE_STEPS.filter(st => mandateStepDone(def.id, st)).length;
  const reward = mandateUnlocked(def.id) ? 'Gesamt ×1,15 für immer' : def.rewardLabel;
  const foot = active ? '<span class="badge accent">Aktiv</span>'
    : avail ? `<button class="btn sm primary" data-action="mandate-select" data-id="${def.id}" ${sprintRunning ? `disabled ${tt('Mandat wechseln', 'Erst den laufenden Vorstands-Sprint beenden.')}` : ''}>${activeMandate() ? 'Wechseln' : 'Übernehmen'}</button>`
    : `<span class="badge">${getIcon('lock')} Erst alle Mandate dieser Stufe</span>`;
  return `<article class="item ${active ? 'affordable' : ''} ${!avail && !active ? 'locked' : ''}">
    <div class="item-head"><strong>${getIcon(def.icon)} ${escapeHtml(def.name)}</strong><span class="badge">Stufe ${mandateLevel(def.id) + 1}</span></div>
    <p>${escapeHtml(def.desc)}</p>
    <div class="tag-list"><span class="badge good">${escapeHtml(reward)}</span></div>
    ${active ? `<div class="stack" style="gap:6px;margin-top:8px">${MANDATE_STEPS.map(st => mandateStepRow(def, st)).join('')}</div>` : `<p class="muted small">${stepsDone}/${MANDATE_STEPS.length} Schritte</p>`}
    <div class="item-foot"><span></span>${foot}</div>
  </article>`;
}

// Kurzstatus für die Rundenkarte im Büro
function boardStatusText() {
  if (!mandatesUnlocked()) return 'Alle Runden geschafft';
  const m = activeMandate();
  if (!m) return 'Aufsichtsrat: Mandat wählen (Roadmap)';
  return `Mandat ${m.name}: ${MANDATE_STEPS.filter(st => mandateStepDone(m.id, st)).length}/${MANDATE_STEPS.length} Schritte`;
}

function renderBoard() {
  if (!mandatesUnlocked()) return '';
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Aufsichtsrat</div><h3>${getIcon('flag')} Vorstandsmandate</h3><div class="sub">Immer ein Mandat aktiv, die Reihenfolge wählst du. Jedes Mandat: ein Labor-Projekt, ein Vorstands-Sprint (Ziel: ein Teil deines Rekord-Runs) und ein Release. Wechseln geht jederzeit, der Fortschritt bleibt. Sind alle drei erfüllt, kommen sie als nächste Stufe wieder.</div></div><span class="meta">${mandatesCompleted()} erfüllt</span></div>
    <div class="grid-auto-sm">${MANDATES.map(mandateCard).join('')}</div>
  </section>`;
}

function renderRoadmap() {
  const idx = chapterIndex();
  const current = currentChapter();
  const next = nextChapter();
  const reachedAt = state.roadmap?.reachedAt || [];
  const labDone = (state.lab?.done || []).length + Object.values(state.lab?.levels || {}).reduce((a, n) => a + n, 0);
  const timeline = CHAPTERS.map((c, i) => {
    const status = i < idx ? 'done' : i === idx ? 'current' : 'locked';
    const when = i > 0 && reachedAt[i] ? ` · ${new Date(reachedAt[i]).toLocaleDateString('de-AT')}` : '';
    return `<article class="item ${status === 'done' ? 'done' : status === 'locked' ? 'locked' : 'affordable'}">
      <div class="item-head"><strong>${getIcon(status === 'done' ? 'check' : status === 'current' ? 'flag' : 'lock')} ${escapeHtml(c.name)}</strong><span class="badge ${status === 'current' ? 'accent' : ''}">Runde ${i + 1}${when}</span></div>
      <p>${escapeHtml(c.desc)}</p>
      <div class="tag-list">${(c.unlocks || []).map(u => `<span class="badge">${escapeHtml(u)}</span>`).join('')}${c.rewardLabel ? `<span class="badge good" ${tt('Belohnung', 'Gilt für immer, sobald die Runde abgeschlossen ist.')}>${getIcon('star')} ${escapeHtml(c.rewardLabel)}</span>` : ''}</div>
    </article>`;
  }).join('');
  return `
    <section class="panel tight"><div class="kpis">
      ${kpi('Runde', escapeHtml(current.name), `${idx + 1} von ${CHAPTERS.length}`)}
      ${kpi('XP verdient', fmt(state.stats.xpEarned || 0), 'über alle Refactors')}
      ${kpi('Labor', labUnlocked() ? `${(state.lab?.running || []).length}/${labSlots()}` : '–', labUnlocked() ? 'Slots belegt' : 'ab dem ersten Refactor')}
      ${kpi('Projekte', fmt(labDone), 'im Labor abgeschlossen')}
    </div></section>
    <section class="panel accent">
      <div class="panel-head"><div><div class="eyebrow">Aktuelle Runde</div><h3>${getIcon('flag')} ${escapeHtml(current.name)}</h3><div class="sub">${escapeHtml(current.desc)}</div></div>${current.rewardLabel ? `<span class="meta">Belohnung: ${escapeHtml(current.rewardLabel)}</span>` : ''}</div>
      ${next && current.goals.length
        ? `<p class="muted small" style="margin-bottom:10px">Erfülle alle Ziele, dann beginnt <strong>${escapeHtml(next.name)}</strong>.</p>${chapterGoalRows(current, { links: true })}`
        : `<p class="muted small">Alle Runden geschafft. Der Aufsichtsrat wartet mit drei Vorstandsmandaten.</p>`}
    </section>
    ${renderBoard()}
    ${renderLab()}
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Zeitleiste</div><h3>${getIcon('time')} Vom Keller an die Börse</h3></div><span class="meta">${idx}/${CHAPTERS.length - 1} abgeschlossen</span></div>
      <div class="grid-auto-sm">${timeline}</div>
    </section>`;
}

// Kompakte Karte im Büro: Runde, Zielstand, Labor
function renderRoundCard() {
  const current = currentChapter();
  const next = nextChapter();
  const doneGoals = current.goals.filter(g => { const [cur, target] = goalProgress(g); return cur >= target; }).length;
  const ready = labReady().length;
  const now = Date.now();
  const running = (state.lab?.running || []).filter(r => r.endsAt > now);
  const labText = !labUnlocked() ? 'Labor ab dem ersten Refactor'
    : ready ? `${ready} Labor-Projekt${ready > 1 ? 'e' : ''} fertig`
    : labFreeSlots() > 0 ? `${labFreeSlots()} Labor-Slot${labFreeSlots() > 1 ? 's' : ''} frei`
    : `Labor fertig in ${fmtSec((Math.min(...running.map(r => r.endsAt)) - now) / 1000)}`;
  const highlight = ready > 0 || (labUnlocked() && labFreeSlots() > 0);
  return `<section class="panel">
    <div class="row-between"><div class="eyebrow">Finanzierungsrunde · ${escapeHtml(current.name)}</div><span class="badge ${highlight ? 'accent' : ''}">${getIcon('research')} ${escapeHtml(labText)}</span></div>
    <div class="row-between" style="margin-top:8px"><span class="muted small">${next && current.goals.length ? `Ziele für ${escapeHtml(next.name)}: ${doneGoals}/${current.goals.length}` : boardStatusText()}</span><button class="btn xs ${ready ? 'primary' : ''}" data-action="tab" data-tab="roadmap">Zur Roadmap</button></div>
    ${next && current.goals.length ? progress(doneGoals, current.goals.length, 'thin') : ''}
  </section>`;
}

// Tech-Stufe, die erst eine spätere Finanzierungsrunde freischaltet
// Tech-Baum der Runde komplett: sagen, wie es weitergeht – neue Techs kommen erst mit der nächsten Runde, und die
// braucht XP aus Refactors (sonst wartet man vor einem leeren Baum)
function treeDonePanel() {
  const next = nextChapter();
  const open = currentChapter().goals.filter(g => !goalDone(g)).map(g => escapeHtml(goalLabel(g)));
  const gain = prestigeGain();
  return `<section class="panel accent">
    <div class="panel-head"><div><div class="eyebrow">Tech-Baum</div><h3>🌳 Alles gelernt, was diese Runde hergibt</h3>
      <div class="sub">Neue Techs kommen mit ${next ? `der Finanzierungsrunde <strong>${escapeHtml(next.name)}</strong>` : 'der nächsten Runde'}.${open.length ? ` Dafür fehlt noch: ${open.join(' · ')}.` : ''}
      XP gibt es nur beim Hard Refactor${gain > 0 ? ` – dein nächster bringt gerade <strong>+${fmt(gain)} XP</strong> (bisher ${fmt(state.stats.xpEarned || 0)} verdient)` : ''}. Danach XP in Upgrades stecken und wieder hochfahren – jeder Durchgang geht schneller.</div></div></div>
    <div class="toggle-row"><button class="btn primary sm" data-action="tab" data-tab="prestige">Zum Refactor</button><button class="btn sm" data-action="tab" data-tab="roadmap">Zur Roadmap</button></div>
  </section>`;
}

function lockedTierPanel(tier) {
  const target = CHAPTERS[tier.chapter];
  const current = currentChapter();
  const direct = tier.chapter === chapterIndex() + 1;
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Stufe ${tier.tier}</div><h3>${getIcon('lock')} ${escapeHtml(tier.name)}</h3><div class="sub">${escapeHtml(tier.desc)}</div></div><span class="meta">ab ${escapeHtml(target?.name || '?')}</span></div>
    <p class="muted small" style="margin-bottom:10px">Diese Stufe kommt mit der Finanzierungsrunde <strong>${escapeHtml(target?.name || '?')}</strong>.${direct ? ` Dafür brauchst du in der aktuellen Runde ${escapeHtml(current.name)}:` : ''}</p>
    ${direct ? chapterGoalRows(current) : ''}
  </section>`;
}

function renderRoundPanel() {
  const current = currentChapter();
  const next = nextChapter();
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Finanzierungsrunde</div><h3>${getIcon('flag')} ${escapeHtml(current.name)}</h3><div class="sub">${escapeHtml(current.desc)}</div></div><span class="meta">Runde ${chapterIndex() + 1}/${CHAPTERS.length}</span></div>
    ${next && current.goals.length
      ? `<p class="muted small" style="margin-bottom:10px">Nächste Runde: <strong>${escapeHtml(next.name)}</strong> – ${escapeHtml(next.desc)}</p>${chapterGoalRows(current)}`
      : '<p class="muted small">Weitere Runden folgen.</p>'}
  </section>`;
}

function renderResearch() {
  const b = bonuses();
  const r = rates();
  initSeen();
  const freshTechs = newTechs();
  if (freshTechs.length) setTimeout(() => freshTechs.forEach(t => seenTechs.add(t.id)), 4000);
  const learned = TECHS.filter(t => hasTech(t.id));
  const maxLearnedTier = learned.reduce((m, t) => Math.max(m, t.tier), 0);
  const visibleTierMax = Math.max(1, maxLearnedTier + 1);

  const tierSections = TECH_TIERS.filter(tier => tier.tier <= visibleTierMax).map(tier => {
    // Stufe einer späteren Runde: gesperrt – bis auf die Vorab-Tech, sobald ihr Zwischenziel erreicht ist
    const tierLocked = tier.chapter > chapterIndex();
    const preview = tierLocked && previewReached(state) ? TECHS.filter(t => t.tier === tier.tier && t.id === previewTechId(state) && !hasTech(t.id)) : [];
    if (tierLocked && !preview.length) return lockedTierPanel(tier);
    const techs = tierLocked ? preview : TECHS.filter(t => t.tier === tier.tier && !hasTech(t.id) && !(t.excludes || []).some(id => hasTech(id)));
    if (!techs.length) return '';
    const rows = techs.sort((a, z) => (isTechUnlocked(z) ? 1 : 0) - (isTechUnlocked(a) ? 1 : 0) || a.cost - z.cost).map(tech => {
      const available = isTechUnlocked(tech);
      const cost = nextResearchCost(tech, b);
      const affordable = available && state.resources.research >= cost;
      const roundLocked = techChapter(tech) > chapterIndex();
      const missing = [...(roundLocked ? [`Finanzierungsrunde ${CHAPTERS[techChapter(tech)]?.name || '?'}`] : []), ...tech.prereq.filter(id => !hasTech(id)).map(id => getTech(id)?.name || id)];
      const eta = available && !affordable ? etaLabel({ research: cost }) : '';
      const isNew = available && !seenTechs.has(tech.id);
      return `<div class="t-row ${available ? '' : 'locked'} ${affordable ? 'affordable' : ''} ${isNew ? 'new' : ''}" ${tt(tech.name, tech.desc, { meta: `Stufe ${tier.tier} · ${tier.name}`, requirement: available ? '' : `Benötigt: ${missing.join(', ')}` })}>
        <div><div class="t-name">${available ? getIcon('tech', 'res-research') : getIcon('lock')} ${escapeHtml(tech.name)}${isNew ? '<span class="badge accent">Neu</span>' : ''}${tech.excludes ? '<span class="badge warn">Entweder/Oder</span>' : ''}</div>
          ${!available ? `<div class="t-desc bad">Benötigt: ${escapeHtml(missing.join(', '))}</div>` : ''}
        </div>
        <div><div class="t-desc">${escapeHtml(tech.desc)}</div><div class="t-unlocks">${techUnlockChips(tech.id)}</div></div>
        <div class="t-actions">
          <span class="cost ${affordable ? 'ok' : 'no'}">${resIcon('research')}${fmt(cost)}</span>
          ${eta}
          ${targetButton('tech', tech.id)}<button class="btn sm ${affordable ? 'affordable' : ''}" data-action="buy-tech" data-id="${tech.id}" ${affordable ? '' : 'disabled'}>Lernen</button>
        </div>
      </div>`;
    }).join('');
    return `<section class="panel"><div class="panel-head"><div><div class="eyebrow">Stufe ${tier.tier}</div><h3>${escapeHtml(tier.name)}</h3><div class="sub">${escapeHtml(tier.desc)}</div></div><span class="meta">${TECHS.filter(t => t.tier === tier.tier && hasTech(t.id)).length}/${TECHS.filter(t => t.tier === tier.tier).length} gelernt</span></div>${tierLocked ? `<p class="muted small" style="margin-bottom:10px">${getIcon('check')} Zwischenziel erreicht: vorab freigeschaltet. Der Rest der Stufe kommt mit der Runde ${escapeHtml(CHAPTERS[tier.chapter]?.name || '?')}.</p>` : ''}<div class="rows">${rows}</div></section>`;
  }).join('');

  return `
    <section class="panel tight">
      <div class="kpis">
        ${kpi('Ideas', `<span class="res-research">${fmt(state.resources.research)}</span>`, `${fmtRate(r.research)}`)}
        ${kpi('Gelernt', `${learned.length} / ${TECHS.length}`, 'Technologien')}
        ${kpi('Kostenfaktor', `×${fmt(b.researchCostMult)}`, 'auf alle Forschungskosten')}
        ${kpi('Ideas-Quellen', fmt(buildingCount('seo_expert') + buildingCount('brainstorming_lab') + buildingCount('agile_workshop')), 'SEO, Brainstorming, Workshops')}
      </div>
    </section>
    ${treeComplete() ? treeDonePanel() : ''}
    ${tierSections || `<section class="panel">${emptyState('check', 'Alles gelernt', 'Du hast das Internet durchgespielt.')}</section>`}
    ${learned.length ? `<section class="panel"><div class="panel-head"><div><div class="eyebrow">Gelernt</div><h3>${getIcon('check')} Dein Tech-Stack</h3></div></div><div class="tag-list">${learned.map(t => `<span class="chip done" ${tt(t.name, t.desc)}>${getIcon('check')} ${escapeHtml(t.name)}</span>`).join('')}</div></section>` : ''}
  `;
}

// ═══════════════════════════ RELEASES ═══════════════════════════
function renderProjects() {
  const b = bonuses();
  const available = PROJECTS.filter(p => !hasProject(p.id) && isProjectUnlocked(p));
  const upcoming = PROJECTS.filter(p => !hasProject(p.id) && !isProjectUnlocked(p));
  const released = PROJECTS.filter(p => hasProject(p.id));

  const card = (project, locked) => {
    const cost = nextProjectCost(project, b);
    const affordable = !locked && canAfford(cost);
    const roundLocked = (project.chapter || 0) > chapterIndex();
    const missing = [...(roundLocked ? [`Runde ${CHAPTERS[project.chapter]?.name || '?'}`] : []), ...project.prereq.filter(id => !isProjectRequirementMet(id)).map(projectRequirementLabel)];
    return `<article class="item ${locked ? 'locked' : ''} ${affordable ? 'affordable' : ''}" ${tt(project.name, project.desc, { meta: 'Release', sectionTitle: 'Kosten', sectionBody: ttCosts(cost), requirement: locked ? `Benötigt: ${missing.join(', ')}` : '' })}>
      <div class="item-head"><strong>${getIcon('rocket')} ${escapeHtml(project.name)}</strong>${locked ? `<span class="badge">${getIcon('lock')} ${escapeHtml(missing.join(', '))}</span>` : ''}</div>
      <p>${escapeHtml(project.desc)}</p>
      <div class="tag-list">${(project.effects || []).map(e => `<span class="badge good">${escapeHtml(e)}</span>`).join('')}</div>
      ${costChips(cost)}
      <div class="item-foot">${!locked && !affordable ? etaLabel(cost) : '<span></span>'}<span class="btn-pair">${targetButton('project', project.id)}<button class="btn sm ${affordable ? 'affordable' : ''}" data-action="buy-project" data-id="${project.id}" ${affordable ? '' : 'disabled'}>Release</button></span></div>
    </article>`;
  };

  return `
    <section class="panel tight"><div class="kpis">
      ${kpi('Verfügbar', fmt(available.length), 'Releases bereit')}
      ${kpi('Released', `${released.length} / ${PROJECTS.length}`, 'in diesem Run')}
      ${kpi('Kostenfaktor', `×${fmt(b.projectCostMult)}`, 'auf alle Release-Kosten')}
      ${kpi('Funde', `${artifactCount()} / ${ARTIFACTS.length}`, 'permanent, über Aufträge')}
    </div></section>
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Releases</div><h3>${getIcon('rocket')} Verfügbare Produkte</h3><div class="sub">Einmalige Megaprojekte mit permanentem Effekt für diesen Run.</div></div></div>
      ${available.length ? `<div class="grid-auto">${available.map(p => card(p, false)).join('')}</div>` : emptyState('lock', 'Noch nichts releasebar', 'Forsche weiter – Docker schaltet die ToDo App frei.')}
    </section>
    ${upcoming.length ? `<section class="panel"><div class="panel-head"><div><div class="eyebrow">Roadmap</div><h3>${getIcon('time')} Bald verfügbar</h3></div></div><div class="grid-auto">${upcoming.slice(0, 6).map(p => card(p, true)).join('')}</div></section>` : ''}
    ${released.length ? `<section class="panel"><div class="panel-head"><div><div class="eyebrow">Live</div><h3>${getIcon('check')} Released</h3></div></div><div class="tag-list">${released.map(p => `<span class="chip done" ${tt(p.name, (p.effects || []).join(' · '))}>${getIcon('check')} ${escapeHtml(p.name)}</span>`).join('')}</div></section>` : ''}
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Permanent</div><h3>${getIcon('trophy')} Funde</h3><div class="sub">Seltene Drops aus Freelance-Aufträgen. Bleiben über jeden Refactor erhalten.</div></div><span class="meta">${artifactCount()} / ${ARTIFACTS.length}</span></div>
      <div class="grid-auto-sm">${ARTIFACTS.map(a => `<article class="item ${hasArtifact(a.id) ? 'done' : 'locked'}"><div class="item-head"><strong>${getIcon(hasArtifact(a.id) ? 'trophy' : 'lock')} ${escapeHtml(a.name)}</strong></div><p>${escapeHtml(a.desc)}</p></article>`).join('')}</div>
    </section>
  `;
}

// ═══════════════════════════ EXPANSION ═══════════════════════════
function renderMissions(b) {
  const r = rates();
  const active = state.expeditions;
  const now = Date.now();
  const activeHtml = active.length ? active.map(m => {
    const total = Math.max(1, m.end - m.start);
    const elapsed = Math.max(0, now - m.start);
    const remaining = Math.max(0, (m.end - now) / 1000);
    return `<div class="m-active"><div class="row-between"><strong>${getIcon('time')} ${escapeHtml(m.name)}</strong><span class="badge mono">${fmtSec(remaining)}</span></div>${progress(elapsed, total)}</div>`;
  }).join('') : `<p class="muted small">Keine Aufträge aktiv. ${b.availableExpeditionSlots} Slot(s) frei.</p>`;

  const rows = MISSIONS.map(mission => {
    const powerReq = missionPowerReq(mission);
    const canLaunch = b.availableExpeditionSlots > 0 && b.availableExpeditionPower >= powerReq;
    const success = Math.round(missionSuccessChance(mission, b) * 100);
    const rewards = getDynamicMissionRewards(mission, b, r);
    const duration = Math.max(30, mission.duration / b.expeditionSpeed);
    return `<div class="m-row" ${tt(mission.name, mission.desc, { meta: `Dauer ${fmtSec(duration)} · Power ${fmt(powerReq)} · Erfolg ${success}%`, sectionTitle: 'Belohnung (aktuell)', sectionBody: ttCosts(rewards) })}>
      <div><div class="m-name">${escapeHtml(mission.name)}<span class="badge mono">${fmtSec(duration)}</span></div><div class="m-desc">${escapeHtml(mission.desc)}</div></div>
      <div><div class="m-rewards">${rewardChips(rewards)}</div><div class="muted small" style="margin-top:4px">Erfolg <strong class="${success >= 80 ? 'good' : success >= 60 ? 'warn' : 'bad'}">${success}%</strong> · Fund-Chance ${Math.round((mission.relicChance + b.relicChance) * 100)}% · Power ${fmt(powerReq)}</div></div>
      <button class="btn sm ${canLaunch ? 'primary' : ''}" data-action="send-mission" data-id="${mission.id}" ${canLaunch ? '' : 'disabled'}>Annehmen</button>
    </div>`;
  }).join('');

  return `
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Freelance</div><h3>${getIcon('briefcase')} Aufträge</h3><div class="sub">Laufen im Hintergrund. Belohnung skaliert mit deiner Produktion.</div></div>
        <div class="row">${b.availableExpeditionSlots > 0 && MISSIONS.some(m => b.availableExpeditionPower >= missionPowerReq(m)) ? `<button class="btn sm primary" data-action="fill-missions" ${tt('Beste Aufträge starten', 'Füllt alle freien Slots mit den stärksten Aufträgen, die deine Power erlaubt.')}>Beste Aufträge starten</button>` : ''}<span class="badge" ${tt('Slots', 'Gleichzeitig laufende Aufträge. Mehr durch Freelance Portal, Funde, Releases.')}>Slots ${b.availableExpeditionSlots}/${b.expeditionSlots}</span><span class="badge" ${tt('Power', 'Team-Seniorität. Jeder Auftrag bindet Power, bis er fertig ist.')}>Power ${fmt(b.availableExpeditionPower)}/${fmt(b.totalExpeditionPower)}</span><span class="badge" ${tt('Agentur-Level', 'Steigt mit abgeschlossenen Aufträgen. Aufträge werden schneller und lohnender.')}>Lvl ${safeInt(state.stats.fleetLevel)}</span></div>
      </div>
      <div class="stack" style="margin-bottom:12px">${activeHtml}</div>
      <div class="rows">${rows}</div>
    </section>`;
}

function renderColonies(b) {
  const cost = colonyFoundCost();
  const canFound = canFoundColony();
  const atCap = colonyCount() >= b.colonyCap;
  const cards = state.colonies.map(colony => {
    const world = WORLDS.find(w => w.id === colony.world) || WORLDS[0];
    const upgradeCost = colonyUpgradeCost(colony);
    // Werte aus dem Spielstand: Zahlen erzwingen, IDs escapen (Fix-Welle 2, Fund 4)
    const level = safeInt(colony.level);
    const colonyId = escapeHtml(colony.id);
    const maxed = level >= COLONY_MAX_LEVEL;
    const canUpgrade = !maxed && canAfford(upgradeCost);
    return `<article class="item colony">
      <div class="colony-head"><div class="row"><span class="colony-icon">${world.icon}</span><div><strong>${escapeHtml(colony.name)}</strong><div class="muted small">${escapeHtml(world.desc)}</div></div></div><span class="badge accent">Lvl ${level}${maxed ? ' (Max)' : ''}</span></div>
      <div class="stat-list">${statRow('Zufriedenheit', `${fmt(colony.stability)}%`)}${statRow('Standort-Bonus', `+${fmt(100 * colonyBaseBonus(colony))}% Gesamt`)}</div>
      <div><div class="muted small" style="margin-bottom:4px">Fokus</div><div class="focus-grid">${FOCI.map(f => `<button class="btn ${colony.focus === f.id ? 'primary' : ''}" data-action="set-focus" data-id="${colonyId}" data-focus="${f.id}" ${tt(f.name, f.desc + ' Wechsel kostet 2% Zufriedenheit.')}>${escapeHtml(f.name)}</button>`).join('')}</div></div>
      ${maxed ? '' : costChips(upgradeCost)}
      <div class="item-foot">${maxed ? '<span class="muted small">Ausgebaut.</span>' : `<button class="btn sm ${canUpgrade ? 'affordable' : ''}" data-action="upgrade-colony" data-id="${colonyId}" ${canUpgrade ? '' : 'disabled'}>Renovieren → Lvl ${level + 1}</button>`}</div>
    </article>`;
  }).join('');

  return `
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Standorte</div><h3>${getIcon('building')} Büros weltweit</h3><div class="sub">Jeder Standort gibt +2% Gesamtproduktion pro Stufe plus Stadt-Boni.</div></div>
        <div class="row"><span class="badge">${colonyCount()}/${b.colonyCap} Standorte</span>${state.colonies.length ? `<button class="btn sm" data-action="upgrade-all-colonies">Alle renovieren</button>` : ''}</div>
      </div>
      ${b.colonyCap === 0 ? `<div class="notice">${getIcon('lock')}<div>Standorte werden mit der Tech <strong>Remote Work</strong> freigeschaltet. Weitere Slots: ToDo App, Metaverse, HR Department, Chronicle „Remote-First“.</div></div>` : `
      <div class="row-between" style="margin-bottom:12px">
        <div><div class="muted small">Nächster Standort: <strong>${escapeHtml((WORLDS[colonyCount() % WORLDS.length] || WORLDS[0]).name)}</strong>${atCap ? ' · Limit erreicht' : ''}</div>${costChips(cost)}</div>
        <button class="btn ${canFound ? 'primary' : ''}" data-action="found-colony" ${canFound ? '' : 'disabled'}>Standort eröffnen</button>
      </div>`}
      ${cards ? `<div class="grid-auto">${cards}</div>` : ''}
    </section>`;
}

// Doktrin-Karte; `active` = aktuell gewählte Doktrin (null → Buttons zum Wählen).
export function doctrineCard(d, active = null) {
  return `<article class="item ${active?.id === d.id ? 'done' : (active ? 'locked' : '')}">
    <div class="item-head"><strong>${escapeHtml(d.name)}</strong></div><p>${escapeHtml(d.desc)}</p>
    <div class="tag-list">${d.effects.map(e => `<span class="badge good">${escapeHtml(e)}</span>`).join('')}</div>
    ${active ? '' : `<button class="btn sm primary" data-action="doctrine" data-id="${d.id}">Wählen</button>`}
  </article>`;
}

function renderDoctrine(b) {
  if (!b.doctrineUnlock) return '';
  const active = DOCTRINES.find(d => d.id === state.doctrine) || null;
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Kultur</div><h3>${getIcon('flag')} Core Values</h3><div class="sub">Eine Doktrin pro Run. Gilt bis zum nächsten Hard Refactor.</div></div>${active ? '<span class="badge good">Aktiv</span>' : ''}</div>
    <div class="grid-auto-sm">${availableDoctrines().map(d => doctrineCard(d, active)).join('')}</div>
  </section>`;
}

function renderExpansion() {
  const b = bonuses();
  const freelance = hasTech('freelance_platform');
  if (!freelance && b.colonyCap === 0) {
    return `<section class="panel">${emptyState('globe', 'Expansion noch gesperrt', 'Die Tech „Upwork Account“ schaltet Freelance-Aufträge frei, „Remote Work“ die Standorte.')}</section>`;
  }
  return `
    ${freelance ? renderMissions(b) : `<section class="panel"><div class="notice">${getIcon('lock')}<div>Freelance-Aufträge werden mit der Tech <strong>Upwork Account</strong> freigeschaltet.</div></div></section>`}
    ${renderColonies(b)}
    ${renderDoctrine(b)}
  `;
}

// ═══════════════════════════ BÖRSE ═══════════════════════════
function renderStockCard(stock) {
  const price = getStockPrice(stock.id);
  // Trend und Verlauf auf Basisniveau (Server-Kurse), gehandelt wird zum skalierten Kurs
  const raw = rawStockPrice(stock.id);
  const history = state.stockMarket?.history?.[stock.id] || [raw];
  const prevRaw = history.length > 1 ? history[history.length - 2] : raw;
  const trend = raw > prevRaw * 1.005 ? 'up' : raw < prevRaw * 0.995 ? 'down' : 'flat';
  const trendClass = trend === 'up' ? 'good' : trend === 'down' ? 'bad' : 'muted';
  const owned = getOwnedShares(stock.id);
  const cash = state.resources.energy || 0;
  let points = '0,17 100,17';
  if (history.length >= 2) {
    const min = Math.min(...history), max = Math.max(...history), range = max - min || 1;
    points = history.map((v, i) => `${((i / (history.length - 1)) * 100).toFixed(1)},${(30 - ((v - min) / range) * 26).toFixed(1)}`).join(' ');
  }
  const color = trend === 'up' ? 'var(--good)' : trend === 'down' ? 'var(--bad)' : 'var(--muted)';
  // Max/Alle im Server-Limit je Trade (Fund 9), sonst zählt der Server den Trade nicht
  const maxBuy = price > 0 ? Math.min(MAX_SHARES_PER_TRADE, Math.floor(cash / price)) : 0;
  const sellAll = Math.min(MAX_SHARES_PER_TRADE, owned);
  const sellPrice = price * (1 - BROKER_FEE);
  const mktBtn = (kind, shares, label, sub, enabled) => `<button class="mkt-btn ${kind}" data-action="${kind}-stock" data-id="${stock.id}" data-shares="${shares}" ${enabled ? '' : 'disabled'}>${label}<small>${sub}</small></button>`;
  const buy = [1, 10, 100].map(n => mktBtn('buy', n, `+${n}`, fmt(n * price), cash >= n * price)).join('')
    + mktBtn('buy', maxBuy, 'Max', fmt(maxBuy), maxBuy > 0);
  const sell = [1, 10, 100].map(n => mktBtn('sell', n, `−${n}`, fmt(n * sellPrice), owned >= n)).join('')
    + mktBtn('sell', sellAll, sellAll < owned ? 'Max' : 'Alle', fmt(sellAll * sellPrice), sellAll > 0);
  const pct = prevRaw ? ((raw / prevRaw - 1) * 100).toFixed(1) : '0.0';
  const dividend = dividendBonus(stock.id);
  const toCap = sharesToCap(stock.id);
  return `<article class="item mkt">
    <div class="mkt-head"><div><strong>${escapeHtml(stock.name)}</strong><div class="muted small mono">${escapeHtml(stock.ticker)} · +${(DIVIDEND_PER_SHARE * 100).toFixed(2)}% ${escapeHtml(RESOURCE_LABELS[stock.resource])}-Produktion je Aktie</div></div><span class="badge mono ${trendClass}">${trend === 'up' ? '▲' : trend === 'down' ? '▼' : '—'} ${Number(pct) >= 0 ? '+' : ''}${pct}%</span></div>
    <div class="mkt-spark"><svg viewBox="0 0 100 34" preserveAspectRatio="none"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/></svg></div>
    <div class="row-between"><span class="mono">Kurs <strong>${fmt(price)}</strong> <span class="muted">Revenue</span></span><span class="muted small">Depot: <strong class="mono">${fmt(owned)}</strong> Aktien</span></div>
    <div class="row-between"><span class="badge ${dividend > 0 ? 'good' : ''}" ${tt('Dividende', `Jede Aktie erhöht deine ${RESOURCE_LABELS[stock.resource]}-Produktion um ${(DIVIDEND_PER_SHARE * 100).toFixed(2)}%, maximal +${Math.round(MAX_DIVIDEND_BONUS * 100)}%.`)}>${resIcon(stock.resource)} +${(dividend * 100).toFixed(1)}% ${escapeHtml(RESOURCE_LABELS[stock.resource])}</span><span class="muted small">${toCap > 0 ? `${fmt(toCap)} bis Max` : 'Maximum erreicht'}</span></div>
    ${progress(dividend, MAX_DIVIDEND_BONUS, 'thin good')}
    <div class="mkt-btns">${buy}</div>
    <div class="mkt-btns">${sell}</div>
  </article>`;
}

// Letzter Handel (Fix-Welle 3, Fund 7): lokal gebucht ist nicht gleich Kurseinfluss bestätigt
const TRADE_STATUS_TEXT = {
  local: ['muted', 'Nur lokal gebucht – als Gast beeinflusst dein Handel den gemeinsamen Kurs nicht.'],
  pending: ['muted', 'Lokal gebucht · Kurseinfluss wird an den Server gemeldet …'],
  confirmed: ['good', 'Lokal gebucht · Kurseinfluss vom Server bestätigt.'],
  rejected: ['bad', 'Lokal gebucht · Kurseinfluss vom Server abgelehnt – der gemeinsame Kurs bleibt unverändert.'],
  unknown: ['warn', 'Lokal gebucht · Bestätigung unbekannt – keine Antwort vom Server, ob der Kurseinfluss verbucht wurde.'],
};
function renderTradeStatus() {
  const t = state.stockMarket?.lastTrade;
  if (!t || !TRADE_STATUS_TEXT[t.status]) return '';
  const [cls, text] = TRADE_STATUS_TEXT[t.status];
  const stock = STOCKS.find(st => st.id === t.stockId);
  const what = `${fmt(safeNum(t.shares))} × ${escapeHtml(stock?.name || '')} ${t.direction === 'sell' ? 'verkauft' : 'gekauft'}`;
  const reason = (t.status === 'rejected' || t.status === 'unknown') && t.error ? ` <span class="muted">(${escapeHtml(t.error)})</span>` : '';
  return `<section class="panel tight" data-trade-status="${escapeHtml(t.status)}"><p class="small"><strong>Letzter Handel:</strong> ${what}. <span class="${cls}">${escapeHtml(text)}</span>${reason}</p></section>`;
}

function renderMarket() {
  if (!hasTech('freelance_platform')) {
    return `<section class="panel">${emptyState('lock', 'Börse gesperrt', 'Schalte „Upwork Account“ in der Forschung frei, um Aktien zu handeln.')}</section>`;
  }
  const nextUpdate = timeUntilNextPriceUpdate();
  const dividends = totalDividendBonus();
  return `
    <section class="panel tight"><div class="kpis">
      ${kpi('Depotwert', `${fmt(portfolioValue())}`, 'Revenue')}
      ${kpi('Gebühr', `${Math.round(BROKER_FEE * 100)}%`, 'beim Verkauf')}
      ${kpi('Kurs-Update', nextUpdate === null ? 'Verbinde…' : fmtSec(nextUpdate / 1000), '<span class="live">LIVE</span> serverbasiert, alle Spieler')}
      ${kpi('Dividenden', Object.keys(dividends).length ? Object.entries(dividends).map(([res, v]) => `<span class="res-${res}">+${Math.round(v * 100)}%</span>`).join(' · ') : '–', 'Produktionsbonus aus Aktien')}
    </div></section>
    ${renderTradeStatus()}
    <section class="panel"><div class="panel-head"><div><div class="eyebrow">Ressourcen-Börse</div><h3>${getIcon('market')} Aktien</h3><div class="sub">Kaufe mit Revenue. Jede Aktie erhöht die Produktion ihrer Ressource um ${(DIVIDEND_PER_SHARE * 100).toFixed(2)}% (max. +${Math.round(MAX_DIVIDEND_BONUS * 100)}%). Kurse schwanken täglich und steigen, wenn viele Spieler kaufen; sie skalieren mit deiner höchsten Tech-Stufe. Das Depot gilt für den laufenden Run.</div></div></div>
      <div class="grid-auto">${STOCKS.map(renderStockCard).join('')}</div>
    </section>`;
}

// ═══════════════════════════ PRESTIGE ═══════════════════════════
function renderMainframe() {
  const slots = chipSlots();
  const equipped = state.equippedChips || [];
  const owned = state.ownedChips || [];
  const unequipped = owned.filter(id => !equipped.includes(id));
  const freeSlot = equipped.length < slots;
  const chipCard = (c, button) => `<article class="item chip-card ${c.rarity}"><div class="item-head"><strong>${getIcon('chip')} ${escapeHtml(c.name)}</strong><span class="badge rarity-${c.rarity}">${c.rarity}</span></div><p>${escapeHtml(c.desc)}</p>${button}</article>`;
  const slotCards = [];
  for (let i = 0; i < slots; i++) {
    const chip = getChip(equipped[i]);
    slotCards.push(chip
      ? chipCard(chip, `<button class="btn xs danger" data-action="unequip-chip" data-id="${chip.id}">Entfernen</button>`)
      : `<article class="item chip-card empty"><div class="item-head"><strong>Slot ${i + 1}</strong></div><p>Leer. Chips findest du auf Freelance-Aufträgen.</p></article>`);
  }
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Mainframe</div><h3>${getIcon('chip')} Chips</h3><div class="sub">Ausrüstbare Boni mit Tradeoffs. Bleiben über jeden Refactor.</div></div><span class="meta">${equipped.length}/${slots} Slots · ${owned.length}/${CHIPS.length} gefunden</span></div>
    <div class="grid-auto-sm">${slotCards.join('')}</div>
    ${unequipped.length ? `<div class="eyebrow" style="margin-top:14px">Inventar</div><div class="grid-auto-sm">${unequipped.map(getChip).filter(Boolean).map(c => chipCard(c, `<button class="btn xs ${freeSlot ? 'primary' : ''}" data-action="equip-chip" data-id="${c.id}" ${freeSlot ? '' : 'disabled'}>Installieren</button>`)).join('')}</div>` : ''}
  </section>`;
}

export function challengeGoalText(def) {
  if (def.goal.type === 'weekly') return 'Code bei Minute 30 gegen deinen Normalwert';
  if (def.goal.mandate) return `${fmt(mandateSprintGoal(def.mandate))} Code im Run`;
  return def.goal.type === 'techs' ? `${def.goal.value} Techs im Run` : `${fmt(def.goal.value)} Code im Run`;
}

function renderSprints() {
  const now = Date.now();
  const noPrestige = (state.stats.prestigeCount || 0) < 1;
  const cards = CHALLENGES.map(def => {
    const status = challengeStatus(def);
    const [cur, target] = challengeProgress(def);
    const goal = challengeGoalText(def);
    let foot;
    if (status === 'done') foot = `<span class="badge good">${getIcon('check')} Geschafft · ${escapeHtml(def.rewardLabel)}</span>`;
    else if (status === 'active') foot = `<div class="sprint-progress">${progress(Math.min(cur, target), target, 'good')}<div class="row-between"><span class="muted small mono">${fmt(Math.min(cur, target))} / ${fmt(target)}${def.timeLimit ? ` · noch ${fmtSec(challengeTimeLeft(def, state, now) / 1000)}` : ''}</span><button class="btn xs danger" data-action="sprint-abort">Sprint beenden</button></div></div>`;
    else if (status === 'locked') foot = `<span class="badge">${getIcon('lock')} ${noPrestige ? 'Ab dem ersten Hard Refactor' : `Nach ${def.requires} Sprint${def.requires > 1 ? 's' : ''}`}</span>`;
    else foot = `<span class="muted small">${status === 'busy' ? 'Ein Sprint läuft bereits.' : 'Startet einen neuen Run.'}</span><button class="btn sm ${status === 'ready' ? 'primary' : ''}" data-action="sprint-start" data-id="${def.id}" ${status === 'ready' ? '' : 'disabled'}>Sprint starten</button>`;
    const headBadge = status === 'active' ? '<span class="badge accent">Läuft</span>' : status === 'done' ? `<span class="badge good">${getIcon('check')}</span>` : status === 'locked' ? `<span class="badge">${getIcon('lock')}</span>` : '';
    return `<article class="item sprint ${status}">
      <div class="item-head"><strong>${getIcon(def.icon)} ${escapeHtml(def.name)}</strong>${headBadge}</div>
      <p>${escapeHtml(def.desc)}</p>
      <div class="tag-list"><span class="badge warn" ${tt('Handicap', def.desc)}>${getIcon('warning')} ${escapeHtml(def.modLabel)}</span><span class="badge" ${tt('Ziel', goal)}>${getIcon('flag')} ${escapeHtml(goal)}</span><span class="badge good" ${tt('Belohnung', 'Permanent – gilt in jedem weiteren Run.')}>${getIcon('star')} ${escapeHtml(def.rewardLabel)}</span></div>
      <div class="item-foot">${foot}</div>
    </article>`;
  }).join('');
  return `<section class="panel">
    <div class="panel-head"><div><div class="eyebrow">Sprints</div><h3>${getIcon('zap')} Runs mit Handicap</h3><div class="sub">Ein Sprint startet wie ein Hard Refactor (XP gibt es trotzdem). Ziel erreicht → permanente Belohnung. Beenden jederzeit möglich, dann ohne Belohnung. Der Wochen-Sprint zählt für die Wochenwertung (Tab Community).</div></div><span class="meta">${challengesDone().length}/${CHALLENGES.length}</span></div>
    <div class="grid-auto-sm">${weeklySprintCard(true)}${cards}</div>
  </section>`;
}

// Was ein Hard Refactor behält bzw. zurücksetzt (Prestige-Tab + Bestätigungs-Modal).
export function renderKeepReset() {
  const keep = [`${state.artifacts.length} Funde`, `${state.achievements.length} Errungenschaften`, `${state.ownedChips.length} Chips`, 'Chronicle-Upgrades & Meilensteine', 'Finanzierungsrunde & Aufgaben-Fortschritt', 'Daily-Streak, Kaffee & Sprint-Belohnungen', 'Lebenszeit-Statistiken'];
  const reset = ['Alle Mitarbeiter (außer Start-Team)', 'Tech-Stack', 'Releases', 'Standorte & laufende Aufträge', 'Ressourcen & Aktien-Depot', 'Core Values (neu wählen)', 'Laufender Sprint (ohne Belohnung)'];
  return `<div class="keep-reset">
    <div class="keep"><p class="good">Bleibt</p><ul>${keep.map(k => `<li>${escapeHtml(k)}</li>`).join('')}</ul></div>
    <div class="reset"><p class="bad">Weg</p><ul>${reset.map(k => `<li>${escapeHtml(k)}</li>`).join('')}</ul></div>
  </div>`;
}

function renderPrestige() {
  const gain = prestigeGain();
  const raw = prestigeGainRaw();
  const frac = raw - Math.floor(raw);
  const nextIn = scrapForNextXp();
  const canReset = canPrestige();
  const minGain = minPrestigeGain();
  return `
    <div class="prestige-hero">
      <section class="panel accent">
        <div class="eyebrow">Hard Refactor</div>
        <div class="row-between" style="align-items:flex-end">
          <div><div class="xp-big">+${fmt(gain)} <small>XP bei Refactor</small></div><div class="muted small" style="margin-top:6px">Run: ${fmt(runScrap())} Code · XP = ${PRESTIGE_XP_BASE} · ∛(Code / 10 Mio.) · Struktur-Bonus ×${fmt(prestigeStructBonus())} · ${fmt(bonuses().prestigeGainMult)}× Multiplikator${codingXpFactor() > 1 ? ` · Coding-Bonus ×${fmt(codingXpFactor())}` : ''}</div></div>
          <div class="kpi"><div class="kpi-label">XP-Guthaben</div><div class="kpi-value">${fmt(state.chronicle)}</div><div class="kpi-sub">${safeInt(state.stats.prestigeCount)} Refactors · ${fmt(state.stats.xpEarned || 0)} verdient</div></div>
        </div>
        <div style="margin:12px 0 6px">${progress(frac, 1)}<div class="muted small" style="margin-top:4px">Nächster XP-Punkt in ${fmt(nextIn)} Code</div></div>
        <button class="btn ${canReset ? 'primary' : ''} block" data-action="prestige" ${canReset ? '' : 'disabled'} ${tt('Hard Refactor', canReset ? 'Setzt den Run zurück und gibt XP.' : `Mindestens ${fmt(minGain)} XP nötig, aktuell ${fmt(gain)}.`)}>${getIcon('prestige')} Hard Refactor${canReset ? ` (+${fmt(gain)} XP)` : ` (ab ${fmt(minGain)} XP)`}</button>
        <p class="muted small" style="margin-top:8px">Ein Refactor braucht mindestens ${fmt(minGain)} XP (10 XP bzw. 2 % deiner bisher verdienten XP). Jeder Run danach geht deutlich schneller.</p>
      </section>
      <section class="panel">
        <div class="panel-head"><div><div class="eyebrow">Was passiert?</div><h3>${getIcon('help')} Behalten vs. Zurücksetzen</h3></div></div>
        ${renderKeepReset()}
      </section>
    </div>

    ${renderRoundPanel()}

    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Chronicle</div><h3>${getIcon('star')} Permanente Upgrades</h3><div class="sub">Mit XP kaufen. Gelten für immer, in jedem Run.</div></div><span class="meta">${fmt(state.chronicle)} XP verfügbar</span></div>
      <div class="grid-auto-sm">${CHRONICLE_UPGRADES.map(u => {
        const level = state.chronicleUpgrades[u.id] || 0;
        const maxed = u.max && level >= u.max;
        const cost = chronicleCost(u.id);
        const can = !maxed && state.chronicle >= cost;
        return `<article class="item ${can ? 'affordable' : ''} ${maxed ? 'done' : ''}">
          <div class="item-head"><strong>${escapeHtml(u.name)}</strong><span class="badge accent">Lvl ${level}${u.max ? `/${u.max}` : ''}</span></div>
          <p>${escapeHtml(u.desc)}</p>
          <div class="item-foot"><span class="cost ${can ? 'ok' : 'no'}">${getIcon('star')}${maxed ? 'Max' : `${fmt(cost)} XP`}</span><button class="btn sm ${can ? 'affordable' : ''}" data-action="buy-chronicle" data-id="${u.id}" ${can ? '' : 'disabled'}>Kaufen</button></div>
        </article>`;
      }).join('')}</div>
    </section>

    ${renderSprints()}

    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Dauerhaft</div><h3>${getIcon('trophy')} Meilensteine</h3><div class="sub">Einmal erreicht, für immer aktiv.</div></div><span class="meta">${(state.prestigeMilestones || []).length}/${PRESTIGE_MILESTONES.length}</span></div>
      <div class="grid-auto-sm">${PRESTIGE_MILESTONES.map(m => { const earned = (state.prestigeMilestones || []).includes(m.id); return `<article class="item ${earned ? 'done' : 'locked'}"><div class="item-head"><strong>${getIcon(earned ? 'check' : 'lock')} ${escapeHtml(m.name)}</strong><span class="badge ${earned ? 'good' : ''}">${escapeHtml(m.label)}</span></div><p>${escapeHtml(m.desc)}</p></article>`; }).join('')}</div>
    </section>
    ${renderMainframe()}
  `;
}

// ═══════════════════════════ CODEX ═══════════════════════════
function renderCodex() {
  const unlocked = ACHIEVEMENTS.filter(a => state.achievements.includes(a.id));
  const guide = [
    ['Loop', 'Klicken → Praktikanten kaufen → Google Ads für Revenue → SEO-Experten für Ideas → Techs lernen → bessere Mitarbeiter. Alle 10/25/50/100… Stück verdoppelt sich der Output eines Gebäudes.'],
    ['Konverter', 'Verbrauchen echten Vorrat. Wenn der Input fehlt, laufen sie gedrosselt (gelber Rand im Team-Tab). Die Drossel im Büro-Tab begrenzt sie global.'],
    ['Revenue', 'Zweite Währung für bessere Mitarbeiter, Konverter, Standorte und die Börse. Google Ads und Nachfolger produzieren sie.'],
    ['Ideas & Users', 'SEO-Experten machen aus Revenue Ideas und Users. Brainstorming macht aus Users noch mehr Ideas. Ideas kaufen Techs.'],
    ['Bugs & Module', 'QA Tester verwandeln Code in Bugs, NPM Install Bugs in Module. Beides braucht man für Releases, Growth Hacker und Standorte.'],
    ['Hype & Legacy', 'Tech Blogger machen aus Ideas Hype (für Standorte, große Releases). Code-Archäologen und Aufträge liefern Legacy Code.'],
    ['Prestige', `Ein Hard Refactor gibt XP = ${PRESTIGE_XP_BASE}·∛(Run-Code/10 Mio.). XP kauft permanente Chronicle-Upgrades. Ab ~10 XP lohnt es sich.`],
    ['Offline', 'Bis zum Offline-Limit (Standard 12h) wird mit 50% Effizienz weitergerechnet. Chronicle-Upgrades erhöhen beides.'],
    ['Daily Standup', 'Einmal pro Tag im Büro abholen: Minuten deiner Produktion geschenkt, steigend mit der Streak. Tag 7 gibt Legacy Code und einen ×2-Boost. Ein verpasster Tag setzt die Streak zurück.'],
    ['Tickets & Kaffee', 'Fünf Tages-Tickets, jedes mit Belohnung; die ersten drei erledigten bringen zusätzlich 30 min ×1,5. Kaffee reift alle 6h in Echtzeit (max. 3): Espresso (×2 für 20 min), Crunch (Aufträge sofort fertig) oder neue Tickets.'],
    ['Sprints', 'Ab dem ersten Refactor: Runs mit Handicap (Tab Prestige). Wer das Ziel erreicht, bekommt einen permanenten Bonus – Klick ×2, günstigere Mitarbeiter, mehr Synergie, mehr XP.']
  ];
  const keys = [
    ['Leertaste', 'Code schreiben'],
    [TABS.filter(t => t.key).map(t => t.key).join(' / '), 'Tabs wechseln'],
    [BUY_AMOUNTS.map((_, i) => i + 1).join(' / '), `Kaufmenge ${BUY_AMOUNTS.map(buyAmountLabel).join(' / ')}`],
    ['Esc', 'Modal schließen']
  ];
  return `
    <section class="panel tight"><div class="kpis">
      ${kpi('Errungenschaften', `${unlocked.length} / ${ACHIEVEMENTS.length}`, `+${unlocked.length}% Gesamtproduktion`)}
      ${kpi('Aufgaben', `${state.stats.questsDone || 0} / ${QUESTS.length}`, 'erledigt')}
      ${kpi('Spielzeit', fmtSec(state.stats.lifetime), 'gesamt')}
      ${kpi('Klicks', fmt(state.stats.manualClicks || 0), 'gesamt')}
    </div></section>
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Guide</div><h3>${getIcon('help')} So funktioniert's</h3></div></div>
      <div class="grid-auto">${guide.map(([t, d]) => `<article class="item"><div class="item-head"><strong>${escapeHtml(t)}</strong></div><p>${escapeHtml(d)}</p></article>`).join('')}</div>
    </section>
    <div class="grid-2">
      <section class="panel">
        <div class="panel-head"><div><div class="eyebrow">Tastatur</div><h3>${getIcon('keyboard')} Shortcuts</h3></div></div>
        <div class="stat-list">${keys.map(([k, d]) => statRow(d, `<span class="badge mono">${escapeHtml(k)}</span>`)).join('')}</div>
      </section>
      <section class="panel">
        <div class="panel-head"><div><div class="eyebrow">Support</div><h3>${getIcon('flag')} Bug melden / Feedback</h3></div></div>
        <p class="muted small" style="margin-bottom:10px">Etwas stimmt nicht oder du hast eine Idee? Bitte Prestige-Anzahl, ungefähre Ressourcen und den Tab angeben.</p>
        <div class="toggle-row"><a class="btn primary sm" href="https://github.com/SuriveAUT/CodeTycoon/issues/new/choose" target="_blank" rel="noopener noreferrer">Issue öffnen</a><a class="btn sm" href="https://github.com/SuriveAUT/CodeTycoon/issues" target="_blank" rel="noopener noreferrer">Alle Issues</a></div>
      </section>
    </div>
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Zahlen</div><h3>${getIcon('market')} Statistiken</h3><div class="sub">Lebenszeit, über alle Refactors.</div></div></div>
      <div class="grid-2">
        <div class="stat-list">${RESOURCES.map(res => statRow(`${RESOURCE_LABELS[res]} gesamt`, `<span class="res-${res}">${fmt(state.stats.total[res] || 0)}</span>`)).join('')}</div>
        <div class="stat-list">
          ${statRow('Refactors', fmt(state.stats.prestigeCount || 0))}
          ${statRow('XP gesamt verdient', fmt(state.stats.xpEarned || 0))}
          ${statRow('Finanzierungsrunde', escapeHtml(currentChapter().name))}
          ${statRow('Releases gebaut', fmt(state.stats.projectsBuilt || 0))}
          ${statRow('Aufträge erledigt', fmt(state.stats.expeditionsDone || 0))}
          ${statRow('Entscheidungen getroffen', fmt(state.stats.decisionsMade || 0))}
          ${statRow('Protokolle aktiviert', fmt(state.stats.protocolsUsed || 0))}
          ${statRow('Agentur-Level', fmt(state.stats.fleetLevel || 0))}
          ${statRow('Daily-Streak (Best)', `${fmt(state.daily.streak)} (${fmt(state.daily.bestStreak)})`)}
          ${statRow('Tickets erledigt', fmt(state.daily.ticketsDone || 0))}
          ${statRow('Kaffee getrunken', fmt(state.coffee.used || 0))}
          ${statRow('Sprints geschafft', `${(state.challengesDone || []).length} / ${CHALLENGES.length}`)}
          ${statRow('Erster Start', new Date(state.stats.firstSeen).toLocaleDateString('de-DE'))}
        </div>
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Badges</div><h3>${getIcon('trophy')} Errungenschaften</h3><div class="sub">Jede Errungenschaft gibt +1% Gesamtproduktion – permanent.</div></div><span class="meta">${unlocked.length}/${ACHIEVEMENTS.length}</span></div>
      <div class="grid-auto-sm">${ACHIEVEMENTS.map(a => { const done = state.achievements.includes(a.id); return `<article class="item ${done ? 'done' : 'locked'}"><div class="item-head"><strong>${getIcon(done ? 'check' : 'lock')} ${escapeHtml(a.name)}</strong></div><p>${escapeHtml(a.desc)}</p></article>`; }).join('')}</div>
    </section>
  `;
}

// ═══════════════════════════ ACCOUNT ═══════════════════════════
function renderLeaderboard() {
  const lb = state.cache.leaderboard;
  if (!Array.isArray(lb)) return '<p class="muted small">Lade Rangliste…</p>';
  if (!lb.length) return '<p class="muted small">Noch keine Einträge.</p>';
  return `<div class="stack" style="gap:4px">${lb.slice(0, 50).map((e, i) => `<div class="lb-row"><span class="rank">#${i + 1}</span><strong class="truncate">${escapeHtml(e.username || '?')}${e.badges > 0 ? ` <span class="badge good" ${tt('Wochen-Abzeichen', 'Gewonnene Kategorien der Wochenwertung (Tab Community).')}>🏅 ${fmt(e.badges)}</span>` : ''}</strong><span class="muted mono small">${fmt(e.xp_earned ?? 0)} XP · ${fmt(e.prestige ?? e.prestige_score ?? 0)} Refactors</span><button class="btn xs" data-action="view-profile" data-id="${escapeHtml(e.username || '')}">Profil</button></div>`).join('')}</div>`;
}

// Speicherverwaltung (Fix-Welle 4): alle lokalen Stände auf diesem Gerät, mit Export, manuellem Löschen (mit
// Bestätigung) und – angemeldet – ausdrücklicher Übernahme von Gast-, Alt- oder Sicherungsstand ins Konto
function localSaveLabel(e) {
  if (e.kind === 'slot') {
    if (e.slot === GUEST_SLOT) return 'Gast-Spielstand';
    return `Konto #${e.userId}${e.userId === AstraforgeAPI.currentUserId() && AstraforgeAPI.username ? ` (${AstraforgeAPI.username})` : ''}`;
  }
  if (e.kind === 'legacy') return 'Alter gemeinsamer Spielstand (vor dem Update)';
  return `Sicherung Konto #${e.userId}${e.username ? ` (${e.username})` : ''}`;
}
export function renderLocalSaves() {
  const entries = listLocalSaves();
  const activeKey = slotKey(ACTIVE_SLOT);
  const uploadOk = canUploadToCloud();
  const rows = entries.map(e => {
    const active = e.key === activeKey;
    const adoptable = canAdoptEntry(e, ACTIVE_SLOT);
    const when = e.lastSave ? new Date(e.lastSave).toLocaleString('de-AT') : '–';
    const adoptLabel = e.slot === GUEST_SLOT ? 'Gastfortschritt in dieses Konto übernehmen' : 'In dieses Konto übernehmen';
    return `<div class="lb-row" data-save-key="${escapeHtml(e.key)}">
      <strong class="truncate">${escapeHtml(localSaveLabel(e))}${active ? ' <span class="badge good">aktiv</span>' : ''}</strong>
      <span class="muted mono small">${escapeHtml(when)} · ${fmt(e.prestigeCount)} Refactors · ${fmtSec(e.lifetime)}</span>
      <span class="toggle-row">
        <button class="btn xs" data-action="save-export" data-key="${escapeHtml(e.key)}">Export</button>
        ${adoptable ? `<button class="btn xs primary" data-action="save-adopt" data-key="${escapeHtml(e.key)}" ${uploadOk ? '' : 'disabled'} ${tt(adoptLabel, uploadOk ? 'Ersetzt nach Bestätigung den Stand dieses Kontos in der Cloud und auf diesem Gerät. Der bisherige Kontostand wird vorher gesichert.' : 'Geht erst, wenn der Cloud-Stand dieses Kontos geladen ist.')}>${escapeHtml(adoptLabel)}</button>` : ''}
        ${active ? '' : `<button class="btn xs danger" data-action="save-delete" data-key="${escapeHtml(e.key)}">Löschen</button>`}
      </span>
    </div>`;
  }).join('');
  return `<section class="panel" data-panel="local-saves">
      <div class="panel-head"><div><div class="eyebrow">Speicherverwaltung</div><h3>${getIcon('settings')} Lokale Spielstände</h3><div class="sub">Jede Identität hat ihren eigenen Stand auf diesem Gerät. Abmelden löscht nichts; gelöscht wird nur, was du hier ausdrücklich löschst.</div></div></div>
      ${rows ? `<div class="stack" style="gap:4px">${rows}</div>` : '<p class="muted small">Noch kein lokaler Spielstand.</p>'}
    </section>`;
}

function renderAccount() {
  const loggedIn = AstraforgeAPI.isLoggedIn();
  const username = AstraforgeAPI.username || '';
  const flagged = Boolean(AstraforgeAPI.flagged);
  return `
    <div class="grid-2">
      <section class="panel">
        ${loggedIn ? `
          <div class="panel-head"><div><div class="eyebrow">Cloud</div><h3>${getIcon('account')} ${escapeHtml(username)}</h3><div class="sub">${isCloudReady() ? 'Eingeloggt. Der Spielstand wird alle 30s synchronisiert.' : 'Eingeloggt. Der Cloud-Stand ist noch nicht geladen – Hochladen ist gesperrt, lokal wird weiter gespeichert.'}</div></div><span class="badge ${isCloudReady() ? 'good' : 'warn'}" data-cloud-ready="${isCloudReady() ? '1' : '0'}">${isCloudReady() ? 'Online' : 'Nicht geladen'}</span></div>
          ${flagged ? `<div class="notice bad" style="margin-bottom:10px">${getIcon('warning')}<div><strong>Account geflaggt.</strong> ${escapeHtml(AstraforgeAPI.flagReason || 'Kein Grund angegeben.')} – Leaderboard ausgeblendet.</div></div>` : ''}
          <div class="toggle-row">
            <button class="btn primary sm" data-action="force-sync">${getIcon('check')} Jetzt speichern</button>
            <button class="btn sm" data-action="load-cloud" ${tt('Cloud laden', 'Überschreibt den lokalen Stand mit dem Cloud-Save.')}>Cloud laden</button>
            <button class="btn danger sm" data-action="auth-logout">Logout</button>
          </div>
        ` : `
          <div class="panel-head"><div><div class="eyebrow">Cloud-Save</div><h3>${getIcon('account')} Anmelden</h3><div class="sub">Für Cloud-Save auf allen Geräten, Leaderboard und Chat.</div></div><span class="badge">Lokal</span></div>
          <div class="form-grid">
            <input id="auth-user" class="input" type="text" placeholder="Benutzername" autocomplete="username" />
            <input id="auth-pass" class="input" type="password" placeholder="Passwort" autocomplete="current-password" />
            <div class="toggle-row"><button class="btn primary" data-action="auth-login">Einloggen</button><button class="btn" data-action="auth-register">Registrieren</button></div>
          </div>
        `}
      </section>
      <section class="panel">
        <div class="panel-head"><div><div class="eyebrow">Spielstand</div><h3>${getIcon('settings')} Lokal</h3></div></div>
        <div class="stat-list">
          ${statRow('Erster Start', new Date(state.stats.firstSeen).toLocaleDateString('de-DE'))}
          ${statRow('Spielzeit', fmtSec(state.stats.lifetime))}
          ${statRow('Refactors', fmt(state.stats.prestigeCount))}
          ${statRow('Code gesamt', fmt(state.stats.total.scrap))}
        </div>
        <div class="eyebrow" style="margin-top:12px">Einstellungen</div>
        <div class="toggle-row">
          <button class="btn sm ${getSetting('particles') ? 'good' : ''}" data-action="toggle-setting" data-id="particles">${getSetting('particles') ? getIcon('check') : ''} Klick-Partikel</button>
          <button class="btn sm ${getSetting('toasts') ? 'good' : ''}" data-action="toggle-setting" data-id="toasts">${getSetting('toasts') ? getIcon('check') : ''} Benachrichtigungen</button>
          <button class="btn sm ${getSetting('sciNotation') ? 'good' : ''}" data-action="toggle-setting" data-id="sciNotation" ${tt('Zahlenformat', 'Wissenschaftliche Schreibweise (1.5e9) statt Kürzel (1.50 B).')}>${getSetting('sciNotation') ? getIcon('check') : ''} 1e9-Notation</button>
          <button class="btn sm ${desktopNotifyOn() ? 'good' : ''}" data-action="toggle-desktop-notify" ${tt('Desktop-Hinweise', 'Meldet sich, wenn ein Laborprojekt oder Auftrag fertig ist, Kaffee reif ist oder ein neuer Tag beginnt (ab 8 Uhr). Nur solange der Tab im Hintergrund offen ist; der Browser fragt beim Einschalten nach der Erlaubnis.')}>${desktopNotifyOn() ? getIcon('check') : ''} Desktop-Hinweise</button>
        </div>
        <div class="toggle-row" style="margin-top:10px">
          <button class="btn sm" data-action="export-save" ${tt('Export', 'Kopiert den Spielstand als Text in die Zwischenablage.')}>Export</button>
          <button class="btn sm" data-action="import-save" ${tt('Import', 'Spielstand aus der Zwischenablage / Eingabe laden.')}>Import</button>
          <button class="btn danger sm" data-action="hard-reset" ${tt('Alles löschen', 'Kompletter Neustart. Kann nicht rückgängig gemacht werden.')}>Alles löschen</button>
        </div>
      </section>
    </div>
    ${renderLocalSaves()}
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Hall of Fame</div><h3>${getIcon('trophy')} Leaderboard</h3><div class="sub">Sortiert nach Refactors, dann Code.</div></div><button class="btn sm" data-action="refresh-lb">Aktualisieren</button></div>
      ${renderLeaderboard()}
    </section>
  `;
}

// ═══════════════════════════ ADMIN ═══════════════════════════
export function collectAdminSaveEdits() {
  if (!adminSelectedUser) return null;
  let save = {};
  try { save = JSON.parse(adminSelectedUser.game_save || '{}'); } catch (e) { /* ignore */ }
  save.resources = save.resources || {};
  for (const r of RESOURCES) { const el = document.getElementById(`admin-ed-res-${r}`); if (el) save.resources[r] = Number(el.value) || 0; }
  save.buildings = save.buildings || {};
  for (const bd of BUILDINGS) { const el = document.getElementById(`admin-ed-bld-${bd.id}`); if (el) save.buildings[bd.id] = Math.max(0, Math.floor(Number(el.value) || 0)); }
  save.stats = save.stats || {};
  for (const f of ['lifetime', 'prestigeCount', 'projectsBuilt', 'expeditionsDone', 'manualClicks', 'fleetXP', 'fleetLevel']) { const el = document.getElementById(`admin-ed-stat-${f}`); if (el) save.stats[f] = Number(el.value) || 0; }
  save.techs = TECHS.filter(t => document.getElementById(`admin-ed-tech-${t.id}`)?.checked).map(t => t.id);
  save.projects = PROJECTS.filter(p => document.getElementById(`admin-ed-proj-${p.id}`)?.checked).map(p => p.id);
  save.artifacts = ARTIFACTS.filter(a => document.getElementById(`admin-ed-art-${a.id}`)?.checked).map(a => a.id);
  const chronicle = document.getElementById('admin-ed-chronicle'); if (chronicle) save.chronicle = Math.max(0, Math.floor(Number(chronicle.value) || 0));
  const mfSlots = document.getElementById('admin-ed-mainframeSlots'); if (mfSlots) save.mainframeSlots = Math.max(1, Math.floor(Number(mfSlots.value) || 3));
  if (save.stats) save.stats.lastSave = Date.now();
  return JSON.stringify(save);
}

// Zahl aus einem (fremden, evtl. manipulierten) Spielstand: nur endliche Zahlen, sonst 0 (CT-N1)
const finiteOr0 = (v) => { const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : 0; };
const asList = (v) => (Array.isArray(v) ? v : []);
const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// Exportiert für Tests (test/admin-editor.test.mjs)
export function renderAdminUserEditor(user) {
  let save = {};
  try { save = asObject(JSON.parse(user.game_save || '{}')); } catch (e) { /* ignore */ }
  const resources = asObject(save.resources), buildings = asObject(save.buildings), stats = asObject(save.stats);
  const techs = asList(save.techs), projects = asList(save.projects), artifacts = asList(save.artifacts);
  // Werte stammen aus dem Spielstand eines anderen Nutzers: als Zahl erzwingen UND escapen
  const input = (id, val, extra = '') => `<input id="${escapeHtml(id)}" class="input" type="number" value="${escapeHtml(String(finiteOr0(val)))}" min="0" ${extra} />`;
  return `<div class="stack" style="margin-top:12px">
    <p class="muted small">Bearbeite <strong>${escapeHtml(user.username)}</strong> – registriert ${escapeHtml(String(user.created_at || '—'))}</p>
    <div class="admin-editor-section"><div class="eyebrow">Account</div><div class="admin-editor-grid">
      <label class="lbl">Prestige-Score ${input('admin-editor-prestige', user.prestige_score, 'step="1"')}</label>
      <label class="lbl">Total Scrap ${input('admin-editor-scrap', user.total_scrap)}</label>
      <label class="lbl">Flag-Grund <input id="admin-editor-flag-reason" class="input" type="text" value="${escapeHtml(user.flag_reason || '')}" /></label>
      <label class="lbl" style="flex-direction:row;align-items:center;gap:8px"><input id="admin-editor-flagged" type="checkbox" ${user.flagged ? 'checked' : ''} /> Geflaggt</label>
      <label class="lbl">Neues Passwort (leer = unverändert) <input id="admin-editor-new-password" class="input" type="password" autocomplete="new-password" /></label>
    </div></div>
    <div class="admin-editor-section"><div class="eyebrow">Ressourcen</div><div class="admin-editor-grid">${RESOURCES.map(r => `<label class="lbl">${escapeHtml(RESOURCE_LABELS[r])} ${input(`admin-ed-res-${r}`, resources[r] ?? 0)}</label>`).join('')}</div></div>
    <div class="admin-editor-section"><div class="eyebrow">Statistiken</div><div class="admin-editor-grid">
      ${[['lifetime', 'Spielzeit (s)'], ['prestigeCount', 'Prestige'], ['projectsBuilt', 'Releases'], ['expeditionsDone', 'Aufträge'], ['manualClicks', 'Klicks'], ['fleetXP', 'Agentur-XP'], ['fleetLevel', 'Agentur-Level']].map(([f, l]) => `<label class="lbl">${l} ${input(`admin-ed-stat-${f}`, stats[f] ?? 0)}</label>`).join('')}
      <label class="lbl">Chronicle-XP ${input('admin-ed-chronicle', save.chronicle ?? 0)}</label>
      <label class="lbl">Mainframe-Slots ${input('admin-ed-mainframeSlots', save.mainframeSlots ?? 3, 'min="1"')}</label>
    </div></div>
    <div class="admin-editor-section"><div class="eyebrow">Gebäude</div><div class="admin-editor-grid">${BUILDINGS.map(bd => `<label class="lbl">${escapeHtml(bd.name)} ${input(`admin-ed-bld-${bd.id}`, buildings[bd.id] ?? 0, 'step="1"')}</label>`).join('')}</div></div>
    <div class="admin-editor-section"><div class="eyebrow">Technologien</div><div class="admin-editor-checks">${TECHS.map(t => `<label><input type="checkbox" id="admin-ed-tech-${t.id}" ${techs.includes(t.id) ? 'checked' : ''} /> ${escapeHtml(t.name)}</label>`).join('')}</div></div>
    <div class="admin-editor-section"><div class="eyebrow">Releases</div><div class="admin-editor-checks">${PROJECTS.map(p => `<label><input type="checkbox" id="admin-ed-proj-${p.id}" ${projects.includes(p.id) ? 'checked' : ''} /> ${escapeHtml(p.name)}</label>`).join('')}</div></div>
    <div class="admin-editor-section"><div class="eyebrow">Funde</div><div class="admin-editor-checks">${ARTIFACTS.map(a => `<label><input type="checkbox" id="admin-ed-art-${a.id}" ${artifacts.includes(a.id) ? 'checked' : ''} /> ${escapeHtml(a.name)}</label>`).join('')}</div></div>
    <div class="toggle-row" style="position:sticky;bottom:0;background:var(--surface);padding:10px 0"><button class="btn primary" data-action="admin-save-user-data" data-username="${escapeHtml(user.username)}">Speichern</button><button class="btn" data-action="admin-clear-editor">Schließen</button></div>
  </div>`;
}

function renderAdmin() {
  const rows = adminUsers;
  return `
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Moderation</div><h3>${getIcon('shield')} Geflaggte Accounts</h3><div class="sub">Geflaggte User sind aus dem Leaderboard ausgeblendet.</div></div><button class="btn sm" data-action="admin-refresh">Aktualisieren</button></div>
      <div class="stack">${rows.length ? rows.map(u => `<div class="admin-user-row"><div class="admin-user-info"><strong>${escapeHtml(u.username)}</strong><span class="muted">Prestige ${escapeHtml(fmt(finiteOr0(u.prestige_score)))} · Scrap ${escapeHtml(fmt(finiteOr0(u.total_scrap)))}</span><span class="bad small">${escapeHtml(u.flag_reason || '—')}</span></div><div class="admin-user-actions"><button class="btn xs" data-action="admin-unflag" data-username="${escapeHtml(u.username)}">Entflaggen</button><button class="btn xs danger" data-action="admin-ban" data-username="${escapeHtml(u.username)}">Neu flaggen</button><button class="btn xs" data-action="admin-rename-user" data-username="${escapeHtml(u.username)}">Umbenennen</button><button class="btn xs danger" data-action="admin-delete-user" data-username="${escapeHtml(u.username)}">Löschen</button></div></div>`).join('') : '<p class="muted small">Keine geflaggten User.</p>'}</div>
    </section>
    <div class="grid-3">
      <section class="panel"><div class="eyebrow">Flaggen</div><div class="admin-form" style="margin-top:8px"><input id="admin-flag-username" class="input" placeholder="Username" /><input id="admin-flag-reason" class="input" placeholder="Grund" /><button class="btn danger sm" data-action="admin-flag-submit">Flaggen</button></div></section>
      <section class="panel"><div class="eyebrow">Umbenennen</div><div class="admin-form" style="margin-top:8px"><input id="admin-rename-old-username" class="input" placeholder="Alter Name" /><input id="admin-rename-new-username" class="input" placeholder="Neuer Name" /><button class="btn sm" data-action="admin-rename-user">Umbenennen</button></div></section>
      <section class="panel"><div class="eyebrow">Löschen</div><div class="admin-form" style="margin-top:8px"><input id="admin-delete-username" class="input" placeholder="Username" /><button class="btn danger sm" data-action="admin-delete-user">Löschen</button></div></section>
    </div>
    <section class="panel">
      <div class="panel-head"><div><div class="eyebrow">Editor</div><h3>${getIcon('settings')} Spielstand bearbeiten</h3></div></div>
      <div class="admin-form"><input id="admin-editor-username" class="input" placeholder="Username" /><button class="btn sm" data-action="admin-load-user">Laden</button></div>
      ${adminSelectedUser ? renderAdminUserEditor(adminSelectedUser) : ''}
    </section>
  `;
}

// ═══════════════════════════ CYBER EVENT ═══════════════════════════
function renderDecisionOverlay() {
  const def = currentDecisionDef();
  if (!def || !state.decision) return '';
  const remaining = Math.max(0, (state.decision.endsAt - Date.now()) / 1000);
  const total = Math.max(1, (state.decision.endsAt - state.decision.startedAt) / 1000);
  return `<div class="cyber-panel info decision">
    <div class="cyber-head"><span style="font-size:1.4rem">${def.icon}</span><strong>${escapeHtml(def.title)}</strong><span class="t" style="color:var(--muted)">${fmtSec(remaining)}</span></div>
    <div class="cyber-desc">${escapeHtml(def.text)}</div>
    <div class="progress thin"><span style="width:${safeNum((remaining / total) * 100).toFixed(1)}%"></span></div>
    <div class="stack" style="gap:6px">${def.options.map((o, i) => `<button class="btn ${i === 0 ? 'primary' : ''} block decision-opt" data-action="decide" data-index="${i}" style="flex-direction:column;align-items:flex-start;gap:2px;padding:8px 12px"><span>${escapeHtml(o.label)}</span><span class="small" style="font-weight:500;opacity:0.8;white-space:normal;text-align:left">${escapeHtml(o.desc)}</span></button>`).join('')}</div>
  </div>`;
}

export function renderCyberEventOverlay() {
  const ce = state.cyberEvent;
  if (!ce) return renderDecisionOverlay();
  // Name, Farbe, Icon und Klickziel kommen aus der Definition (Spielcode), nicht aus dem Spielstand (Fund 4)
  const def = cyberEventDef(ce.id);
  if (!def) return renderDecisionOverlay();
  const remaining = Math.max(0, (Number(ce.endsAt) - Date.now()) / 1000);
  const clicksDone = safeInt(ce.clicksDone);
  const pct = def.type === 'interactive'
    ? Math.min(100, (clicksDone / def.clicksRequired) * 100)
    : Math.min(100, (1 - remaining / ((Number(ce.endsAt) - Number(ce.startedAt)) / 1000)) * 100);
  return `<div class="cyber-panel ${escapeHtml(def.color)}">
    <div class="cyber-head"><span style="font-size:1.4rem">${escapeHtml(def.icon || '⚡')}</span><strong>${escapeHtml(def.name)}</strong><span class="t">${fmtSec(remaining)}</span></div>
    <div class="cyber-desc">${escapeHtml(def.desc)}</div>
    <div class="progress"><span style="width:${safeNum(pct).toFixed(1)}%"></span></div>
    ${def.type === 'interactive' ? `<button class="btn primary block cyber-btn" data-action="cyber-event-click">${escapeHtml(def.icon || '⚡')} Patch deployen (${clicksDone}/${safeInt(def.clicksRequired)})</button>` : '<div class="muted small" style="text-align:center">Wird automatisch aktiv…</div>'}
  </div>`;
}

// ═══════════════════════════ DISPATCH ═══════════════════════════
export function renderTabContent() {
  switch (state.selectedTab) {
    case 'buildings': return renderBuildings();
    case 'research': return renderResearch();
    case 'projects': return renderProjects();
    case 'expansion': return renderExpansion();
    case 'market': return renderMarket();
    case 'prestige': return renderPrestige();
    case 'roadmap': return renderRoadmap();
    case 'mail': return renderMail();
    case 'community': return renderCommunity();
    case 'coding': return renderCoding();
    case 'codex': return renderCodex();
    case 'account': return renderAccount();
    case 'admin': return renderAdmin();
    case 'overview':
    default: return renderOverview();
  }
}
