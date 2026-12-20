<div align="center">

<img src="assets/icon.png" width="96" alt="Packout icon" />

# Packout

**An FRC scouting workstation: scouting data, live event data, game plans, picklists and AI robot tracking from match video, all in one desktop app.**

[![Latest release](https://img.shields.io/github/v/release/cliclye/packout?label=download&color=3d5afe)](https://github.com/cliclye/packout/releases/latest)
![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-blue)
![License](https://img.shields.io/badge/license-MIT-green)

[Download](#download) · [Quick start](#quick-start) · [Features](#features) · [AI Trace](#ai-trace-robot-paths-from-match-video) · [FAQ](#troubleshooting)

<img src="docs/screenshots/overview.jpg" alt="Packout Overview page" width="100%" />

</div>

---

## Download

Get the latest version from the **[Releases page](https://github.com/cliclye/packout/releases/latest)**.

| Platform | File | How to install |
| --- | --- | --- |
| **macOS** (Apple Silicon) | `Packout-<version>-arm64.dmg` | Open it and drag **Packout** into **Applications** |
| **Windows** (64-bit) | `Packout-<version>.Setup.exe` | Run it; Packout installs and opens by itself |

> **First launch:** the app isn't code-signed yet.
> - **macOS:** if it says it can't verify the developer, right-click Packout → **Open**, or go to **System Settings → Privacy & Security → Open Anyway**.
> - **Windows:** if SmartScreen appears, click **More info → Run anyway**.

**Updates are automatic.** Packout checks GitHub for new versions and offers to install them. You can also click **Settings → Updates → Check now**.

---

## Quick start

1. **Install and open Packout.** A short welcome tour checks what's on your computer.
2. **Create a competition.** Click **New competition**, search The Blue Alliance for your event (for example `pacific northwest` or `2026pncmp`) and click **Create competition**. The match schedule comes with it.
3. **Add your keys** under **Settings → Team & event data**:
   - **Your team number** highlights your matches everywhere.
   - **The Blue Alliance key** (free at [thebluealliance.com/account](https://www.thebluealliance.com/account)) gives you live scores, rankings and predictions.
4. **Bring in scouting data** from **Sync → Import & sync**: plug in scouting phones over USB, drop in a folder of files, or open a `.packout` file from another team. Want to look around first? Click **Load demo data**.
5. **Use it at the event:** check **Event live** for scores, open **Game plan** before each match, and build your **Picklist** before alliance selection.

Each competition is its own workspace, so scouting data, schedules, videos, paths and picklists never mix between events. Switch competitions with the menu in the top-right corner.

---

## Features

| | |
| --- | --- |
| [**Overview**](#overview) | What's next for your team, top teams, data health and quick actions |
| [**Event live**](#event-live) | Live schedule, scores, rankings, OPR, alliances, awards and match videos from The Blue Alliance |
| [**Predictions**](#predictions) | Win chance for every match, matchup simulator, projected rankings, with its accuracy shown |
| [**Game plan**](#game-plan) | A plan for your next match: partners, opponents, risks, queuing times |
| [**Picklist**](#picklist) | Rank teams with two blended strategies, track picks live, optional AI assistant |
| [**Teams, Deep dive, Compare, Charts**](#teams) | Every scouted stat, per team and across the event |
| [**Pit scouting**](#pit-scouting) | Robot specs, photos and notes, exportable to PDF |
| [**AI Trace**](#ai-trace-robot-paths-from-match-video) | Turns match video into robot paths, identifying each robot by its bumper number |
| [**Match film**](#match-film) | Match video next to its scouting rows and robot paths |
| [**Import & sync**](#import--sync) | Phones over USB, folders, schedules, and sharing with other teams |

Light and dark mode both follow your system, or you can choose one in **Settings → Appearance**.

<img src="docs/screenshots/overview-dark.jpg" alt="Packout in dark mode" width="100%" />

---

### Overview

The home page answers "what now?":
- **Your next match**, with a countdown. When your team has nothing left on the schedule it says so instead of showing an old match.
- **Top teams** by pick score, average estimated score per match, and shooting efficiency.
- **Matches still to scout**, the latest scouting notes, and scouting coverage.
- **Quick actions** to jump to Game plan, AI Trace, Picklist or Import.

A setup checklist shows on the first run until your team number, Blue Alliance key, schedule and scouting data are in.

### Event live

Everything you'd check on The Blue Alliance, without leaving the app. It refreshes every 30 seconds.

<img src="docs/screenshots/event-live.jpg" alt="Event live page" width="100%" />

- **Matches:** every match with alliances, scores and winners. Filter by round or team, or show only your team's matches.
- **One click from any match** to **Watch** its video, open it in **Match film**, or start an **AI Trace**.
- **Rankings, OPR / DPR / CCWM, alliances and playoff bracket, awards**, cross-referenced with your own scouting.
- If Blue Alliance data is loading, out of date or fails to load, it says so clearly and offers **Retry**.

### Predictions

<img src="docs/screenshots/predictions.jpg" alt="Predictions tab" width="100%" />

- **Win chance** for every upcoming match, with projected scores.
- **Matchup simulator:** pick any six teams and see who would win.
- **Projected qualification finish:** expected wins and top-8 chances from 2,000 simulated runs of the remaining schedule.
- **Honest accuracy:** every played match is predicted using only the matches before it, and the app shows how often that was right (about 70–83% on 2025 events using Blue Alliance data alone).
- Ratings blend your **scouting data**, when you have it, with an OPR fitted to Blue Alliance scores.

### Game plan

Pick your team and a match (your next one by default) for a plan built from the other five teams' data.

<img src="docs/screenshots/game-plan.jpg" alt="Game plan page" width="100%" />

- **Win chance** and the full alliance layout.
- **Overall advice:** who to defend, who should play defense, and where you can gain points.
- **Auto, teleop and endgame outlook** with numbers.
- **Risks:** partners that break down often, shaky climbs.
- **Opponent tendencies:** start positions and heatmaps from AI Trace paths.
- **A notes box** saved with the competition.
- **Unscouted teams** fall back to their Blue Alliance rank, record and OPR, and are flagged so you know to scout them.
- **Queuing with FRC Nexus (optional):** add a free key from [frc.nexus/api](https://frc.nexus/api) in **Settings** to see your driver station (Red 1–3 / Blue 1–3) and when to queue, go on deck and go on field, with live "now queuing" status. This works only at events that run queuing through Nexus.

### Picklist

<img src="docs/screenshots/picklist.jpg" alt="Picklist page" width="100%" />

- **Blend two strategies,** one for your first pick and one for your second: Scoring, Defense, Reliability, Endgame or Balanced.
- **Track alliance selection live:** mark teams as taken and fill in your captain and picks.
- Click any team for its profile without leaving the list.
- **Export CSV** to print or share.
- **Assistant (optional):** chat about your picklist with OpenAI or Anthropic models. Add your own API key in **Settings → Picklist assistant**.

### Teams

<img src="docs/screenshots/teams.jpg" alt="Teams page" width="100%" />

- **Teams:** every team ranked by pick score, average points or number. Each team has its own profile with reliability, accuracy, defense, consistency and score by match. **Export match PDF** prints it all.
- **Deep dive:** one team in detail. Points by phase per match, a percentile radar against the field, scoring breakdown, climb success, uptime and defense, form trend, automatically written strengths and watch-outs, and, with AI paths, distance, speed and where the robot drives.
- **Compare:** up to four teams on one radar, with every metric side by side.
- **Charts:** event leaderboards, reliability vs. scoring, and role mix.

<table>
<tr>
<td><img src="docs/screenshots/deep-dive.jpg" alt="Deep dive" /></td>
<td><img src="docs/screenshots/compare.jpg" alt="Compare" /></td>
</tr>
<tr>
<td align="center"><b>Deep dive</b></td>
<td align="center"><b>Compare</b></td>
</tr>
</table>

<img src="docs/screenshots/charts.jpg" alt="Charts" width="100%" />

**Stats you can trust:**
- **N/A instead of fake zeros:** missing data shows as N/A, not 0. Accuracy with no shots attempted is N/A, while a team that missed every shot shows a real 0%.
- **Low-sample warnings:** consistency needs at least 3 matches, and teams with fewer are marked **low sample**.
- **Sample counts** next to stats, for example "26/34 shots".

### Pit scouting

<img src="docs/screenshots/pit-scouting.jpg" alt="Pit scouting page" width="100%" />

Robot drivetrain, intake, launcher, terrain, size, photos and notes from your pit scouts. You can search and filter by drivetrain, and **Export PDF** makes a printable sheet.

---

## AI Trace: robot paths from match video

AI Trace watches a match video and draws where each of the six robots drove. It reads bumper numbers to keep each path labelled with the right team. Everything runs on your own computer.

**What you need:**
- **Python 3.9–3.12.** Packout sets up its own private AI environment the first time you use AI Trace.
- **A Roboflow API key** (free at [roboflow.com](https://roboflow.com/)), added in **Settings → AI Trace & YouTube**.
- **yt-dlp** for downloading videos. Packout installs it and keeps it up to date for you.

### 1. Video

Find a match on The Blue Alliance (**Find videos**), paste a YouTube, Twitch or direct video link, or choose a video file. The best footage is a wide, high-angle view of the whole field.

<img src="docs/screenshots/ai-trace-video.jpg" alt="AI Trace: choose a video" width="100%" />

### 2. Detection

Packout downloads the video and finds every robot in every frame. It also reads bumper text once per video, so later re-tracking is fast. A timer shows how long it has been running and roughly how much is left.

<img src="docs/screenshots/ai-trace-detection.jpg" alt="AI Trace: detection" width="100%" />

### 3. Field & teams

- **Calibrate the field:** drag the four yellow corner dots onto the field corners.
- **Fill in the teams:** click **Fill in from video** and Packout reads the bumper numbers and places each team. When a robot never appears, it marks that team as a **no-show** instead of guessing.
- **Match start:** found automatically, from robots starting to move or the clock on the score overlay.

<img src="docs/screenshots/ai-trace-field.jpg" alt="AI Trace: field calibration and teams" width="100%" />

### 4. Review & import

- **Track robots** follows all six robots through the match.
- **Bumper check:** about every 10 frames, Packout checks each robot's bumper number. If a robot leaves the view and comes back, its label stays with the right robot.
- **Unconfirmed stretches** are marked with "?" and left out of imports.
- **Track quality** shows, per team, how much of its path was seen, estimated or left out.

Review the result as **Paths**, a **Heatmap** of where robots spent their time, or a **Replay** synced to the video. Then click **Import into competition**.

<img src="docs/screenshots/ai-trace-review.jpg" alt="AI Trace: review tracked paths" width="100%" />

<table>
<tr>
<td><img src="docs/screenshots/ai-trace-heatmap.jpg" alt="Heatmap view" /></td>
<td><img src="docs/screenshots/ai-trace-replay.jpg" alt="Replay view" /></td>
</tr>
<tr>
<td align="center"><b>Heatmap</b></td>
<td align="center"><b>Replay</b></td>
</tr>
</table>

**Safeguards:**
- **Saved results:** analyses are saved on your computer, and a tracked analysis reopens straight on **Review & import**.
- **Wrong-event check:** each analysis remembers which competition it belongs to, and Packout checks the tracked teams against that match on the schedule. You can't import one event's video into another event's match by mistake.
- **Suggested match:** if the teams played together in a different match, Packout suggests that one.

### Match film

Watch a match video next to its scouting rows and imported robot paths, drawn up to the current video time. Use **Jump to** to skip to Auto, Teleop or Endgame. You can link a video with a link or a file, or straight from **Event live**.

<img src="docs/screenshots/match-film.jpg" alt="Match film" width="100%" />

---

## Import & sync

<img src="docs/screenshots/import-sync.jpg" alt="Import & sync page" width="100%" />

- **Scouting phones (USB):** turn on USB debugging on each phone, plug it in and click **Start**. Packout pulls new match and pit files automatically. This needs `adb` ([Android platform-tools](https://developer.android.com/tools/releases/platform-tools); on macOS: `brew install android-platform-tools`).
- **Import files:** drop in folders or files (match and pit JSON, path CSVs and videos), or rescan the default folders. You can also have Packout import from them automatically on launch.
- **Match schedule:** fetch it from The Blue Alliance with your event key, or use the bundled one.
- **Share with another Packout:** **Export share file…** makes one `.packout` file with scouting data, pit photos, AI paths, schedule, notes and Blue Alliance data. Send it by AirDrop, email or chat. The other team clicks **Import share file…** to merge it into their competition or add it as a new one. No account or server needed.
- **Data tools:** back up a competition, remove demo data, or clear paths or scouting data, with a confirmation first.

---

## Settings

<img src="docs/screenshots/settings.jpg" alt="Settings page" width="100%" />

| Section | What's there |
| --- | --- |
| **Appearance & updates** | Light / dark / match system, automatic update checks, welcome tour |
| **Team & event data** | Your team number, The Blue Alliance key, FRC Nexus key |
| **AI Trace & YouTube** | Roboflow key, detection speed (Auto / Best quality / Fast), YouTube sign-in cookies if videos are blocked |
| **Picklist assistant** | Optional OpenAI or Anthropic key and model |
| **Installed tools** | Status of Python, the AI packages, yt-dlp, ffmpeg and adb, with a **Re-check** button |

Keys are stored only on your computer, in Packout's settings file.

---

## Where your data lives

Everything is saved on your computer in Packout's app-data folder:

| | Location |
| --- | --- |
| macOS | `~/Library/Application Support/Packout/` |
| Windows | `%APPDATA%\Packout\` |

- `workspace.json` holds all competitions, and `workspace.json.bak` is the previous save.
- `ai/runs/` holds AI Trace analyses: videos, detections and tracking results.

Updating Packout keeps all of this. To move a competition to another computer, use **Share with another Packout**.

---

## Troubleshooting

<details>
<summary><b>"No upcoming matches" or old scores on Event live</b></summary>

Check your Blue Alliance key in **Settings**, then click **Retry** or **Refresh**. If the badge says **Not updated for N min**, Packout couldn't reach The Blue Alliance and is showing the last data it got.
</details>

<details>
<summary><b>Video download fails</b></summary>

- Make sure the link opens in a browser.
- If YouTube blocks downloads, add sign-in cookies in **Settings → AI Trace & YouTube**.
- Packout updates yt-dlp automatically, so retrying later often works.
- You can also download the video yourself and use **Video file**.
</details>

<details>
<summary><b>AI Trace says the detector isn't ready</b></summary>

- Install Python 3.9–3.12. On macOS: `brew install python@3.12`. On Windows: get it from [python.org](https://www.python.org/downloads/) and tick "Add to PATH".
- Install the AI packages from the AI Trace page, and check your Roboflow key in **Settings**.
- **Settings → Installed tools → Re-check** shows what's missing.
</details>

<details>
<summary><b>Paths are labelled with the wrong teams</b></summary>

- On **Field & teams**, make sure the corners are on the field corners and that **Red on left / Blue on left** matches the video.
- Click **Fill in from video** again, then track again.
- On the review step, labels with "?" weren't confirmed by a bumper read and won't be imported.
</details>

<details>
<summary><b>Can't import an analysis: "made for a different competition"</b></summary>

The teams in that video didn't play that match at the competition you have open. Switch to the right competition, or use the suggested match number if Packout offers one.
</details>

<details>
<summary><b>Phones aren't detected</b></summary>

Install `adb` (see [Import & sync](#import--sync)), turn on USB debugging on the phone, accept the "Allow USB debugging" prompt on the phone, and check with `adb devices`.
</details>

---

## Building from source

You need [Node.js](https://nodejs.org/) 22 or newer and Git.

```bash
git clone https://github.com/cliclye/packout.git
```

```bash
cd packout && npm install
```

```bash
npm start
```

| Command | What it does |
| --- | --- |
| `npm start` | Run the app in development mode |
| `npm run make` | Build installers into `out/` |
| `npm run package` | Package the app without installers |
| `npm run lint` | Run ESLint |

Tests are plain Node scripts in `test/`, for example `node test/trace-event.test.js`.

**Releases:** pushing a `v*` tag (for example `git tag v2.3.1 && git push origin v2.3.1`) makes GitHub Actions build the macOS `.dmg` and Windows `Setup.exe` and publish them to Releases. Installed apps then update automatically.

<details>
<summary><b>Project structure</b></summary>

```
packout-desktop/
├── src/
│   ├── index.js          # Electron main process: windows, IPC, media protocol, updates
│   ├── preload.js        # Safe bridge exposed to the UI as window.packout
│   ├── main/             # AI pipeline (ai.js), tracker (scout.js), team ID, importer, adb, storage
│   ├── shared/           # Models, analytics, predictions, match status, path math
│   ├── resources/ai/     # Python detector, bumper reader and field layout scripts
│   └── renderer/         # React UI: views/, components/, styles/, store.js
├── test/                 # Node test scripts
├── docs/screenshots/     # Images used in this README
├── forge.config.js       # Electron Forge build config
└── .github/workflows/    # Builds and publishes releases on v* tags
```
</details>

---

## Acknowledgments

- Built with [Electron](https://www.electronjs.org/) and [React](https://react.dev/)
- Event data from [The Blue Alliance](https://www.thebluealliance.com/), queuing data from [FRC Nexus](https://frc.nexus)
- Robot detection with [Roboflow](https://roboflow.com/), video downloads with [yt-dlp](https://github.com/yt-dlp/yt-dlp)

## License

MIT
