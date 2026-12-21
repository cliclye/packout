import React, { useEffect, useState } from 'react';
import { api, hasDesktop } from '../api';
import { store, useApp } from '../store';
import { Badge, Button, Card, Field, Icon, Segmented, confirmDialog } from '../components/ui';
import ToolInstaller from '../components/ToolInstaller';
import { checkForUpdates, installUpdate, rateLimitedUntil, updateStatusText, useUpdates } from '../lib/updates';

/** Text/secret setting that saves when the field loses focus. */
function SettingInput({ name, label, hint, type = 'text', placeholder, mono = false }) {
  const { settings } = useApp();
  const [value, setValue] = useState(settings[name] || '');
  const [show, setShow] = useState(false);
  useEffect(() => setValue(settings[name] || ''), [settings[name]]);
  const commit = () => {
    if ((settings[name] || '') !== value.trim()) store.updateSettings({ [name]: value.trim() }).then(() => store.toast('Saved', 'success'));
  };
  return (
    <Field label={label} hint={hint}>
      <div className="row">
        <input className={`input ${mono ? 'mono' : ''}`} type={type === 'secret' && !show ? 'password' : 'text'} value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => setValue(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        {type === 'secret' && <button type="button" className="icon-btn" title={show ? 'Hide' : 'Show'} onClick={() => setShow(!show)}><Icon name="eye" size={16} /></button>}
      </div>
    </Field>
  );
}

function UpdatesPanel() {
  const { settings } = useApp();
  const u = useUpdates();
  const info = u.info;
  const limited = rateLimitedUntil(u);
  // Re-enable "Check now" when GitHub's limit window ends.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!limited) return undefined;
    const t = setTimeout(() => setTick((x) => x + 1), Math.max(1000, limited - Date.now() + 500));
    return () => clearTimeout(t);
  }, [limited]);
  const [version, setVersion] = useState('');
  useEffect(() => { api.update.version().then(setVersion).catch(() => {}); }, []);
  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <strong>Version {version || info?.current || '—'}</strong>
          <p className={info?.failure && !u.checking ? 'notice-text warn' : 'muted'} style={{ margin: '2px 0 0', maxWidth: 560 }}>{updateStatusText(u)}</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Button loading={u.checking} disabled={Boolean(limited)} title={limited ? `GitHub’s limit for this network resets at ${new Date(limited).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : undefined} onClick={() => checkForUpdates({ force: true, silent: false })}>Check now</Button>
          {info?.available && (info.canInstall
            ? <Button variant="primary" icon="download" loading={u.installing} onClick={async () => { if (await confirmDialog({ title: `Install ${info.latest}?`, message: 'Packout will restart on the new version. Your competitions, scouting data and settings are kept.', confirmLabel: 'Install & restart' })) installUpdate(); }}>Install {info.latest}</Button>
            : <Button variant="primary" icon="external" onClick={() => api.shell.openExternal(info.page)}>Download {info.latest}</Button>)}
        </div>
      </div>
      {u.installing && <div className="progress"><div style={{ width: `${u.percent}%` }} /></div>}
      <label className="row" style={{ gap: 8, cursor: 'pointer' }}>
        <input type="checkbox" checked={settings.autoUpdateCheck !== false} onChange={(e) => store.updateSettings({ autoUpdateCheck: e.target.checked })} />
        <span>Check for updates automatically</span>
      </label>
    </div>
  );
}

function ToolRow({ title, ok, detail }) {
  return (
    <div className="tool-row">
      <div><strong>{title}</strong><small>{detail}</small></div>
      <span className={`tool-state ${ok ? 'ok' : 'bad'}`}><Icon name={ok ? 'check' : 'alert'} size={15} />{ok ? 'Found' : 'Not found'}</span>
    </div>
  );
}

export default function Settings() {
  const { settings, settingsTab = 'general' } = useApp();
  const [tools, setTools] = useState(null);
  const check = () => api.tools.status().then(setTools).catch(() => {});
  useEffect(() => { check(); }, []);

  const pickCookies = async () => {
    try {
      const f = await api.dialog.open([{ name: 'Cookies', extensions: ['txt', '*'] }], 'Choose a cookies.txt file');
      if (f) store.updateSettings({ ytdlpCookiesFile: f });
    } catch (e) {
      store.toast(e.message, 'error');
    }
  };

  return (
    <div className="page">
      <div className="page-inner">
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings categories">
            {[
              ['general', 'Appearance & updates', 'sun'],
              ['event', 'Team & event data', 'trophy'],
              ['trace', 'AI Trace & YouTube', 'route'],
              ['assistant', 'Picklist assistant', 'sparkles'],
              ['tools', 'Installed tools', 'wrench'],
            ].map(([key, label, icon]) => <button key={key} aria-current={settingsTab === key ? 'page' : undefined}
              onClick={() => store.go('settings', key)}><Icon name={icon} size={17}/>{label}</button>)}
          </nav>
          <div key={settingsTab} className="settings-main tab-body">
            {settingsTab === 'general' && <>
          <Card title="Appearance">
            <Segmented value={settings.theme || 'system'} onChange={(theme) => store.updateSettings({ theme })} options={[{ value: 'system', label: 'Match system' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </Card>
          <Card title="Updates" subtitle="Packout checks GitHub for new versions">
            <UpdatesPanel />
          </Card>
          <Card title="Welcome tour">
            <Button onClick={() => store.updateSettings({ onboardingDone: false })}>Show the welcome screen again</Button>
          </Card>
            </>}
            {settingsTab === 'event' && <>
          <Card title="Blue Alliance" subtitle="Event lists and match schedules">
            <div className="stack">
              <SettingInput name="tbaApiKey" type="secret" label="Read API key" hint="Create one at thebluealliance.com/account → Read API keys." placeholder="TBA auth key" />
              <SettingInput name="myTeam" label="Your team number" hint="Highlighted on the Event Live page, with your next match and rank." placeholder="e.g. 1294" />
            </div>
            <p style={{ marginTop: 8 }}><button type="button" className="link-btn" onClick={() => api.shell.openExternal('https://www.thebluealliance.com/account')}>Open thebluealliance.com/account →</button></p>
          </Card>
          <Card title="FRC Nexus" subtitle="Live queuing times and your Red/Blue position on the Game Plan page">
            <div className="stack">
              <SettingInput name="nexusApiKey" type="secret" label="Nexus API key" hint="Free key from frc.nexus/api. Queue data only exists for events that run queuing through Nexus." placeholder="Nexus API key" />
            </div>
            <p style={{ marginTop: 8 }}><button type="button" className="link-btn" onClick={() => api.shell.openExternal('https://frc.nexus/api')}>Get a key at frc.nexus/api →</button></p>
          </Card>
            </>}
            {settingsTab === 'trace' && <>
          <Card title="AI path tracing" subtitle="Robot detection with Roboflow">
            <div className="stack">
              <SettingInput name="roboflowApiKey" type="secret" label="Roboflow API key" hint="Private key from roboflow.com → Settings → API Keys. Used to run the robot detection model." placeholder="Roboflow private API key" />
              <SettingInput name="pythonPath" label="Python executable (optional)" hint="Leave blank to auto-detect Python 3.9–3.12." placeholder="/opt/homebrew/bin/python3.12" mono />
              <Field label="Detection speed" hint="Auto analyses 30 frames per second of video and halves that on computers too slow to keep up. Fast uses 10 — about three times quicker, with slightly rougher paths when robots cross.">
                <Segmented value={settings.detectSpeed || 'auto'} onChange={(detectSpeed) => store.updateSettings({ detectSpeed })} options={[{ value: 'auto', label: 'Auto' }, { value: 'quality', label: 'Best quality' }, { value: 'fast', label: 'Fast' }]} />
              </Field>
              <div className="grid-2" style={{ gap: 12 }}>
                <Field label="YouTube sign-in" hint="Lets yt-dlp use your browser login when YouTube blocks downloads.">
                  <select className="select" style={{ width: '100%' }} value={settings.ytdlpCookiesBrowser || ''} onChange={(e) => store.updateSettings({ ytdlpCookiesBrowser: e.target.value })}>
                    <option value="">Don’t use browser cookies</option>
                    {['chrome', 'safari', 'firefox', 'edge', 'brave'].map((b) => <option key={b} value={b}>Use cookies from {b[0].toUpperCase() + b.slice(1)}</option>)}
                  </select>
                </Field>
                <Field label="…or a cookies.txt file" hint={settings.ytdlpCookiesFile || 'No file chosen'}>
                  <div className="row"><Button onClick={pickCookies}>Choose…</Button>{settings.ytdlpCookiesFile && <Button variant="ghost" onClick={() => store.updateSettings({ ytdlpCookiesFile: '' })}>Clear</Button>}</div>
                </Field>
              </div>
            </div>
          </Card>
            </>}
            {settingsTab === 'assistant' && <>
          <Card title="Picklist assistant" subtitle="Optional — chat about your picklist with a language model">
            <div className="stack">
              <Field label="Provider">
                <Segmented value={settings.llmProvider || 'openai'} onChange={(llmProvider) => store.updateSettings({ llmProvider })} options={[{ value: 'openai', label: 'OpenAI' }, { value: 'anthropic', label: 'Anthropic' }]} />
              </Field>
              <SettingInput name="llmApiKey" type="secret" label="API key" placeholder={settings.llmProvider === 'anthropic' ? 'sk-ant-…' : 'sk-…'} hint="Stored only on this computer. Requests are sent straight from Packout to the provider." />
              <div className="grid-2" style={{ gap: 12 }}>
                <SettingInput name="openaiModel" label="OpenAI model" mono />
                <SettingInput name="anthropicModel" label="Anthropic model" mono />
              </div>
            </div>
          </Card>
            </>}
            {settingsTab === 'tools' && <>
          <Card title="Tools on this computer" actions={<Button size="sm" variant="ghost" icon="rotate" onClick={check}>Re-check</Button>}>
            {!hasDesktop ? <p className="muted">Available in the desktop app.</p> : !tools ? <p className="muted">Checking…</p> : (
              <>
                <ToolInstaller missing={!tools.python?.ok || !tools.ytdlp || !tools.ffmpeg || !tools.adb || !tools.env?.ready} onDone={check} />
                <ToolRow title="Python 3.9–3.12" ok={tools.python?.ok} detail={tools.python?.ok ? `${tools.python.version} · ${tools.python.path}` : tools.python?.message} />
                <ToolRow title="AI detector packages" ok={tools.env?.ready} detail={tools.env?.ready ? 'Installed' : 'Install from the AI Trace page'} />
                <ToolRow title="yt-dlp" ok={Boolean(tools.ytdlp)} detail={(tools.ytdlp || 'Installed automatically on first download') + ' — kept up to date by Packout'} />
                <div style={{ padding: '8px 0' }}><Button size="sm" icon="download" onClick={async () => { try { await api.tools.updateYtDlp(); store.toast('yt-dlp is up to date', 'success'); check(); } catch (e) { store.toast(e.message, 'error'); } }}>Update yt-dlp now</Button></div>
                <ToolRow title="ffmpeg" ok={Boolean(tools.ffmpeg)} detail={tools.ffmpeg || 'Optional — merges separate audio/video streams'} />
                <ToolRow title="adb (Android platform-tools)" ok={Boolean(tools.adb)} detail={tools.adb || 'Needed to import from scouting phones over USB'} />
                <p className="muted" style={{ marginTop: 10 }}>AI workspace: <code>{tools.workDir}</code></p>
              </>
            )}
          </Card>
            </>}
          </div>
        </div>
      </div>
    </div>
  );
}
