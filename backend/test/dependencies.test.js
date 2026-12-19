// CT-N5: Laufzeit-Abhängigkeiten mit bekannten DoS-Lücken sind auf gepatchten Versionen.
const test = require('node:test');
const assert = require('node:assert/strict');

const cmp = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};
const installed = (name) => require(require.resolve(`${name}/package.json`, { paths: [require.resolve('express')] })).version;

const MIN = {
  'body-parser': '1.20.9',  // DoS über komprimierte Bodies (npm audit, Stand 12/2026)
  compression: '1.8.2',     // Speicherleck bei abgebrochener Antwort
  express: '4.22.3',
  qs: '6.16.1',
};

for (const [name, min] of Object.entries(MIN)) {
  test(`${name} ≥ ${min}`, () => {
    const v = name === 'compression' || name === 'express' ? require(`${name}/package.json`).version : installed(name);
    assert.ok(cmp(v, min) >= 0, `${name} ${v} < ${min}`);
  });
}
