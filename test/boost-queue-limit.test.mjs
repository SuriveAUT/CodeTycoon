// Fix-Welle 3, Fund 8: Client und Server nutzen dieselbe Grenze für wartende Boosts (backend/lib/sharedLimits.json)
import './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { validateSave } = require('../backend/lib/saveValidation.js');
const shared = require('../backend/lib/sharedLimits.json');
const { state, setState, normalizeState, defaultState, BOOST_QUEUE_MAX } = await import('../src/store/gameState.js');
const { setBoost } = await import('../src/engine/daily.js');

const entry = (i) => ({ name: `Boost ${i}`, effects: { scrap: 2 }, duration: 60_000 });

test('Client-Grenze = Server-Grenze (eine gemeinsame Konstante)', () => {
  assert.equal(BOOST_QUEUE_MAX, shared.BOOST_QUEUE_MAX);
  assert.ok(BOOST_QUEUE_MAX >= 10);
});

test('normalizeState behält genau so viele wartende Boosts, wie der Server annimmt', () => {
  const queue = Array.from({ length: BOOST_QUEUE_MAX + 5 }, (_, i) => entry(i));
  const n = normalizeState({ ...defaultState(), boostQueue: queue });
  assert.equal(n.boostQueue.length, BOOST_QUEUE_MAX, 'Client verwirft keine Boosts, die der Server erlauben würde');
  assert.equal(validateSave({ ...defaultState(), boostQueue: n.boostQueue }), null, 'Server nimmt die normalisierte Queue an');
  const tooMany = validateSave({ ...defaultState(), boostQueue: [...n.boostQueue, entry('x')] });
  assert.ok(tooMany, 'eine Queue über der Grenze lehnt der Server ab');
});

test('setBoost lässt die Queue nie über die gemeinsame Grenze wachsen', () => {
  const now = Date.now();
  setState('boost', { name: 'läuft', effects: { scrap: 2 }, endsAt: now + 3_600_000 });
  setState('boostQueue', []);
  for (let i = 0; i < BOOST_QUEUE_MAX + 3; i++) setBoost(entry(i), now);
  assert.equal(state.boostQueue.length, BOOST_QUEUE_MAX);
  assert.equal(state.boostQueue[0].name, 'Boost 0', 'ältere wartende Boosts bleiben erhalten');
  assert.equal(validateSave({ ...defaultState(), boostQueue: JSON.parse(JSON.stringify(state.boostQueue)) }), null);
});
