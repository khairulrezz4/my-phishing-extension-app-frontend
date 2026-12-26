// src/utils/api.js

// Turns a model response into a verdict. A response without a usable probability is an error, never "safe".
export function classifyRisk(result) {
  const score = result?.probability;
  if (typeof score !== 'number' || !(score >= 0 && score <= 1)) {
    throw new Error('INVALID_MODEL_RESPONSE');
  }
  const threshold = result.threshold ?? 0.5;
  const label = result.phishing_label ?? null;
  if (!(typeof threshold === 'number' && threshold >= 0 && threshold <= 1) || ![null, 'phishing', 'legitimate'].includes(label)) {
    throw new Error('INVALID_MODEL_RESPONSE');
  }
  const isPhishing = label ? label === 'phishing' : score >= threshold;
  return { score, threshold, status: isPhishing ? 'phishing' : 'legit' };
}

// Verdict for saving `siteUrl`. A result for another URL, or none, counts as 'unchecked'.
export function saveVerdict(risk, siteUrl) {
  return (risk?.checkedUrl === siteUrl && risk.status) || 'unchecked';
}

// Autofill fails closed: only a fresh 'legit' verdict allows it.
export async function checkBeforeFill(url) {
  try {
    return classifyRisk(await queryLocalModel(url)).status;
  } catch {
    return 'unavailable';
  }
}

export async function queryLocalModel(url) {
  try {
    const resp = await fetch("http://127.0.0.1:5000/predict_url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(5000) // 5 second timeout
    });
    if (!resp.ok) {
      const j = await resp.json().catch(() => null);
      throw new Error("Model error: " + (j ? JSON.stringify(j) : resp.status));
    }
    return await resp.json();
  } catch (err) {
    // Distinguish between network errors and other errors
    if (err.name === 'TypeError' || err.message.includes('Failed to fetch') || err.message.includes('NetworkError')) {
      const serverError = new Error('SERVER_OFFLINE');
      serverError.originalError = err;
      throw serverError;
    }
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      const timeoutError = new Error('SERVER_TIMEOUT');
      timeoutError.originalError = err;
      throw timeoutError;
    }
    throw err;
  }
}
