// Erzeugt backend/test/fixtures/client-saves.json: echte Client-Spielstände aller Spielphasen (test/fixtures/client-saves.mjs).
// Neu erzeugen, wenn sich das Save-Format ändert:  node scripts/gen-save-fixtures.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildClientSaves } from '../test/fixtures/client-saves.mjs';

const out = fileURLToPath(new URL('../backend/test/fixtures/client-saves.json', import.meta.url));
const saves = await buildClientSaves();
writeFileSync(out, `${JSON.stringify(saves, null, 1)}\n`);
console.error(`${Object.keys(saves).length} Spielstände → ${out}`);
