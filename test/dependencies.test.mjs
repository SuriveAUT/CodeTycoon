// CT-N5: Vite (Dev-Server/Build) und seroval (über solid-js) auf gepatchten Versionen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cmp = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};

for (const [name, min] of Object.entries({ vite: '8.1.7', seroval: '1.6.10' })) {
  test(`${name} ≥ ${min}`, () => {
    const v = require(`${name}/package.json`).version;
    assert.ok(cmp(v, min) >= 0, `${name} ${v} < ${min}`);
  });
}
