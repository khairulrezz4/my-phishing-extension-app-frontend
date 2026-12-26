// In-memory stand-in for the chrome.* APIs used by src/utils and public/background.js.
export function installChromeMock({ id = 'abcdefghijklmnopabcdefghijklmnop' } = {}) {
  const area = () => {
    const data = {};
    const pick = (keys) => {
      if (keys == null) return { ...data };
      const out = {};
      for (const k of [keys].flat()) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    };
    return {
      data,
      get: (keys, cb) => { const r = pick(keys); return cb ? cb(r) : Promise.resolve(r); },
      set: (items, cb) => { Object.assign(data, structuredClone(items)); return cb ? cb() : Promise.resolve(); },
      remove: (keys, cb) => { for (const k of [keys].flat()) delete data[k]; return cb ? cb() : Promise.resolve(); },
    };
  };
  const chrome = {
    runtime: { id, lastError: undefined },
    storage: { local: area(), session: area() },
  };
  globalThis.chrome = chrome;
  return chrome;
}
