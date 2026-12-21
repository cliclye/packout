import { useEffect, useState } from 'react';
import { api } from '../api';

// One shared update state for the sidebar notice and the Settings page.
let state = { info: null, checking: false, error: '', installing: false, stage: '', percent: 0 };
const listeners = new Set();
const set = (patch) => { state = { ...state, ...patch }; listeners.forEach((f) => f(state)); };

export function useUpdates() {
  const [s, setS] = useState(state);
  useEffect(() => { listeners.add(setS); setS(state); return () => listeners.delete(setS); }, []);
  return s;
}

// `info` is the main process's report: the last SUCCESSFUL check's release info (if any), plus
// `fresh` (this check succeeded), `lastSuccessAt` and `failure` ({ kind, message, retryAt }).
export async function checkForUpdates({ force = false, silent = true } = {}) {
  if (state.checking || state.installing) return state.info;
  set({ checking: true, error: '' });
  try {
    const info = await api.update.check({ force });
    set({ info, checking: false });
    return info;
  } catch (e) {
    set({ checking: false, error: silent ? '' : e.message });
    return null;
  }
}

const at = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * The status line for the updates panel. A failed check never reads as "newest version": it says
 * what failed, when the next try is, and what the last successful check found (and when).
 */
export function updateStatusText(u) {
  if (u.checking) return 'Checking…';
  if (u.error) return u.error;
  const info = u.info;
  if (!info) return 'Not checked yet.';
  if (info.failure) {
    const f = info.failure;
    const next = f.retryAt && f.retryAt > Date.now() ? ` Next try after ${at(f.retryAt)}.` : '';
    const last = info.lastSuccessAt
      ? ` Last successful check ${at(info.lastSuccessAt)}: ${info.available ? `version ${info.latest} was available` : `${info.latest} was the newest then`}.`
      : ' No successful check yet, so it is unknown whether a newer version exists.';
    return `Couldn’t check for updates: ${f.message}${next}${last}`;
  }
  if (info.available) return `Version ${info.latest} is available.`;
  return `You’re on the newest version (checked ${at(info.lastSuccessAt || info.checkedAt || Date.now())}).`;
}

/** Whether "Check now" would be held back by GitHub's rate limit, and until when. */
export function rateLimitedUntil(u) {
  const f = u.info && u.info.failure;
  return f && f.kind === 'rate-limit' && f.retryAt > Date.now() ? f.retryAt : null;
}

export async function installUpdate() {
  set({ installing: true, error: '', stage: 'Starting…', percent: 0 });
  const off = api.update.onEvent((ev) => {
    if (ev.type === 'stage') set({ stage: ev.message, percent: ev.message.startsWith('Downloading') ? 0 : 100 });
    if (ev.type === 'progress') set({ percent: ev.percent });
  });
  try {
    await api.update.install(); // the app quits and reopens on the new version
  } catch (e) {
    set({ installing: false, error: e.message });
  } finally {
    off();
  }
}
