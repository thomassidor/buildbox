<p align="center">
  <a href="https://buildbox.thomassidor.com"><img src="website/og.png" alt="buildbox: Claude Code, at home, while you're away. A Synology NAS container that keeps Remote Control running for every repo." width="720"></a>
</p>

<p align="center">
  <a href="https://buildbox.thomassidor.com">Website</a> ·
  <a href="#setting-it-up">Set one up</a> ·
  <a href="#commands">Commands</a> ·
  <a href="SETUP.md">Step by step</a> ·
  <a href="compose.yaml">compose.yaml</a>
</p>

# buildbox

A Docker container on a Synology NAS that keeps a Claude Code **Remote Control** running for every repo on its list. Start a session from your phone, and its commands run on the home network: next to the devices, the LAN-only APIs and the tools that won't work through a cloud relay.

```console
$ rc.sh list
running  /work/buildbox
running  /work/smart-home-app
running  /work/web-app
running  /work/web-app (service)
running  /work/website
```

## Why

Some tools only work from the home network: a smart-home hub's CLI whose cloud relay turns down uploads, an API that only answers on the LAN, a device that's found by its local address. A laptop at home can run them, but only while it's awake and someone is in front of it. A NAS is already running, already at home, and already has a volume to keep things on: one container, one shell script, and every repo on the box has a session that can be reached from the Claude app.

## How it works

- **One supervisor.** `rc.sh supervise` is the container's command. It keeps a `claude remote-control` running in a tmux window per folder (the base folder always), restarts one that exits, with a backoff for one that keeps failing, and brings back a window that was closed.
- **Updates itself.** Every hour it runs `git pull --ff-only` in the base folder; when `rc.sh` changed, it restarts itself with the new one and leaves the sessions running. Pushing to `main` is the deploy.
- **Logins survive.** `HOME` is on the volume, so the logins of Claude Code, the GitHub CLI and any tool stay when the container is re-created. What a fresh container lacks is installed again at start.
- **Repos set themselves up.** A cloned repo runs its `.buildbox/setup.sh`, or `npm ci` for a Node project, and keeps its own `CLAUDE.md`.
- **Services.** A repo with `.buildbox/serve.sh` is also kept running as a web app, on a port in 4300-4399 that the container publishes on the NAS's address.
- **Phone first.** Sessions start in auto mode, ask their questions as tappable choices instead of lists to type out, and can send files (renders, reports) straight to the app.
- **Careful by default.** Auto mode, never `bypassPermissions`; settings and the instructions every session reads are commits in a repo, merged in on each pull; services are on the home network only; revoking the GitHub CLI's authorization on GitHub cuts the box off.
- **Your setup stays yours.** A private repo of your own can hold your settings and notes, with this one as a submodule ([below](#a-settings-folder-of-your-own)).

## Commands

One plain bash script, with no dependencies beyond tmux, git, gh, node and claude.

| Command | What it does |
|---|---|
| `rc.sh clone <git-url> [name] [branch]` | Clones a repo to `/work/<name>` (default the repo's name), sets it up and starts its Remote Control. An existing folder is only put on the list. |
| `rc.sh add <repo> <name> [branch]` | A worktree `/work/<repo>-<name>` of `/work/<repo>`, on a new branch `<name>` from `origin/<branch>` (default the repo's current branch; an existing branch `<name>` is checked out instead), set up, with its own Remote Control. One Remote Control serves every session in its folder, so this is only for work that needs its own copy of the code. |
| `rc.sh list` | The folders, and whether each one's Remote Control (and service) runs. |
| `rc.sh logs <folder> [lines]` | The end of that folder's Remote Control screen (40 lines), its service's, and its last lines in `rc.log`. The first thing to look at when one doesn't come up. |
| `rc.sh restart <folder>` | Restarts the folder's service (after a pull, say), leaving its Remote Control alone. |
| `rc.sh remove <folder>` | Stops its Remote Control and takes it off the list. The folder stays (`git -C /work/<repo> worktree remove /work/<repo>-<name>` deletes a worktree). The base folder can't be removed, so one Remote Control always runs. |
| `rc.sh login` | The logins Claude Code and gh are missing (see *Setting it up*), then `gh auth setup-git` and git's name. After a fresh Claude login it restarts every Remote Control (none was connected), so they don't wait out their backoff. |
| `rc.sh install` | Installs what the container lacks: tmux, Claude Code, gh, python and Pillow, knip and jscpd, and the extras `state/extras` lists. The supervisor runs it at every start. |
| `rc.sh supervise` | The container's command (see *How it works*). |

## Setting it up

In DSM, in a browser; [SETUP.md](SETUP.md) has every step, from a new NAS on.

1. Package Center → **Container Manager**. File Station → the folder `docker/buildbox` (empty, or the volume of an earlier box).
2. Container Manager → **Project** → Create: name `buildbox`, path `docker/buildbox`, source *Create docker-compose.yml*, and paste [`compose.yaml`](compose.yaml). It makes the container (`node:24-bookworm`, auto-restart, the folder as `/work`, `HOME=/work/home`) and starts it. On an empty volume its command clones this repo (public, no login needed) and then runs `rc.sh supervise`, which installs tmux, Claude Code and gh.
3. A terminal in the container (Container → `buildbox` → Action → Open terminal → Create → `bash`; or SSH and `sudo docker exec -it buildbox bash`, where pasting works on a phone):
   ```
   /work/buildbox/rc.sh login
   ```
   It installs what's still missing, logs Claude Code in (a link to open, a code to paste back) and the GitHub CLI (a code to enter at github.com/login/device), has git use that login, sets git's name, and restarts the waiting Remote Controls. What's already logged in it skips, so running it again is harmless.
4. Add the repos, there or from a session in the buildbox folder:
   ```
   /work/buildbox/rc.sh clone https://github.com/you/your-repo.git
   ```

The logins (Claude, GitHub, and those of the tools your repos use) live in `/work/home`, so a re-created container keeps them: rebuilding the project (or step 2 again) is all it needs. Until Claude Code is logged in, `rc.log` says to run `rc.sh login`. A container made by hand works the same, given the execution command from `compose.yaml` and `HOME=/work/home`; one without `HOME` still works, as `rc.sh` moves to `/work/home` by itself (the first time copying the container's own home there), but a terminal opened in DSM then has the old home.

A new Node major (the image's tag in `compose.yaml`) doesn't reach the box by a push: in Container Manager, the project → Stop → edit its YAML to the new tag → Build (it pulls the image and re-creates the container), then `npm rebuild` in each repo for native modules built against the old Node. The supervisor reinstalls Claude Code, knip and jscpd by itself.

## A settings folder of your own

This repo's settings are a starting point: auto mode, the phone-first instructions in `claude-user.md`, and nothing about your network. Your own (a time zone, notes about your repos, instructions of your own) belong in a **private repo** with this one as a submodule, so you can keep them in git without publishing them:

```
buildbox-private/          your repo, checked out at /work/buildbox-private
  rc.sh                    the entry: runs buildbox/rc.sh with BOX_CONFIG set to this folder
  buildbox/                this repo (a git submodule, pinned to a commit)
  claude-settings.json     merged in after this repo's
  claude-user.md           used instead of this repo's
  compose.yaml             the container, starting your rc.sh
  CLAUDE.md, README.md     your notes (CLAUDE.md can load @buildbox/CLAUDE.md)
  state/                   gitignored: the folder list and rc.log
```

The entry is three lines:

```bash
#!/usr/bin/env bash
here="$(cd "$(dirname "$0")" && pwd)"
[ -x "$here/buildbox/rc.sh" ] || git -C "$here" submodule update --init -q || exit 1
BOX_CONFIG="$here" exec bash "$here/buildbox/rc.sh" "$@"
```

With `BOX_CONFIG` set, that folder is the base folder: its Remote Control always runs, it holds `state/`, and its `claude-settings.json` and `claude-user.md` go over this repo's. The hourly update pulls it and moves the submodule to the commit it pins (unless the submodule has local changes, which it leaves alone and logs), so a code change reaches the box when you move the pin. Its `compose.yaml` is this one with the command running `/work/buildbox-private/rc.sh supervise` when that's there; a private repo can't be cloned before `rc.sh login`, so a new box starts with this repo's `compose.yaml`, then clones yours after the login and switches the project's YAML to it.

## Layout in the container

| Path | What |
|---|---|
| `/work` | the volume (`docker/buildbox` on the NAS) |
| `/work/home` | the home folder (`HOME`): the logins of Claude, git and other tools |
| `/work/buildbox` | this repo, the base folder: its Remote Control always runs and can't be removed; `state/` (gitignored) has the folder list and `rc.log`. With a settings folder of your own, that's the base folder instead. |
| `/work/<repo>` | a repo cloned with `rc.sh clone` |
| `/work/<repo>-<name>` | a worktree made with `rc.sh add` |

Ports 4300-4399 of the container are published on the NAS's address (`compose.yaml`), for the services below.

## How it behaves

- **Services**: a folder with an executable `.buildbox/serve.sh` gets a second window, `<folder>~serve`, running that script in the folder and kept running like a Remote Control (started again when it exits, the same backoff). It's for a web app on the home network: it listens on `0.0.0.0` at a port in 4300-4399, which `compose.yaml` publishes, so it's at `http://<NAS>:<port>`. `rc.sh restart <folder>` restarts the service (after a pull, say) and leaves the Remote Control alone; the supervisor stops a service whose `serve.sh` is gone. A new or re-created container runs them again, as the supervisor starts them.
- Setting up a folder runs its `.buildbox/setup.sh` if it has one (executable, run in the folder), else `npm ci` (`npm install` without a lockfile) for a Node project, else nothing.
- A Remote Control that exits is started again after 5 s; one that keeps exiting within a minute of starting (an expired login, say), after 20 s, 40 s, … up to every 5 minutes, with a line in `rc.log` after the third time (and one saying to run `rc.sh login` when Claude Code isn't logged in). A window that was closed comes back within 15 s.
- Every hour (and when it starts) the supervisor runs `git pull --ff-only` in the base folder; when `rc.sh` changed it restarts itself with the new one, leaving the Remote Controls running. A pull that fails (local changes, a diverged branch) is logged and skipped.
- `rc.log` keeps its last 1000 lines. `state/rc.log` has the starts and exits; `tmux attach -t rc` shows them (Ctrl-b d leaves).
- **Python**: `python` (python-is-python3) and Pillow, installed by `rc.sh install` like the rest.
- **Code checks** for any JS/TS repo, on the PATH: `knip` (unused files, exports and dependencies) and `jscpd` (copy-pasted blocks), installed globally by `rc.sh install` (the supervisor does at every start). knip parses with oxc-parser, whose native build dies with "Illegal instruction" on a CPU without AVX2 (the low-power CPUs in many NAS models), so there `rc.sh` swaps it for oxc-parser's WebAssembly build; oxc-resolver's native build works and stays. Its output goes to `state/install.log`. Node prints a warning that WASI is experimental; it's harmless.
- **Extras** (`state/extras`, one word a line; an opt-in, as each downloads a lot from outside): `chromium`, a browser for renders: Playwright's Chromium headless shell (`playwright@1.64.1`, in `~/.cache/ms-playwright` on the volume) with its system libraries and the fonts pages commonly use (Roboto, Liberation, Noto Color Emoji). `rc.sh install` installs what's listed (the supervisor does at every start, so a re-created container gets the libraries and fonts again); its output goes to `state/install.log`. `chromium-render` runs it with `--headless=new` dropped and `--no-sandbox` added (the box runs as root), so scripts written for Chrome or Edge can be pointed at it, and `rc.sh install` links it as `/usr/local/bin/chromium`, so a session looking for a browser on the PATH finds one. Linux draws text differently from Windows and macOS, so the box's renders match each other but not images made elsewhere.
- `claude-user.md` is copied to the box's `~/.claude/CLAUDE.md` at the same moments as the settings below, so it reaches every session in every folder (one already open reads it when it restarts). It's the original, so a change made only to the copy is overwritten. This repo's says to ask through `AskUserQuestion` wherever the answers can be listed (tapping on a phone beats typing out answers to a list of questions), with everything needed to answer inside the dialog (it covers the message behind it and can't be reopened once dismissed).
- `claude-settings.json` is merged into the box's `~/.claude/settings.json` when the supervisor starts and after each pull (objects merged, lists joined, the rest kept; a file that isn't valid JSON is left alone and logged). It starts sessions in **auto mode** (a classifier approves ordinary commands and stops risky ones for a prompt; the box holds a GitHub token and other logins, so not `bypassPermissions`). `CLAUDE_CODE_BRIEF_UPLOAD=1` lets sessions send files to the app (`SendUserFile`): without it, every send from a session `claude remote-control` started fails with "not on a project thread" and the phone shows a card with a red "!" ([claude-code#97301](https://github.com/anthropics/claude-code/issues/97301)). It's undocumented, so a Claude Code update may break it (tested on 2.1.335); remove it once that issue is fixed. Sessions already open keep their settings until they restart.
- A supervised folder is marked trusted in `~/.claude.json`, as nobody is there to answer Claude Code's question.
- Folder names are letters, digits, `.`, `_` and `-`, and unique by name (each is a tmux window).
- Settings by environment variable: `BOX_CONFIG` (a settings folder of your own), `WORK` (`/work`), `STATE` (`state/` in the base folder), `BOX_HOME` (`/work/home`), `CLAUDE_BIN`, `TMUX_SESSION` (`rc`), `CHECK_EVERY` (15 s), `UPDATE_EVERY` (3600 s; 0 for no pulls).

## GitHub

Sessions push and open pull requests with the GitHub CLI (`gh`), logged in by `rc.sh login` (`gh auth login -h github.com -p https -w -s workflow`: scopes `repo`, `workflow`, `read:org`, `gist`). `gh auth setup-git` has git use that login for github.com, so `git push` works too. Commits on the box are authored as `Claude <noreply@anthropic.com>` (`~/.gitconfig`) unless git already has a name. The login is in `~/.config/gh` on the volume and doesn't expire; `rc.sh install` (and the supervisor at every start) installs `gh` again in a re-created container. To log in again, from a terminal or a session: `gh auth logout`, then `rc.sh login`. It prints a code to enter at https://github.com/login/device. `gh auth status` shows the login; revoking it on GitHub (Settings → Applications → Authorized OAuth Apps → GitHub CLI) cuts the box off.

## Website

`website/` is buildbox's page at https://buildbox.thomassidor.com: one `index.html`, `style.css` and `mark.svg`, plus `og.png` (its 1200×630 share picture), `robots.txt` and `sitemap.xml`; no build step, nothing inline but a JSON-LD data block. Its one script is a privacy-friendly analytics tracker ([tallykeeper](https://github.com/thomassidor/tallykeeper), `/_tk/script.js`, served from the site's own origin by [sitekeeper](https://github.com/thomassidor/sitekeeper), which hosts it). It describes what this README does, for someone who hasn't seen a box; a change to what buildbox does belongs on both.

## Tested

`rc.sh` is tested in a Linux container with a stand-in `claude` (a script that echoes and sleeps) and `WORK`, `STATE`, `BOX_HOME`, `CLAUDE_BIN`, `TMUX_SESSION`, `CHECK_EVERY` and `UPDATE_EVERY` pointed elsewhere: the base folder under the supervisor, `clone` of a Node repo (`npm ci`) and of one with `.buildbox/setup.sh`, `add` with a real worktree, a killed window brought back, `remove`, and the refusals (the base folder, a repo not cloned, names with `/` or `..`); the home folder made on `/work/home`, `logs`, the backoff of a folder whose stand-in exits at once, and a push of a changed `rc.sh` taking over the supervisor while the windows ran on; `compose.yaml`'s command cloning into an empty volume, `rc.sh login` with a stand-in `gh` too, and a second `login` skipping both; folders with dots in their names; `claude-user.md` installed, left alone when unchanged and restored over an edited copy; services started, restarted, brought back and stopped; and a settings folder of its own (`BOX_CONFIG`): its settings merged over these, its `claude-user.md` used, its pull moving the submodule to the pinned commit and a new `rc.sh` there taking over the supervisor, a submodule with local changes left alone. On a real box: knip's parser swapped on a CPU without AVX2, and a project rebuilt in Container Manager on a new Node image, with the supervisor installing everything again and the logins kept.
