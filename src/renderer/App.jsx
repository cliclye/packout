import React, { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { store, useApp, useCurrent, useSummaries } from './store';
import { Button, DialogHost, Empty, Field, Icon, Logo, Modal, Toasts, confirmDialog } from './components/ui';
import CompetitionModal from './components/CompetitionModal';
import Home from './views/Home';
import Event from './views/Event';
import Strategy from './views/Strategy';
import Picklist from './views/Picklist';
import Teams from './views/Teams';
import Analysis from './views/Analysis';
import DeepDive, { Compare } from './views/DeepDive';
import Film from './views/Film';
import Trace from './views/Trace';
import Pit from './views/Pit';
import Sync from './views/Sync';
import Settings from './views/Settings';
import Onboarding from './views/Onboarding';
import { importPaths } from './lib/importing';
import UpdateNotice from './components/UpdateNotice';

/** Pages that are only a component without their own scrolling page wrapper. */
const paged = (C) =>
  function PagedView() {
    return <div className="page"><div className="page-inner"><C /></div></div>;
  };

const groups = [
  ['Overview', [['dashboard', 'Overview', 'dashboard', Home]]],
  ['Event', [
    ['event', 'Event live', 'pulse', Event],
    ['strategy', 'Game plan', 'crosshair', Strategy],
    ['picklist', 'Picklist', 'picklist', Picklist],
  ]],
  ['Scouting', [
    ['teams', 'Teams', 'users', Teams],
    ['pit', 'Pit scouting', 'wrench', Pit],
    ['deepdive', 'Deep dive', 'layers', paged(DeepDive)],
    ['compare', 'Compare', 'sliders', paged(Compare)],
    ['analysis', 'Charts', 'chart', Analysis],
  ]],
  ['AI Trace', [['trace', 'AI Trace', 'route', Trace]]],
  ['Film', [['film', 'Film review', 'film', Film]]],
  ['Sync', [['sync', 'Import & sync', 'sync', Sync]]],
  ['Workspace', [
    ['settings', 'Settings', 'sliders', Settings],
  ]],
];
const pages = groups.flatMap(([group, entries]) => entries.map(([id, label, icon, view]) => ({ group, id, label, icon, view })));

function Jump({ close }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const teams = useSummaries();
  const items = [...pages, ...teams.map(({ teamNumber }) => ({
    label: 'Team ' + teamNumber, teamNumber, icon: 'users', id: 'teams',
  }))].filter((item) => [item.group, item.label].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const list = useRef(null);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index, query]);
  const go = (item) => {
    if (!item) return;
    if (item.teamNumber) store.setSelectedTeam(item.teamNumber);
    store.go(item.id);
    close();
  };
  return (
    <Modal title="Go to a page or team" onClose={close}>
      <input autoFocus className="input" aria-label="Find a page or team" placeholder="Type a page or team number" value={query}
        onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(items[index]);
          if (items.length && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
            e.preventDefault();
            setIndex((index + items.length + (e.key === 'ArrowDown' ? 1 : -1)) % items.length);
          }
        }} />
      <div className="jump-results" ref={list}>
        {items.map((item, i) => <button key={item.teamNumber || item.id} className={index === i ? 'chosen' : ''} onClick={() => go(item)}>
          <Icon name={item.icon} size={16} />{item.label}<small>{item.group || 'Teams'}</small>
        </button>)}
        {!items.length && <p className="muted pad">No matching teams or pages</p>}
      </div>
    </Modal>
  );
}

function CompSwitcher({ onNew }) {
  const { competitions, currentId } = useApp();
  const current = useCurrent();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const remove = async () => {
    setOpen(false);
    const ok = await confirmDialog({
      title: 'Delete competition?',
      message: `“${current.name}” and all of its scouting data, paths and picklist will be permanently removed from this computer.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) store.deleteCompetition(current.id);
  };

  return (
    <div className="comp-switcher" ref={ref}>
      <button type="button" className="comp-button" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="comp-icon"><Icon name="trophy" size={16} /></span>
        <span className="comp-text">
          <strong>{current ? current.name : 'No competition'}</strong>
          <small>{current?.eventKey || (current ? 'No event key' : 'Create one to begin')}</small>
        </span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <div className="popover">
          <div className="popover-list">
            {competitions.map((c) => (
              <button key={c.id} type="button" className={`popover-item ${c.id === currentId ? 'active' : ''}`} onClick={() => { store.switchCompetition(c.id); setOpen(false); }}>
                <span>{c.name}</span>
                {c.id === currentId && <Icon name="check" size={15} />}
              </button>
            ))}
            {competitions.length === 0 && <div className="popover-empty">No competitions yet</div>}
          </div>
          <div className="popover-sep" />
          <button type="button" className="popover-item" onClick={() => { setOpen(false); onNew(); }}><Icon name="plus" size={15} /> New competition…</button>
          {current && (
            <>
              <button type="button" className="popover-item" onClick={() => { setName(current.name); setRenaming(true); setOpen(false); }}>Rename…</button>
              <button type="button" className="popover-item danger" onClick={remove}>Delete…</button>
            </>
          )}
        </div>
      )}
      {renaming && (
        <Modal
          title="Rename competition"
          width={420}
          onClose={() => setRenaming(false)}
          footer={<><Button onClick={() => setRenaming(false)}>Cancel</Button><Button variant="primary" disabled={!name.trim()} onClick={() => { store.updateCompetition({ name: name.trim() }); setRenaming(false); }}>Save</Button></>}
        >
          <Field label="Name"><input className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && (store.updateCompetition({ name: name.trim() }), setRenaming(false))} /></Field>
        </Modal>
      )}
    </div>
  );
}

function Navigation({ entry, onNew }) {
  const { saveState, settings } = useApp();
  const theme = settings.theme || 'system';
  const nextTheme = { system: 'light', light: 'dark', dark: 'system' }[theme];
  const sections = pages.filter(p => p.group === entry.group);
  const lastPage = useRef({});
  useEffect(() => {
    lastPage.current[entry.group] = entry.id;
  }, [entry]);
  const [jump, setJump] = useState(false);
  useEffect(() => {
    const key = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !document.querySelector('[role=dialog]')) {
        e.preventDefault();
        setJump(true);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return <>
    <header className="topbar drag">
      <nav aria-label="Sections">
        {groups.filter(([name]) => name !== 'Workspace').map(([name, [[id,,icon]]]) =>
          <button key={name} aria-current={entry.group === name ? 'true' : undefined} onClick={() => store.go(lastPage.current[name] || id)}>
            <Icon name={icon} size={16}/>{name}
          </button>)}
      </nav>
      <div className="utilities">
        <button title="Find page or team (⌘/Ctrl K)" onClick={() => setJump(true)}><Icon name="search" size={18}/></button>
        <button title={`Theme: ${theme} (click for ${nextTheme})`} aria-label="Change theme" onClick={() => store.updateSettings({ theme: nextTheme })}>
          <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'layers'} size={18}/>
        </button>
        <button title="Settings" aria-current={entry.id === 'settings' ? 'page' : undefined} onClick={() => store.go('settings')}><Icon name="sliders" size={18}/></button>
      </div>
    </header>
    <div className="section-head">
      <h1>{entry.label}</h1>
      {sections.length > 1 && <nav className="subnav" aria-label={entry.group}>
        {sections.map(p => <button key={p.id} aria-current={entry.id === p.id ? 'page' : undefined} onClick={() => store.go(p.id)}>{p.label}</button>)}
      </nav>}
      <span className={`save-state ${saveState}`} title="Saved locally on this computer">
        <i />{saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Save failed' : 'Saved'}
      </span>
      <CompSwitcher onNew={onNew}/>
      {entry.id === 'dashboard' && <Button variant="primary" icon="pulse" onClick={() => store.go('event')}>Event live</Button>}
    </div>
    <UpdateNotice />
    {jump && <Jump close={() => setJump(false)} />}
  </>;
}

export default function App() {
  const { ready, page, settings } = useApp();
  const comp = useCurrent();
  const [showNew, setShowNew] = useState(false);
  const bootstrapped = useRef(false);
  const autoPrompted = useRef(false);

  useEffect(() => {
    store.init();
  }, []);

  // Optional (Sync page): pull anything sitting in the default folders when the app opens. Off by default so a
  // fresh install starts empty even if Documents is synced from another computer.
  useEffect(() => {
    if (!ready || !comp || bootstrapped.current || !settings.autoImportFolders) return;
    bootstrapped.current = true;
    (async () => {
      try {
        const folders = await api.sync.defaultFolders();
        const existing = folders.filter((f) => f.exists).map((f) => f.path);
        if (existing.length) await importPaths(existing, 'default folders');
      } catch (e) {
        console.error(e);
      }
    })();
  }, [ready, comp, settings.autoImportFolders]);

  // Phone transfers land while the user may be on any page.
  useEffect(() => {
    return api.adb.onEvent(async (ev) => {
      if (ev.type !== 'transferred') return;
      try {
        store.removePhoneRecords(ev.kind, ev.removed);
        const n = await importPaths([ev.path], 'phone transfer');
        store.toast(n ? `Imported ${n} new record${n === 1 ? '' : 's'} from the phone` : 'Phone transfer finished — nothing new', n ? 'success' : 'info');
      } catch (e) {
        store.toast(`Import failed: ${e.message}`, 'error');
      }
    });
  }, []);

  // First run: guide straight into creating a competition.
  const nothingYet = ready && settings.onboardingDone && !comp && page !== 'settings';
  useEffect(() => {
    if (nothingYet && !autoPrompted.current) {
      autoPrompted.current = true;
      setShowNew(true);
    }
  }, [nothingYet]);

  if (!ready) return <div className="boot"><Logo size={44} /></div>;
  if (!settings.onboardingDone) return <><Onboarding /><Toasts /></>;

  const entry = pages.find((p) => p.id === page) || pages[0];
  const View = entry.view;
  const needsComp = !comp && entry.id !== 'settings';

  return (
    <div className="app">
      <Navigation entry={entry} onNew={() => setShowNew(true)} />
      <main className="main" data-view={entry.id}>
        {needsComp ? (
          <div className="page-center">
            <Empty
              icon="trophy"
              title="Start a competition"
              body="Create a workspace for your event. You can pull the match schedule from The Blue Alliance or set it up manually."
              action={<Button variant="primary" icon="plus" onClick={() => setShowNew(true)}>New competition</Button>}
            />
          </div>
        ) : (
          <View key={`${entry.id}:${comp?.id || ''}`} />
        )}
      </main>
      {showNew && <CompetitionModal onClose={() => setShowNew(false)} />}
      <DialogHost />
      <Toasts />
    </div>
  );
}
