import React, { useMemo, useState } from 'react';
import { estimatedScore, totalAttempts, totalMade } from '../../shared/models';
import { store } from '../store';
import { Icon, pct } from './ui';

function Metric({ label, value, detail, icon, page }) {
  return <button className="metric-tile" onClick={() => store.go(page)}>
    <span><Icon name={icon} size={18}/>{label}<i><Icon name="arrowRight" size={17}/></i></span>
    <span><strong>{value}</strong><small>{detail}</small></span>
  </button>;
}

function ScoreTrend({ matches }) {
  const [hover, setHover] = useState(null);
  const data = useMemo(() => {
    const groups = new Map();
    for (const m of matches) {
      const key = Number(m.matchNumber);
      const group = groups.get(key) || { key, score: 0, n: 0 };
      group.score += estimatedScore(m);
      group.n++;
      groups.set(key, group);
    }
    return Array.from(groups.values()).sort((a,b) => a.key - b.key)
      .map(g => ({ ...g, score: g.score / g.n }));
  }, [matches]);
  const scores = data.map(d => d.score);
  const min = Math.max(0, Math.floor(Math.min(...scores)) - 1);
  const step = Math.max(1, Math.ceil((Math.max(...scores) + 1 - min) / 4));
  const x = i => data.length === 1 ? 50 : i * 100 / (data.length - 1);
  const y = i => 100 - (data[i].score - min) * 25 / step;
  const active = hover !== null && data[hover] ? hover : data.length - 1;
  const path = data.map((d,i) => {
    if (!i) return 'M' + x(i) + ' ' + y(i);
    const mid = (x(i-1)+x(i))/2;
    return `C${mid} ${y(i-1)},${mid} ${y(i)},${x(i)} ${y(i)}`;
  }).join(' ');
  return <section className="chart-panel">
    <h2>Average estimated score <small>Q{data[active].key} · {data[active].score.toFixed(1)} pts</small></h2>
    <div className="score-plot" tabIndex={0} role="slider" aria-label="Average points per scouting record by match"
      aria-valuemin={1} aria-valuemax={data.length} aria-valuenow={active+1}
      aria-valuetext={`Match ${data[active].key}, ${data[active].score.toFixed(1)} points`}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          setHover(Math.min(data.length-1, Math.max(0, active+(e.key==='ArrowLeft' ? -1 : 1))));
        }
      }}
      onPointerLeave={() => setHover(null)}
      onPointerMove={e => {
        const rect = e.currentTarget.getBoundingClientRect();
        setHover(Math.round((e.clientX-rect.left)/rect.width*(data.length-1)));
      }}>
      {[0,1,2,3,4].map(i => <div className="grid-line" key={i} style={{bottom:i*25+'%'}}><span>{min + step*i}</span></div>)}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="trend-fill" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".42"/><stop offset="1" stopColor="currentColor" stopOpacity=".02"/>
        </linearGradient></defs>
        {data.length > 1 && <path d={path+' L100 100 H0 Z'} fill="url(#trend-fill)"/>}
        <path d={path} fill="none" stroke="currentColor" strokeWidth="3" vectorEffect="non-scaling-stroke"/>
      </svg>
      <i style={{left:x(active)+'%',top:y(active)+'%'}}/>
      {data.map((d,i) => i % Math.ceil(data.length/10) === 0 && <span key={d.key} style={{left:x(i)+'%'}}>Q{d.key}</span>)}
    </div>
  </section>;
}

export function Efficiency({ matches }) {
  const made = matches.reduce((sum,m) => sum + totalMade(m),0);
  const attempts = matches.reduce((sum,m) => sum + totalAttempts(m),0);
  const ratio = attempts ? made / attempts : 0;
  return <section className="chart-panel efficiency">
    <h2>Shooting efficiency</h2>
    <div>
      <svg viewBox="0 0 240 122" aria-hidden="true">
        {Array.from({length: 24}, (_,i) => <rect key={i} style={{ animationDelay: i * 9 + 'ms' }} x="4" y="115" width="34" height="10" rx="4"
          transform={`rotate(${(i+.5)*7.5} 120 120)`} fill={i < Math.round(24 * ratio) ? 'var(--accent)' : 'var(--border)'}/>)}
      </svg>
      <strong>{attempts ? pct(ratio) : '—'}</strong>
    </div>
    <p>{made.toLocaleString()} made of {attempts.toLocaleString()} attempts</p>
  </section>;
}

export function OverviewCharts({ comp, summaries, tracked }) {
  const leaders = summaries.filter(s => s.matchCount).sort((a,b) => b.pickScore-a.pickScore).slice(0,5);
  const count = new Set(comp.matches.map(m => Number(m.matchNumber))).size;
  return <>
    <div className="metric-row">
      <Metric label="Teams" value={summaries.length} detail={comp.pits.length+' pit profiles'} icon="users" page="teams"/>
      <Metric label="Scouting records" value={comp.matches.length} detail={count+(count===1?' match':' matches')} icon="layers" page="sync"/>
      <Metric label="Robot paths" value={comp.paths.length} detail={tracked+' teams tracked'} icon="route" page="trace"/>
    </div>
    <div className="overview-plots">
      <ScoreTrend matches={comp.matches}/>
      <section className="chart-panel leaders">
        <h2>Top teams <button onClick={() => store.go('picklist')}>Pick score <Icon name="arrowRight" size={15}/></button></h2>
        {leaders.map(s => <button key={s.teamNumber} onClick={() => { store.setSelectedTeam(s.teamNumber); store.go('picklist'); }}>
          {s.teamNumber}<span><i style={{width:Math.min(100,Math.max(0,s.pickScore))+'%'}}/></span>{s.pickScore.toFixed(1)}
        </button>)}
      </section>
    </div>
  </>;
}
