// Headless-Smoke Fix-Welle 6 (Server-Revision, Compare-and-Swap): zwei Fenster (zwei Browser-Kontexte = zwei
// Geräte) mit demselben Konto laden hoch. Das zweite bekommt 409 und den Konfliktdialog statt die Cloud zu
// überschreiben; „Diesen Stand behalten“ gilt danach, das erste Fenster bekommt seinerseits den Dialog und lädt den
// Cloud-Stand. Echter Build + echtes Backend, nicht Teil von `npm test`.
//
//   npm run build
//   (cd backend && PORT=3929 DB_PATH=/tmp/smoke-cas.db JWT_SECRET=<zufällig, ≥ 32 Zeichen> node server.js) &
//   SMOKE_DB=/tmp/smoke-cas.db PLAYWRIGHT=<Pfad zu node_modules/playwright> CHROME_BIN=<optional> \
//     node scripts/smoke-conflict.cjs http://127.0.0.1:3929
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const path = require('node:path');
const BASE = process.argv[2] || 'http://127.0.0.1:3929';
const checks = [];
const modalLog = [];
function check(name, ok, detail = '') { checks.push({ name, ok: Boolean(ok), detail }); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const sqlite3 = require(path.join(__dirname, '../backend/node_modules/sqlite3'));
function cloudRow(username) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(process.env.SMOKE_DB, sqlite3.OPEN_READONLY, (e) => { if (e) reject(e); });
    db.get('SELECT game_save, save_revision FROM users WHERE username = ?', [username], (err, row) => {
      db.close();
      if (err) return reject(err);
      resolve({ revision: row?.save_revision ?? null, clicks: row?.game_save ? JSON.parse(row.game_save).stats.manualClicks : null });
    });
  });
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN });
  const pageErrors = [];
  const user = 'cas_anna';
  const password = 'pw-anna-123456';
  const reg = await (await browser.newContext()).request.post(`${BASE}/api/auth/register`, { data: { username: user, password } });
  check('register', reg.ok(), await reg.text());

  async function openWindow(label) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('pageerror', e => pageErrors.push(`${label}: ${e.message}`));
    page.on('dialog', d => d.dismiss());
    await page.goto(BASE + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('[data-action="manual-click"]'));
    await closeModals(page);
    await gotoAccount(page);
    await page.fill('#auth-user', user);
    await page.fill('#auth-pass', password);
    await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.click('[data-action="auth-login"]')]);
    await page.waitForFunction(() => document.querySelector('[data-action="manual-click"]'));
    await page.waitForTimeout(1500);
    return page;
  }
  async function gotoAccount(page) {
    await page.evaluate(() => { const b = document.querySelector('.nav-item[data-tab="account"]'); if (b) b.click(); });
    await page.waitForSelector('[data-panel="local-saves"]', { timeout: 10000 });
  }
  async function closeModals(page) {
    for (let i = 0; i < 5; i++) {
      const open = await page.$('.modal-box:not(.hidden)');
      if (!open) return;
      const txt = await open.innerText();
      // Den Konfliktdialog nie wegdrücken
      if (/Cloud-Stand oder diesen Stand behalten/.test(txt)) return;
      modalLog.push(txt.slice(0, 120).replace(/\s+/g, ' '));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }
  }
  async function clickN(page, n) {
    await closeModals(page);
    await page.evaluate(() => { const b = document.querySelector('.nav-item[data-tab="overview"]'); if (b) b.click(); });
    for (let i = 0; i < n; i++) await page.click('[data-action="manual-click"] >> nth=0');
  }
  const conflictOpen = (page) => page.evaluate(() => {
    const m = document.querySelector('.modal-box:not(.hidden)');
    return Boolean(m && /Cloud-Stand oder diesen Stand behalten/.test(m.innerText));
  });
  const metaRevision = (page) => page.evaluate(() => {
    const raw = localStorage.getItem('codetycoon_slotmeta:account:' + localStorage.getItem('astraforge_user_id'));
    return raw ? JSON.parse(raw).revision : null;
  });
  async function forceSync(page) {
    if (await conflictOpen(page)) return;   // Dialog ist schon da (Autosave bekam 409)
    await closeModals(page);
    await gotoAccount(page);
    await page.click('[data-action="force-sync"]');
  }
  async function conflictModal(page) {
    await page.waitForFunction(() => {
      const m = document.querySelector('.modal-box:not(.hidden)');
      return m && /Cloud-Stand oder diesen Stand behalten/.test(m.innerText);
    }, null, { timeout: 20000 });
    return page.innerText('.modal-box:not(.hidden)');
  }
  async function clickModal(page, label) {
    await page.locator('.modal-box:not(.hidden) button', { hasText: label }).first().click();
  }
  const slotClicks = (page) => page.evaluate(() => {
    const raw = localStorage.getItem('codetycoon_save:account:' + localStorage.getItem('astraforge_user_id'));
    return raw ? JSON.parse(raw).stats.manualClicks : null;
  });

  // Beide Fenster laden denselben Cloud-Stand. Ihre Start-Uploads (inkl. Wiederholung nach 429) abwarten; danach ist
  // ein Fenster auf der aktuellen Revision, das andere veraltet.
  const w1 = await openWindow('W1');
  const w2 = await openWindow('W2');
  await sleep(20000);
  const start = await cloudRow(user);
  const r1 = await metaRevision(w1);
  const r2 = await metaRevision(w2);
  const [a, b] = r2 === start.revision && r1 !== start.revision ? [w2, w1] : [w1, w2];
  check('Start: ein Fenster auf der Cloud-Revision', r1 === start.revision || r2 === start.revision, JSON.stringify({ start, r1, r2 }));

  // A speichert zuerst (Revision +1), B baut auf einer älteren Revision auf
  if (!(await conflictOpen(b))) await clickN(b, 7);
  await clickN(a, 3);
  await sleep(8500);
  await forceSync(a);
  await a.waitForTimeout(2500);
  const afterA = await cloudRow(user);
  check('Fenster A: Upload angenommen, Revision steigt', afterA.revision > start.revision, `start=${start.revision} afterA=${afterA.revision}`);

  await forceSync(b);
  const textB = await conflictModal(b);
  const afterB = await cloudRow(user);
  check('Fenster B: 409 → Konfliktdialog', /Revision \d+/.test(textB), textB.slice(0, 200).replace(/\s+/g, ' '));
  check('Fenster B: Dialog nennt die Cloud-Revision', textB.includes(`Revision ${afterA.revision}`), `erwartet Revision ${afterA.revision}`);
  check('Fenster B: Cloud NICHT überschrieben', afterB.revision === afterA.revision && afterB.clicks === afterA.clicks, JSON.stringify({ afterA, afterB }));
  check('Dialog bietet Export beider Stände', /Cloud exportieren/.test(textB) && /Diesen exportieren/.test(textB));

  // B behält seinen Stand: mit der aktuellen Revision erneut gesendet
  // Speichert A (Autosave) zwischendurch erneut, bekommt B einen neuen Konflikt mit höherer Revision – dann erneut
  // „Behalten“. Erfolg: die Cloud trägt B's Stand.
  await sleep(8500);
  let keeps = 0;
  let afterKeep = await cloudRow(user);
  let bLocal = null;
  for (let i = 0; i < 80; i++) {
    if (keeps < 4 && await conflictOpen(b)) { await clickModal(b, 'Diesen Stand behalten'); keeps++; }
    await sleep(500);
    afterKeep = await cloudRow(user);
    bLocal = await slotClicks(b);
    if (afterKeep.revision > afterA.revision && afterKeep.clicks === bLocal && !(await conflictOpen(b))) break;
  }
  check('„Behalten“ geklickt', keeps >= 1, `keeps=${keeps}`);
  check('„Behalten“: B-Stand gilt, mit neuer Revision', afterKeep.revision > afterA.revision && afterKeep.clicks === bLocal && bLocal !== afterA.clicks,
    JSON.stringify({ afterKeep, bLocal, keeps }));

  // A ist jetzt veraltet: eigener Konflikt, A lädt den Cloud-Stand
  await sleep(8500);
  await forceSync(a);
  const textA = await conflictModal(a);
  check('Fenster A: jetzt selbst Konfliktdialog', textA.includes(`Revision ${afterKeep.revision}`), textA.slice(0, 160).replace(/\s+/g, ' '));
  await clickModal(a, 'Cloud-Stand laden');
  await a.waitForTimeout(1500);
  await closeModals(a);
  const aLocal = await slotClicks(a);
  const end = await cloudRow(user);
  check('„Cloud-Stand laden“: A übernimmt den B-Stand, Cloud unverändert', aLocal === afterKeep.clicks && end.revision === afterKeep.revision,
    JSON.stringify({ aLocal, end }));

  check('Keine Seitenfehler', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  console.log(JSON.stringify(checks.map(c => `${c.ok ? 'ok' : 'FAIL'} ${c.name} ${c.detail}`), null, 1));
  console.log('MODALS', JSON.stringify(modalLog));
  console.log(`SMOKE ${checks.every(c => c.ok) ? 'OK' : 'FAIL'} ${checks.filter(c => c.ok).length}/${checks.length}`);
  await browser.close();
  process.exit(checks.every(c => c.ok) ? 0 : 1);
})().catch((e) => {
  console.error(e.message.split('\n')[0]);
  console.log(JSON.stringify(checks.map(c => `${c.ok ? 'ok' : 'FAIL'} ${c.name} ${c.detail}`), null, 1));
  console.log('MODALS', JSON.stringify(modalLog));
  process.exit(1);
});
