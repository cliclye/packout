/**
 * Which competition an AI Trace analysis belongs to, and whether its paths may be imported into
 * the competition open in Packout.
 *
 * Analyses are stored once for the whole app, not per competition, and older ones carry no event
 * at all. Without a check, a video from one event could be imported into another event's match of
 * the same number (that is how PNW Champs Q10 paths ended up in another event's Match 10). So the
 * teams that were tracked are always compared with the schedule of the match they are imported as.
 */

const NO_SHOW = 'no_show';

const cleanKey = (k) => String(k || '').trim().toLowerCase();
const realTeams = (teams) => [...new Set((teams || []).map((t) => String(t || '').trim()).filter((t) => t && t !== NO_SHOW))];
const matchNo = (m) => {
  const n = Number(String(m ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** The six teams of a scheduled qualification match, or null when it is not on the schedule. */
function scheduledTeams(schedule, matchNumber) {
  const n = matchNo(matchNumber);
  if (n == null) return null;
  const s = (schedule || []).find((x) => Number(x.matchNumber) === n);
  if (!s) return null;
  return [...(s.redTeams || []), ...(s.blueTeams || [])].map(String);
}

/** Every team on the schedule. */
function eventTeams(schedule) {
  return new Set((schedule || []).flatMap((s) => [...(s.redTeams || []), ...(s.blueTeams || [])].map(String)));
}

/** Scheduled matches that contain every one of these teams (where an analysis really belongs). */
function matchesWithTeams(schedule, teams) {
  const want = realTeams(teams);
  if (!want.length) return [];
  return (schedule || [])
    .filter((s) => {
      const six = new Set([...(s.redTeams || []), ...(s.blueTeams || [])].map(String));
      return want.every((t) => six.has(t));
    })
    .map((s) => Number(s.matchNumber));
}

/**
 * Whether an analysis' paths may go into this competition as this match.
 *
 * @param p.runEventKey the event the analysis was made for ('' for analyses made before events were saved)
 * @param p.compEventKey the open competition's event key
 * @param p.schedule the open competition's qualification schedule
 * @param p.matchNumber the match the paths would be imported as
 * @param p.teams the tracked teams (no-show slots are ignored)
 * @returns { level: 'ok' | 'warn' | 'block', code, message, foreign: teams not in that match, suggest: match number | null }
 */
function checkTraceImport({ runEventKey, compEventKey, schedule, matchNumber, teams }) {
  const runKey = cleanKey(runEventKey);
  const compKey = cleanKey(compEventKey);
  const tracked = realTeams(teams);
  const sched = schedule || [];
  const base = { foreign: [], suggest: null };

  if (runKey && compKey && runKey !== compKey) {
    return { ...base, level: 'block', code: 'other-event', message: `This analysis was made for ${runKey}, not ${compKey}. Open that competition to import it.` };
  }
  if (!tracked.length) return { ...base, level: 'block', code: 'no-teams', message: 'No tracked teams to import.' };
  if (matchNo(matchNumber) == null) {
    const where = matchesWithTeams(sched, tracked);
    return { ...base, level: 'block', code: 'no-match', suggest: where.length === 1 ? where[0] : null, message: 'Set the match number before importing, so the paths are filed under the right match.' };
  }
  if (!sched.length) {
    // Nothing to check against; only say so.
    return { ...base, level: 'warn', code: 'no-schedule', message: 'This competition has no schedule loaded, so Packout can’t check that these teams played this match.' };
  }

  const six = scheduledTeams(sched, matchNumber);
  if (six) {
    const foreign = tracked.filter((t) => !six.includes(t));
    if (!foreign.length) return { ...base, level: 'ok', code: 'match-ok', message: '' };
    const where = matchesWithTeams(sched, tracked);
    const suggest = where.length === 1 ? where[0] : null;
    const atEvent = eventTeams(sched);
    const offEvent = tracked.filter((t) => !atEvent.has(t));
    if (offEvent.length * 2 >= tracked.length) {
      return { ...base, foreign, level: 'block', code: 'other-event', message: `${offEvent.join(', ')} ${offEvent.length === 1 ? 'is' : 'are'} not at this event, so this video looks like it is from a different competition.` };
    }
    // Teams often attend several events, so being at this event isn't enough: a full alliance pair
    // that never played a match together here is another event's match.
    if (!where.length && tracked.length >= 4) {
      return { ...base, foreign, level: 'block', code: 'other-event', message: `${tracked.join(', ')} never played a match together at this event, so this video looks like it is from a different competition (match ${matchNo(matchNumber)} here is ${six.join(', ')}).` };
    }
    return {
      ...base,
      foreign,
      suggest,
      level: 'block',
      code: 'team-mismatch',
      message: `${foreign.join(', ')} ${foreign.length === 1 ? 'is' : 'are'} not in match ${matchNo(matchNumber)} (it has ${six.join(', ')}).${suggest ? ` These teams played match ${suggest} together.` : ''}`,
    };
  }

  // Not on the schedule (e.g. a playoff, or the schedule is partial): the teams must at least be at this event.
  const atEvent = eventTeams(sched);
  const offEvent = tracked.filter((t) => !atEvent.has(t));
  if (offEvent.length * 2 >= tracked.length) {
    return { ...base, foreign: offEvent, level: 'block', code: 'other-event', message: `${offEvent.join(', ')} ${offEvent.length === 1 ? 'is' : 'are'} not at this event, so this video looks like it is from a different competition.` };
  }
  return { ...base, foreign: offEvent, level: 'warn', code: 'not-scheduled', message: `Match ${matchNo(matchNumber)} is not on this competition’s qualification schedule, so Packout can’t check its teams.` };
}

/**
 * Where an analysis belongs relative to the open competition, for the analyses list.
 * Analyses saved with an event use it; older ones are judged by the teams they were tracked with.
 * @returns { state: 'this' | 'other' | 'unknown', eventKey, guessed: true when inferred from teams }
 */
function runEventStatus(run, comp) {
  const compKey = cleanKey(comp && comp.eventKey);
  const runKey = cleanKey(run && run.eventKey);
  if (runKey) return { state: compKey && runKey === compKey ? 'this' : compKey ? 'other' : 'unknown', eventKey: runKey, guessed: false };
  const teams = realTeams((run && (run.teams || (run.tracked && run.tracked.teams))) || []);
  const sched = (comp && comp.schedule) || [];
  if (!teams.length || !sched.length) return { state: 'unknown', eventKey: '', guessed: true };
  const check = checkTraceImport({ compEventKey: compKey, schedule: sched, matchNumber: run.matchNumber, teams });
  if (check.level === 'ok') return { state: 'this', eventKey: compKey, guessed: true };
  if (check.code === 'other-event') return { state: 'other', eventKey: '', guessed: true };
  if (matchesWithTeams(sched, teams).length) return { state: 'this', eventKey: compKey, guessed: true };
  return { state: 'unknown', eventKey: '', guessed: true };
}

/**
 * Imported AI paths whose team is not in the match they are filed under: paths that came from a
 * different event's video before imports were checked. Grouped per analysis and match.
 * @returns [{ runId, matchNumber, teams: [team], ids: [path id], scheduled: [six teams] }]
 */
function misfiledAiPaths(comp) {
  const sched = (comp && comp.schedule) || [];
  if (!sched.length) return [];
  const groups = new Map();
  for (const p of (comp && comp.paths) || []) {
    const id = String(p.id || '');
    if (!(p.source === 'ai' || id.startsWith('ai:'))) continue;
    const six = scheduledTeams(sched, p.matchNumber);
    if (!six || six.includes(String(p.teamNumber))) continue;
    const runId = id.startsWith('ai:') ? id.split(':')[1] : '';
    const key = `${runId}|${matchNo(p.matchNumber)}`;
    if (!groups.has(key)) groups.set(key, { runId, matchNumber: matchNo(p.matchNumber), teams: [], ids: [], scheduled: six });
    const g = groups.get(key);
    g.teams.push(String(p.teamNumber));
    g.ids.push(p.id);
  }
  // An analysis is misfiled as a whole: include its other paths in the same match too.
  for (const g of groups.values()) {
    for (const p of comp.paths) {
      const id = String(p.id || '');
      if (g.runId && id.startsWith(`ai:${g.runId}:`) && matchNo(p.matchNumber) === g.matchNumber && !g.ids.includes(p.id)) {
        g.ids.push(p.id);
        g.teams.push(String(p.teamNumber));
      }
    }
  }
  return [...groups.values()];
}

module.exports = { checkTraceImport, runEventStatus, misfiledAiPaths, scheduledTeams, matchesWithTeams };
