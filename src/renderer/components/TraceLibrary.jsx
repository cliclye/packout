import React, { useMemo, useState } from 'react';
import { Badge, Button, Card, Icon, SearchInput, Segmented } from './ui';
import { runEventStatus } from '../../shared/traceEvent';

const status = run => run.tracked ? 'Tracked' : run.hasDetections ? 'Detected' : run.videoExists ? 'Ready' : 'Needs video';

/** Short note on which competition an analysis belongs to (only when it isn't plainly this one). */
const eventNote = (ev) => ev.state === 'other' ? (ev.eventKey ? `From ${ev.eventKey}` : 'Other event')
  : ev.state === 'unknown' ? 'Event unknown' : '';

export default function TraceLibrary({ runs, openRun, removeRun, when, comp }) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(6);
  const [scope, setScope] = useState('event');
  const withEvent = useMemo(() => runs.map(r => ({ run: r, ev: runEventStatus(r, comp) })), [runs, comp?.eventKey, comp?.schedule]);
  const others = withEvent.filter(x => x.ev.state === 'other').length;
  const inScope = scope === 'all' ? withEvent : withEvent.filter(x => x.ev.state !== 'other');
  const matches = inScope.filter(({ run: r, ev }) => [r.label, r.matchNumber, status(r), ev.eventKey, eventNote(ev), ...(r.teams || [])]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <Card title="Recent analyses" subtitle="Saved on this computer, for all competitions" actions={<Badge>{matches.length}</Badge>}>
    <div className="trace-library-tools">
      <SearchInput placeholder="Find a match, team or status" value={query} onChange={q => { setQuery(q); setLimit(6); }}/>
      {others > 0 && <Segmented size="sm" value={scope} onChange={v => { setScope(v); setLimit(6); }}
        options={[{ value: 'event', label: 'This event' }, { value: 'all', label: `All (${others} other)` }]}/>}
    </div>
    <div className="trace-library">
      {matches.slice(0, limit).map(({ run: r, ev }) => <div key={r.id}>
        <button type="button" className={'resume-run' + (ev.state === 'other' ? ' other-event' : '')} onClick={() => openRun(r)}
          title={ev.state === 'other' ? 'Made for a different competition: it can be reviewed here but not imported into this one.' : ev.state === 'unknown' ? 'Made before Packout saved which competition an analysis is for. Its teams are checked against this schedule before import.' : undefined}>
          <Icon name="film" size={18}/>
          <span><strong>{r.label || r.id}</strong><small>{when(r.createdAt)}{eventNote(ev) ? ` · ${eventNote(ev)}` : ''}</small></span>
          <Badge tone={r.tracked ? 'ok' : r.hasDetections ? 'accent' : 'neutral'}>{status(r)}</Badge>
          <Icon name="arrowRight" size={16}/>
        </button>
        <button className="icon-btn" aria-label={'Delete ' + r.label} title="Delete analysis" onClick={() => removeRun(r)}><Icon name="trash" size={15}/></button>
      </div>)}
      {!matches.length && <p className="muted">{query ? 'No analyses match your search.' : 'No analyses for this event yet.'}</p>}
      {matches.length > limit && <Button size="sm" onClick={() => setLimit(limit+10)}>Show more</Button>}
    </div>
  </Card>;
}
