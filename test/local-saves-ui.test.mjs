// Fix-Welle 4: Speicherverwaltung im Account-Tab – Liste, Export, Löschen (nicht der aktive Stand), keine Übernahme als Gast
import { createMemoryStorage } from './setup-browser-stubs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = createMemoryStorage();
const { renderLocalSaves } = await import('../src/components/renderers.js');
const { ACTIVE_SLOT } = await import('../src/store/gameState.js');
const { slotKey, BACKUP_PREFIX, LEGACY_SAVE_KEY } = await import('../src/lib/saveSlots.js');

test('Liste zeigt alle lokalen Stände; aktiver Stand ohne Löschen, als Gast keine Übernahme', () => {
  assert.equal(ACTIVE_SLOT, 'guest');
  localStorage.setItem(slotKey('guest'), JSON.stringify({ stats: { lastSave: 1, lifetime: 60, prestigeCount: 1 } }));
  localStorage.setItem(slotKey('account:7'), JSON.stringify({ stats: { lastSave: 2, lifetime: 120, prestigeCount: 3 } }));
  localStorage.setItem(LEGACY_SAVE_KEY, JSON.stringify({ stats: { lastSave: 3 } }));
  localStorage.setItem(`${BACKUP_PREFIX}7:5`, JSON.stringify({ userId: '7', username: '<b>anna</b>', at: 5, save: { stats: {} } }));
  const html = renderLocalSaves();
  for (const key of [slotKey('guest'), slotKey('account:7'), LEGACY_SAVE_KEY, `${BACKUP_PREFIX}7:5`]) {
    assert.match(html, new RegExp(`data-action="save-export" data-key="${key}"`));
  }
  assert.doesNotMatch(html, new RegExp(`data-action="save-delete" data-key="${slotKey('guest')}"`), 'aktiver Stand nur über „Alles löschen“');
  assert.match(html, new RegExp(`data-action="save-delete" data-key="${slotKey('account:7')}"`));
  assert.doesNotMatch(html, /save-adopt/, 'als Gast nichts übernehmen');
  assert.doesNotMatch(html, /<b>anna<\/b>/, 'Namen werden escaped');
});
