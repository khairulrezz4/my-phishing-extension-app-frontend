// src/utils/url.js

// Saved sites may omit the scheme; treat those as https.
export function withScheme(site) {
  const s = (site || '').trim();
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

// Origin of a saved site or tab URL, or null when it does not parse.
export function originOf(site) {
  try {
    return new URL(withScheme(site)).origin;
  } catch {
    return null;
  }
}

export function faviconFor(site) {
  const origin = originOf(site);
  return origin ? `${origin}/favicon.ico` : '';
}

const AUTH_SEGMENTS = ['signin', 'login', 'auth', 'authenticate'];

// e.g. /v3/signin/identifier -> /v3/signin
function authBasePath(path) {
  const parts = path.split('/').filter(Boolean);
  const i = parts.findIndex((p) => AUTH_SEGMENTS.includes(p.toLowerCase()));
  return i === -1 ? path : '/' + parts.slice(0, i + 1).join('/');
}

// True when the page URL is on the exact origin of a saved credential (path matched loosely).
export function checkUrlMatchesCredentials(currentUrl, creds) {
  if (!currentUrl || !creds || creds.length === 0) return false;
  let current;
  try {
    current = new URL(currentUrl);
  } catch {
    return false;
  }
  const currPath = current.pathname;
  const currentBase = authBasePath(currPath);

  return creds.some((cred) => {
    let saved;
    try {
      saved = new URL(withScheme(cred.site));
    } catch {
      return false;
    }
    if (saved.origin !== current.origin) return false;
    const savedPath = saved.pathname;
    const savedBase = authBasePath(savedPath);
    return savedBase === currentBase ||
      currPath.startsWith(savedPath) ||
      savedPath.startsWith(currPath) ||
      currPath.startsWith(savedBase) ||
      savedBase.startsWith(currentBase);
  });
}
