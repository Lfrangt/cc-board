# cc-board

**One window for every Claude Code session you're running.**
Delivered work comes up sharp and in front. Sessions still working fade back behind it. When one stops, its card says why.

> macOS (Apple Silicon) · Node 22, zero npm dependencies · MIT
> Independent project. Not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are Anthropic's trademarks.

https://github.com/user-attachments/assets/7762fc75-473b-4fbf-aecc-2832c3b4d52b

<sub>The video was recorded on an earlier build of the UI, before stop-reason pills, project columns, zoom, archive and next-step suggestions. [Download it](docs/media/cc-board-launch.mp4) (6 MB, with sound).</sub>

## The problem

Run four or five Claude Code sessions at once and your day turns into watching terminals. Which one finished? Which one is waiting on me? Which one hit the rate limit twenty minutes ago and has been sitting there ever since?

cc-board turns each session into a card that leads with what you asked, what it delivered, and, if it stopped, why.

## Native Claude Code. Not a harness.

cc-board never runs an agent loop and never replaces your CLI.

- **Every session is a real `claude` process in a real terminal**: a tab you already have open in Ghostty, or a tmux session cc-board starts for you (each one on its own tmux server under `~/.cc-board/tmux/`, so a crash takes no other session with it; `tmux -S ~/.cc-board/tmux/<name>.sock attach -t <name>`). You can attach to it and drive it yourself at any time.
- **It reads what Claude Code already writes**: `~/.claude/sessions/*.json` and the transcripts under `~/.claude/projects`. It never edits a transcript. It does move one in two cases: when you delete a session, or archive one with next to nothing in it (see "Start and tidy up from the board" below), its transcript goes to `deleted/` in the data directory and is removed after 30 days; and if you turn on cold storage (`archiveColdDir` below), transcripts of sessions you archived long ago move to that folder, and cc-board can no longer resume those sessions. A session's temporary folder under Claude Code's own temp directory is deleted three days after you archive it, or as soon as you delete it. No SDK, no API proxy, and your sessions never run through `claude -p`. The only `claude -p` calls come from optional helpers, all off by default: auto-continue, the tidy-up check (`tidyJudge`), picking a model tier for a new task (`autoTier`) and a log-only check of idle windows (`autoPark`). Each one is a single `claude -p` on Haiku with no tools, no MCP servers and none of your settings files; only the tidy-up check can use another model (`judgeModel`). Your login, settings, hooks and `CLAUDE.md` stay exactly as they are.
- **It types the way you would**: paste, then Enter. It refuses to type into a session that is showing a selection dialog, so it can't answer a permission prompt for you by accident.
- **Local only**: the server binds to `127.0.0.1`, every `/api` endpoint needs a token (a device you pair for remote access gets a credential of its own, in exchange for a one-time code), and there is no telemetry and no remote assets in the UI. It reaches the internet in three cases. An app installed from the public dmg asks `github.com/Lfrangt/cc-board/releases/latest` once a day whether a newer release exists. It doesn't go through the GitHub API and sends no usage data. By default it then downloads that dmg in the background and checks it against the release's sha256; it never replaces the installed app. `"updateCheck": false` turns this off, and installs made with `build.sh` never check. If you add an `apns` section to `config.json`, the server sends push notifications through Apple's push service (`api.push.apple.com`). And if the `droid` option is on and you have saved a Factory API key in your Keychain as `ccboard-factory-key`, it asks `api.factory.ai` for your Droid limits every 5 minutes and keeps only the percentages and reset times. Without that key it never contacts Factory.
- **Delete it and nothing changes** in your Claude Code setup.

## What you see

- **Cover view** (default): the session that most needs you is front and sharp; running ones fade back. Reply, press Return, and the next delivery comes up. **Wall view**: everything at a glance, one column per project; cards that need you stay full size, while the rest collapse into expandable strips.
- **Why it stopped**, written on the card: running (with how long), or stopped because the quota ran out, the login expired, the model's safeguards blocked the message, the API errored, you interrupted it, it never finished, or its process exited. A session that is "running" but has been silent for 20 minutes says so. You also get a system notification when you're not looking, and a Dock badge with the number of cards waiting for you.
- **What it delivered**: a one-line conclusion and the single thing it wants from you. *Needs follow-up* (it wants a decision; the card says Follow up) is separate from *ready to review* (here is a result; the card says To review) and *no action needed*.
- **Start and tidy up from the board**: new tasks (⌘N, or the "+ New task" in a project column), image and file attachments, zoom a card (⌘O or double-click), jump to any window by name (⌘K), drafts you have not sent survive a reload, archive (a session with no file edits, at most three tool calls and at most two messages from you is deleted, unless its card says "Follow up", and its transcript is kept for 30 days; the rest are kept with a note; you can undo for about 7 seconds); ⌘Z undoes "Reviewed" / "Later", and ↑ in an empty reply box brings back what you last sent.
- **Previews inside the board**: click a local path in a delivery and web pages, PDFs, images, video, audio, Markdown and plain text open in a near-full-window preview. A folder that is mostly images or video opens as a gallery (click one to enlarge, ← → to flip, Esc goes back to the grid), and a delivery that mentions two or more images gets a "Gallery" button at the top of its text, so a batch of screenshots is one click instead of one per file. A folder that is mostly web pages opens as a canvas with the pages side by side, and a delivery that mentions two or more pages from one folder gets a "Canvas" button. Other folders and files a browser cannot show (Word, Keynote, apps) still go to macOS as before, and ⌘-click (or "Open in browser" / "Show in Finder") always does. Pages and media are served read-only from a second local port (main port + 1000), so a page's scripts cannot reach the board's token or `/api`; each preview URL opens only its own folder (a fixed list of web file types, no dot-folders, no symlinks leading out). Esc closes the preview even after you click into a page.
- **Org view**: who works for whom, worked out from which session opened which and the messages sessions send each other. Five layouts: Tree, Radial, Map (dots become names, then cards, as you zoom in), List (every group, with what needs you at the top of each) and Focus (one window and its reports at a time). It opens on **Running**: the sessions that are running, stopped or waiting for your answer, the chief of staff, and the leads above them. **All** shows every window.
- **Works**: the images, videos and web pages your sessions delivered, by day, project or task, with search. It reads Claude Code transcripts touched in the last 120 days. When a session delivers an image, or a small video or page, out of a temp folder, cc-board also keeps a copy in the data directory (2 GB at most; large images are kept as a 1600-pixel JPEG), so it still opens after macOS clears the original.
- **Usage**: tokens per day and per model, read from Claude Code's transcripts, and what they would cost at API list prices. This is an estimate, not a bill. Once the status-line command below is set up, it also estimates how much of each Claude quota window is left. With `codex` on, Codex sessions are counted too.
- **Answering and sending**: when a session cc-board started asks you something in Claude Code's question dialog, you can answer on the card (one question, one answer, the first nine options; several questions at once and multi-select still go to the terminal). What you send shows up on the card right away, marked as sending, received by the board, then seen in the session. ⌘J jumps to the next card waiting for you. In ⌘K, Tab ticks several windows and one message goes to all of them. `@` in a reply box brings in another card's latest delivery.
- **Voice input**: record up to 3 minutes into the reply box or a new task, and it is transcribed on this Mac. It needs [vidscribe](https://github.com/SamuelZ12/vidscribe), whose `install.sh` also brings ffmpeg and `mlx_audio` (Apple Silicon, Homebrew). Before you use it here, run it once with hotwords on any clip, for example `vidscribe clip.m4a -a -c "cc-board"`; that downloads the speech model cc-board uses (Qwen3-ASR, about 2.5 GB), which cc-board then runs offline.
- **Next-step suggestions in the reply box**: for sessions in cc-board's own tmux, the ghost-text suggestion Claude Code shows in its prompt, and the numbered next steps a next-steps plugin draws above it, are read off the terminal screen (read-only) and shown on the card. Press Tab in the empty box to take the suggestion, or click a step (or press 1–3 on the card you are looking at) to drop it into the box as a draft. Nothing is sent until you press Return. Step 1 uses the full suggestion; steps 2 and 3 use their short label, because that is all the screen shows.
- **Auto-continue** (off by default, `autoContinue` below): when a session in cc-board's own tmux finishes a turn that needs nothing from you (not *needs review*, not *needs follow-up*) and its prompt shows a ghost-text suggestion, cc-board can tell it to carry on with the next step it proposed itself. The suggestion is only used to decide and is never sent: it is the CLI's guess at what you would say, and it can claim things you never did. A keyword gate stops anything that posts, pays, submits for review, signs in, deletes or pushes; those become *needs follow-up*. It also stops shell and built-in slash commands, and any suggestion that speaks for you ("I listened to it", "looks good, ship it"): those are simply not sent, the card stays as it is and says why, because a guess is no reason to change what you see. The rest goes to one `claude -p --model haiku` call that answers go, wait or yours. On go the card counts down 30 seconds with *Send* and *Cancel*; typing in that card also cancels. What gets sent is one fixed sentence that starts with a marker saying you did not type it and tells the session to stop at anything that needs you. It stops after five automatic turns in a row without a word from you, and when the session's own account passes its 5-hour or weekly limit. It needs the usage reading from the status-line command; without one it never sends.
- **Subscription usage behind the Quota button in the top bar**: click it for a list with one row per subscription, showing its weekly limit, for example `Claude · ben 1%` and `Codex 34%`. The number turns amber once any of its windows reaches 85%. Under each row are its windows, when they reset and when the number was last updated. Codex's numbers come from the rate limits Codex writes into its own session logs (only when the `codex` option is on). Claude Code only reports usage to a status-line command, so a Claude row stays empty (`—`) until you set that up, see [Usage in the top bar](#usage-in-the-top-bar-optional).
- English and Chinese UI; it follows the system language, or add `?lang=en` to the URL.

| Card says | Evidence in the transcript |
|---|---|
| Stopped · out of quota | assistant message flagged `isApiErrorMessage` with `error: rate_limit` |
| Stopped · login expired | the same, `authentication_failed` |
| Stopped · safety block | assistant message flagged `isApiErrorMessage` with `stop_reason: refusal`. The card also shows Claude Code's own advice: press Esc twice to edit your last message, or switch models with `/model` |
| Stopped · error | any other API error (context too long, for example) |
| Stopped · interrupted | `[Request interrupted by user]` in the middle of a turn |
| Stopped · unfinished | idle, did work this turn, never wrote a closing message |
| Running · no activity for N min | busy, but no new transcript or subagent activity for 20 minutes |
| Stopped · process exited | was busy or waiting, then the process vanished and cc-board didn't stop it. If three or more sessions vanish within about 10 seconds, idle ones count too |

## Install

You need macOS 13+ on Apple Silicon, Node 22+, `tmux`, the Xcode Command Line Tools (for `swiftc`) and Claude Code. [Ghostty](https://ghostty.org) is optional: you need it to reply into sessions you started yourself in a terminal tab, and for the **Open in terminal** button. Sessions started from cc-board work without it.

```sh
git clone https://github.com/Lfrangt/cc-board.git
cd cc-board
CCBOARD_APP_NAME=cc-board ./build.sh   # compiles the small Swift/WKWebView shell, installs ~/Applications/cc-board.app
open ~/Applications/cc-board.app
```

Without `CCBOARD_APP_NAME` the bundle is called 总控台 ("main console" in Chinese), which is the author's own build. The app looks for Node 22 or later in this order: a path you write into `~/Library/Application Support/cc-board/node`, then `~/.local/node/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, then Homebrew's `node@NN` kegs, then nvm, fnm, Volta, mise, asdf and nodenv (newest version first), then your login shell's `PATH`. The first time the app finds Ghostty running, macOS asks whether the app may control it. Every rebuild changes the ad-hoc signature, so it asks again.

After you pull changes, `./build.sh update` swaps in the new interface and service files and restarts the service. No recompile, no new permission prompt.

Want a look without building anything?

```sh
node server.mjs
open "http://127.0.0.1:4747/?k=$(cat ~/Library/Application\ Support/cc-board/.token)"
```

## Configuration

One optional file: `config.json` in the data directory (`~/Library/Application Support/cc-board`, or `$CCBOARD_DATA`). It is read at startup, so run `./build.sh update` to restart the service after editing. `autoContinue`, `autoPark` and `autoResume` are re-read every 10 seconds and need no restart. A missing file, invalid JSON, a wrongly typed key or a bad regex means the whole file is ignored: defaults apply and one line is logged. A few options, such as `remote`, `relay`, `accountFallback`, `accountAuto` and `voiceHotwords`, are checked on their own: a wrong value there affects only that option.

| Key | Default | What it does |
|---|---|---|
| `projects` | `[]` | Names for your project columns: `{ "key", "name", "dir", "word" }`. `dir` matches the folders a session touched, `word` matches its title and your messages; both are case-insensitive regex strings and either may be omitted. A folder under `~/Projects` that you never list gets a column named after the folder once two of its sessions are on the board; until then they are under **Other**. |
| `neutral` | `"^Projects/shared$"` | Regex for folder roots that don't count as evidence of a project (shared locks, scratch space). |
| `roots` | `["Projects", "Desktop"]` | Parent folders, relative to your home, whose direct subfolders count as evidence of a project. Longest match wins; list `Projects/shared` next to `Projects` if you want both. |
| `autoTrust` | `false` | For Claude sessions cc-board itself starts, in whatever folder (including ones an agent opens through `/api/new`), answer Claude Code's "trust this folder" prompt for you, only when the option reads exactly `Yes, I trust this folder`. It also gets past Claude Code's first-run screens (keeps the current text style, accepts the security notes, skips the terminal setup), and with `droid` on it answers Droid's trust prompt. Any other dialog is left alone. Off means the dialog stays on the card and you choose. |
| `autoContinue` | `false` | Auto-continue (see above). Re-read every 10 seconds, so removing it or setting it to `false` stops it without a restart. `true` turns it on with the defaults; an object turns it on and changes some of them: `{ "weekMax": 90, "fiveMax": 85, "maxRun": 5, "skip": "<regex>" }` (stop at this weekly / 5-hour usage %, at most this many automatic turns in a row, never for sessions whose title or name matches `skip`). Each check costs one small Haiku call, on the account described under `judgeAccount`. |
| `autoTidy` | `false` | Archive finished sessions for you, the same way the Archive button does. Only idle sessions whose turn finished with a delivery; never one that is running, waiting on a choice, stopped, or *needs follow-up*, never one the Org view shows as the chief of staff, a project lead or a branch lead, and never one whose own sessions (opened through `/api/new`) are still on the board. A *ready to review* delivery goes 10 minutes after you mark it reviewed and it stays quiet, or after 24 hours if you never mark it or the session was closed and reopened after you did; a *no action needed* delivery goes after 24 hours with nobody touching it. Nothing is archived while you are looking at the board. |
| `tidyJudge` | `false` | With `autoTidy` on: before any of those rules archives a session, one `claude -p --model haiku` call (no tools, no MCP servers, none of your settings files) reads that delivery, once per delivery, and a *no action needed* delivery is checked after 4 hours of quiet instead of 24. Only *done* archives it. *Waiting* (the session still has its own follow-up: it is waiting on another session or a set time, or it scheduled something itself) keeps it, and that follow-up is remembered until a later delivery is judged done. *Yours* keeps it and turns a *no action needed* card into *needs follow-up*. If the call fails or the answer is unclear, nothing is archived and it asks again an hour later. Answers are saved to `judged.json` in the data folder, so a restart keeps them. |
| `judgeModel` | `"haiku"` | Which model `tidyJudge` asks. A value that does not look like a model name is ignored. |
| `org.standing` | off | Sessions `autoTidy` must never archive, for example an on-call window. Give each role a file that lists its session ids: `{ "org": { "standing": { "on-call": "~/notes/on-call.md" } } }`. Every session id in the first 64 KB of the file is protected. A role name has no spaces; a path starts with `/` or `~/`. If a file can't be read or holds no session id, nothing is auto-archived until that is fixed. |
| `autoTier` | `false` | After you start a Claude task from the board, ask one `claude -p` on Haiku which tier the task needs (heavy, standard or light) and write the answer to `auto-tier.jsonl` in the data directory. The log keeps a hash and the length of your prompt, not the text. It does not change the model the task runs on. |
| `autoTierApply` | `false` | With `autoTier` on: adds **Auto** to the model menu in the new-task dialog. A task started on Auto waits for that answer: *light* opens the light tier, anything else (heavy, or no answer) opens the standard one. |
| `archiveKeepDays` | off | A whole number from 1 to 365: the archive list only shows sessions archived within that many days. |
| `archiveColdDir`, `archiveColdMount` | off | Set both, together with `archiveKeepDays`, to move old transcripts to another disk: `archiveColdMount` is where the disk is mounted, `archiveColdDir` a folder on it. A transcript moves 8 days after you archived the session, or after `archiveKeepDays` if that is longer. Once moved, the session no longer appears in the archive and can't be resumed from cc-board. For Codex, Droid and Antigravity sessions only the archive entry goes; their own records are not touched. If the disk is not mounted nothing moves. |
| `autoPark` | off | `"shadow"` logs which idle windows could be closed when the Mac runs short of memory. It closes nothing. For a session `tidyJudge` found *waiting*, it also asks one `claude -p` on Haiku what the session is waiting for. It only looks at sessions the tidy-up check has already judged, so it needs `autoTidy` and `tidyJudge` on and `org.standing` set. |
| `autoResume` | `false` | After the Mac restarts, reopen the sessions that were open when it went down, idle ones included. They come back one at a time, at least 20 seconds apart, and only while memory pressure is normal and the load is under 30. It gives up after waiting 30 minutes, and stops if memory runs critically low or three in a row fail; the board then offers to continue. If the Mac was off for more than 6 hours, nothing reopens by itself and the board offers **Resume all** instead. Antigravity windows, and windows that had already exited, are left for you. Without this option the board lists what was open and offers **Resume all**. So far this has been tested with simulated restarts, not a real one. |
| `relay` | `false` | Let windows of different agents message each other. Claude Code, Droid and Antigravity windows can send and receive. Codex windows can send but not receive yet, because cc-board can't tell when their prompt is empty; a message sent to one waits 6 hours and is dropped. It refuses messages between two Claude Code sessions, because they already have `SendMessage`. A session runs `node "$HOME/Library/Application Support/cc-board/app/relay-cli.mjs"` with `list`, `send <window> <text>` or `status <id>`. Each message starts with a header (in Chinese, for now) that says which window it came from and that you did not type it. The header asks for replies through `ccb-relay`, which cc-board does not install: put a small script with that name on your `PATH` that runs the command above. A message is typed only into an idle window with an empty prompt, and waits up to 6 hours for one. A message that contains `FYI` and no question mark is held and goes in with the next message to that window, or is dropped after 24 hours. The limits are 4,000 characters a message, 30 messages an hour per window and 10 per half hour between the same two windows. `{ "on": true, "owner": "<name>" }` sets the name the header uses for you. |
| `droid` | `false` | Experimental: also start and list Factory Droid sessions. |
| `antigravity` | `false` | Experimental: also start and list Google Antigravity (`agy`) sessions. With it on, cc-board runs `agy models` at most once a day to list the models you can pick. |
| `antigravityAuto` | `false` | With `antigravity` on, also let sessions and scripts open, message and resume Antigravity windows. Otherwise only you can, from the board or a paired device. Windows opened this way run `agy` with `--dangerously-skip-permissions`, and cc-board accepts the trust screen for new folders, because nobody is there to answer. At most two are open at a time, one when memory is tight and none when it is critical. |
| `codex` | `false` | Experimental: also list and start Codex CLI sessions. Unless noted otherwise, this README is about Claude Code. |
| `accounts` | `[]` | Extra Claude subscriptions a new task can run on: `{ "id", "name" }`. `id` is letters, digits, `_ . -`, up to 40 characters. Each one needs a long-lived token from `claude setup-token`, stored in your Keychain under the service `ccboard-account-<id>` (see below). Listed accounts appear as an **Account** menu in the new-task dialog; **Default** is your `defaultAccount` if you set one, otherwise whoever Claude Code is signed in as. |
| `defaultAccount` | off | The `id` of one of your `accounts`. A new Claude task opens on it when no account is picked, and **Default** in the menu shows its name. It needs its token in the Keychain like any other account. An `id` that isn't in `accounts` counts as a wrong value, so the whole file is ignored. |
| `accountFallback` | off | Where a task goes when `defaultAccount` is used up: `{ "to": "<id>", "at": 95 }`. Once the default account reaches `at` percent of its weekly or 5-hour limit (50 to 100, default 95), a task you start from the board without picking an account opens on `to`, and a notice says so. If `to` has reached the line too, the task stays on the default account. `accountAuto`, if you set it, decides first. It goes by the usage numbers the status-line command records; without a reading, the task opens on the default account. |
| `judgeAccount` | off | Which account the small Haiku calls run on (`autoContinue`, `tidyJudge`, `autoTier`, `autoPark`): an `id` from `accounts`. Without it they use `defaultAccount`, and without that, whoever Claude Code is signed in as. `"judge": true` in `accountAuto` makes them follow that order instead. An `id` that isn't in `accounts` counts as a wrong value, so the whole file is ignored. |
| `accountAuto` | off | Open a new Claude task on an account that still has quota. `order` is a list of ids from `accounts`, and the task takes the first one whose weekly usage is below its line and whose 5-hour usage is below `five`: `{ "order": ["work", "home"], "line": { "work": 90 }, "five": 85 }`. Lines run from 50 to 100 and default to 95. If every account is over, it takes the one with the most left. An account with no token in the Keychain is skipped, and one that has not reported usage yet counts as below its line. This applies when you leave **Account** in the new-task dialog on its first entry, which then reads **Auto (by quota left)**. Add `"api": true` to cover tasks that sessions open through `/api/new`. |
| `limitsPin` | `null` | Does nothing visible any more. Up to 0.3.18 it chose which usage pills stayed in the top bar; now they are all behind the **Quota** button. A malformed value is still ignored with one line in the log. |
| `remote` | off | Open the board on your phone, a tablet or another Mac over [Tailscale](https://tailscale.com): `{ "on": true, "hosts": ["<machine>.<tailnet>.ts.net"] }`. The service then also listens on `127.0.0.1:4748`, its own port plus one; point Tailscale at that port, for example with `tailscale serve --bg 4748`. If your shell can't find `tailscale`, the Mac app's copy is `/Applications/Tailscale.app/Contents/MacOS/Tailscale`. Click the phone icon in the top bar for a pairing code: it works once and expires after 10 minutes. Every request has to carry the login header that `tailscale serve` adds, so traffic from the public internet (Funnel) and from tagged devices is refused. A paired device can message your sessions and start new ones, so pair only devices you trust. **Phone** lists them, and one you revoke is refused from its next request. A wrong value leaves `remote` off. |
| `voiceHotwords` | `[]` | Names and terms voice input should recognize, on top of a short built-in list: up to 50 strings of at most 40 characters each, 600 in all, without commas. A wrong value is ignored with one line in the log. |
| `updateCheck` | `true` | Only for the app installed from the public dmg. Once a day, ask `github.com/Lfrangt/cc-board/releases/latest` (no API, no usage data) whether a newer release exists; if so the header shows a button for it. `false` turns the check off. |
| `autoUpdate` | `true` | With `updateCheck` on, also download the newer dmg in the background into `updates/` in the data directory and verify it against the release's `cc-board.dmg.sha256`. The header button then reads **Install X.Y.Z** and opens the dmg; you drag the app over as usual. `false` only shows the button, which opens the download in your browser. It never replaces the installed app by itself. |

### Running a task on another Claude subscription

Claude Code keeps one sign-in per machine, shared by every session. To start one session on a different subscription, cc-board sets `CLAUDE_CODE_OAUTH_TOKEN` (and `CCBOARD_ACCOUNT=<id>`, which labels its row under **Quota**) for that session only. Settings, memory and transcripts stay shared. The token never appears in `config.json`, a command line or the service log: the session's own shell reads it from the Keychain just before it starts `claude`.

```bash
claude setup-token                      # sign in with the other account in the browser; it prints a token
security add-generic-password -U -a "$USER" -s ccboard-account-<id> -w    # paste the token at the prompt
```

Then add `{ "id": "<id>", "name": "<label>" }` to `accounts` and run `./build.sh update`. An account whose Keychain item is missing is shown greyed out. cc-board only checks that the item exists; a revoked or expired token shows up in the session itself.

## Usage in the top bar (optional)

Claude Code does not write its 5-hour and weekly usage anywhere on disk. It only hands them to a status-line command, and only for claude.ai Pro, Max and Ultra subscriptions, after the session's first reply. `statusline-tap.mjs` is that command: it keeps just the two rate-limit windows (percentage and reset time), when they were read, the session id and the account label, with no paths, models or conversation, one small file per session under `<data directory>/limits/`, and prints one line such as `5h 6% · 7d 1%` under the prompt. It reads no credentials and makes no network calls. Add it to `~/.claude/settings.json`:

```json
{ "statusLine": { "type": "command", "command": "node \"$HOME/Library/Application Support/cc-board/app/statusline-tap.mjs\"" } }
```

The numbers are behind a **Quota** button in the top bar: every account with its 5-hour and weekly use and when each window resets. The list is closed whenever the page loads. Click the button to open it; click it again, click elsewhere or press Esc to close it. While it is closed, an amber dot on the button means some limit has reached 85%. Readings more than an hour old don't count.

An account shows up there once any of its sessions has replied. If you run several Claude accounts, set `CCBOARD_ACCOUNT=<short name>` in the environment a session is started with and its row is labelled with that name; without it, accounts are told apart by their weekly reset time. A window that has passed its reset time is dropped rather than shown stale.

## Known limits

- **Usage numbers are as fresh as the last session that spoke.** Claude's come from status-line updates, Codex's from its last turn; the hover text says how old they are.

- **Follow-up detection without a status tag is heuristic.** For reliable status, have the agent end its reply with `[Needs you] …` (`【待跟进】…`), `[Review] …` (`【待审阅】…`), or `[FYI] …` (`【进展】…`). Without a tag, cc-board looks for wording such as “I need your approval” or “no reply is required.”
- **Replying into a session you started in a terminal tab works for Ghostty only.** Sessions started from cc-board work without it.
- **New sessions start in your home directory** with a short note (in Chinese, for now) telling Claude to find or create the right project folder under `~/Projects`.
- **Apple Silicon only** (`-target arm64-apple-macos13`).
- Safari-engine rendering (the real app) has had less testing than Chrome-engine rendering (the UI tests).

## Develop

```sh
npm install                       # only for the UI tests (playwright-core)
node test/projects.test.mjs       # project-grouping rules, under a second
node test/app-shell.test.mjs      # the native shell: where it looks for Node, how a release bundle installs its code; about 8 s
node test/limits.test.mjs         # usage-limit parsing and the status-line tap, under a second
node test/org.test.mjs            # who-reports-to-whom rules, under a second
node test/state.test.mjs          # the server, in a throwaway fake $HOME, about 25 min
node test/mutants.mjs             # deliberately broken servers; each must turn the suite red, several hours
node test/state.test.mjs --ui &   # then:
node test/ui-check.mjs            # headless Chromium against the fixture
```

The tests never touch your real `~/.claude`, tmux or Ghostty. The server treats any non-default port, data directory or home as a sandbox: it never touches Ghostty and sends no system notifications. It still uses the `~/.claude` and the tmux sessions of whatever home it runs under, so change the home too if you want it apart from yours.

```
server.mjs     the service: reads sessions, works out each card's state, serves /api
ui.html        the whole interface, one file
projects.mjs   project grouping (pure functions)
suggest.mjs    reads Claude Code's ghost-text suggestion and next-step options off the tmux screen (pure function)
limits.mjs     weekly usage per subscription: Codex's session logs, plus the files the status-line tap wrote
statusline-tap.mjs   the status-line command that saves Claude Code's rate limits for limits.mjs
accounts.mjs   which Claude subscription a new task runs on (token read from the Keychain)
org.mjs        who reports to whom (pure function): /api/state's `org` field, built from the messages sessions sent each other and which session opened which
autopilot.mjs  auto-continue (pure functions): whether an idle session may be told to carry on, judged from its ghost-text suggestion by a keyword gate and a Haiku check
other *.mjs    one module per feature; the comment at the top of each file says what it does (in Chinese)
app/           the native shell (Swift, WKWebView)
test/          isolated tests
CLAUDE.md      long-form design notes in Chinese: each rule, why it is that way, and the feedback behind it
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

[MIT](LICENSE) for the code. The launch video in `docs/media/` is not covered by it: the soundtrack uses Apple Loops from GarageBand, which Apple licenses for use in finished works, not for redistribution on their own.
