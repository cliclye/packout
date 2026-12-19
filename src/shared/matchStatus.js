/**
 * Your team's next match, decided only from data that says whether a match was played.
 *
 * Whether a qualification match is over comes from The Blue Alliance results (live, or the saved
 * snapshot). Scouting coverage is NOT used for this: an unscouted match can long be over (that is
 * how a finished match got shown as "Your next match" while the event was complete).
 */
const { played } = require('./tbaUtil');

/** Live results older than this are shown as possibly out of date. */
const STALE_MS = 10 * 60 * 1000;

/**
 * @param schedule [{ matchNumber, redTeams, blueTeams, name, timeLabel }] the loaded qual schedule
 * @param myTeam team number (string)
 * @param live { matches: TBA matches, fetchedAt } or null when no results are loaded
 * @param opts { now, loading, error, staleMs, scouted: Set of scouted match numbers }
 * @returns {
 *   state: 'no-team' | 'no-schedule' | 'not-scheduled' | 'loading' | 'unknown' | 'next' | 'finished',
 *   match?, left?, total?, played?, fetchedAt?, stale?, error?, guess? }
 *   'unknown': no results to go on (no key, offline, failed). `guess` is the first of your matches
 *   not scouted yet, to be shown only as unconfirmed.
 */
function nextMatchStatus(schedule, myTeam, live, opts = {}) {
  const now = opts.now ?? Date.now();
  if (!myTeam) return { state: 'no-team' };
  if (!schedule || !schedule.length) return { state: 'no-schedule' };
  const mine = schedule
    .filter((s) => s.redTeams.includes(myTeam) || s.blueTeams.includes(myTeam))
    .sort((a, b) => Number(a.matchNumber) - Number(b.matchNumber));
  if (!mine.length) return { state: 'not-scheduled' };

  const quals = live && Array.isArray(live.matches) ? live.matches.filter((m) => m.comp_level === 'qm') : [];
  if (quals.length) {
    const byNumber = new Map(quals.map((m) => [Number(m.match_number), m]));
    // a match TBA does not list yet has not been played
    const isPlayed = (s) => {
      const m = byNumber.get(Number(s.matchNumber));
      return Boolean(m && played(m));
    };
    const pending = mine.filter((s) => !isPlayed(s));
    const fetchedAt = live.fetchedAt || null;
    const stale = !fetchedAt || now - fetchedAt > (opts.staleMs ?? STALE_MS);
    const base = { total: mine.length, played: mine.length - pending.length, fetchedAt, stale, error: opts.error || '' };
    if (!pending.length) return { ...base, state: 'finished' };
    return { ...base, state: 'next', match: pending[0], left: pending.length };
  }

  if (opts.loading) return { state: 'loading', total: mine.length };
  const scouted = opts.scouted || new Set();
  const guess = mine.find((s) => !scouted.has(Number(s.matchNumber))) || null;
  return { state: 'unknown', total: mine.length, guess, error: opts.error || '' };
}

module.exports = { nextMatchStatus, STALE_MS };
