import React, { useState } from 'react';
import { Badge, Button, Card, Icon, SearchInput } from './ui';

const status = run => run.tracked ? 'Tracked' : run.hasDetections ? 'Detected' : run.videoExists ? 'Ready' : 'Needs video';

export default function TraceLibrary({ runs, openRun, removeRun, when }) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(6);
  const matches = runs.filter(r => [r.label, r.matchNumber, status(r), ...(r.teams || [])]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <Card title="Recent analyses" subtitle="Saved on this computer" actions={<Badge>{matches.length}</Badge>}>
    <SearchInput placeholder="Find a match, team or status" value={query} onChange={q => { setQuery(q); setLimit(6); }}/>
    <div className="trace-library">
      {matches.slice(0, limit).map(r => <div key={r.id}>
        <button type="button" className="resume-run" onClick={() => openRun(r)}>
          <Icon name="film" size={18}/>
          <span><strong>{r.label || r.id}</strong><small>{when(r.createdAt)}</small></span>
          <Badge tone={r.tracked ? 'ok' : r.hasDetections ? 'accent' : 'neutral'}>{status(r)}</Badge>
          <Icon name="arrowRight" size={16}/>
        </button>
        <button className="icon-btn" aria-label={'Delete ' + r.label} title="Delete analysis" onClick={() => removeRun(r)}><Icon name="trash" size={15}/></button>
      </div>)}
      {!matches.length && <p className="muted">No analyses match your search.</p>}
      {matches.length > limit && <Button size="sm" onClick={() => setLimit(limit+10)}>Show more</Button>}
    </div>
  </Card>;
}
