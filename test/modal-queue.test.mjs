// Fix-Welle 4, Fund B1: Ein verzögerter Dialog (Willkommen zurück, Doktrin) darf die Antwort eines offenen Dialogs
// (z. B. Abmelden, Übernahme) nie abfangen – Dialoge laufen über eine Queue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createModalQueue } from '../src/lib/modalQueue.js';

function setup() {
  const shown = [];
  let visible = null;
  const q = createModalQueue({ show: (spec) => { visible = spec.title; shown.push(spec.title); }, hide: () => { visible = null; } });
  return { q, shown, visible: () => visible };
}

test('Ein zweiter Dialog wartet und überschreibt die Antwort des offenen nicht', async () => {
  const { q, shown, visible } = setup();
  const conflict = q.open({ title: 'Cloud-Speichern fehlgeschlagen', buttons: [] });
  // verzögerter Willkommens-Dialog kommt, während die Frage offen ist
  const welcome = q.open({ title: 'Willkommen zurück', buttons: [] });
  assert.equal(visible(), 'Cloud-Speichern fehlgeschlagen');
  assert.equal(q.waitingCount(), 1);
  q.close('logout');
  assert.equal(await conflict, 'logout', 'die Antwort gehört der Konfliktfrage');
  assert.equal(visible(), 'Willkommen zurück', 'danach kommt der wartende Dialog');
  q.close('confirm');
  assert.equal(await welcome, 'confirm');
  assert.deepEqual(shown, ['Cloud-Speichern fehlgeschlagen', 'Willkommen zurück']);
  assert.equal(q.isOpen(), false);
});

test('Gleicher Schlüssel wird nicht doppelt eingereiht (Doktrin-Dialog)', async () => {
  const { q } = setup();
  const first = q.open({ title: 'Core Values wählen', key: 'doctrine', buttons: [] });
  assert.equal(await q.open({ title: 'Core Values wählen', key: 'doctrine', buttons: [] }), 'duplicate');
  assert.equal(q.currentKey(), 'doctrine');
  q.close('cancel');
  assert.equal(await first, 'cancel');
});

test('onClose liest Eingaben, bevor der nächste Dialog angezeigt wird', async () => {
  const order = [];
  const q = createModalQueue({ show: (s) => order.push(`show:${s.title}`), hide: () => order.push('hide') });
  const a = q.open({ title: 'Import', buttons: [], onClose: (r) => order.push(`read:${r}`) });
  q.open({ title: 'Doktrin', buttons: [] });
  q.close('confirm');
  await a;
  assert.deepEqual(order, ['show:Import', 'read:confirm', 'hide', 'show:Doktrin']);
});

test('Schließen ohne offenen Dialog ist wirkungslos', () => {
  const { q } = setup();
  assert.equal(q.close('cancel'), false);
});
