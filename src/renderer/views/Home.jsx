import React, { useMemo } from 'react';
import { OverviewCharts, Efficiency } from '../components/OverviewCharts';
import { api } from '../api';
import { store, useApp, useCurrent, useSummaries } from '../store';
import { Badge, Button, Card, Empty, Icon, Spinner } from '../components/ui';

import { importPaths } from '../lib/importing';
import { useLiveEvent } from '../lib/tbaLive';
import { nextMatchStatus } from '../../shared/matchStatus';

const openTeam = (team) => { store.setSelectedTeam(team); store.go('teams'); };
const openInPicklist = (team) => { store.setSelectedTeam(team); store.go('picklist'); };

function TeamButtons({ teams, mine }) {
  return (
    <div className="next-teams">
      {teams.map((t) => (
        <button key={t} type="button" className={`team-chip ${t === mine ? 'mine' : ''}`} onClick={() => openTeam(t)}>{t}</button>
      ))}
    </div>
  );
}

/**
 * Your team's next match, from The Blue Alliance results (live this session, else the saved
 * snapshot, shown as possibly stale). Scouting coverage is never taken to mean a match was played.
 */
function useNextMatch(comp, myTeam, settings) {
  const eventKey = comp.eventKey || '';
  const snap = comp.tbaSnapshot && comp.tbaSnapshot.info?.key === eventKey ? comp.tbaSnapshot : null;
  const canLive = Boolean(settings.tbaApiKey && eventKey);
  const ev = useLiveEvent(eventKey, canLive && Boolean(myTeam) && comp.schedule.length > 0, snap);
  const status = useMemo(() => nextMatchStatus(comp.schedule, myTeam, ev.data, {
    loading: ev.loading,
    error: ev.error,
    scouted: new Set(comp.matches.map((m) => Number(m.matchNumber))),
  }), [comp.schedule, comp.matches, myTeam, ev.data, ev.loading, ev.error]);
  return { ...status, canLive, live: ev.live, refreshing: ev.loading, refresh: ev.refresh };
}

const ago = (ms) => {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : new Date(ms).toLocaleDateString();
};

/** "Results as of …" line under the next-match card, with a refresh. */
function Freshness({ next }) {
  if (!next.fetchedAt && !next.error) return null;
  const old = next.stale || !next.live;
  return (
    <div className={`next-fresh ${old ? 'stale' : ''}`}>
      <Icon name={next.error ? 'alert' : old ? 'clock' : 'check'} size={13} />
      <span>
        {next.error ? `Couldn't refresh (${next.error}). ` : ''}
        {next.fetchedAt ? `Results from The Blue Alliance, ${next.live ? '' : 'saved '}${ago(next.fetchedAt)}${old ? ' — may be out of date' : ''}` : ''}
      </span>
      {next.canLive && <Button size="sm" variant="ghost" icon="rotate" loading={next.refreshing} onClick={() => next.refresh()}>Refresh</Button>}
    </div>
  );
}

const STEPS = [
  { id: 'team', title: 'Set your team number', hint: 'Highlights your matches everywhere.', done: (s) => Boolean((s.myTeam || '').trim()), go: 'settings', action: 'Settings' },
  { id: 'tba', title: 'Add a Blue Alliance key', hint: 'Live scores, rankings and predictions.', done: (s) => Boolean(s.tbaApiKey), go: 'settings', action: 'Settings' },
  { id: 'schedule', title: 'Load the match schedule', hint: 'Pulled from The Blue Alliance.', done: (s, c) => c.schedule.length > 0, go: 'sync', action: 'Import' },
  { id: 'data', title: 'Import scouting data', hint: 'From phones over USB or a folder of files.', done: (s, c) => c.matches.length > 0 || c.pits.length > 0, go: 'sync', action: 'Import' },
];

const QUICK = [
  { page: 'strategy', icon: 'crosshair', title: 'Game plan', hint: 'Prepare your next match' },
  { page: 'trace', icon: 'route', title: 'AI Trace', hint: 'Track match footage' },
  { page: 'picklist', icon: 'picklist', title: 'Picklist', hint: 'Alliance selection' },
  { page: 'sync', icon: 'sync', title: 'Import data', hint: 'Phones, files, schedule' },
];

function NextMatchCard({ next, myTeam }) {
  const m = next.match;
  let body;
  if (next.state === 'next') {
    body = (
      <>
        <div className="next-title"><strong>{m.name}</strong>{m.timeLabel && <span className="muted">{m.timeLabel}</span>}</div>
        <div className="next-alliances">
          <div className="next-side red"><span>Red</span><TeamButtons teams={m.redTeams} mine={myTeam} /></div>
          <div className="next-side blue"><span>Blue</span><TeamButtons teams={m.blueTeams} mine={myTeam} /></div>
        </div>
        <div className="row"><Button variant="primary" icon="crosshair" onClick={() => store.go('strategy')}>Open game plan</Button></div>
      </>
    );
  } else if (next.state === 'finished') {
    body = <Empty icon="check" title="No upcoming matches" body={`The Blue Alliance shows all ${next.total} of team ${myTeam}'s qualification matches as played. Plan alliance selection next.`} action={<Button variant="primary" icon="picklist" onClick={() => store.go('picklist')}>Open picklist</Button>} />;
  } else if (next.state === 'loading') {
    body = <div className="next-loading"><Spinner /> <span>Checking which matches are done on The Blue Alliance…</span></div>;
  } else if (next.state === 'unknown') {
    const g = next.guess;
    body = (
      <Empty
        icon={next.error ? 'alert' : 'info'}
        title={next.error ? "Couldn't load match results" : 'Match results not loaded'}
        body={`${next.error ? `${next.error}. ` : next.canLive ? '' : 'Add a Blue Alliance key and this competition’s event key to see which matches are done. '}Packout won't guess which matches were played from scouting data.${g ? ` Team ${myTeam}'s first match not scouted yet is ${g.name}.` : ''}`}
        action={next.canLive ? <Button variant="primary" icon="rotate" loading={next.refreshing} onClick={() => next.refresh()}>Try again</Button> : <Button icon="sliders" onClick={() => store.go('settings', 'event')}>Open settings</Button>}
      />
    );
  } else {
    body = <Empty icon="info" title="Not on the schedule" body={`Team ${myTeam} is not in the loaded schedule.`} action={<Button icon="sync" onClick={() => store.go('sync')}>Load schedule</Button>} />;
  }
  const subtitle = next.state === 'next' ? `${next.played + 1} of ${next.total} for team ${myTeam}` : undefined;
  return (
    <Card className="next-card" title={next.state === 'finished' ? 'Your matches' : 'Your next match'} subtitle={subtitle}>
      {body}
      {(next.state === 'next' || next.state === 'finished') && <Freshness next={next} />}
    </Card>
  );
}

export default function Home() {
  const comp = useCurrent();
  const { settings } = useApp();
  const summaries = useSummaries();
  const myTeam = (settings.myTeam || '').trim();
  const next = useNextMatch(comp, myTeam, settings);

  const info = useMemo(() => {
    const scoutedMatches = new Set(comp.matches.map((m) => Number(m.matchNumber)));
    const unscouted = comp.schedule.filter((s) => !scoutedMatches.has(s.matchNumber));
    const notes = comp.matches
      .filter((m) => m.notes.trim())
      .sort((a, b) => String(b.importedAt).localeCompare(String(a.importedAt)))
      .slice(0, 5);
    const pitTeams = new Set(comp.pits.map((p) => p.teamNumber));
    return {
      unscouted,
      notes,
      lowSample: summaries.filter((s) => s.matchCount > 0 && s.matchCount < 3).length,
      highRisk: summaries.filter((s) => s.riskLabel === 'High').length,
      noPit: summaries.filter((s) => !pitTeams.has(s.teamNumber)).length,
      noPath: summaries.filter((s) => s.pathCoverage === 0).length,
    };
  }, [comp, summaries]);

  const steps = STEPS.map((st) => ({ ...st, isDone: st.done(settings, comp) }));
  const setupLeft = steps.filter((s) => !s.isDone).length;
  const empty = comp.matches.length === 0 && comp.pits.length === 0;

  const rescan = async () => {
    const folders = await api.sync.defaultFolders();
    const existing = folders.filter((f) => f.exists).map((f) => f.path);
    if (!existing.length) return store.toast('No default scouting folders found in Documents.', 'info');
    const n = await importPaths(existing, 'default folders');
    store.toast(n ? `Imported ${n} record${n === 1 ? '' : 's'}` : 'Everything is already up to date', n ? 'success' : 'info');
  };

  const todos = [
    { n: info.lowSample, label: 'Teams with fewer than 3 scouted matches', tone: 'warn', go: 'teams', action: 'Review' },
    { n: info.highRisk, label: 'High-risk teams', tone: 'danger', go: 'picklist', action: 'Picklist' },
    { n: info.noPit, label: 'Teams without a pit record', tone: 'warn', go: 'pit', action: 'Pit' },
    { n: info.noPath, label: 'Teams without robot paths', tone: 'warn', go: 'trace', action: 'AI trace' },
  ];

  return (
    <div className="page">
      <div className="page-inner">
        {comp.matches.length > 0 && <OverviewCharts comp={comp} summaries={summaries} tracked={summaries.length - info.noPath} />}
        <div className={comp.matches.length ? 'home-hero has-gauge' : 'home-hero'}>
          {comp.matches.length > 0 && <Efficiency matches={comp.matches} />}
          {setupLeft > 0 ? (
            <Card title="Get set up" subtitle={`${steps.length - setupLeft} of ${steps.length} done`}>
              <ol className="steps">
                {steps.map((st, i) => (
                  <li key={st.id} className={`step ${st.isDone ? 'done' : ''}`}>
                    <span className="step-dot">{st.isDone ? <Icon name="check" size={14} /> : i + 1}</span>
                    <span className="step-text"><strong>{st.title}</strong><small>{st.hint}</small></span>
                    {!st.isDone && <Button size="sm" onClick={() => store.go(st.go, 'event')}>{st.action}</Button>}
                  </li>
                ))}
              </ol>
            </Card>
          ) : (
            <NextMatchCard next={next} myTeam={myTeam} />
          )}
          <Card title="Quick actions" actions={<Button icon="sync" size="sm" onClick={rescan}>Rescan folders</Button>}>
            <div className="quick-actions">
              {QUICK.map((q) => (
                <button key={q.page} type="button" className="quick" onClick={() => store.go(q.page)}>
                  <Icon name={q.icon} size={18} />
                  <span><strong>{q.title}</strong><small>{q.hint}</small></span>
                </button>
              ))}
            </div>
          </Card>
        </div>

        {empty ? (
          <Card>
            <Empty
              icon="phone"
              title="No scouting data yet"
              body="Connect a scouting phone, import a folder of match files, or load the demo dataset to look around."
              action={<div className="row"><Button variant="primary" icon="sync" onClick={() => store.go('sync')}>Import data</Button><Button icon="sparkles" onClick={() => store.loadSampleData()}>Load demo data</Button></div>}
            />
          </Card>
        ) : (
          <>
          <div className="home-bottom">
              <Card title="Latest scouting notes">
                {info.notes.length === 0 ? (
                  <p className="muted">No notes recorded yet.</p>
                ) : (
                  info.notes.map((m) => (
                    <div className="note-item" key={m.id}>
                      <div className="meta"><button type="button" className="link-btn" onClick={() => openTeam(m.teamNumber)}>Team {m.teamNumber}</button><Badge>Q{m.matchNumber}</Badge></div>
                      <p>{m.notes}</p>
                    </div>
                  ))
                )}
              </Card>
              <Card title="Scouting coverage" subtitle="Records that need attention">
                {todos.map((t) => (
                  <div className="todo" key={t.label}>
                    <span className={`todo-count ${t.n ? t.tone : 'ok'}`}>{t.n}</span>
                    <span>{t.label}</span>
                    {t.n > 0 && <Button size="sm" variant="ghost" onClick={() => store.go(t.go)}>{t.action}</Button>}
                  </div>
                ))}
              </Card>
          </div>
              <Card className="sched-card" title="Matches still to scout" subtitle={comp.schedule.length ? `${info.unscouted.length} of ${comp.schedule.length} have no scouting yet` : undefined}>
                {comp.schedule.length === 0 ? (
                  <p className="muted">No schedule loaded. Fetch it from The Blue Alliance in <button type="button" className="link-btn" onClick={() => store.go('sync')}>Import & Sync</button>.</p>
                ) : info.unscouted.length === 0 ? (
                  <p className="muted">Every scheduled match has scouting data.</p>
                ) : (
                  <div className="sched-grid">{info.unscouted.slice(0, 10).map((m) => (
                    <div className="sched-item" key={m.matchNumber}>
                      <div className="sched-top"><span>{m.name}</span><span>{m.timeLabel}</span></div>
                      <div className="alliance red"><b>red</b>{m.redTeams.map((t) => <button key={t} type="button" className="team-chip" onClick={() => openInPicklist(t)}>{t}</button>)}</div>
                      <div className="alliance blue"><b>blue</b>{m.blueTeams.map((t) => <button key={t} type="button" className="team-chip" onClick={() => openInPicklist(t)}>{t}</button>)}</div>
                    </div>
                  ))}</div>
                )}
              </Card>
          </>
        )}
      </div>
    </div>
  );
}
