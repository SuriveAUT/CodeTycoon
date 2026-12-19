/* @refresh reload */
import { render } from 'solid-js/web';
import './index.css';
import { getTabLock, TAKEOVER_FLAG } from './lib/tabLock.js';

// Ein-Tab-Sperre (Fix-Welle 5, lib/tabLock.js): Das Spiel (und damit Spielstand, Speichern, Sync) wird erst geladen,
// wenn dieser Tab die Sperre hält. Verliert er sie („Hier weiterspielen“ in einem anderen Tab), friert er ein.
const root = document.getElementById('root');

function showBlocked() {
  root.innerHTML = `<div class="tab-blocked" data-tab-blocked="1" style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px">
    <section class="panel" style="max-width:420px;text-align:center">
      <h3>CodeTycoon ist in einem anderen Tab geöffnet</h3>
      <p class="muted">Damit dein Spielstand nicht doppelt gespeichert wird, läuft das Spiel immer nur in einem Tab.</p>
      <button class="btn primary" type="button" id="tab-takeover">Hier weiterspielen</button>
    </section>
  </div>`;
  document.getElementById('tab-takeover')?.addEventListener('click', () => {
    try { sessionStorage.setItem(TAKEOVER_FLAG, '1'); } catch (_) { /* ignore */ }
    window.location.reload();
  });
}

async function start() {
  const lock = getTabLock();
  window.addEventListener('storage', (e) => lock.handleStorageEvent(e));
  // Verlassen/Reload: Sperre freigeben, damit der nächste Seitenaufruf sofort spielen darf
  window.addEventListener('pagehide', () => lock.release());
  window.addEventListener('pageshow', (e) => { if (e.persisted) window.location.reload(); });

  let takeover = false;
  try { takeover = sessionStorage.getItem(TAKEOVER_FLAG) === '1'; sessionStorage.removeItem(TAKEOVER_FLAG); } catch (_) { /* ignore */ }
  const ok = takeover ? await lock.takeOver() : await lock.acquire();
  if (!ok) { showBlocked(); return; }

  const { default: App } = await import('./components/App.jsx');
  if (!lock.isActive()) { showBlocked(); return; }
  const dispose = render(() => <App />, root);
  lock.onLost(() => { dispose(); showBlocked(); });
}

if (root) start();
