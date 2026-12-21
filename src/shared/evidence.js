/**
 * How much data a number rests on, in one place, so every view applies the same rules.
 *
 * A stat from one match or four shots is real data, but it is weak evidence: it must never be
 * ranked or described as if it were as solid as a stat from eight matches. Views use these
 * helpers to show the sample next to the number, to keep thin samples out of rankings and
 * strength claims, and to show N/A (not 0) when a value is undefined.
 */

/** Below this many scouted matches every number for a team is a rough guide. */
const LOW_SAMPLE_MATCHES = 3;
/** Accuracy needs at least this many attempts, over at least two matches, before it is ranked. */
const MIN_ACCURACY_ATTEMPTS = 10;
const MIN_ACCURACY_MATCHES = 2;
/** "Last 3 vs average" and trend lines need more matches than the 3 they compare. */
const MIN_FORM_MATCHES = 4;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : word.endsWith('h') ? 'es' : 's'}`;

const lowSample = (matches) => Number(matches || 0) < LOW_SAMPLE_MATCHES;

/** "1 match", "4 matches". */
const matchesLabel = (n) => plural(Number(n || 0), 'match');

/**
 * Accuracy with what it rests on.
 * @returns { value: number|null, made, attempts, matches, enough: boolean, label: string }
 *   value is null when nothing was attempted (undefined, not 0%).
 */
function accuracyEvidence(made, attempts, matches) {
  const a = Number(attempts || 0);
  const m = Number(made || 0);
  const n = Number(matches || 0);
  const value = a > 0 ? m / a : null;
  const enough = a >= MIN_ACCURACY_ATTEMPTS && n >= MIN_ACCURACY_MATCHES;
  const label = a > 0 ? `${m}/${a} shots · ${matchesLabel(n)}` : `no shots · ${matchesLabel(n)}`;
  return { value, made: m, attempts: a, matches: n, enough, label };
}

/** Why an accuracy is not ranked, or '' when it is. */
function accuracyGap(ev) {
  if (ev.value === null) return 'No shots attempted, so accuracy is undefined (not 0%).';
  if (ev.enough) return '';
  return `Only ${ev.label.replace(' · ', ' over ')} — needs ${MIN_ACCURACY_ATTEMPTS}+ shots over ${MIN_ACCURACY_MATCHES}+ matches to be ranked.`;
}

/**
 * Splits items for a "top N" ranking: those with a value and enough evidence are ranked
 * (highest first); those with a value but too little evidence are listed separately, unranked,
 * so a 4/4-shot team can't top an accuracy ranking. Items without a value (N/A) are left out.
 * @returns { ranked: item[], unranked: item[] }
 */
function rankWithEvidence(items, value, enough) {
  const withValue = items.filter((x) => value(x) !== null && value(x) !== undefined && Number.isFinite(value(x)));
  const byValue = (a, b) => value(b) - value(a);
  return {
    ranked: withValue.filter((x) => enough(x)).sort(byValue),
    unranked: withValue.filter((x) => !enough(x)).sort(byValue),
  };
}

module.exports = {
  rankWithEvidence,
  LOW_SAMPLE_MATCHES,
  MIN_ACCURACY_ATTEMPTS,
  MIN_ACCURACY_MATCHES,
  MIN_FORM_MATCHES,
  lowSample,
  matchesLabel,
  accuracyEvidence,
  accuracyGap,
};
