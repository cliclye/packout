import React, { useMemo, useState } from 'react';
import { Card, Icon, Button } from './ui';

export default function TraceReview({ result, onSeek }) {
  const [all, setAll] = useState(false);
  const moments = useMemo(() => {
    const events = new Map();
    for (const { time, from, to } of result.verify?.changes || []) {
      if (!events.has(time)) events.set(time, new Set());
      events.get(time).add(from).add(to);
    }
    return Array.from(events, ([time, teams]) => ({ time, teams: [...teams] }));
  }, [result]);
  if (!moments.length) return null;
  return <Card title="Identity changes" subtitle="Replay starts two seconds before each change.">
    <div className="trace-events">
      {moments.slice(0, all ? moments.length : 3).map(({time,teams}) =>
        <button key={time} onClick={() => onSeek(time, teams)}>
          <Icon name="play" size={15}/>
          <strong>{Math.floor(time/60)}:{String(Math.floor(time%60)).padStart(2,'0')}</strong>
          <span>{teams.join(' · ')}</span>
        </button>)}
      {moments.length > 3 && <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>{all ? 'Show less' : 'Show all ' + moments.length}</Button>}
    </div>
  </Card>;
}
