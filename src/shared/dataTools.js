/**
 * Clearing data from one competition, with an exact description of what goes and what stays,
 * and the removed records kept so the action can be undone.
 */

const isSample = (x) => String(x.id).startsWith('sample:');

/** What a clear of `kind` ('all' | 'paths' | 'samples') would remove from `comp`. */
function clearScope(comp, kind) {
  const c = comp || {};
  const pick = (list, fn) => (list || []).filter(fn);
  const all = () => true;
  const which = kind === 'samples' ? isSample : all;
  const removed = {
    matches: kind === 'paths' ? [] : pick(c.matches, which),
    pits: kind === 'paths' ? [] : pick(c.pits, which),
    paths: pick(c.paths, which),
    videos: kind === 'all' ? [...(c.videos || [])] : [],
  };
  const counts = Object.fromEntries(Object.entries(removed).map(([k, v]) => [k, v.length]));
  const total = counts.matches + counts.pits + counts.paths + counts.videos;
  // Everything a competition holds that this action does NOT touch.
  const kept = ['the match schedule', 'strategy notes', 'the picklist', 'saved TBA data', 'other competitions', 'settings and API keys', 'AI Trace analyses'];
  if (kind !== 'all') kept.unshift('match video links');
  if (kind === 'paths') kept.unshift('scouting and pit records');
  return { kind, compId: c.id, compName: c.name || 'this competition', removed, counts, total, kept };
}

/** A sentence listing what will be removed, e.g. "71 scouting records, 12 pit entries and 6 robot paths". */
function describeCounts(counts) {
  const parts = [
    [counts.matches, 'scouting record'],
    [counts.pits, 'pit entry', 'pit entries'],
    [counts.paths, 'robot path'],
    [counts.videos, 'match video link'],
  ]
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many || `${one}s`}`);
  if (!parts.length) return 'nothing';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The competition with the scope's records removed. */
function applyClear(comp, scope) {
  const gone = (list) => new Set(list.map((x) => x.id));
  const m = gone(scope.removed.matches);
  const p = gone(scope.removed.pits);
  const r = gone(scope.removed.paths);
  const v = gone(scope.removed.videos);
  return {
    ...comp,
    matches: comp.matches.filter((x) => !m.has(x.id)),
    pits: comp.pits.filter((x) => !p.has(x.id)),
    paths: comp.paths.filter((x) => !r.has(x.id)),
    videos: (comp.videos || []).filter((x) => !v.has(x.id)),
  };
}

/** Puts removed records back (records added since keep priority on id clashes). */
function restoreClear(comp, scope) {
  const merge = (cur, old) => {
    const ids = new Set(cur.map((x) => x.id));
    return [...old.filter((x) => !ids.has(x.id)), ...cur];
  };
  return {
    ...comp,
    matches: merge(comp.matches, scope.removed.matches),
    pits: merge(comp.pits, scope.removed.pits),
    paths: merge(comp.paths, scope.removed.paths),
    videos: merge(comp.videos || [], scope.removed.videos),
  };
}

module.exports = { clearScope, describeCounts, applyClear, restoreClear };
