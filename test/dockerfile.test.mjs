// Fix-Welle 2, Fund 10: Das Produktions-Image läuft nicht als root; nur das DB-Verzeichnis ist für den Prozess
// schreibbar; Umgebungsdateien und lokale Datenbanken landen nicht im Image. (Laufzeit geprüft per docker build/run.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
const finalStage = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
const lines = finalStage.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));

test('letzte Stage wechselt vor CMD auf einen Nicht-root-Benutzer', () => {
  const userIdx = lines.findLastIndex(l => /^USER\s+/i.test(l));
  const cmdIdx = lines.findLastIndex(l => /^CMD\s+/i.test(l));
  assert.ok(userIdx >= 0, 'kein USER in der Produktions-Stage');
  assert.ok(userIdx < cmdIdx, 'USER muss vor CMD stehen');
  const user = lines[userIdx].split(/\s+/)[1];
  assert.ok(!['root', '0', '0:0'].includes(user), `läuft als ${user}`);
});

test('DB_PATH liegt in einem Verzeichnis, das dem Laufzeit-Benutzer gehört', () => {
  const dbPath = finalStage.match(/ENV\s+DB_PATH=(\S+)/)?.[1];
  assert.ok(dbPath, 'DB_PATH nicht gesetzt');
  const dir = dbPath.slice(0, dbPath.lastIndexOf('/'));
  assert.match(finalStage, new RegExp(`chown\\s+node:node\\s+${dir.replace(/\//g, '\\/')}`));
});

test('.dockerignore schließt .env-Dateien und SQLite-Dateien überall aus', () => {
  const ignore = readFileSync(new URL('../.dockerignore', import.meta.url), 'utf8').split('\n').map(l => l.trim());
  assert.ok(ignore.includes('**/.env') && ignore.includes('**/.env.*'));
  assert.ok(ignore.includes('**/*.sqlite'));
});
