import MatchFilm from '../components/MatchFilm';
import TraceLibrary from '../components/TraceLibrary';
import TraceReview from '../components/TraceReview';
import ToolInstaller from '../components/ToolInstaller';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, hasDesktop, mediaUrl } from '../api';
import { store, useApp, useCurrent } from '../store';
import { Badge, Button, Card, Empty, Field, Icon, JobTimer, LogBox, PageHeader, Progress, Segmented, Spinner, Stat, confirmDialog, fmt } from '../components/ui';
import Calibration from '../components/Calibration';
import FieldView, { FieldLegend } from '../components/FieldView';
import PathReplay from '../components/PathReplay';
import { resamplePath, usablePoint } from '../../shared/pathData';
import { byNatural } from '../../shared/models';
import { checkTraceImport, runEventStatus } from '../../shared/traceEvent';

const STEPS = [
  { id: 'source', label: 'Video' },
  { id: 'process', label: 'Detection' },
  { id: 'track', label: 'Field & teams' },
  { id: 'review', label: 'Review & import' },
];

const DEFAULT_CAL = {
  topLeft: { x: 0.1935, y: 0.2117 },
  bottomLeft: { x: 0, y: 0.6862 },
  topRight: { x: 0.8559, y: 0.2551 },
  bottomRight: { x: 1, y: 0.6786 },
};
const ROBOT_COLORS = ['#ff5a5f', '#ff9f5f', '#ffd25f', '#4d8dff', '#4dd4ff', '#a78bfa'];
const emptyJob = { busy: false, value: 0, detail: '', log: [], error: '' };

const when = (iso) => {
  try {
    return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
};


const LEVEL = { qm: 'Quals', ef: 'Eighths', qf: 'Quarters', sf: 'Semis', f: 'Finals' };
const tbaMatchLabel = (m) => (m.comp_level === 'qm' ? `Quals ${m.match_number}` : m.comp_level === 'f' ? `Finals ${m.match_number}` : `${LEVEL[m.comp_level] || m.comp_level} ${m.set_number}${m.match_number > 1 ? ` · M${m.match_number}` : ''}`);
const tbaOrder = ['qm', 'ef', 'qf', 'sf', 'f'];

/** Pick a match from The Blue Alliance and use its YouTube video, showing the real title so the user can verify it. */
function TbaVideoFinder({ defaultEvent, onPick }) {
  const [eventKey, setEventKey] = useState(defaultEvent || '');
  const [matches, setMatches] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selKey, setSelKey] = useState('');
  const [titles, setTitles] = useState({}); // videoId -> {title, author, error}

  const loadTitle = useCallback(async (id) => {
    setTitles((t) => (t[id] ? t : { ...t, [id]: { loading: true } }));
    try {
      const r = await api.video.title(id);
      setTitles((t) => ({ ...t, [id]: r }));
    } catch (e) {
      setTitles((t) => ({ ...t, [id]: { error: e.message } }));
    }
  }, []);

  const load = async () => {
    const key = eventKey.trim().toLowerCase();
    if (!key) { setError('Enter an event key such as 2026pncmp.'); return; }
    setLoading(true); setError(''); setSelKey(''); setMatches(null);
    try {
      const res = await api.tba.fetch(`/event/${encodeURIComponent(key)}/matches`);
      if (res.error) throw new Error(res.error);
      if (!Array.isArray(res.data)) throw new Error('Unexpected response from The Blue Alliance.');
      const withVideo = res.data
        .filter((m) => (m.videos || []).some((v) => v.type === 'youtube'))
        .sort((a, b) => tbaOrder.indexOf(a.comp_level) - tbaOrder.indexOf(b.comp_level) || a.set_number - b.set_number || a.match_number - b.match_number);
      setMatches(withVideo);
      if (!withVideo.length) setError('No match videos on The Blue Alliance for this event yet. Videos usually appear after the event streams are uploaded.');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (defaultEvent) load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const sel = matches?.find((m) => m.key === selKey);
  const vids = (sel?.videos || []).filter((v) => v.type === 'youtube');
  const choose = (key) => {
    setSelKey(key);
    const m = matches.find((x) => x.key === key);
    (m?.videos || []).filter((v) => v.type === 'youtube').forEach((v) => loadTitle(v.key));
  };
  const teams = (m, c) => m.alliances[c].team_keys.map((k) => k.replace('frc', '')).join(', ');

  return (
    <div className="stack tba-finder" style={{ gap: 10 }}>
      <strong>Find on The Blue Alliance</strong>
      <div className="row">
        <input className="input grow" value={eventKey} onChange={(e) => setEventKey(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && load()} placeholder="Event key, e.g. 2026pncmp" spellCheck={false} />
        <Button icon="search" loading={loading} onClick={load}>Find videos</Button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {matches && matches.length > 0 && (
        <>
          <select className="select" value={selKey} onChange={(e) => choose(e.target.value)}>
            <option value="">Choose a match ({matches.length} with video)…</option>
            {matches.map((m) => <option key={m.key} value={m.key}>{tbaMatchLabel(m)} — Red {teams(m, 'red')} vs Blue {teams(m, 'blue')}</option>)}
          </select>
          {sel && vids.map((v) => {
            const t = titles[v.key];
            const url = `https://www.youtube.com/watch?v=${v.key}`;
            return (
              <div key={v.key} className="row" style={{ justifyContent: 'space-between', gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{!t || t.loading ? 'Loading title…' : t.error ? 'Title unavailable' : t.title}</div>
                  <small style={{ opacity: 0.7 }}>{t?.author ? `${t.author} · ` : ''}{t?.error ? `${t.error} · ` : ''}{url}</small>
                </div>
                <Button variant="primary" onClick={() => onPick({ url, matchNumber: sel.comp_level === 'qm' ? String(sel.match_number) : '' })}>Use this video</Button>
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}

/** One stage of the detection checklist. Lives outside Trace so progress updates don't remount it. */
const STAGE_ICON = { done: 'check', error: 'alert' };
function PipeStage({ state, n, title, subtitle, children }) {
  return (
    <div className={`pipe-stage ${state}`}>
      <div className="pipe-marker">{state === 'busy' ? <Spinner size={18} /> : STAGE_ICON[state] ? <Icon name={STAGE_ICON[state]} size={15} /> : n}</div>
      <div className="pipe-body">
        <div className="pipe-title"><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</div>
        {children}
      </div>
    </div>
  );
}

/** Why a step can't be opened yet, in words (shown on hover and when it is clicked). */
export function lockedReason(stepId, run) {
  if (!run) return 'Start an analysis first.';
  if (stepId === 'track') return 'Download the video and detect robots first.';
  if (stepId === 'review') {
    if (!run.hasDetections) return 'Detect robots, then track them, to review the paths.';
    if (run.tracked && !run.hasResult) return 'This analysis was tracked before Packout saved results. Track robots once more to review it.';
    return 'Track robots on the Field & teams step to review the paths.';
  }
  return '';
}

function Stepper({ step, reach, onGo, busy, run }) {
  const idx = STEPS.findIndex((s) => s.id === step);
  return (
    <div className="stepper">
      {STEPS.map((s, i) => (
        <React.Fragment key={s.id}>
          <button disabled={busy} aria-disabled={i > reach || undefined} title={i > reach ? lockedReason(s.id, run) : undefined} aria-current={i === idx ? 'step' : undefined} className={`step ${i === idx ? 'current' : i < idx ? 'done' : ''} ${i <= reach ? 'clickable' : 'locked'}`} onClick={() => (i <= reach ? onGo(s.id) : store.toast(lockedReason(s.id, run), 'info'))}>
            <span className="bubble">{i < idx ? <Icon name="check" size={14} /> : i + 1}</span>
            <span>{s.label}</span>
          </button>
          {i < STEPS.length - 1 && <div className={`step-line ${i < idx ? 'done' : ''}`} />}
        </React.Fragment>
      ))}
    </div>
  );
}

function ToolRow({ ok, title, detail, action }) {
  return (
    <div className="tool-row">
      <div>
        <strong>{title}</strong>
        <small>{detail}</small>
      </div>
      {ok ? <span className="tool-state ok"><Icon name="check" size={15} /> Ready</span> : action || <span className="tool-state bad"><Icon name="alert" size={15} /> Needs attention</span>}
    </div>
  );
}

export default function Trace() {
  const comp = useCurrent();
  const { settings, traceSeed, traceView } = useApp();
  const [runs, setRuns] = useState([]);
  const [run, setRun] = useState(null);
  const [step, setStep] = useState('source');
  const [tools, setTools] = useState(null);
  const [jobs, setJobs] = useState({ setup: emptyJob, download: emptyJob, detect: emptyJob });
  const runIdRef = useRef(null);
  runIdRef.current = run?.id || null;

  // source form
  const [srcType, setSrcType] = useState('url');
  const [url, setUrl] = useState('');
  const [filePath, setFilePath] = useState('');
  const [detJson, setDetJson] = useState('');
  const [detCover, setDetCover] = useState('');
  const [matchLabel, setMatchLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [sourceError, setSourceError] = useState('');

  // tracking form
  const [slots, setSlots] = useState(['', '', '', '', '', '']);
  const [redOnLeft, setRedOnLeft] = useState(settings.redOnLeft !== false);
  const [matchStart, setMatchStart] = useState('');
  const [startInfo, setStartInfo] = useState(null); // { time, source } when detected automatically
  const [detectingStart, setDetectingStart] = useState(false);
  const [corners, setCorners] = useState(settings.fieldCalibration || DEFAULT_CAL);
  const [tracking, setTracking] = useState(false);
  const [trackProgress, setTrackProgress] = useState(null); // { value, detail } while bumpers are checked
  const [trackError, setTrackError] = useState('');
  // the match and six teams shown on the video's score overlay (null until read)
  const [videoMatch, setVideoMatch] = useState(null);
  const [manual, setManual] = useState(null); // {left:[], right:[], message}
  const [coverBust, setCoverBust] = useState(0);
  const [calibTouched, setCalibTouched] = useState(false);
  // "Fill in from video": { busy, value, detail, error, result }
  const [autoTeams, setAutoTeams] = useState({ busy: false, value: 0, detail: '', error: '', result: null });

  // results
  const [result, setResult] = useState(null);
  const [jump, setJump] = useState(null);
  const [filter, setFilter] = useState('both');
  const [viewMode, setViewMode] = useState('paths');
  const [full, setFull] = useState(false);
  useEffect(() => {
    if (!full) return undefined;
    const onKey = (e) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full]);
  const [hidden, setHidden] = useState(() => new Set());
  const [imported, setImported] = useState(false);

  // Arriving from Event Live with a match video: prefill the source form.
  const seedRef = useRef(null);
  useEffect(() => {
    if (!traceSeed) return;
    seedRef.current = traceSeed;
    setRun(null);
    setResult(null);
    setStep('source');
    setSrcType('url');
    setUrl(traceSeed.url);
    setMatchLabel(traceSeed.matchNumber || '');
    store.setTraceSeed(null);
  }, [traceSeed]);

  const matchNumbers = useMemo(() => {
    const set = new Set([...comp.matches.map((m) => m.matchNumber), ...comp.schedule.map((s) => String(s.matchNumber))]);
    return [...set].filter(Boolean).sort(byNatural);
  }, [comp]);

  const patchJob = useCallback((name, patch) => setJobs((j) => ({ ...j, [name]: { ...j[name], ...(typeof patch === 'function' ? patch(j[name]) : patch) } })), []);

  const refreshRuns = useCallback(async () => {
    try {
      setRuns(await api.ai.runs());
    } catch (e) {
      console.error(e);
    }
  }, []);
  const refreshTools = useCallback(async () => {
    try {
      setTools(await api.tools.status());
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => { refreshRuns(); refreshTools(); }, [refreshRuns, refreshTools]);

  useEffect(
    () =>
      api.ai.onEvent((ev) => {
        if (ev.job === 'setup') {
          patchJob('setup', (j) => (ev.type === 'log' ? { log: [...j.log, ev.message].slice(-200) } : {}));
        } else if (ev.runId && ev.runId === runIdRef.current && ev.job === 'teams' && ev.type === 'progress') {
          setAutoTeams((a) => ({ ...a, value: ev.value, detail: ev.detail || a.detail }));
        } else if (ev.runId && ev.runId === runIdRef.current && ev.job === 'track' && ev.type === 'progress') {
          setTrackProgress({ value: ev.value, detail: ev.detail || '' });
        } else if (ev.runId && ev.runId === runIdRef.current && (ev.job === 'download' || ev.job === 'detect')) {
          if (ev.type === 'progress') patchJob(ev.job, { value: ev.value, detail: ev.detail || '' });
          else if (ev.type === 'log') patchJob(ev.job, (j) => ({ log: [...j.log, ev.message].slice(-200) }));
        }
      }),
    [patchJob]
  );

  // Calibration persisted with the run beats the last-used global one.
  const openRun = useCallback(
    (r) => {
      setRun(r);
      setJump(null);
      setFull(false);
      setViewMode('paths');
      setFilter('both');
      setResult(null);
      setImported(false);
      setManual(null);
      setTrackError('');
      setAutoTeams({ busy: false, value: 0, detail: '', error: '', result: null });
      setVideoMatch(null);
      setHidden(new Set());
      setJobs((j) => ({ ...j, download: emptyJob, detect: emptyJob }));
      setCalibTouched(Boolean(r.calibration || settings.fieldCalibration));
      if (r.calibration) setCorners(r.calibration);
      else if (settings.fieldCalibration) setCorners(settings.fieldCalibration);
      if (Array.isArray(r.teams) && r.teams.length === 6) setSlots(r.teams.map((v) => (v == null ? '' : String(v))));
      else setSlots(['', '', '', '', '', '']);
      if (typeof r.redOnLeft === 'boolean') setRedOnLeft(r.redOnLeft);
      setMatchStart(r.matchStart ? String(r.matchStart) : '');
      setStartInfo(null);
      setMatchLabel(r.matchNumber || '');
      setStep(r.hasDetections ? 'track' : 'process');
      // A finished analysis opens on its saved result: no need to track again to review it.
      if (r.hasResult) {
        api.ai.trackResult(r.id).then((res) => {
          if (runIdRef.current !== r.id || !res || !res.ok) return;
          setResult(res);
          setHidden(new Set(res.robots.filter((x) => !x.history.length).map((x) => `ai:${r.id}:${x.team}`)));
          setStep('review');
        }).catch(() => {});
      }
    },
    [settings.fieldCalibration]
  );

  const reloadRun = async (id) => {
    const fresh = await api.ai.run(id);
    setRun(fresh);
    refreshRuns();
    return fresh;
  };

  // The teams come from the video's own score overlay, never from the loaded
  // schedule alone: the competition open in Packout can be a different event
  // with the same match number (that is how other events' teams got labelled).
  useEffect(() => {
    if (step !== 'track' || !run?.hasDetections || videoMatch || detectingStart) return undefined;
    let live = true;
    api.ai.matchFromVideo(run.id).then((res) => {
      if (!live) return;
      setVideoMatch(res);
      if (!res.ok) return;
      const { red, blue } = res.teams;
      setSlots((cur) => (cur.some((v) => String(v || '').trim()) ? cur : (redOnLeft ? [...red, ...blue] : [...blue, ...red]).map(String)));
      if (res.match && res.match.level === 'qm') setMatchLabel((m) => m || String(res.match.number));
    }).catch(() => live && setVideoMatch({ ok: false }));
    return () => { live = false; };
  }, [step, run?.id, run?.hasDetections, detectingStart]);

  const needsEnv = tools && !tools.env.ready;

  // ---- actions -----------------------------------------------------------

  const create = async () => {
    setSourceError('');
    setCreating(true);
    try {
      let r;
      if (srcType === 'url') {
        if (!/^https?:\/\//i.test(url.trim())) throw new Error('Paste a full http(s) video link.');
        r = await api.ai.create({ label: `Match ${matchLabel || 'video'}`, matchNumber: matchLabel, sourceType: 'url', source: url.trim(), eventKey: comp.eventKey, eventName: comp.name });
      } else if (srcType === 'file') {
        if (!filePath) throw new Error('Choose a video file first.');
        r = await api.ai.create({ label: `Match ${matchLabel || 'video'}`, matchNumber: matchLabel, sourceType: 'file', source: filePath, eventKey: comp.eventKey, eventName: comp.name });
      } else {
        if (!detJson) throw new Error('Choose a detections file (output.json) first.');
        r = await api.ai.importDetections({ jsonPath: detJson, coverPath: detCover || undefined, videoPath: filePath || undefined, label: `Match ${matchLabel || 'detections'}`, matchNumber: matchLabel, eventKey: comp.eventKey, eventName: comp.name });
      }
      await refreshRuns();
      const seed = seedRef.current;
      if (seed && !r.teams) {
        const teams = redOnLeft ? [...seed.red, ...seed.blue] : [...seed.blue, ...seed.red];
        r = await api.ai.update(r.id, { teams });
      }
      seedRef.current = null;
      openRun(r);
    } catch (e) {
      setSourceError(e.message);
    } finally {
      setCreating(false);
    }
  };

  const runJob = async (name, fn) => {
    patchJob(name, { busy: true, value: 0, detail: '', log: [], error: '' });
    try {
      await fn();
      patchJob(name, { busy: false, value: 1 });
      return true;
    } catch (e) {
      patchJob(name, { busy: false, error: e.message });
      return false;
    }
  };

  const doSetup = async () => {
    const ok = await runJob('setup', () => api.ai.setup());
    await refreshTools();
    if (ok) store.toast('AI environment installed', 'success');
  };
  const doDownload = async () => {
    const ok = await runJob('download', () => api.ai.download(run.id));
    if (ok) await reloadRun(run.id);
  };
  const doDetect = async () => {
    const ok = await runJob('detect', () => api.ai.detect(run.id));
    if (ok) {
      const fresh = await reloadRun(run.id);
      setResult(null);
      setCoverBust(Date.now());
      store.toast('Detection finished', 'success');
      setStep('track');
      return fresh;
    }
    return null;
  };
  const cancel = () => api.ai.cancel().catch(() => {});

  const removeRun = async (r) => {
    const ok = await confirmDialog({ title: 'Delete this analysis?', message: 'The downloaded video and detections for this analysis are removed from disk. Paths already imported into the competition are kept.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    await api.ai.remove(r.id);
    if (run?.id === r.id) { setResult(null); setRun(null); setStep('source'); }
    refreshRuns();
  };

  const teamList = slots.map((s) => s.trim());
  const slotErrors = teamList.map((t) => (t === '' ? 'required' : t === 'no_show' || /^[0-9A-Za-z]{1,6}$/.test(t) ? '' : 'invalid'));
  const showing = teamList.filter((t) => t && t !== 'no_show').length;
  // numbers in the slots that are not playing in the match the video shows
  const videoTeams = videoMatch && videoMatch.ok ? [...videoMatch.teams.red, ...videoMatch.teams.blue] : null;
  const foreign = videoTeams ? teamList.filter((t) => t && t !== 'no_show' && !videoTeams.includes(t)) : [];
  const useVideoTeams = () => {
    const { red, blue } = videoMatch.teams;
    setSlots((redOnLeft ? [...red, ...blue] : [...blue, ...red]).map(String));
    setAutoTeams({ busy: false, value: 0, detail: '', error: '', result: null });
  };
  const duplicates = new Set(teamList.filter(t => t && t !== 'no_show')).size < showing;
  const busy = creating || tracking || detectingStart || autoTeams.busy || Object.values(jobs).some(j => j.busy);
  const canTrack = !duplicates && !busy && slotErrors.every(e => !e) && showing > 0 && !foreign.length;

  // Cross-check motion against the clock when the start time is blank.
  const ensureStart = async (force = false) => {
    if (!force && Number(matchStart) > 0) return Number(matchStart);
    setDetectingStart(true);
    try {
      const d = await api.ai.detectStart(run.id, { calibration: corners });
      setMatchStart(String(d.time));
      setStartInfo(d);
      return d.time;
    } catch {
      return null; // unknown: the tracker then starts wherever it first sees every robot
    } finally {
      setDetectingStart(false);
    }
  };
  useEffect(() => {
    if (step === 'track' && run?.hasDetections && !matchStart && !detectingStart && !startInfo) ensureStart();
  }, [step, run?.id]);

  const track = async (manualStarts, startOverride) => {
    setTrackError('');
    setTrackProgress(null);
    setTracking(true);
    try {
      const start = startOverride !== undefined ? startOverride : Number(matchStart) || (await ensureStart());
      const params = { teams: teamList, calibration: corners, matchStart: start, redOnLeft, manualStarts: manualStarts || null };
      const res = await api.ai.track(run.id, params);
      await api.ai.update(run.id, { calibration: corners, teams: teamList, redOnLeft, matchStart: start, teleopStart: 0, matchNumber: matchLabel });
      store.updateSettings({ fieldCalibration: corners, redOnLeft });
      if (!res.ok && res.needsManualStart) {
        setStep('track');
        setManual({ left: Array(res.leftShows).fill(''), right: Array(res.rightShows).fill(''), message: res.message });
        return;
      }
      setManual(null);
      setJump(null);
      setResult(res);
      setHidden(new Set(res.robots.filter(r => !r.history.length).map(r => `ai:${run.id}:${r.team}`)));
      setImported(false);
      setStep('review');
      refreshRuns();
    } catch (e) {
      setTrackError(e.message);
    } finally {
      setTracking(false);
      setTrackProgress(null);
    }
  };

  const submitManual = () => {
    const toNums = (a) => a.map((v) => parseFloat(v));
    if ([...manual.left, ...manual.right].some(v => !Number.isFinite(parseFloat(v)) || Number(v) < 0 || Number(v) > 1)) {
      setTrackError('Enter a position between 0 and 1 for each robot.');
      return;
    }
    track({ left: toNums(manual.left), right: toNums(manual.right) });
  };

  const resampled = useMemo(
    () => (result ? result.robots.map((r, i) => ({ id: `ai:${run.id}:${r.team}`, teamNumber: r.team, matchNumber: matchLabel, source: 'ai', samples: resamplePath(r.history.filter(usablePoint)), raw: r.history.length, color: ROBOT_COLORS[i % ROBOT_COLORS.length] })) : []),
    [result, matchLabel, run?.id]
  );
  // The tracker already emits one sample per video frame; replay uses them as-is so motion is smooth.
  const replayRuns = useMemo(() => resampled.map((r, i) => ({ ...r, samples: result.robots[i].history })), [resampled, result]);
  const quality = useMemo(() => replayRuns.map(({ samples }) => {
    let kept = 0, observed = 0;
    for (const point of samples) {
      if (!usablePoint(point)) continue;
      kept++;
      if (!point.est) observed++;
    }
    return { kept, observed, total: samples.length };
  }), [replayRuns]);
  const visibleCount = resampled.filter((r, i) => !hidden.has(r.id) && quality[i].kept > 1).length;
  const colors = useMemo(() => Object.fromEntries(resampled.map((r) => [r.id, r.color])), [resampled]);
  const labels = useMemo(() => Object.fromEntries(resampled.map((r) => [r.id, r.teamNumber])), [resampled]);

  // Analyses are shared by every competition, so before anything is imported the tracked teams
  // are checked against this competition's schedule for that match (and the analysis' own event).
  const importTeams = resampled.filter((r, i) => !hidden.has(r.id) && quality[i].kept > 1).map((r) => String(r.teamNumber));
  const importCheck = result ? checkTraceImport({ runEventKey: run?.eventKey, compEventKey: comp.eventKey, schedule: comp.schedule, matchNumber: matchLabel, teams: importTeams }) : null;
  const runEvent = run ? runEventStatus(run, comp) : null;

  const confirmIdentities = async (teams) => {
    const weak = teams.filter((team) => (result.verify?.checks?.[team] || 0) < 2);
    if (!weak.length) return true;
    return confirmDialog({
      title: 'Check robot identities',
      message: `Fewer than two matching bumper reads for ${weak.join(', ')}. Check these labels against the video or hide those robots before continuing.`,
      confirmLabel: 'Use these labels',
    });
  };

  const doImport = async () => {
    const toImport = resampled.filter((r) => r.samples.length > 1 && !hidden.has(r.id));
    if (!toImport.length) return store.toast('Nothing to import — every robot is hidden or has no path.', 'warn');
    const check = checkTraceImport({ runEventKey: run?.eventKey, compEventKey: comp.eventKey, schedule: comp.schedule, matchNumber: matchLabel, teams: toImport.map((r) => String(r.teamNumber)) });
    if (check.level === 'block') return store.toast(check.message, 'error');
    if (check.level === 'warn' && !await confirmDialog({ title: 'Can’t check this match', message: `${check.message} Import into ${comp.name} anyway?`, confirmLabel: 'Import' })) return;
    if (!await confirmIdentities(toImport.map((r) => r.teamNumber))) return;
    store.addPathRuns(toImport.map(({ raw, color, ...rest }) => rest), `AI trace imported: ${toImport.length} robot path(s)${matchLabel ? ` for match ${matchLabel}` : ''}`, { replacePrefix: `ai:${run.id}:` });
    // Remember which competition this analysis belongs to (older analyses had none).
    const patch = { matchNumber: matchLabel };
    if (!run.eventKey && comp.eventKey) Object.assign(patch, { eventKey: comp.eventKey, eventName: comp.name });
    api.ai.update(run.id, patch).then((fresh) => { setRun((cur) => (cur && cur.id === fresh.id ? fresh : cur)); refreshRuns(); }).catch(() => {});
    setImported(true);
    store.toast(`Imported ${toImport.length} path${toImport.length === 1 ? '' : 's'} into ${comp.name}`, 'success');
  };

  const exportCsvs = async () => {
    try {
      const robots = result.robots.filter((r, i) => !hidden.has(resampled[i].id) && r.history.filter(usablePoint).length > 1);
      if (!robots.length) return store.toast('No visible paths to export.', 'warn');
      if (!await confirmIdentities(robots.map((r) => r.team))) return;
      const dirs = await api.dialog.folders();
      if (!dirs.length) return;
      const files = await api.ai.saveCsv({ robots, dir: dirs[0] });
      store.toast(`Wrote ${files.length} CSV file${files.length === 1 ? '' : 's'} (AIScout format)`, 'success');
    } catch (e) {
      store.toast(e.message, 'error');
    }
  };

  // Calibration preview frame: detector's cover.png, else the saved frame.
  const coverSrc = run?.coverPath ? `${mediaUrl(run.coverPath)}?v=${coverBust}` : '';
  const captureFrame = useCallback(async () => {
    if (!run?.videoExists) return;
    const v = document.createElement('video');
    v.muted = true;
    v.crossOrigin = 'anonymous'; // without this the canvas is tainted and the frame can't be saved
    v.src = mediaUrl(run.videoPath);
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('Could not read the video to make a preview frame.')); });
    v.currentTime = Math.min(10, (v.duration || 20) / 2);
    await new Promise((res) => { v.onseeked = res; });
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const fresh = await api.ai.setCover(run.id, c.toDataURL('image/png'));
    setRun(fresh);
    setCoverBust(Date.now());
  }, [run?.id, run?.videoExists, run?.videoPath]);

  useEffect(() => {
    // a real frame for the preview as soon as the video is on disk (detection replaces it with its own cover later)
    if (step !== 'source' && run && !run.coverPath && run.videoExists) captureFrame().catch(() => {});
  }, [step, run?.id, run?.coverPath, run?.videoExists]);

  if (!hasDesktop) {
    return (
      <div className="page"><div className="page-inner">
        <PageHeader title="AI Trace" subtitle="Track robot paths from match video" />
        <Card><Empty icon="route" title="Desktop app required" body="Video download, detection and tracking run on your computer through the Packout desktop app." /></Card>
      </div></div>
    );
  }

  const reach = !run ? 0 : result ? 3 : run.hasDetections ? 2 : 1;
  const dl = jobs.download;
  const det = jobs.detect;
  const setup = jobs.setup;

  // ---- render ------------------------------------------------------------

  const sourcePanel = (
    <Card title="Start an analysis" subtitle="Choose a source with a clear view of the field.">
      <div className="stack">
        <Segmented value={srcType} onChange={setSrcType} options={[{ value: 'url', label: 'Video link' }, { value: 'file', label: 'Video file' }, { value: 'detections', label: 'Existing detections' }]} />
        {srcType === 'url' && (
          <TbaVideoFinder defaultEvent={comp.eventKey} onPick={(p) => { setUrl(p.url); if (p.matchNumber) setMatchLabel(p.matchNumber); store.toast('Video link filled in', 'success'); }} />
        )}
        {srcType === 'url' && (
          <Field label="Match video link" hint="YouTube, Twitch or a direct video URL. A wide, high-angle view of the whole field works best.">
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" spellCheck={false} />
          </Field>
        )}
        {srcType === 'file' && (
          <Field label="Video file">
            <div className="row">
              <input className="input grow" readOnly value={filePath} placeholder="No file chosen" />
              <Button icon="folder" onClick={async () => { const f = await api.dialog.video().catch(() => null); if (f) setFilePath(f); }}>Choose…</Button>
            </div>
          </Field>
        )}
        {srcType === 'detections' && (
          <>
            <div className="notice">Already ran the detector (for example with the scouting-ai tool)? Load its <code>temp/output.json</code> to skip straight to tracking.</div>
            <Field label="Detections file (output.json)">
              <div className="row">
                <input className="input grow" readOnly value={detJson} placeholder="No file chosen" />
                <Button icon="folder" onClick={async () => { const f = await api.dialog.open([{ name: 'JSON', extensions: ['json'] }], 'Choose detector output.json').catch(() => null); if (f) setDetJson(f); }}>Choose…</Button>
              </div>
            </Field>
            <Field label="Preview frame (optional)" hint="matches/cover.png from the detector. Used for the calibration screen.">
              <div className="row">
                <input className="input grow" readOnly value={detCover} placeholder="No file chosen" />
                <Button icon="camera" onClick={async () => { const f = await api.dialog.open([{ name: 'Image', extensions: ['png', 'jpg', 'jpeg'] }], 'Choose a preview frame').catch(() => null); if (f) setDetCover(f); }}>Choose…</Button>
              </div>
            </Field>
          </>
        )}
        <Field label="Match number" hint="Optional. Used to label imported paths.">
          <input className="input" list="trace-matches" value={matchLabel} onChange={(e) => setMatchLabel(e.target.value)} placeholder="e.g. 12" />
          <datalist id="trace-matches">{matchNumbers.map((m) => <option key={m} value={m} />)}</datalist>
        </Field>
        {sourceError && <div className="notice error">{sourceError}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="primary" icon="arrowRight" loading={creating} onClick={create}>Continue</Button>
        </div>
      </div>
    </Card>
  );

  const envReady = Boolean(run && tools?.env?.ready && tools.roboflowKey && !setup.busy && (run.sourceType !== 'url' || tools.ytdlp));
  const dlState = run && (dl.busy ? 'busy' : dl.error ? 'error' : run.videoExists ? 'done' : 'todo');
  const detState = run && (det.busy ? 'busy' : det.error ? 'error' : run.hasDetections ? 'done' : 'todo');

  const processPanel = run && (
    <div className="trace-process">
      <div className="card pipeline">
        <div className="card-head"><div><h3>Prepare the video</h3><p>Three steps, then you place the field and teams.</p></div></div>
        <div className="card-body">
          <PipeStage state={envReady ? 'done' : setup.busy ? 'busy' : setup.error ? 'error' : 'todo'} n={1} title="AI detector" subtitle={envReady ? 'Ready on this computer' : 'One-time setup for the Roboflow detector'}>
            {envReady
              ? <Button size="sm" variant="ghost" icon="sliders" onClick={() => store.go('settings', 'trace')}>Detection settings</Button>
              : <div className="pipe-env"><>
        {tools && (!tools.python?.ok || !tools.env?.ready || (run.sourceType === 'url' && !tools.ytdlp)) && <div style={{ marginBottom: 10 }}><ToolInstaller missing onDone={refreshTools} label="Install everything needed" /></div>}
        <ToolRow ok={tools?.python?.ok} title="Python 3.9 – 3.12" detail={tools?.python?.ok ? `${tools.python.version} · ${tools.python.path}` : tools?.python?.message || 'Checking…'} />
        <ToolRow
          ok={tools?.env?.ready}
          title="Detector packages"
          detail={tools?.env?.ready ? 'inference, supervision, OpenCV installed' : 'Installs into a private environment inside Packout’s data folder (a few hundred MB).'}
          action={<Button size="sm" variant="primary" loading={setup.busy} disabled={!tools?.python?.ok} onClick={doSetup}>Install</Button>}
        />
        <ToolRow ok={tools?.roboflowKey} title="Roboflow API key" detail={tools?.roboflowKey ? 'Saved in Settings' : 'Required to run the robot detection model.'} action={<Button size="sm" onClick={() => store.go('settings', 'trace')}>Add key</Button>} />
        {run.sourceType === 'url' && <ToolRow ok={Boolean(tools?.ytdlp)} title="yt-dlp" detail={tools?.ytdlp || 'Installed by “Install everything needed” above'} action={<Button size="sm" onClick={refreshTools}>Re-check</Button>} />}
        {(setup.busy || setup.log.length > 0 || setup.error) && (
          <div className="stack" style={{ marginTop: 12 }}>
            {setup.busy && <Progress indeterminate label="Installing packages…" />}
            <LogBox lines={setup.log} height={140} />
            {setup.error && <div className="notice error" style={{ whiteSpace: 'pre-wrap' }}>{setup.error}</div>}
            {setup.busy && <Button size="sm" onClick={cancel}>Cancel</Button>}
          </div>
        )}
      </></div>}
          </PipeStage>

          {run.sourceType === 'url' && (
            <PipeStage state={dlState} n={2} title="Download video" subtitle={run.videoExists ? '720p match footage saved' : '720p match footage'}>
              {run.videoExists ? (
                <div className="row"><Button size="sm" variant="ghost" icon="download" loading={dl.busy} disabled={busy} onClick={doDownload}>Download again</Button></div>
              ) : (
                <div className="stack">
                  <code className="pipe-source">{run.source}</code>
                  {dl.busy ? <div className="stack" style={{ gap: 8 }}><Progress value={dl.value} indeterminate={!dl.value} label="Downloading" /><JobTimer busy={dl.busy} value={dl.value} /></div> : <div><Button variant="primary" icon="download" disabled={busy} onClick={doDownload}>Download video</Button></div>}
                </div>
              )}
              {dl.busy && <div><Button size="sm" onClick={cancel}>Cancel</Button></div>}
              {dl.error && <div className="notice error" style={{ whiteSpace: 'pre-wrap' }}>{dl.error}</div>}
            </PipeStage>
          )}

          <PipeStage state={detState} n={run.sourceType === 'url' ? 3 : 2} title="Detect robots" subtitle={run.hasDetections && !det.busy ? `Robot positions and bumper numbers found · ${(run.detectionsBytes / 1048576).toFixed(1)} MB` : 'Find robot positions and read bumper numbers'}>
            {run.hasDetections && !det.busy ? (
              <div className="row">
                {run.videoExists && <Button size="sm" variant="ghost" icon="sync" onClick={doDetect} disabled={busy || !tools?.env?.ready || !tools?.roboflowKey}>Run again</Button>}
              </div>
            ) : det.busy ? (
              <div className="stack">
                <Progress value={det.value} indeterminate={!det.value} label={det.detail.includes('bumper') ? 'Reading bumpers' : 'Detecting robots'} detail={det.detail} />
                <JobTimer busy={det.busy} value={det.value} phase={det.detail.includes('bumper') ? 'Reading bumpers' : 'Detecting robots'} />
                <div><Button size="sm" onClick={cancel}>Cancel</Button></div>
              </div>
            ) : (
              <div className="row">
                <Button variant="primary" icon="cpu" onClick={doDetect} disabled={busy || !run.videoExists || !tools?.env?.ready || !tools?.roboflowKey}>Run detection</Button>
                {!run.videoExists && <span className="muted">Download the video first.</span>}
                {run.videoExists && needsEnv && <span className="muted">Install the detector packages first.</span>}
              </div>
            )}
            {(det.log.length > 0 || det.busy) && <details><summary>Processing log</summary><LogBox lines={det.log} height={120} /></details>}
            {det.error && <div className="notice error" style={{ whiteSpace: 'pre-wrap' }}>{det.error}</div>}
          </PipeStage>
        </div>
      </div>

      <div className="card trace-preview">
        <div className={`preview-frame ${coverSrc ? '' : 'empty'}`}>
          {coverSrc ? <img src={coverSrc} alt="Frame from the match video" /> : <span className="preview-empty"><span className="preview-icon"><Icon name={dl.busy ? 'download' : 'film'} size={22} /></span><strong>{dl.busy ? 'Downloading the match video…' : run.videoExists ? 'Loading a preview frame…' : 'No video yet'}</strong><small>{run.videoExists || dl.busy ? 'A frame from the match shows here.' : 'Download the video to see a preview.'}</small></span>}
          {det.busy && <div className="scanline" />}
        </div>
        <div className="card-body">
          <h3 className="preview-title">{run.label || 'Match video'}</h3>
          <dl className="preview-meta">
            <div><dt>Source</dt><dd>{run.sourceType === 'url' ? 'Video link' : run.sourceType === 'file' ? 'Video file' : 'Detections file'}</dd></div>
            <div><dt>Created</dt><dd>{when(run.createdAt)}</dd></div>
            <div><dt>Status</dt><dd>{det.busy ? 'Detecting…' : dl.busy ? 'Downloading…' : result ? 'Tracked' : run.hasDetections ? 'Detected' : run.videoExists ? 'Downloaded' : 'Waiting'}</dd></div>
          </dl>
          <Button variant="primary" icon="arrowRight" disabled={!run.hasDetections || det.busy} onClick={() => setStep('track')} className="preview-next">Continue to field & teams</Button>
        </div>
      </div>
    </div>
  );

  const fillTeams = async () => {
    setAutoTeams({ busy: true, value: 0, detail: 'Starting', error: '', result: null });
    try {
      const res = await api.ai.identifyTeams(run.id, { calibration: corners, redOnLeft, matchStart: Number(matchStart) || 0, schedule: comp.schedule, slots });
      if (!res.ok) {
        setAutoTeams({ busy: false, value: 0, detail: '', error: res.message, result: null });
        return;
      }
      setSlots(res.slots.map((v) => (v == null ? '' : String(v))));
      setRedOnLeft(res.redOnLeft);
      if (res.detectedStart) { setMatchStart(String(res.detectedStart.time)); setStartInfo(res.detectedStart); }
      if (res.match && res.match.level === 'qm' && !matchLabel) setMatchLabel(String(res.match.number));
      setAutoTeams({ busy: false, value: 1, detail: '', error: '', result: res });
    } catch (e) {
      setAutoTeams({ busy: false, value: 0, detail: '', error: e.message, result: null });
    }
  };
  const swapSlots = (a, b) => setSlots((s) => s.map((v, i) => (i === a ? s[b] : i === b ? s[a] : v)));
  const auto = autoTeams.result;
  const SOURCE_TEXT = { schedule: 'from your loaded schedule', overlay: 'read from the score overlay', typed: 'from the numbers you typed' };

  const slotAlliance = (idx) => {
    const ta = auto && auto.teamAlliances;
    const num = String(slots[idx] || '').trim();
    return ta ? (ta.red.includes(num) ? 'red' : ta.blue.includes(num) ? 'blue' : null) : null;
  };
  const slotCard = (title, color, offset) => {
    // Robots can have crossed the field when the video starts: then a side holds both colours.
    const mixed = [0, 1, 2].some((i) => { const a = slotAlliance(offset + i); return a && a !== color; });
    return (
    <div className={`alliance-box ${mixed ? '' : color}`}>
      <h4>{title}{mixed && <span className="muted" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}> · mixed — robots had crossed sides; the bar shows each team’s alliance</span>}</h4>
      <div className="team-inputs">
        {[2, 1, 0].map((i, row) => {
          const idx = offset + i;
          const noShow = slots[idx].trim() === 'no_show';
          const thumb = auto && auto.thumbs ? auto.thumbs[idx] : null;
          const check = auto && !auto.sure[idx];
          // the alliance of the number in this slot, and the bumper colour of the robot there
          const num = slots[idx].trim();
          const team = slotAlliance(idx);
          const bumper = auto && auto.bumpers ? auto.bumpers[idx] : null;
          const clash = Boolean(team && bumper && team !== bumper);
          return (
            <div className={`slot ${thumb ? 'with-photo' : ''}`} key={i}>
              <span>{i + 1}</span>
              {thumb && <img className="slot-photo" src={mediaUrl(thumb)} alt={`Robot starting in spot ${i + 1}`} title="This robot at the start of the match" />}
              <div className="row grow">
                {team && <span className={`slot-alliance ${team}`} title={`${team === 'red' ? 'Red' : 'Blue'} alliance team${bumper ? ` — bumpers look ${bumper}` : ''}`} />}
                <input className="input grow" title={clash ? `This robot's bumpers look ${bumper}, but ${num} is on the ${team} alliance` : undefined} style={slotErrors[idx] === 'invalid' || clash ? { borderColor: 'var(--danger)' } : check ? { borderColor: 'var(--warn)' } : null} value={noShow ? 'no_show' : slots[idx]} disabled={noShow} placeholder={i === 0 ? 'closest to camera' : i === 2 ? 'furthest' : ''} onChange={(e) => setSlots((s) => s.map((v, j) => (j === idx ? e.target.value : v)))} />
                {auto && (
                  <span className="slot-swap">
                    <button type="button" className="icon-btn" title="Swap with the robot above" aria-label="Swap with the robot above" disabled={row === 0} onClick={() => swapSlots(idx, idx + 1)}><Icon name="arrowRight" size={13} style={{ transform: 'rotate(-90deg)' }} /></button>
                    <button type="button" className="icon-btn" title="Swap with the robot below" aria-label="Swap with the robot below" disabled={row === 2} onClick={() => swapSlots(idx, idx - 1)}><Icon name="arrowRight" size={13} style={{ transform: 'rotate(90deg)' }} /></button>
                  </span>
                )}
                <label className="check" title="This team did not play"><input type="checkbox" checked={noShow} onChange={(e) => setSlots((s) => s.map((v, j) => (j === idx ? (e.target.checked ? 'no_show' : '') : v)))} /><span className="muted" style={{ fontSize: 12 }}>no-show</span></label>
              </div>
            </div>
          );
        })}
      </div>
    </div>
    );
  };

  const trackPanel = run && (
    <div className="grid-main">
      <div className="col">
      <Card className="calib-card" title="Field calibration" subtitle="Drag the yellow dots onto the four corners of the field" actions={<div className="row"><Button size="sm" variant="ghost" onClick={() => { setCorners(DEFAULT_CAL); setCalibTouched(false); }}>Reset</Button>{!run.coverPath && run.videoExists && <Button size="sm" icon="camera" onClick={() => captureFrame().catch((e) => setTrackError(e.message))}>Grab frame</Button>}</div>}>
        <Calibration imageSrc={coverSrc} corners={corners} onChange={(c) => { setCorners(c); setCalibTouched(true); }} redOnLeft={redOnLeft} />
        {!coverSrc && <div className="notice warn" style={{ marginTop: 10 }}>No preview frame is available for this analysis. Attach a video (or re-run detection) to calibrate visually — the saved calibration is used meanwhile.</div>}
        <div className="calib-foot">
          <p className="muted">Corners are the field’s far-left, near-left, far-right and near-right corners in the video. The green outline should hug the carpet, and the alliance labels should match the video.</p>
          <div className="timing">
          <Field
              label="Match starts at (video seconds)"
              hint={detectingStart
                ? 'Finding the start…'
                : startInfo
                  ? `Found automatically ${({ motion: 'from when the robots start moving', clock: 'from the clock on the score overlay', 'first-frame': 'from the first frame showing every robot' })[startInfo.source] || ''}. Type a different time to override it.`
                  : 'Found automatically when left blank: when the robots start moving, or from the score overlay clock.'}
            >
              <div className="row">
                <input className="input" type="number" min="0" step="0.1" value={matchStart} onChange={(e) => { setMatchStart(e.target.value); setStartInfo(null); }} placeholder="auto" style={{ maxWidth: 160 }} />
                {detectingStart && <Spinner />}
                {!detectingStart && run.hasDetections && <Button size="sm" variant="ghost" icon="rotate" onClick={() => { setMatchStart(''); setStartInfo(null); ensureStart(true); }}>Detect again</Button>}
              </div>
            </Field>
          </div>
        </div>
      </Card>
      </div>
      <div className="col">
        <Card
          title="Alliances"
          actions={<Button size="sm" icon="sparkles" loading={autoTeams.busy} disabled={busy || !run.hasDetections || !run.videoExists || !tools?.env?.ready} onClick={fillTeams} title={!run.videoExists ? 'Needs the match video' : 'Read the teams from the score overlay and bumpers'}>Fill in from video</Button>}
        >
          <div className="stack">
            {foreign.length > 0 && (
              <div className="notice error">
                {foreign.join(', ')} {foreign.length === 1 ? 'is' : 'are'} not playing in {videoMatch.match ? videoMatch.match.label : 'this match'} — the video shows red {videoMatch.teams.red.join(', ')} and blue {videoMatch.teams.blue.join(', ')}. The schedule loaded in Packout may be from a different event.{' '}
                <button type="button" className="link-btn" onClick={useVideoTeams}>Use the video’s teams</button>, then Fill in from video to put each on the right robot.
              </div>
            )}
            {autoTeams.busy && <Progress value={autoTeams.value} indeterminate={!autoTeams.value} label="Identifying teams" detail={autoTeams.detail} />}
            {duplicates && <div className="notice error">Each team can occupy only one slot. Correct the repeated number before tracking.</div>}
            {auto?.missingSlot != null && <div className="notice warn">One robot was not clearly visible at the start. Check the {auto.missingSlot < 3 ? 'left' : 'right'} side before tracking.</div>}
            {auto?.noShows?.length > 0 && (
              <div className={`notice ${auto.noShowSure ? 'ok' : 'warn'}`}>
                <strong>{auto.noShows.join(' and ')} did not play.</strong>{' '}
                Only {auto.robotsOnField} robots are ever on the field together and {auto.noShows.length === 1 ? 'its number is' : 'their numbers are'} never read on a bumper, so {auto.noShows.length === 1 ? 'its slot is' : 'their slots are'} marked no-show.
                {!auto.noShowSure && ' A robot hidden for most of the match can look like this — check the video, and untick no-show if the team did play.'}
              </div>
            )}
            {autoTeams.error && <div className="notice warn">{autoTeams.error}</div>}
            {auto && (
              <div className={`notice ${auto.sure.every(Boolean) ? 'ok' : ''}`}>
                {auto.match ? <strong>{auto.match.label}. </strong> : null}
                Teams {SOURCE_TEXT[auto.source] || ''}; {auto.sideFromColour ? `${auto.redOnLeft ? 'red' : 'blue'} is on the left (from bumper colours)` : 'check which alliance is on the left'}.{' '}
                {auto.sure.every(Boolean)
                  ? 'All slots assigned. Some teams may be inferred by elimination.'
                  : `${auto.sure.filter((x) => !x).length} robot${auto.sure.filter((x) => !x).length === 1 ? '' : 's'} could not be read clearly — compare the photos with the numbers and use the arrows to swap.`}
              </div>
            )}
            {auto && auto.sharperError && (
              <div className="notice warn">
                {auto.sharperError === 'signin'
                  ? 'YouTube asked to sign in, so the sharper 1080p copy could not be fetched and bumpers were read from the blurrier video. Choose your browser under YouTube sign-in in '
                  : 'The sharper 1080p copy could not be fetched, so bumpers were read from the blurrier video and fewer numbers were readable. Check your connection, or set YouTube sign-in in '}
                <button type="button" className="link-btn" onClick={() => store.go('settings', 'trace')}>Settings</button>, then fill in again.
              </div>
            )}
            {auto && (auto.duplicates || []).length > 0 && (
              <div className="notice warn">
                {(auto.duplicates || []).map(([a, b]) => `${a < 3 ? 'Left' : 'Right'} ${(a % 3) + 1} and ${b < 3 ? 'left' : 'right'} ${(b % 3) + 1}`).join('; ')}{' '}
                started on the same robot (one robot was hidden at the start). Check both photos; the paths for one of them may follow the wrong robot.
              </div>
            )}
            <Field label="Which alliance is on the left side of the video?">
              <Segmented value={redOnLeft ? 'red' : 'blue'} onChange={(v) => setRedOnLeft(v === 'red')} options={[{ value: 'red', label: 'Red on left' }, { value: 'blue', label: 'Blue on left' }]} />
            </Field>
            {slotCard('Left side', redOnLeft ? 'red' : 'blue', 0)}
            {slotCard('Right side', redOnLeft ? 'blue' : 'red', 3)}
            <p className="muted">List each side with the robot furthest from the camera at the top and the closest at the bottom. Mark robots that did not play as no-show.</p>
          </div>
        </Card>
        {manual && (
          <Card title="Enter starting positions">
            <div className="stack">
              <div className="notice warn">{manual.message}</div>
              {['left', 'right'].map((side) => (
                <Field key={side} label={`${side === 'left' ? 'Left' : 'Right'} side · 0 at the far wall, 1 at the near wall`}>
                  <div className="row">{manual[side].map((v, i) => <input key={i} className="input" type="number" aria-label={side + ' position ' + (i + 1)} placeholder={i === 0 ? 'Far' : i === manual[side].length - 1 ? 'Near' : 'Middle'} step="0.05" min="0" max="1" value={v} onChange={(e) => setManual((m) => ({ ...m, [side]: m[side].map((x, j) => (j === i ? e.target.value : x)) }))} />)}</div>
                </Field>
              ))}
              <div className="row" style={{ justifyContent: 'flex-end' }}><Button variant="ghost" disabled={busy} onClick={() => { setManual(null); setTrackError(''); }}>Cancel</Button><Button variant="primary" disabled={!canTrack} onClick={submitManual} loading={tracking}>Track with these starts</Button></div>
            </div>
          </Card>
        )}
        {!calibTouched && <div className="notice warn">The field outline is still at its default position. Drag the four yellow dots onto this video’s field corners first — tracking quality depends on it.</div>}
        {trackError && <div className="notice error">{trackError}</div>}
        {tracking && trackProgress && <Progress value={trackProgress.value} indeterminate={!trackProgress.value} label="Checking bumper numbers" detail={trackProgress.detail} />}
        {tracking && trackProgress && <JobTimer busy={tracking} value={trackProgress.value} phase="Checking bumpers" />}
        {!manual && <Button variant="primary" icon="route" loading={tracking} disabled={!canTrack} onClick={() => track()}>Track robots</Button>}
      </div>
    </div>
  );

  const reviewPanel = run && result && (
    <div className={full ? 'review-full' : 'grid-main'}>
      <Card className={full ? 'review-field' : ''} title={viewMode === 'heat' ? 'Where the robots spend time' : viewMode === 'replay' ? 'Path replay' : 'Tracked paths'} subtitle={`Tracked from ${result.startTime != null ? `${result.startTime}s` : `frame ${result.firstFrameIndex}`} · auto ${result.matchStart != null ? `${result.matchStart}–${result.autoEnd}s` : 'unknown'}${result.autoStartFound ? '' : ' · manual starting positions'}`}
        actions={
          <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <Segmented size="sm" value={viewMode} onChange={(v) => { setViewMode(v); if (v === 'replay') setFull(false); }} options={[{ value: 'paths', label: 'Paths' }, { value: 'heat', label: 'Heatmap' }, { value: 'replay', label: 'Replay' }]} />
            <Segmented size="sm" value={filter} onChange={setFilter} options={[{ value: 'both', label: 'All' }, { value: 'auto', label: 'Auto' }, { value: 'tele', label: 'Teleop' }]} />
            {viewMode !== 'replay' && <Button size="sm" icon={full ? 'x' : 'eye'} onClick={() => setFull(!full)}>{full ? 'Exit full screen' : 'Full screen'}</Button>}
          </div>
        }>
        {viewMode === 'replay'
          ? <PathReplay jump={jump} runs={replayRuns.filter((r) => !hidden.has(r.id))} colors={colors} labels={labels} filter={filter} videoSrc={run.videoExists ? mediaUrl(run.videoPath) : null} busy={tracking} calibration={corners} redOnLeft={redOnLeft} onMarkStart={(t) => { const v = Math.round(t * 10) / 10; setMatchStart(String(v)); track(null, v); }} />
          : <FieldView runs={resampled.filter((r) => !hidden.has(r.id))} colors={colors} labels={labels} filter={filter} mode={viewMode} />}
        {viewMode !== 'replay' && <FieldLegend mode={viewMode} teams={viewMode === 'paths' ? resampled.filter((r) => !hidden.has(r.id)).map((r) => ({ label: labels[r.id] || r.id, color: colors[r.id] })) : null} />}
        {viewMode === 'heat' && hidden.size < resampled.length && <p className="muted" style={{ marginTop: 6 }}>Combined time spent by {resampled.length - hidden.size} selected robot{resampled.length - hidden.size === 1 ? '' : 's'}. Toggle robots on the right to compare.</p>}
      </Card>
      <div className="col">
        {result.missingSlot != null && <div className="notice warn">Only five robots were distinct at the start. Check assignments in replay before importing.
          <Button size="sm" disabled={busy} onClick={() => {
            setManual({ left: Array(3).fill(''), right: Array(3).fill(''), message: 'Enter all six starting positions, in the same order as the team numbers.' });
            setStep('track');
          }}>Enter all six starts</Button></div>}
        <Card title="Track quality" subtitle="Select a robot to include or hide its path.">
          <div className="list">
            {resampled.map((r, i) => {
              const { kept, observed, total } = quality[i];
              if (!total) return (
                <div key={r.id} className="quality-row">
                  <strong>Team {r.teamNumber}</strong>
                  <small>No path available. Excluded from imports and CSVs.</small>
                </div>
              );
              const percent = (n) => 100 * n / total;
              const off = hidden.has(r.id);
              const reads = result.verify?.checks?.[r.teamNumber] || 0;
              return (
                <button key={r.id} type="button" aria-pressed={!off} className="quality-row" onClick={() => setHidden((h) => {
                  const n = new Set(h);
                  if (off) n.delete(r.id); else n.add(r.id);
                  return n;
                })}>
                  <span className="row"><i className="swatch" style={{ background: r.color }} /><strong>Team {r.teamNumber}</strong>
                    <span className="grow" />
                    <Badge tone={reads < 2 ? 'warn' : 'neutral'}>{reads < 2 ? 'Check ID' : reads + ' reads'}</Badge>
                    <Icon name={off ? 'plus' : 'check'} size={16} />
                  </span>
                  <span className="quality-track"><i style={{width: percent(observed) + '%'}} /><i style={{width: percent(kept - observed) + '%'}} /></span>
                  <small>{off ? 'Hidden' : Math.round(percent(observed)) + '% observed'} · {Math.round(percent(kept - observed))}% estimated · {Math.round(percent(total - kept))}% excluded</small>
                </button>
              );
            })}
          </div>
          <p className="muted quality-note">Bars show the share of each track. Lost and unconfirmed points are excluded from imports and CSVs.</p>
          {result.verify && <p className="quality-note">{result.verify.changes.length} label changes based on bumper evidence. Review crossings in replay.</p>}
          {result.verifyError && <div className="notice warn" style={{ marginTop: 10 }}>Bumper check didn’t run, so labels may swap after robots pass close or leave the view: {result.verifyError}</div>}
          {resampled.some((r) => r.raw < 60) && <div className="notice warn" style={{ marginTop: 10 }}>One or more robots have very little data. Check the calibration and the team order, then track again.</div>}
        </Card>
        <TraceReview result={result} onSeek={(time, teams) => {
          setFull(false);
          setFilter('both');
          setViewMode('replay');
          setJump({ time: Math.max(0, time - 2) });
          setHidden(prev => {
            const next = new Set(prev);
            for (const r of replayRuns) if (teams.includes(String(r.teamNumber))) next.delete(r.id);
            return next;
          });
        }}/>
        <Card title="Import" subtitle={visibleCount + ' of ' + resampled.length + ' paths selected for import and CSV export'}>
          <div className="stack">
            <Field label="Match number">
              <input className="input" list="trace-matches" value={matchLabel} onChange={(e) => { setMatchLabel(e.target.value); setImported(false); }} placeholder="e.g. 12" />
            </Field>
            {importCheck && importCheck.level !== 'ok' && !imported && (
              <div className={'notice ' + (importCheck.level === 'block' ? 'error' : 'warn')} role={importCheck.level === 'block' ? 'alert' : undefined}>
                {importCheck.level === 'block' ? 'Can’t import into ' + comp.name + ': ' : ''}{importCheck.message}
                {importCheck.suggest && String(importCheck.suggest) !== String(matchLabel).trim() && (
                  <> <button type="button" className="link-btn" onClick={() => { setMatchLabel(String(importCheck.suggest)); setImported(false); }}>Use match {importCheck.suggest}</button></>
                )}
              </div>
            )}
            {imported ? (
              <div className="notice ok">Imported into {comp.name}. Open <button type="button" className="link-btn" onClick={() => store.setTraceView('film')}>Match film</button> or a team’s profile to see it.</div>
            ) : null}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button variant="primary" icon="check" disabled={!visibleCount || busy || importCheck?.level === 'block'} title={importCheck?.level === 'block' ? importCheck.message : undefined} onClick={doImport}>{imported ? 'Import again' : `Import into ${comp.name.length > 22 ? 'competition' : comp.name}`}</Button>
              <Button icon="file" disabled={!visibleCount || busy} onClick={exportCsvs}>Export visible CSVs…</Button>
              <Button variant="ghost" icon="arrowLeft" onClick={() => setStep('track')}>Adjust</Button>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );

  const viewTabs = (
    <div className="trace-views">
      <Segmented value={traceView === 'film' ? 'film' : 'analyses'} onChange={(v) => store.setTraceView(v)} options={[{ value: 'analyses', label: 'Analyses' }, { value: 'film', label: 'Match film' }]} />
    </div>
  );
  if (traceView === 'film') {
    return (
      <div className="page">
        <div className="page-inner">
          {viewTabs}
          <MatchFilm />
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-inner">
        {viewTabs}
        {run && <PageHeader
          subtitle={run.label}
          actions={
            <>
              {runs.length > 0 && (
                <select disabled={busy} value={run?.id || ''} onChange={(e) => { const r = runs.find((x) => x.id === e.target.value); if (r) openRun(r); }} aria-label="Open an analysis" className="select run-picker">
                  <option value="" disabled>Open an analysis…</option>
                  {runs.map((r) => <option key={r.id} value={r.id}>{(r.label || r.id) + ' · ' + when(r.createdAt) + (r.tracked ? ' · tracked' : r.hasDetections ? ' · detected' : '')}</option>)}
                </select>
              )}
              {run && <Button variant="ghost" disabled={busy} icon="trash" onClick={() => removeRun(run)} title="Delete this analysis">Delete</Button>}
              <Button disabled={busy} icon="plus" onClick={() => { setRun(null); setStep('source'); setResult(null); setUrl(''); setFilePath(''); setDetJson(''); setDetCover(''); setMatchLabel(''); }}>New analysis</Button>
            </>
          }
        />}
        <Stepper step={step} reach={reach} onGo={setStep} busy={busy} run={run} />
        {run && runEvent?.state === 'other' && (
          <div className="notice warn" style={{ marginBottom: 14 }}>
            This analysis was made for {run.eventName || runEvent.eventKey || 'a different competition'}{runEvent.guessed ? ' (going by the teams it tracked)' : ''}. You can review it here, but it can’t be imported into {comp.name}.
          </div>
        )}
        {step === 'track' && run?.tracked && !run.hasResult && !result && (
          <div className="notice" style={{ marginBottom: 14 }}>This analysis was tracked {run.tracked.at ? `on ${new Date(run.tracked.at).toLocaleString()}` : 'earlier'}, before Packout kept tracking results. Track robots once more to review and import it; from then on it opens straight to Review &amp; import.</div>
        )}
        {step === 'source' && (
          <div className={runs.length ? 'trace-start' : 'trace-start solo'}>
            {sourcePanel}
            {runs.length > 0 && <TraceLibrary runs={runs} openRun={openRun} removeRun={removeRun} when={when} comp={comp}/>}
          </div>
        )}
        {step === 'process' && processPanel}
        {step === 'track' && trackPanel}
        {step === 'review' && reviewPanel}
      </div>
    </div>
  );
}
