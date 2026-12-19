// Fix-Welle 2, Fund 1: Das Server-Schema muss ECHTE Client-Spielstände annehmen – erzeugt mit der Spiel-Engine über
// alle Phasen (laufender Sprint sp_manual, Wochen-Sprint, Vorstands-Sprint ms_sovereign, Standorte, Aufträge, Events,
// Cyber-Events, Entscheidungen, Börse, Labor, Mandate, Coding, Community, DevOps). sanitizeSave darf davon nichts
// verwerfen (sonst gingen Daten beim Cloud-Save verloren).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildClientSaves } from './fixtures/client-saves.mjs';

const require = createRequire(import.meta.url);
const { validateSave, sanitizeSave } = require('../backend/lib/saveValidation.js');

const saves = await buildClientSaves();
const committed = JSON.parse(readFileSync(new URL('../backend/test/fixtures/client-saves.json', import.meta.url), 'utf8'));

test('Generator deckt alle Phasen ab, inklusive laufender Sprints als String-ID', () => {
  assert.deepEqual(Object.keys(saves), ['fresh', 'early', 'midgame', 'cyberEvent', 'decision', 'event', 'afterRefactor',
    'sprintManual', 'weeklySprint', 'mandateSprint', 'lateGame']);
  assert.equal(saves.sprintManual.challenge, 'sp_manual');
  assert.equal(saves.mandateSprint.challenge, 'ms_sovereign');
  assert.match(saves.weeklySprint.challenge, /^wk:\d{4}-\d{2}-\d{2}$/);
  assert.ok(saves.midgame.colonies.length >= 2 && saves.midgame.expeditions.length >= 1);
  assert.ok(Object.keys(saves.midgame.stocks).length >= 3);
  assert.ok(saves.cyberEvent.cyberEvent && saves.decision.decision && saves.event.event);
  assert.ok(saves.afterRefactor.lab.running.length && saves.afterRefactor.devops.target);
});

test('jeder erzeugte Spielstand wird angenommen und unverändert gespeichert', () => {
  for (const [name, save] of Object.entries(saves)) {
    assert.equal(validateSave(save), null, name);
    assert.deepStrictEqual(sanitizeSave(save), save, `${name}: sanitizeSave verwirft Client-Daten`);
  }
});

test('eingecheckte Fixtures (Backend-Test) sind aktuell gültig', () => {
  assert.deepEqual(Object.keys(committed), Object.keys(saves));
  for (const [name, save] of Object.entries(committed)) {
    assert.equal(validateSave(save), null, name);
    assert.deepStrictEqual(sanitizeSave(save), save, name);
  }
});
