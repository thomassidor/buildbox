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

buildbox is a Docker container for a Synology NAS. It keeps a Claude Code **Remote Control** running for each of your repos. You start a session from the Claude app on your phone, and its commands run at home. That gives them access to your devices, to APIs that only answer on the local network, and to tools that don't work through a cloud relay.

```console
$ rc.sh list
running  /work/buildbox
running  /work/smart-home-app
running  /work/web-app
running  /work/web-app (service)
running  /work/website
```

## Why

Some tools only work from inside the home network. Examples are a smart-home hub's CLI, an API that only answers on the LAN, or a device found by its local address. A laptop at home can run them, but only while it's awake. A NAS is always on, always at home, and already has storage. buildbox needs one container and one shell script, and then every repo on the NAS can be reached from the Claude app.

## How it works

```mermaid
flowchart LR
  phone["Claude app<br/>(phone)"] <--> cloud["Anthropic<br/>(Remote Control)"]
  subgraph nas["Synology NAS"]
    subgraph box["buildbox container"]
      sup["rc.sh supervise"] --> w1["Remote Control<br/>/work/buildbox"]
      sup --> w2["Remote Control<br/>/work/your-repo"]
      sup --> s2["service<br/>your-repo/.buildbox/serve.sh"]
    end
  end
  cloud <--> w1
  cloud <--> w2
  w2 --> lan["Devices and APIs<br/>on the home network"]
  s2 -- "port 4300-4399" --> browser["Browser<br/>on the home network"]
```

- **One supervisor.** The container runs `rc.sh supervise`. It keeps one `claude remote-control` running per folder, each in its own tmux window, and restarts any that stop.
- **Updates itself.** Every hour it pulls this repo. If `rc.sh` changed, it restarts itself and leaves the sessions running. A push to `main` reaches the box within an hour.
- **Logins survive.** The home folder is on the NAS volume, so logins to Claude Code, GitHub and other tools are kept when the container is re-created.
- **Repos set themselves up.** A cloned repo runs its own `.buildbox/setup.sh`, or `npm ci` for a Node project.
- **Services.** A repo with `.buildbox/serve.sh` is also kept running as a web app on the home network.
- **A task queue.** Tell any session what should be done in which project. Start the tasks you pick, and each one runs as a session of its own. What a task leaves to put live can follow by itself, if you allow it.
- **Phone first.** Sessions start in auto mode, ask questions as choices you tap, and can send files (renders, reports) to the app.
- **Careful by default.** Sessions use auto mode, never `bypassPermissions`. Services are only reachable on the home network. Revoking the GitHub CLI's access on GitHub cuts the box off.

## Setting it up

You need a paid Claude plan (Pro, Max, Team or Enterprise) and a machine that's always on. On a Synology NAS it all happens in the browser, in about 15 minutes. **[SETUP.md](SETUP.md) takes you through it**, with what you should see at each step and what to do when it goes wrong. In short:

1. Install **Container Manager** from Package Center.
2. In File Station, create the folder `docker/buildbox`.
3. Copy [`compose.yaml`](https://raw.githubusercontent.com/thomassidor/buildbox/main/compose.yaml). There is nothing in it to change.
4. In Container Manager, go to **Project** → Create. Use the name `buildbox`, the path `docker/buildbox`, and paste the file.
5. Open `http://<NAS address>:4399`, the box's setup page. It asks for the setup code from the container's log, so nobody else can claim your box.
6. Log in to Claude there, which also turns on Remote Control.
7. Log in to GitHub, or skip it for now.
8. In the Claude app, start a session on the device `buildbox` and ask it something. Then: *"Add my repo your-name/your-repo to the box."*

On [another machine with Docker](SETUP.md#another-machine-with-docker), steps 1 to 4 are three commands. SETUP.md also has [updating, backing up and restoring](SETUP.md#afterwards), and [the terminal way](SETUP.md#in-a-terminal-instead).

## Commands

`rc.sh` is one plain bash script. It needs only tmux, git, gh, node and claude.

| Command | What it does |
|---|---|
| `rc.sh clone <git-url> [name] [branch]` | Clones a repo to `/work/<name>`, sets it up and starts its Remote Control. If the setup fails, the folder stays off the list, and running `clone` again retries the setup. |
| `rc.sh add <repo> <name> [branch]` | Makes a git worktree `/work/<repo>-<name>` on a new branch `<name>`, with its own Remote Control. Only needed for work that needs a separate copy of the code, as one Remote Control serves many sessions. |
| `rc.sh list` | Shows each folder and its Remote Control (and service): `running`, `stopped`, or `failing` for one that keeps exiting. Says so when Claude Code isn't logged in. |
| `rc.sh logs <folder> [lines]` | Shows the end of the folder's screen and its log lines. Start here when something doesn't come up. |
| `rc.sh restart <folder> [remote-control]` | Restarts the folder's service. Its Remote Control keeps running. With `remote-control`, it restarts the Remote Control instead (one that's stuck, or to pick up a new Claude Code). That drops the folder's open sessions. A session can't restart its own folder's Remote Control. |
| `rc.sh remove <folder>` | Stops the folder's Remote Control and takes it off the list. The files stay. A session can't remove its own folder. |
| `rc.sh task` | The [task queue](#tasks). Without more, it shows its commands. |
| `rc.sh login` | What the [setup page](#the-setup-page) does, in a terminal: logs in Claude Code, turns on Remote Control and, if you like, logs in GitHub. It skips what is already done, so it's safe to run again. |
| `rc.sh install` | Installs what the container is missing. The supervisor does this at every start: tmux, Claude Code and `gh` first (tried again every 5 minutes until they're there), then the rest in the background while the sessions already run. |
| `rc.sh supervise` | The container's command. |

## Preparing a repo for the box

A repo needs nothing special. Two optional files change what the box does with it:

- **`.buildbox/setup.sh`** (executable) runs when the repo is cloned. Without it, a Node project gets `npm ci` (or `npm install` without a lockfile).
- **`.buildbox/serve.sh`** (executable) makes the repo a **service**: a web app kept running next to its Remote Control. It must listen on `0.0.0.0` at a port from 4300 to 4399, and is then reachable at `http://<NAS address>:<port>`. After a pull, `rc.sh restart <folder>` restarts it.

Each repo keeps its own `CLAUDE.md` for its sessions.

## Tasks

One queue for every project on the box. You use it by talking to a session in any folder, from the Claude app:

- *"Put on the list for web-app: the sign-up page is slow on a phone."* The session writes a task that someone can do without having been there, and adds it.
- *"What's on the list?"* You get what needs you first, then what runs, then what can start.
- *"Start the first two."* Each becomes a Claude Code session of its own, called `#12: web-app: …` in the app, where you can follow it, answer it or stop it. When it's done, its name there becomes `DONE - #12: web-app: …`.
- *"I need a tool that…"* The session works out whether that is a program for the box, a change to an app you have, or something new, and queues the work.

How it works:

- **You pick what starts.** A task runs when you pick it, never because it's in the queue. A task can add others, not start them. The one exception is a [rollout](#rollouts), in the projects you allow it for.
- **Its own copy.** A task gets a worktree in `/work/.tasks/<project>-<id>`, on a new branch from the newest commit of the branch the project's folder is on (or `--base <branch>`). It's set up like a cloned repo.
- **It ends with a pull request.** The session tests its work, opens a pull request and marks the task `review`, or `stuck` when it needs an answer. It doesn't merge or deploy.
- **You hear how it ends.** The session that started a task waits for it in the background, and tells you when it's in review, done, stuck or stopped, with its note and what to do next. (It runs `rc.sh task wait`, which ends when one of the tasks does, or after almost 2 hours, the most Claude Code gives a background command there; the session then starts it again.) If that session is gone, ask any other one how things stand.
- **Its name says when it's done.** The supervisor renames an open session in the app by typing `/rename` in its window, also when another session marked the task done, and back when it goes on. It waits until the session is idle with nothing in its input box, so the name can come a little after the status. A session that's closed keeps the name it had.
- **Order.** `--after <id>` holds a task back until another is done. At most 3 run at once (`TASKS_MAX`), rollouts included.
- **Model and effort.** Name them when you add a task (*"… with Opus, effort high"*) and its session runs with them, also when it's started again: `--model <model>` (an alias such as `opus`, or a full name such as `claude-opus-5-6`) and `--effort <level>` (`low`, `medium`, `high`, `xhigh` or `max`). Without them a task gets Claude Code's defaults. `rc.sh task edit` changes them; for a session that's running, that counts from its next start.
- **After a restart** of the container, a task that was running shows as `stopped`. Starting it again goes on with the same conversation.
- **Questions before the start.** Claude Code asks some things before a session is in the app. A task's session doesn't get the one about MCP servers in the repo's `.mcp.json`: it runs with those you allowed in the project's folder (`claude` there, or its settings), and without the others. If something else holds it up for a minute (`TASK_STARTUP`), the task is marked `stuck`, so the session that waits for it tells you.
- **Tidying up.** A minute after the last message in a done task's session, it closes (a cancelled one's closes at once). One that is still at work or has a question open gets up to an hour. Claude Code then archives it, so it leaves the app's list, and you can still read it among the archived sessions. The task's worktree goes too, unless it has work that isn't committed or pushed. Its branch stays. A task in review stays open until it's done or cancelled, which takes some 250 MB of memory each. A session that is killed outright, for example when the container stops, isn't archived: it stays in the list as offline. Starting a stopped task again uses the same session, also when it was archived. A done one can go on while its session is still open; after that, and for a cancelled one, add a new task.

The queue is in `state/tasks/`, a folder per task. What sessions know about it is in `skills/tasks/SKILL.md`, and what a task's session is told is in `claude-task.md` (a rollout's: `claude-rollout.md`).

### Rollouts

A task's worktree has no gitignored files, so a task can't deploy with the tokens in a project's `.env`. A rollout is the kind of task that can: it runs in the project's own folder. No secret is copied or linked anywhere. A task that ends with something to put live queues a rollout with the steps (`rc.sh task add … --rollout`), and `rc.sh task edit <id> "<title>" --rollout` makes one of a task that's in the queue already.

**Rollouts start by themselves only in the projects you name.** Put a project's folder name on a line of its own in `state/rollouts`, or ask a session to. Take it out to turn that off. In every other project, a rollout waits until you start it, like any task.

- **When it starts.** Once every task it comes after is done; a rollout that a task queues always comes after that task. The supervisor starts it within a minute or so.
- **When it can't,** it's tried again every minute, and `rc.sh task list` says why it waits: too many tasks run (a rollout counts towards `TASKS_MAX`; one that waits for your answer doesn't), another rollout of the project isn't finished, or the folder isn't ready.
- **Starting is not approval.** The session is told to get your go, in that session, before each change to something live, and to change no code. That is an instruction, not a lock: the project's own `CLAUDE.md` and permission rules apply as always, so put what must never run unasked there.
- **The folder first.** It has to be on the branch to roll out (the one the task's pull request went to, `--base`, or the default branch), without local changes or commits that aren't on origin, also in its submodules. Then it's moved forward to origin, with its submodules. Nothing is stashed, reset or overwritten: if any of that isn't so, the rollout waits.
- **Other sessions in that folder.** Tasks have worktrees, so they aren't in the way, and there's never more than one unfinished rollout per folder. A session of the folder's own Remote Control isn't stopped from changing files, though. The rollout checks before each step that the folder is still as it was, and stops to ask when it isn't. Leave the folder alone while one runs.
- **At the end** the folder is clean and on its branch, and nothing in it is removed. `rc.sh task done` says so if it isn't.
- **You hear of it.** The session that waits for the task tells you when its rollout starts, asks for something and ends.
- **No chains.** Only a task marked as a rollout can start by itself, a rollout can't queue another, and a task's session can't turn a task into one. After a restart of the container, an unfinished rollout shows as `stopped` and waits for you, as it may be halfway.

## The setup page

While Claude Code isn't logged in, the box has a page on port 4399 for the logins, so nobody needs a terminal. It opens on a new box, and again if the login ends one day. It closes once you finish, half an hour after the Claude login if nobody does, or when `rc.sh login` has done the same.

- **Only for whoever can read the container's log.** Everything on it needs the setup code, which is printed there and is new each time the page opens. Without that, the first person on your network to open the page could connect the box to their own Claude account.
- **It asks before it turns on Remote Control.** Claude Code asks this once itself, but in a window nobody sees.
- **It's plain HTTP**, like DSM's port 5000. Someone who can listen in on your network could take over the page while it's open, so set the box up on a network you trust. Your Claude and GitHub passwords are never typed on it.
- **`SETUP_PORT: "0"`** under `environment:` in the YAML turns it off, and another number moves it.

## How it behaves

- **Restarts.** A Remote Control or service that stops is started again after 5 seconds. One that keeps stopping within a minute (an expired login, say) is retried less often, up to every 5 minutes, and `rc.log` says why. A closed window comes back within 15 seconds.
- **Updates.** Every hour, the supervisor runs `git pull --ff-only` on this repo. A pull that fails, for example because of uncommitted changes, is logged and skipped. So keep the box's copy clean. A new `rc.sh` with a syntax error isn't run: the supervisor stays on the one it has.
- **Logs.** `state/rc.log` records starts, exits and updates, and keeps its last 1000 lines, as does `state/install.log`. `tmux attach -t rc` shows the live windows (Ctrl-b d to leave).
- **Alerts.** Put a URL in `state/alert-url` to hear when something keeps failing: a Remote Control or service that keeps exiting within a minute, a folder on the list that's gone, or the hourly update failing (for example because of local changes, or a submodule that can't be moved). After 15 minutes of that (and at least two failures), the box POSTs a plain-text message to the URL, with a `Title` header, and sends another once it works again. Any webhook works. A URL with `{text}` in it gets the message there instead, URL-encoded, by GET, for a webhook that reads the text from a query parameter (`https://hooks.example/<id>/<event>?tag={text}`), such as a smart-home hub that starts a flow sending it as a push. With [ntfy](https://ntfy.sh), a topic URL like `https://ntfy.sh/<a-long-random-name>` and the ntfy app give you a push on your phone. Keep the URL out of git, as anyone who has it can post to it or read it. A failed send is retried every 5 minutes.
- **Trust.** Supervised folders are marked as trusted, since nobody is there to answer Claude Code's trust question. For a worktree, so is the repo it belongs to.
- **Folder names** may use letters, digits, `.`, `_` and `-`, and must be unique.

### Settings for every session

These files in this repo are applied to the box at every start and after every pull:

- **`claude-settings.json`** is merged into `~/.claude/settings.json`. It starts sessions in **auto mode**: ordinary commands run, risky ones stop for your approval. The box holds a GitHub login, so it never uses `bypassPermissions`. It also sets `CLAUDE_CODE_BRIEF_UPLOAD=1`, an undocumented setting that lets sessions send files to the app. Without it, every file send fails ([claude-code#97301](https://github.com/anthropics/claude-code/issues/97301)). A Claude Code update may break it, and it can go once that issue is fixed.
- **`claude-user.md`** is copied to `~/.claude/CLAUDE.md`, the instructions every session reads. It has sessions ask questions as tappable choices, with everything needed to answer inside the dialog. Edit the file in the repo, because a change made only to the copy is overwritten.

- **`skills/<name>/SKILL.md`** is copied to `~/.claude/skills`, so every session has the skill. `tasks` runs the queue.

Open sessions pick up changes when they restart.

### Tools on the box

- **Python** with Pillow.
- **knip** (unused files, exports and dependencies) and **jscpd** (copy-pasted code), for any JavaScript or TypeScript repo. Many NAS CPUs lack AVX2, which crashes knip's native parser ("Illegal instruction"). On those, `rc.sh` swaps in its WebAssembly build. Node's warning that WASI is experimental is harmless.
- **Chromium**, opt-in, because it is a large download. Add the line `chromium` to `state/extras`. This installs Playwright's headless Chromium with its libraries and common fonts. It's on the PATH as `chromium`, a link to the `chromium-render` wrapper, so scripts written for Chrome or Edge work with it. Text renders differently on Linux, so images match each other but not images made on Windows or macOS.

Install output goes to `state/install.log`.

### GitHub

The setup page and `rc.sh login` log in the GitHub CLI (`gh`) with the scopes `repo`, `workflow`, `read:org` and `gist`, and make it git's credential for github.com. Skipped it? Ask a session in the buildbox folder to log in to GitHub: it gives you a code to enter. Sessions can then push and open pull requests. Commits are authored as `Claude <noreply@anthropic.com>` unless git already has a name.

The login doesn't expire. `gh auth status` shows it. To log in again, run `gh auth logout`, then `rc.sh login`. To cut the box off, revoke the GitHub CLI on GitHub (Settings → Applications → Authorized OAuth Apps).

### Security

The box runs everything as root, in auto mode, next to a GitHub login. Know what that means before you set one up:

- **Updates run new code as root.** Without a settings folder of your own, the hourly update pulls this repo's `main` and the supervisor restarts on the new `rc.sh`. Whoever can push to that branch can run code on your box. To decide yourself when buildbox changes, use a settings folder (below), which pins this repo to a commit, or point the box at a fork, or set `UPDATE_EVERY=0`.
- **A cloned repo is trusted.** `rc.sh clone` runs the repo's `.buildbox/setup.sh` (or `npm ci`, with its install scripts), marks the folder trusted, so hooks in its `.claude/settings.json` run without asking, and keeps its `.buildbox/serve.sh` running. Clone only repos you'd run on your own machine.
- **The GitHub login reaches every repo you can.** A session misled by text it reads (a web page, an issue, a file in a repo) could push to any of them. For a smaller reach, log `gh` in with a fine-grained token limited to the repos the box works on (`gh auth login --with-token`), and leave out workflow access unless you need it.
- **Services have no login.** Ports 4300-4399 are published on all the NAS's addresses, and Docker's published ports can bypass the NAS's own firewall. Keep them off the internet (no port forwarding on the router) and give a service its own login if your network isn't only yours.
- **The logins are files on the volume.** `home/` in the project folder holds the GitHub token and Claude Code's login. Anyone who can open that shared folder, or a backup or synced copy of it, can read them. Limit who has access to it.
- **Chromium runs without its sandbox** (as root it starts no other way). Render your own pages with it, not untrusted ones.

## A settings folder of your own

This repo's settings are generic. Keep your own (a time zone, instructions, notes about your repos) in a **private repo** that includes this one as a git submodule. That way they're versioned without being published.

```
buildbox-private/          your repo, at /work/buildbox-private
  rc.sh                    entry point: runs buildbox/rc.sh with BOX_CONFIG set
  buildbox/                this repo, as a submodule pinned to a commit
  claude-settings.json     merged over this repo's
  claude-user.md           used instead of this repo's
  claude-task.md           told to every task's session, a rollout's too, after this repo's (say, when it may merge)
  skills/<name>/SKILL.md   skills of your own, for every session
  compose.yaml             the container, starting your rc.sh
  CLAUDE.md, README.md     your notes
  state/                   gitignored: folder list and logs
```

The entry point:

```bash
#!/usr/bin/env bash
here="$(cd "$(dirname "$0")" && pwd)"
[ -x "$here/buildbox/rc.sh" ] || git -C "$here" submodule update --init -q || exit 1
BOX_CONFIG="$here" exec bash "$here/buildbox/rc.sh" "$@"
```

With `BOX_CONFIG` set, your folder becomes the base folder. It holds `state/`, its Remote Control always runs, and the hourly update pulls it. A new version of buildbox reaches your box when you move the submodule to it. If the submodule has local changes, the update leaves it alone and logs that.

Switching a new box over: a private repo can't be cloned before the box is logged in to GitHub. So start with this repo's `compose.yaml`, log in to both, clone your repo, then replace the project's YAML with yours and build.

## Maintenance

- **After a NAS restart**, everything comes back by itself.
- **To re-create the container**, rebuild the project in Container Manager. The logins, repos and state stay on the volume.
- **To move to a new Node version**, stop the project, change the image tag in its YAML, and build. Then run `npm rebuild` in repos with native modules.

## Reference

### Layout

| Path | What |
|---|---|
| `/work` | the volume (`docker/buildbox` on the NAS) |
| `/work/home` | the home folder: logins of Claude Code, git and other tools |
| `/work/buildbox` | this repo, the base folder. Its Remote Control always runs. Its `state/` holds the folder list and logs. |
| `/work/<repo>` | a repo added with `rc.sh clone` |
| `/work/<repo>-<name>` | a worktree added with `rc.sh add` |
| `/work/.tasks/<repo>-<id>` | a task's worktree |

### Environment variables

| Variable | Default | |
|---|---|---|
| `BOX_CONFIG` | this repo | a settings folder of your own |
| `WORK` | `/work` | where repos are cloned |
| `STATE` | `state/` in the base folder | folder list and logs |
| `BOX_HOME` | `/work/home` | the home folder |
| `CLAUDE_BIN` | `claude` | the Claude Code command |
| `TMUX_SESSION` | `rc` | the tmux session |
| `SETUP_PORT` | `4399` | the setup page's port, one that `compose.yaml` publishes; `0` turns the page off |
| `SETUP_IDLE` | `1800` | seconds the setup page stays open after the Claude login when nobody finishes it |
| `SETUP_EVERY` | `60` | seconds between looks whether a failing Remote Control means the login has ended |
| `CHECK_EVERY` | `15` | seconds between checks |
| `UPDATE_EVERY` | `3600` | seconds between pulls; `0` turns them off |
| `HEALTHY_AFTER` | `60` | seconds a run must last to count as up, not a quick exit |
| `ALERT_AFTER` | `900` | seconds something keeps failing before an alert goes out |
| `TASKS_MAX` | `3` | tasks that may run at the same time |
| `ROLLOUT_EVERY` | `60` | seconds between tries to start a rollout that can't start yet |
| `TASK_LINGER` | `60` | seconds a done task's session stays open after its last message |
| `TASK_STARTUP` | `60` | seconds a task's session may take to start before the task is marked stuck |
| `TASK_BUSY` | `3600` | the same for one that is still at work or has a question open |
| `TASK_WAIT` | `7000` | seconds `rc.sh task wait` waits before it ends by itself |
| `INSTALL_EVERY` | `300` | seconds between tries to install tmux, Claude Code and `gh` |
| `EXTRAS_TIMEOUT` | `1800` | seconds the other installs may take together |

## Related projects

By the same maker, and made to work together.

<table>
<tr>
<td width="96"><a href="https://sitekeeper.thomassidor.com/"><img src="website/related/sitekeeper.svg" width="80" alt="sitekeeper"></a></td>
<td><a href="https://sitekeeper.thomassidor.com/"><b>sitekeeper</b></a>: Hosting you can rebuild from git: DNS zones as YAML, one hardened Hetzner server running Caddy, and static sites deployed in atomic releases, all through one command, hostctl.<br><i>A session on the box can deploy a website with sitekeeper's hostctl, straight from the Claude app.</i></td>
</tr>
</table>

## Contributing

### Testing a change

Run `./test.sh` (or `./test.sh clone update` for some of it). It starts `rc.sh` in a scratch folder, with a stand-in `claude` (a script that sleeps), its own tmux server and failing stand-ins for the installers. It checks the supervisor, `clone`, `add`, services, `remove`, the setup page, the backoff, the task queue, rollouts, updates (a new `rc.sh` while windows run, a broken one, a submodule with local changes) and an install that fails at first. It needs tmux, git, node and flock, and takes about three minutes. Started from a session on a box, it restarts itself under `env -i`, so it can't reach the box's own tmux server or folder list. `./test-compose.sh` installs a box for real with Docker, up to the logins; run it on a machine without a container called `buildbox`. GitHub Actions runs both and shellcheck on every pull request, the tests in three parts side by side (`./test.sh 1/3` is the first).

Add a test for a change to `rc.sh`: a `test_<name>` function in `test.sh`, and its name in one of the `PARTS` at the end (the shortest one, so they stay about equally long).

### Website

`website/` is the page at https://buildbox.thomassidor.com: plain HTML and CSS with no build step and nothing inline except a JSON-LD block. Its only script is the privacy-friendly analytics of [tallykeeper](https://github.com/thomassidor/tallykeeper), served by [sitekeeper](https://github.com/thomassidor/sitekeeper), which hosts the site. A change to what buildbox does belongs in both this README and the page.
