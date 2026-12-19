// Minimale Browser-Stubs, damit Frontend-Module headless in Node laden (wie scripts/sim.mjs).
// createMemoryStorage liefert einen eigenen Speicher (z. B. für mehrere simulierte Seitenaufrufe).
export function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}
if (!globalThis.localStorage) globalThis.localStorage = createMemoryStorage();
if (!globalThis.sessionStorage) globalThis.sessionStorage = createMemoryStorage();
