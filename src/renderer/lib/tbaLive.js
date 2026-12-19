import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api';

const get = async (path) => {
  const res = await api.tba.fetch(path);
  if (res.error) {
    const err = new Error(res.error);
    err.status = res.status;
    throw err;
  }
  return res;
};
const soft = async (path) => {
  try {
    return (await get(path)).data;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
};

/** Runs `fn` over `items` with at most `limit` requests in flight. */
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// Regional, district, district championship (+ divisions) and championship events — not off-season.
const OFFICIAL = new Set([0, 1, 2, 3, 4, 5]);

/**
 * Each team's OPR at its most recent event this season that finished before
 * this one started — the prediction model's starting rating for the team.
 * Best-effort: missing teams just start from the event average.
 */
export async function loadPriors(info, teams) {
  if (!info || !info.start_date || !teams.length) return {};
  const year = info.year || Number(String(info.key).slice(0, 4));
  const lastEvent = await pool(teams, 6, async (t) => {
    try {
      const events = (await soft(`/team/${t.key}/events/${year}/simple`)) || [];
      const before = events.filter((e) => OFFICIAL.has(e.event_type) && e.end_date && e.end_date < info.start_date && e.key !== info.key);
      before.sort((a, b) => a.end_date.localeCompare(b.end_date));
      return before.length ? before[before.length - 1].key : null;
    } catch {
      return null;
    }
  });
  const eventKeys = [...new Set(lastEvent.filter(Boolean))];
  const oprs = new Map(await pool(eventKeys, 6, async (k) => {
    try {
      const o = await soft(`/event/${k}/oprs`);
      return [k, o && o.oprs ? o.oprs : null];
    } catch {
      return [k, null];
    }
  }));
  const priors = {};
  teams.forEach((t, i) => {
    const o = lastEvent[i] && oprs.get(lastEvent[i]);
    if (o && Number.isFinite(o[t.key])) priors[teamNum(t.key)] = o[t.key];
  });
  return priors;
}

/**
 * Everything the Event page shows, fetched in parallel. `previous` (an earlier
 * load of the same event) lets refreshes reuse the previous-event ratings,
 * which never change during an event.
 */
/**
 * Event data from TBA. `opts.priors === false` skips the previous-event ratings (one request per
 * team, the slow part of a first load) unless they can be reused; load them with loadPriors after.
 */
export async function loadEvent(key, previous = null, opts = {}) {
  const [info, matches, rankings, oprs, alliances, awards, teams] = await Promise.all([
    get(`/event/${key}`).then((r) => r.data),
    get(`/event/${key}/matches`).then((r) => r.data),
    soft(`/event/${key}/rankings`),
    soft(`/event/${key}/oprs`),
    soft(`/event/${key}/alliances`),
    soft(`/event/${key}/awards`),
    soft(`/event/${key}/teams/simple`),
  ]);
  const teamList = Array.isArray(teams) ? teams : [];
  const reuse = previous && previous.info?.key === key && previous.priors && typeof previous.priors === 'object';
  const priors = reuse ? previous.priors : opts.priors === false ? null : await loadPriors(info, teamList).catch(() => ({}));
  return {
    info,
    priors,
    matches: Array.isArray(matches) ? matches : [],
    rankings: rankings && rankings.rankings ? rankings : null,
    oprs: oprs && oprs.oprs ? oprs : null,
    alliances: Array.isArray(alliances) ? alliances : [],
    awards: Array.isArray(awards) ? awards : [],
    teams: Array.isArray(teams) ? teams : [],
    fetchedAt: Date.now(),
  };
}

// Last event data seen this session (shared by Overview, Event Live, Game Plan and share-file export).
// `error`/`errorAt` describe the last failed refresh; `loading` is true while one is in flight.
export const eventMemo = { key: null, data: null, loading: false, error: '', errorAt: 0 };
const memoListeners = new Set();
let memoVersion = 0;
let inflight = null;
const memoChanged = () => {
  memoVersion += 1;
  memoListeners.forEach((f) => f());
};

/**
 * Refreshes the shared event data (one request set at a time per event, whoever asks). Shows the
 * results as soon as the matches are in; previous-event ratings follow in the background.
 */
export function refreshEvent(key, fallback = null) {
  if (!key) return Promise.resolve(null);
  if (inflight && inflight.key === key) return inflight.promise;
  if (eventMemo.key !== key) Object.assign(eventMemo, { key, data: null, error: '', errorAt: 0 });
  eventMemo.loading = true;
  memoChanged();
  const promise = (async () => {
    try {
      const d = await loadEvent(key, eventMemo.data || fallback, { priors: false });
      if (eventMemo.key !== key) return d;
      Object.assign(eventMemo, { data: d, error: '', errorAt: 0 });
      if (!d.priors) {
        loadPriors(d.info, d.teams || []).catch(() => ({})).then((priors) => {
          if (eventMemo.key === key && eventMemo.data === d) {
            eventMemo.data = { ...d, priors };
            memoChanged();
          }
        });
      }
      return d;
    } catch (e) {
      if (eventMemo.key === key) Object.assign(eventMemo, { error: String(e.message || e).replace(/[.\s]+$/, ''), errorAt: Date.now() });
      throw e;
    } finally {
      if (eventMemo.key === key) eventMemo.loading = false;
      if (inflight && inflight.key === key) inflight = null;
      memoChanged();
    }
  })();
  inflight = { key, promise };
  promise.catch(() => {});
  return promise;
}

/** Subscribe to the shared event data (for useSyncExternalStore). */
export const subscribeEvent = (f) => {
  memoListeners.add(f);
  return () => memoListeners.delete(f);
};
export const eventVersion = () => memoVersion;

import { teamNum, matchLabel, matchTime, played, sortMatches } from '../../shared/tbaUtil';
export { teamNum, matchLabel, matchTime, played, sortMatches };
export const LEVEL_NAMES = { qm: 'Qualifications', ef: 'Eighth-finals', qf: 'Quarterfinals', sf: 'Semifinals', f: 'Finals' };

export function nextUp(matches) {
  const pending = sortMatches(matches).filter((m) => !played(m));
  return pending[0] || null;
}

export function lastPlayed(matches) {
  const done = sortMatches(matches).filter(played);
  return done.length ? done.sort((a, b) => matchTime(b) - matchTime(a))[0] : null;
}

export function relTime(ms, now = Date.now()) {
  if (!ms) return '';
  const d = Math.round((ms - now) / 60000);
  if (Math.abs(d) < 1) return 'now';
  const abs = Math.abs(d);
  const txt = abs >= 60 ? `${Math.floor(abs / 60)}h ${abs % 60}m` : `${abs} min`;
  return d > 0 ? `in ${txt}` : `${txt} ago`;
}

export const clock = (ms) => (ms ? new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '–');

export function videoLinks(m) {
  return (m.videos || [])
    .map((v) => (v.type === 'youtube' ? { type: 'YouTube', url: `https://www.youtube.com/watch?v=${v.key}` } : v.type === 'tba' ? { type: 'TBA', url: `https://www.thebluealliance.com/match/${m.key}` } : null))
    .filter(Boolean);
}

export const tbaMatchUrl = (m) => `https://www.thebluealliance.com/match/${m.key}`;
export const tbaTeamUrl = (n, year) => `https://www.thebluealliance.com/team/${n}/${year}`;

/**
 * The event's live data for a view: { data, live, loading, error, errorAt, refresh }.
 * `data` is this session's live data, else the competition's saved snapshot (`live` false), else null.
 * Starts a load when nothing live is here yet; `refresh()` loads again.
 */
export function useLiveEvent(key, canLive, snapshot = null) {
  useSyncExternalStore(subscribeEvent, eventVersion);
  const mine = eventMemo.key === key;
  const liveData = mine ? eventMemo.data : null;
  useEffect(() => {
    if (canLive && key && !(eventMemo.key === key && (eventMemo.data || eventMemo.loading))) refreshEvent(key, snapshot);
  }, [key, canLive]);
  return {
    data: liveData || snapshot || null,
    live: Boolean(liveData),
    // nothing loaded yet but a load is coming: the effect above starts it after this render
    loading: canLive && Boolean(key) && (mine ? eventMemo.loading : true) && !(mine && eventMemo.error && !eventMemo.loading),
    error: mine ? eventMemo.error : '',
    errorAt: mine ? eventMemo.errorAt : 0,
    refresh: () => refreshEvent(key, snapshot),
  };
}
