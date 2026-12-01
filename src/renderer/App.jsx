import React, { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { store, useApp, useCurrent } from './store';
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

/**
 * Navigation: a handful of sections, each holding one or more pages shown as
 * tabs. Page ids are the same ones store.go() has always used, so every
 * "open X" link in the app keeps working.
 */
const SECTIONS = [
  { id: 'home', label: 'Home', icon: 'dashboard', pages: [{ id: 'dashboard', label: 'Home', view: Home }] },
  { id: 'event', label: 'Event', icon: 'pulse', pages: [{ id: 'event', label: 'Event', view: Event }] },
  { id: 'plan', label: 'Game Plan', icon: 'crosshair', pages: [{ id: 'strategy', label: 'Game Plan', view: Strategy }] },
  {
    id: 'teams', label: 'Teams', icon: 'users',
    pages: [
      { id: 'teams', label: 'All teams', view: Teams },
      { id: 'deepdive', label: 'Deep dive', view: paged(DeepDive) },
      { id: 'compare', label: 'Compare', view: paged(Compare) },
      { id: 'analysis', label: 'Charts', view: Analysis },
      { id: 'pit', label: 'Pit scouting', view: Pit },
    ],
  },
  { id: 'picklist', label: 'Picklist', icon: 'picklist', pages: [{ id: 'picklist', label: 'Picklist', view: Picklist }] },
  {
    id: 'video', label: 'Video', icon: 'film',
    pages: [
      { id: 'film', label: 'Film review', view: Film },
      { id: 'trace', label: 'AI trace', view: Trace },
    ],
  },
  { id: 'data', label: 'Import & Sync', icon: 'sync', pages: [{ id: 'sync', label: 'Import & Sync', view: Sync }] },
];
const SETTINGS = { id: 'settings', label: 'Settings', icon: 'sliders', pages: [{ id: 'settings', label: 'Settings', view: Settings }] };
const ALL_SECTIONS = [...SECTIONS, SETTINGS];
const sectionOf = (page) => ALL_SECTIONS.find((s) => s.pages.some((p) => p.id === page)) || SECTIONS[0];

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

function Sidebar({ onNew, lastPage }) {
  const { page, saveState, settings } = useApp();
  const active = sectionOf(page).id;
  const theme = settings.theme || 'system';
  const nextTheme = { system: 'light', light: 'dark', dark: 'system' }[theme];
  const open = (sec) => store.go(lastPage.current[sec.id] || sec.pages[0].id);
  return (
    <aside className="sidebar">
      <div className="brand drag">
        <Logo size={26} />
        <span>Packout</span>
      </div>
      <CompSwitcher onNew={onNew} />
      <nav className="nav" aria-label="Sections">
        {SECTIONS.map((sec) => (
          <button key={sec.id} type="button" className={`nav-item ${active === sec.id ? 'active' : ''}`} aria-current={active === sec.id ? 'page' : undefined} onClick={() => open(sec)}>
            <Icon name={sec.icon} size={18} />
            <span>{sec.label}</span>
          </button>
        ))}
      </nav>
      <UpdateNotice />
      <div className="sidebar-foot">
        <button type="button" className={`nav-item ${active === 'settings' ? 'active' : ''}`} onClick={() => store.go('settings')}>
          <Icon name="sliders" size={18} />
          <span>Settings</span>
        </button>
        <div className="sidebar-status">
          <span className={`save-state ${saveState}`} title="Your data is stored locally on this computer">
            <i /> {saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Save failed' : 'Saved on this computer'}
          </span>
          <button type="button" className="icon-btn" title={`Theme: ${theme} (click for ${nextTheme})`} aria-label="Change theme" onClick={() => store.updateSettings({ theme: nextTheme })}>
            <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'layers'} size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
}

function SectionHead({ section, page }) {
  const tabs = section.pages.length > 1;
  return (
    <header className={`section-head drag ${tabs ? '' : 'no-tabs'}`}>
      <div className="section-title"><h1>{section.label}</h1></div>
      {tabs && (
        <div className="tabs" role="tablist" aria-label={section.label}>
          {section.pages.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={p.id === page} className={`tab ${p.id === page ? 'active' : ''}`} style={{ WebkitAppRegion: 'no-drag' }} onClick={() => store.go(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
      )}
    </header>
  );
}

export default function App() {
  const { ready, page, settings } = useApp();
  const comp = useCurrent();
  const [showNew, setShowNew] = useState(false);
  const bootstrapped = useRef(false);
  const autoPrompted = useRef(false);
  const lastPage = useRef({});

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

  const section = sectionOf(page);
  const entry = section.pages.find((p) => p.id === page) || section.pages[0];
  lastPage.current[section.id] = entry.id;
  const View = entry.view;
  const needsComp = !comp && section.id !== 'settings';

  return (
    <div className="app">
      <Sidebar onNew={() => setShowNew(true)} lastPage={lastPage} />
      <main className="main">
        <div className="titlebar drag" />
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
          <>
            <SectionHead section={section} page={entry.id} />
            <View key={`${entry.id}:${comp?.id || ''}`} />
          </>
        )}
      </main>
      {showNew && <CompetitionModal onClose={() => setShowNew(false)} />}
      <DialogHost />
      <Toasts />
    </div>
  );
}
