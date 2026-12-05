import React from 'react';
import ReactDOM from 'react-dom/client';
import RFPasswordManagerPopup from './RFPasswordManagerPopup.jsx';
import './index.css';

// Dev server only: stand-in for the Chrome APIs a normal page lacks.
if (import.meta.env.DEV && !globalThis.chrome?.storage) {
  const event = { addListener() {}, removeListener() {} };
  const tab = { id: 1, url: 'https://example.com' };
  const read = () => JSON.parse(localStorage.getItem('mock') || '{}');
  const write = (data, cb) => { localStorage.setItem('mock', JSON.stringify(data)); cb?.(); };
  const session = new Map();
  globalThis.chrome = {
    runtime: { id: 'dev-mock', sendMessage: (_msg, cb) => cb?.({}) },
    storage: { local: {
      get: (_keys, cb) => cb(read()),
      set: (items, cb) => write({ ...read(), ...items }, cb),
      remove: (keys, cb) => { const d = read(); [keys].flat().forEach((k) => delete d[k]); write(d, cb); },
    }, session: {
      get: (keys, cb) => cb(Object.fromEntries([keys].flat().filter((k) => session.has(k)).map((k) => [k, session.get(k)]))),
      set: (items, cb) => { Object.entries(items).forEach(([k, v]) => session.set(k, v)); cb?.(); },
      remove: (keys, cb) => { [keys].flat().forEach((k) => session.delete(k)); cb?.(); },
    } },
    tabs: { query: (_q, cb) => cb([tab]), get: (_id, cb) => cb(tab), create: ({ url }) => window.open(url), onActivated: event, onUpdated: event },
  };
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RFPasswordManagerPopup />
  </React.StrictMode>
);
