// CT-N6: Sicherheits-Header und CSP, die Inline-Skripte blockiert.
const { startApp } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityHeaders } = require('../lib/securityHeaders');

let ctx;
test.before(async () => { ctx = await startApp(); });
test.after(() => ctx.close());

const parse = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

test('Dokument und API tragen Sicherheits-Header', async () => {
  for (const url of ['/', '/health', '/api/game/leaderboard']) {
    const r = await ctx.api('GET', url);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', url);
    assert.equal(r.headers.get('x-frame-options'), 'DENY', url);
    assert.ok(r.headers.get('referrer-policy'), url);
    assert.equal(r.headers.get('x-powered-by'), null, url);
    assert.ok(r.headers.get('content-security-policy'), `${url}: keine CSP`);
  }
});

test('CSP des Dokuments blockiert Inline-Skripte, eval und Framing', async () => {
  const csp = parse((await ctx.api('GET', '/')).headers.get('content-security-policy'));
  assert.ok(csp['script-src'].includes("'self'"));
  assert.ok(!csp['script-src'].includes("'unsafe-inline'"), 'unsafe-inline in script-src');
  assert.ok(!csp['script-src'].includes("'unsafe-eval'"), 'unsafe-eval in script-src');
  assert.ok(!csp['script-src'].some((s) => s === '*' || s === 'https:' || s === 'data:'), 'zu weite script-src');
  assert.deepEqual(csp['object-src'], ["'none'"]);
  assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
  assert.deepEqual(csp['base-uri'], ["'self'"]);
});

test('Python-Worker bekommt eigene CSP mit WebAssembly, Hauptdokument nicht', async () => {
  const r = await ctx.api('GET', '/assets/pyWorker-abc123.js');
  const csp = parse(r.headers.get('content-security-policy'));
  assert.ok(csp['script-src'].includes("'wasm-unsafe-eval'"));
  assert.ok(csp['script-src'].includes('https://cdn.jsdelivr.net'));
  const doc = parse((await ctx.api('GET', '/assets/index-abc123.js')).headers.get('content-security-policy'));
  assert.ok(!doc['script-src'].includes("'unsafe-eval'"));
  // Fix-Welle 2, Fund 11: CDN und WebAssembly nur im Worker, nicht im Hauptdokument
  const page = parse((await ctx.api('GET', '/')).headers.get('content-security-policy'));
  for (const directive of ['script-src', 'connect-src']) {
    assert.ok(!page[directive].includes('https://cdn.jsdelivr.net'), `jsDelivr in ${directive} des Dokuments`);
  }
  assert.ok(!page['script-src'].includes("'wasm-unsafe-eval'"), 'wasm-unsafe-eval im Dokument');
  assert.deepEqual(page['script-src'], ["'self'"]);
});

test('CSP_MODE report-only / off, unbekannter Modus wirft', () => {
  const headersFor = (env) => {
    const set = {};
    securityHeaders(env)({ path: '/' }, { setHeader: (k, v) => { set[k] = v; } }, () => {});
    return set;
  };
  assert.ok(headersFor({ CSP_MODE: 'report-only' })['Content-Security-Policy-Report-Only']);
  assert.equal(headersFor({ CSP_MODE: 'off' })['Content-Security-Policy'], undefined);
  assert.equal(headersFor({ CSP_MODE: 'off' })['X-Frame-Options'], 'DENY');
  assert.throws(() => securityHeaders({ CSP_MODE: 'lax' }), /unbekannt/);
  assert.match(headersFor({ CSP_CONNECT_SRC: 'https://api.example.org' })['Content-Security-Policy'], /connect-src 'self' https:\/\/api\.example\.org/);
});
