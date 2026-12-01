import React, { useMemo } from 'react';
import { api } from '../api';
import { store, useApp, useCurrent, useSummaries } from '../store';
import { Badge, Button, Card, Empty, Icon, PageHeader, RoleTag, Stat, fmt, pct } from '../components/ui';
import { BarList } from '../components/charts';
import { importPaths } from '../lib/importing';
import { eventMemo, played } from '../lib/tbaLive';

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

/** Your team's next scheduled match: unplayed on TBA when we have results, otherwise not yet scouted. */
function useNextMatch(comp, myTeam) {
  return useMemo(() => {
    if (!myTeam || !comp.schedule.length) return null;
    const tba = eventMemo.data && eventMemo.key === comp.eventKey ? eventMemo.data.matches : null;
    const playedQuals = new Set((tba || []).filter((m) => m.comp_level === 'qm' && played(m)).map((m) => m.match_number));
    const scouted = new Set(comp.matches.map((m) => Number(m.matchNumber)));
    const done = (n) => (tba ? playedQuals.has(n) : scouted.has(n));
    const mine = comp.schedule.filter((s) => s.redTeams.includes(myTeam) || s.blueTeams.includes(myTeam));
    const next = mine.find((s) => !done(s.matchNumber));
    return next ? { ...next, left: mine.filter((s) => !done(s.matchNumber)).length, total: mine.length } : { finished: true, total: mine.length };
  }, [comp.schedule, comp.matches, comp.eventKey, myTeam]);
}

const STEPS = [
  { id: 'team', title: 'Set your team number', hint: 'Highlights your matches everywhere.', done: (s) => Boolean((s.myTeam || '').trim()), go: 'settings', action: 'Settings' },
  { id: 'tba', title: 'Add a Blue Alliance key', hint: 'Live scores, rankings and predictions.', done: (s) => Boolean(s.tbaApiKey), go: 'settings', action: 'Settings' },
  { id: 'schedule', title: 'Load the match schedule', hint: 'Pulled from The Blue Alliance.', done: (s, c) => c.schedule.length > 0, go: 'sync', action: 'Import' },
  { id: 'data', title: 'Import scouting data', hint: 'From phones over USB or a folder of files.', done: (s, c) => c.matches.length > 0 || c.pits.length > 0, go: 'sync', action: 'Import' },
];

const QUICK = [
  { page: 'strategy', icon: 'crosshair', title: 'Game plan', hint: 'Prepare your next match' },
  { page: 'event', icon: 'pulse', title: 'Event live', hint: 'Scores and predictions' },
  { page: 'picklist', icon: 'picklist', title: 'Picklist', hint: 'Alliance selection' },
  { page: 'sync', icon: 'sync', title: 'Import data', hint: 'Phones, files, schedule' },
];

export default function Home() {
  const comp = useCurrent();
  const { settings } = useApp();
  const summaries = useSummaries();
  const myTeam = (settings.myTeam || '').trim();
  const next = useNextMatch(comp, myTeam);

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
  const avgEff = summaries.length ? summaries.reduce((a, s) => a + s.shootingEfficiency, 0) / summaries.length : 0;
  const leader = summaries[0];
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
        <PageHeader
          subtitle={<>{comp.name}{comp.eventKey ? <> · <code>{comp.eventKey}</code></> : null}{myTeam ? <> · Team {myTeam}</> : null}</>}
          actions={
            <>
              <Button icon="sync" onClick={rescan}>Rescan folders</Button>
              {empty && <Button variant="primary" icon="sparkles" onClick={() => store.loadSampleData()}>Load demo data</Button>}
            </>
          }
        />

        <div className="home-hero">
          {setupLeft > 0 ? (
            <Card title="Get set up" subtitle={`${steps.length - setupLeft} of ${steps.length} done`}>
              <ol className="steps">
                {steps.map((st, i) => (
                  <li key={st.id} className={`step ${st.isDone ? 'done' : ''}`}>
                    <span className="step-dot">{st.isDone ? <Icon name="check" size={14} /> : i + 1}</span>
                    <span className="step-text"><strong>{st.title}</strong><small>{st.hint}</small></span>
                    {!st.isDone && <Button size="sm" onClick={() => store.go(st.go)}>{st.action}</Button>}
                  </li>
                ))}
              </ol>
            </Card>
          ) : (
            <Card className="next-card" title="Your next match" subtitle={next && !next.finished ? `${next.total - next.left + 1} of ${next.total} for team ${myTeam}` : undefined}>
              {!next || next.finished ? (
                <p className="muted">{next && next.finished ? `Team ${myTeam} has played all ${next.total} scheduled matches.` : `Team ${myTeam} is not in the loaded schedule.`}</p>
              ) : (
                <>
                  <div className="next-title"><strong>{next.name}</strong>{next.timeLabel && <span className="muted">{next.timeLabel}</span>}</div>
                  <div className="next-alliances">
                    <div className="next-side red"><span>Red</span><TeamButtons teams={next.redTeams} mine={myTeam} /></div>
                    <div className="next-side blue"><span>Blue</span><TeamButtons teams={next.blueTeams} mine={myTeam} /></div>
                  </div>
                  <div className="row"><Button variant="primary" icon="crosshair" onClick={() => store.go('strategy')}>Open game plan</Button></div>
                </>
              )}
            </Card>
          )}
          <Card title="Go to">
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

        <div className="stat-grid four">
          <Stat label="Teams" value={summaries.length} hint={`${comp.pits.length} pit profiles`} tone="accent" />
          <Stat label="Matches scouted" value={comp.matches.length} hint={comp.schedule.length ? `${comp.schedule.length - info.unscouted.length} of ${comp.schedule.length} scheduled matches covered` : 'no schedule loaded'} tone="teal" />
          <Stat label="Shooting efficiency" value={pct(avgEff)} hint="made ÷ attempted, all teams" tone="ok" />
          <Stat label="Robot paths" value={comp.paths.length} hint={`${summaries.length - info.noPath} teams tracked`} tone="pink" />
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
          <div className="grid-main">
            <div className="col">
              <Card
                title="Top teams"
                subtitle={leader ? `Leader: team ${leader.teamNumber} · ${fmt(leader.averageScore)} avg pts · ${pct(leader.shootingEfficiency)} efficiency` : 'By pick score'}
                actions={<>{leader && <RoleTag role={leader.role} />}<Button size="sm" variant="ghost" onClick={() => store.go('picklist')}>Full picklist</Button></>}
              >
                <BarList items={summaries.slice(0, 10).map((s) => ({ key: s.teamNumber, label: s.teamNumber, value: s.pickScore }))} onSelect={openInPicklist} max={100} />
              </Card>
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
            </div>

            <div className="col">
              <Card title="Worth checking" subtitle="Gaps in your data">
                {todos.map((t) => (
                  <div className="todo" key={t.label}>
                    <span className={`todo-count ${t.n ? t.tone : 'ok'}`}>{t.n}</span>
                    <span>{t.label}</span>
                    {t.n > 0 && <Button size="sm" variant="ghost" onClick={() => store.go(t.go)}>{t.action}</Button>}
                  </div>
                ))}
              </Card>
              <Card title="Matches still to scout" subtitle={comp.schedule.length ? `${info.unscouted.length} of ${comp.schedule.length} have no scouting yet` : undefined}>
                {comp.schedule.length === 0 ? (
                  <p className="muted">No schedule loaded. Fetch it from The Blue Alliance in <button type="button" className="link-btn" onClick={() => store.go('sync')}>Import & Sync</button>.</p>
                ) : info.unscouted.length === 0 ? (
                  <p className="muted">Every scheduled match has scouting data.</p>
                ) : (
                  info.unscouted.slice(0, 6).map((m) => (
                    <div className="sched-item" key={m.matchNumber}>
                      <div className="sched-top"><span>{m.name}</span><span>{m.timeLabel}</span></div>
                      <div className="alliance red"><b>red</b>{m.redTeams.map((t) => <button key={t} type="button" className="team-chip" onClick={() => openInPicklist(t)}>{t}</button>)}</div>
                      <div className="alliance blue"><b>blue</b>{m.blueTeams.map((t) => <button key={t} type="button" className="team-chip" onClick={() => openInPicklist(t)}>{t}</button>)}</div>
                    </div>
                  ))
                )}
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
