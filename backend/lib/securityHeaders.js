// Sicherheits-Header und Content-Security-Policy (CT-N6).
//
// Die UI entsteht über innerHTML; die CSP ist die zweite Verteidigungslinie gegen XSS (CT-N1): keine Inline-Skripte,
// keine Inline-Event-Handler, kein eval und kein WebAssembly im Hauptdokument, Skripte und fetch nur zur eigenen
// Origin. Inline-Styles bleiben erlaubt (style="…" wird überall genutzt, führt keinen Code aus).
//
// Der Python-Worker (assets/pyWorker-*.js) bekommt eine eigene CSP: Pyodide braucht WebAssembly und lädt Pakete von
// jsDelivr. Ein Worker gilt nach seiner eigenen, mit dem Worker-Skript gelieferten CSP. Deshalb stehen jsDelivr und
// 'wasm-unsafe-eval' nur dort (Fix-Welle 2, Fund 11; headless geprüft: der Worker lädt Pyodide und führt Code aus).
// Der Worker hat weder DOM noch localStorage (kein Token), daher ist 'unsafe-eval' dort vertretbar.
//
// CSP_MODE: enforce (Standard) | report-only (nur melden, Notfall-Schalter) | off
// CSP_CONNECT_SRC: zusätzliche Ziele für fetch, z. B. eine externe API (VITE_API_BASE_URL), durch Leerzeichen getrennt
const PYODIDE_ORIGIN = 'https://cdn.jsdelivr.net';

function buildCsp(env = process.env) {
  const extraConnect = String(env.CSP_CONNECT_SRC || '').split(/\s+/).filter(Boolean);
  const directives = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    'font-src': ["'self'", 'https://fonts.gstatic.com'],
    'img-src': ["'self'", 'data:'],
    'connect-src': ["'self'", ...extraConnect],
    'worker-src': ["'self'"],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
}

function buildWorkerCsp(env = process.env) {
  const extraConnect = String(env.CSP_CONNECT_SRC || '').split(/\s+/).filter(Boolean);
  return [
    "default-src 'self'",
    `script-src 'self' ${PYODIDE_ORIGIN} 'unsafe-eval' 'wasm-unsafe-eval'`,
    `connect-src 'self' ${PYODIDE_ORIGIN} ${extraConnect.join(' ')}`.trim(),
    "object-src 'none'",
    "base-uri 'none'",
  ].join('; ');
}

function cspHeaderName(mode) {
  if (mode === 'off') return null;
  if (mode === 'report-only') return 'Content-Security-Policy-Report-Only';
  return 'Content-Security-Policy';
}

const WORKER_PATH = /^\/assets\/pyWorker[-.][^/]*\.js$/;

function securityHeaders(env = process.env) {
  const mode = String(env.CSP_MODE || 'enforce').trim().toLowerCase();
  if (!['enforce', 'report-only', 'off'].includes(mode)) {
    throw new Error(`CSP_MODE=${env.CSP_MODE} unbekannt (enforce | report-only | off).`);
  }
  const header = cspHeaderName(mode);
  const csp = buildCsp(env);
  const workerCsp = buildWorkerCsp(env);
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (header) res.setHeader(header, WORKER_PATH.test(req.path) ? workerCsp : csp);
    next();
  };
}

module.exports = { securityHeaders, buildCsp, buildWorkerCsp };
