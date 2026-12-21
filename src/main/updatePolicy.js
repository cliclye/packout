/**
 * Update-check policy, kept free of Electron so it can be tested.
 *
 * GitHub allows 60 unauthenticated API calls an hour per IP address. At an event many devices
 * share one public IP, so the limit is hit easily. Rules:
 *  - A failed check is never shown as "you're on the newest version": the last SUCCESSFUL check
 *    and its time are kept and shown as such.
 *  - Rate limits are read from GitHub's headers (x-ratelimit-remaining / -reset, retry-after);
 *    no request is made until the limit resets (bounded to MAX_WAIT_MS), even for "Check now",
 *    since the request would only fail again and use up the next window.
 *  - Other failures back off exponentially (automatic checks only), capped at MAX_WAIT_MS.
 */

const MIN_WAIT_MS = 60 * 1000;
const BASE_BACKOFF_MS = 2 * 60 * 1000;
const MAX_WAIT_MS = 60 * 60 * 1000;

const clampWait = (ms) => Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, ms));
const header = (headers, name) => {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
};

/** Exponential backoff after `failures` failures in a row: 2, 4, 8 … min, at most an hour. */
function backoffMs(failures) {
  const n = Math.max(1, Number(failures) || 1);
  return Math.min(MAX_WAIT_MS, BASE_BACKOFF_MS * 2 ** (n - 1));
}

/**
 * What a failed response means.
 * @returns { kind: 'rate-limit' | 'http', message, retryAt } (retryAt only for rate limits)
 */
function classifyFailure(status, headers, now = Date.now()) {
  const remaining = header(headers, 'x-ratelimit-remaining');
  const reset = Number(header(headers, 'x-ratelimit-reset'));
  const retryAfter = Number(header(headers, 'retry-after'));
  const limited = status === 429 || ((status === 403 || status === 429) && (String(remaining) === '0' || Number.isFinite(retryAfter) && retryAfter > 0));
  if (limited) {
    let wait = MIN_WAIT_MS * 5;
    if (Number.isFinite(retryAfter) && retryAfter > 0) wait = retryAfter * 1000;
    else if (Number.isFinite(reset) && reset > 0) wait = reset * 1000 - now;
    return { kind: 'rate-limit', message: 'GitHub is limiting update checks from this network.', retryAt: now + clampWait(wait) };
  }
  return { kind: 'http', message: `GitHub answered HTTP ${status}.` };
}

/**
 * Whether a check may hit the network now.
 * @param state persisted { failure: { kind, retryAt } | null, failures }
 * @returns { allowed: boolean, retryAt?: number, reason?: string }
 */
function mayCheck(state, { force = false, now = Date.now() } = {}) {
  const f = state && state.failure;
  if (!f || !f.retryAt || now >= f.retryAt) return { allowed: true };
  // A rate limit holds even for "Check now"; other backoffs only hold for automatic checks.
  if (f.kind === 'rate-limit') return { allowed: false, retryAt: f.retryAt, reason: 'rate-limit' };
  if (force) return { allowed: true };
  return { allowed: false, retryAt: f.retryAt, reason: 'backoff' };
}

/** State after a successful check. */
function onSuccess(state, info, now = Date.now()) {
  return { ...state, lastInfo: info, lastSuccessAt: now, failure: null, failures: 0 };
}

/** State after a failed check (`f` from classifyFailure, or a network error). */
function onFailure(state, f, now = Date.now()) {
  const failures = (state.failures || 0) + 1;
  const retryAt = f.retryAt || now + backoffMs(failures);
  return { ...state, failures, failure: { kind: f.kind, message: f.message, at: now, retryAt } };
}

/**
 * What the app reports: the last known release info, whether it is from a check that just
 * succeeded (fresh), and the current failure. `isNewer(a, b)` is passed in.
 */
function report(state, { current, fresh, isNewer }) {
  const last = state.lastInfo || null;
  const latest = last ? last.latest : null;
  return {
    ...(last || {}),
    current,
    latest,
    // Recomputed against the running version (an older saved check may predate an update).
    available: Boolean(latest) && isNewer(latest, current),
    fresh: Boolean(fresh),
    lastSuccessAt: state.lastSuccessAt || null,
    failure: fresh ? null : state.failure || null,
  };
}

module.exports = { MIN_WAIT_MS, BASE_BACKOFF_MS, MAX_WAIT_MS, backoffMs, classifyFailure, mayCheck, onSuccess, onFailure, report };
