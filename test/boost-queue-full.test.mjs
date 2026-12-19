// Fix-Welle 4, Fund B2: Bei voller Boost-Warteschlange wird nichts verbraucht und nichts als abgeholt markiert.
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { state, setState, BOOST_QUEUE_MAX } = await import('../src/store/gameState.js');
const { setBoost, useCoffee, claimStandup, canAddBoost } = await import('../src/engine/daily.js');
const { answerMail } = await import('../src/engine/mail.js');
const { applyCommunityState } = await import('../src/engine/community.js');
const { STREAK_CYCLE, dayKey } = await import('../src/data/daily.js');
const { MAILS } = await import('../src/data/mails.js');

const entry = (i) => ({ name: `Boost ${i}`, effects: { scrap: 2 }, duration: 60_000 });
function fillQueue(now = Date.now()) {
  setState('boost', { name: 'läuft', effects: { scrap: 2 }, endsAt: now + 3_600_000 });
  setState('boostQueue', Array.from({ length: BOOST_QUEUE_MAX }, (_, i) => entry(i)));
}
function emptyQueue() { setState('boost', null); setState('boostQueue', []); }

test('setBoost meldet started, queued und queue_full', () => {
  const now = Date.now();
  emptyQueue();
  assert.equal(setBoost(entry('a'), now), 'started');
  assert.equal(setBoost(entry('b'), now), 'queued');
  fillQueue(now);
  assert.equal(canAddBoost(now), false);
  assert.equal(setBoost(entry('x'), now), 'queue_full');
  assert.equal(state.boostQueue.length, BOOST_QUEUE_MAX);
});

test('Espresso bei voller Queue: keine Bohne verbraucht', () => {
  fillQueue();
  setState('coffee', { beans: 2, nextBeanAt: 0, used: 0 });
  const r = useCoffee('espresso');
  assert.equal(r.ok, false);
  assert.equal(r.queueFull, true);
  assert.equal(state.coffee.beans, 2);
  assert.equal(state.coffee.used, 0);
});

test('Retro-Standup bei voller Queue: nichts ausgezahlt, Standup bleibt offen; danach normal', () => {
  const now = Date.now();
  fillQueue(now);
  // Gestern geholt, Streak 6 → heute ist der Retro-Tag (Streak 7, Boost)
  setState('daily', 'lastClaimDay', dayKey(now) - 1);
  setState('daily', 'streak', STREAK_CYCLE - 1);
  const scrapBefore = state.resources.scrap;
  const claimsBefore = state.daily.claimsTotal || 0;
  const info = claimStandup(now);
  assert.equal(info.queueFull, true);
  assert.equal(state.resources.scrap, scrapBefore, 'keine Auszahlung');
  assert.equal(state.daily.claimsTotal || 0, claimsBefore);
  assert.equal(state.daily.lastClaimDay, dayKey(now) - 1, 'nicht als abgeholt markiert');
  assert.equal(state.daily.streak, STREAK_CYCLE - 1);
  emptyQueue();
  const ok = claimStandup(now);
  assert.equal(ok.week, true);
  assert.equal(state.daily.lastClaimDay, dayKey(now));
  assert.equal(state.boost?.name, 'Retro-Bonus');
});

test('Mail-Antwort mit Boost bei voller Queue bleibt unbeantwortet', () => {
  fillQueue();
  const def = MAILS.find(m => m.choices?.some(c => c.boost));
  const index = def.choices.findIndex(c => c.boost);
  setState('mail', 'inbox', [{ id: def.id, at: Date.now(), read: false, choice: null }]);
  const r = answerMail(def.id, index);
  assert.equal(r.queueFull, true);
  assert.equal(state.mail.inbox[0].choice, null);
  emptyQueue();
  const parts = answerMail(def.id, index);
  assert.ok(Array.isArray(parts));
  assert.equal(state.mail.inbox[0].choice, index);
});

test('Community-Meilensteine bei voller Queue: nicht als abgeholt markiert, später nachgeholt', () => {
  const now = Date.now();
  setState('boost', { name: 'läuft', effects: { scrap: 2 }, endsAt: now + 3_600_000 });
  setState('boostQueue', Array.from({ length: BOOST_QUEUE_MAX - 1 }, (_, i) => entry(i)));
  setState('community', 'claimed', []);
  const server = { projectsDone: 3, me: { contributor: true, packagesTotal: 4, badges: 0, rewards: ['m1', 'm2', 'm3'] } };
  const first = applyCommunityState(server);
  assert.deepEqual([...first], ['m1']);
  assert.equal(first.queueFull, 2);
  assert.deepEqual([...state.community.claimed], ['m1']);
  assert.equal(state.boostQueue.length, BOOST_QUEUE_MAX);
  emptyQueue();
  const second = applyCommunityState(server);
  assert.deepEqual([...second], ['m2', 'm3']);
  assert.equal(second.queueFull, 0);
  assert.deepEqual([...state.community.claimed], ['m1', 'm2', 'm3']);
});
