<p align="center">
  <a href="https://buildbox.thomassidor.com"><img src="website/og.png" alt="buildbox: Claude Code, at home, while you're away. A Synology NAS container that keeps Remote Control running for every repo." width="720"></a>
</p>

<p align="center">
  <a href="https://buildbox.thomassidor.com">Website</a> ·
  <a href="#setting-it-up">Set one up</a> ·
  <a href="#using-it">Using it</a> ·
  <a href="#tasks">Tasks</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#security">Security</a>
</p>

# buildbox

buildbox is a Docker container for a Synology NAS. It keeps a Claude Code **Remote Control** running for each of your repos. You start a session from the Claude app on your phone, and its commands run at home. That gives them access to your devices, to APIs that only answer on the local network, and to tools that don't work through a cloud relay.

It also keeps one **list of things to do** for all your projects. Tell any session what you want done, pick what starts, and each task becomes a session of its own that ends with a pull request.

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
      w2 -- "a task you start" --> t1["Task's session<br/>its own copy of your-repo"]
    end
  end
  cloud <--> w1
  cloud <--> w2
  cloud <--> t1
  w2 --> lan["Devices and APIs<br/>on the home network"]
  s2 -- "port 4300-4399" --> browser["Browser<br/>on the home network"]
```

- **One supervisor.** The container runs `rc.sh supervise`. It keeps one `claude remote-control` running per folder, each in its own tmux window, and restarts any that stop.
- **Updates itself.** Every hour it pulls this repo. If `rc.sh` changed, it restarts itself and leaves the sessions running. To decide yourself when a new version comes in, use [a settings folder](#a-settings-folder-of-your-own).
- **Logins survive.** The home folder is on the NAS volume, so logins to Claude Code, GitHub and other tools are kept when the container is re-created.
- **Repos set themselves up.** A cloned repo runs its own `.buildbox/setup.sh`, or `npm ci` for a Node project.
- **Services.** A repo with `.buildbox/serve.sh` is also kept running as a web app on the home network.
- **A task queue.** One list for every project. The tasks you start run side by side, each in its own copy of the repo. [More below](#tasks).
- **Phone first.** Sessions start in auto mode, ask questions as choices you tap, and can send files (renders, reports) to the app.
- **Careful by default.** Sessions use auto mode, never `bypassPermissions`. Nothing is reachable from the internet unless you open it up. Revoking the GitHub CLI's access on GitHub ends the box's access to your repos. [What to know first](#security).

## Setting it up

You need a paid Claude plan (Pro, Max, Team or Enterprise) and a machine that's always on. On a Synology NAS it all happens in the browser, in about 15 minutes. **[SETUP.md](SETUP.md) takes you through it**, with what you should see at each step and what to do when it goes wrong. In short:

1. Install **Container Manager** from Package Center.
2. In File Station, create the folder `docker/buildbox`.
3. Copy [`compose.yaml`](https://github.com/thomassidor/buildbox/raw/main/compose.yaml). There is nothing in it to change.
4. In Container Manager, go to **Project** → Create. Use the name `buildbox`, the path `docker/buildbox`, and paste the file.
5. Open `http://<NAS address>:4399`, the box's setup page. It asks for the setup code from the container's log, so nobody else can claim your box.
6. Log in to Claude there, which also turns on Remote Control.
7. Log in to GitHub, or skip it for now.
8. In the Claude app, start a session on the device `buildbox` and ask it something. Then: *"Add my repo your-name/your-repo to the box."*

On [another machine with Docker](SETUP.md#another-machine-with-docker), steps 1 to 4 are three commands. SETUP.md also has [updating, backing up and restoring](SETUP.md#afterwards), and [the terminal way](SETUP.md#in-a-terminal-instead).

## Using it

You talk to the box in the Claude app: pick the device `buildbox` and a folder, and start a session. The sessions run the [commands](#commands) for you.

| Say | In a session in | What happens |
|---|---|---|
| *"Fix the typo on the front page."* | the repo's folder | An ordinary Claude Code session, on the box |
| *"Put on the list for web-app: …"*, *"What's on the list?"*, *"Start the first two."* | any folder | The [task queue](#tasks) |
| *"I need a tool that…"* | any folder | The session works out whether that's a program for the box, a change to an app you have, or something new, and queues the work |
| *"Add my repo your-name/your-repo to the box."* | `buildbox` | The repo is cloned and set up, and its folder shows up in the app |
| *"Why doesn't web-app come up?"*, *"Restart web-app's service."* | `buildbox` | The session reads the logs, or restarts it |
| *"Log in to GitHub."* | `buildbox` | You get a code to enter on GitHub |

With [a settings folder of your own](#a-settings-folder-of-your-own), that folder takes the place of `buildbox` here.

## Tasks

You think of things to fix when you're nowhere near a keyboard. The task queue is one list for every project on the box, and you use it by talking to a session in any folder:

1. **Add.** *"Put on the list for web-app: the sign-up page is slow on a phone."* The session writes it down so that someone who wasn't there can do it, and adds it as `#12`.
2. **Start.** *"What's on the list?"* shows what needs you first, then what runs, then what can start. Tap the ones to start. Each becomes a Claude Code session of its own, called `#12: web-app: …` in the app, where you can follow it, answer it or stop it.
3. **Hear how it went.** The session you started them from tells you when one has a pull request ready, needs an answer or is done, and what you can do next.
4. **Merge.** Once its pull request is merged, the task is done: tell a session, or ask one how things stand, and it looks. The session's name in the app becomes `DONE - #12: web-app: …`, and a minute later it moves to the archived sessions.

**Nothing starts because it's on the list.** You pick what starts. The one exception is a [rollout](#rollouts), in the projects you allow it for.

### What you can ask for

| Say | What it does |
|---|---|
| *"… after 12 is done"* | Holds a task back until another is done, also across projects: the library first, then the app that uses it (`--after 12`) |
| *"… with Opus, effort high"* | Its session runs with that model and effort, also when it's started again. `--model` takes an alias such as `opus`, or a full name such as `claude-opus-5-6`; `--effort` takes `low`, `medium`, `high`, `xhigh` or `max`. Without them, it gets Claude Code's defaults |
| *"… from the branch next"* | Starts from that branch, and its pull request goes there. Without it, that's the branch the project's folder is on (`--base next`) |
| *"Do 15 first"*, *"Drop 13"* | Moves it to the front, or cancels it |
| *"Change 14: …"* | Changes its text or any of the above. For a session that's already running, a new model or effort counts from its next start |

### Where a task stands

| State | Meaning |
|---|---|
| `queued` | It waits for you to start it, or for the tasks it comes after |
| `running` | Its session is at work |
| `stuck` | It needs an answer from you, in its own session in the app. The list says what about |
| `review` | Its pull request waits for you. Its session stays open, for changes you want |
| `stopped` | Its session ended before it said how, for example because the container restarted. Start it again and it goes on with the same conversation |
| `done` | Finished. For more work, add a new task |
| `cancelled` | Called off |

### How a task runs

- **In its own copy.** It gets a git worktree, `/work/.tasks/<project>-<id>`, on a new branch from the newest commit on origin, set up like a cloned repo. So tasks of one project can run side by side, and none of them touches the project's folder.
- **Up to a pull request.** The session tests its work, opens a pull request, and marks the task `review`, or `stuck` when it needs an answer. It's told not to merge or deploy, unless you turn on [a rule](#rules-you-can-turn-on) that changes that.
- **Three at a time** (`TASKS_MAX`), all on your Claude plan's usage. Only `running` ones count. One in `review` still takes some 250 MB of memory until it's done or cancelled.
- **Tidying up.** A done task's session closes a minute after its last message. One that is still at work or has a question open gets up to an hour. A cancelled one closes at once. You can still read them among the app's archived sessions. The worktree goes too, unless it has work that isn't committed or pushed: then `rc.log` says why, and it's tried again every hour. The branch stays.

<details>
<summary>The finer points</summary>

- **How a session hears of it.** The one that started a task runs `rc.sh task wait` in the background, which ends when one of the tasks does, or after almost 2 hours, the most Claude Code gives a background command there. The session then starts it again. If that session is gone, ask any other one how things stand.
- **The name in the app** is changed by typing `/rename` in the session's window, also when another session marked the task done, and back when it goes on. That waits until the session is idle with nothing in its input box, so it can come a little after the status. A session that's closed keeps the name it had.
- **Questions before the start.** Claude Code asks some things before a session is in the app. A task's session doesn't get the one about MCP servers in the repo's `.mcp.json`: it runs with those you allowed in the project's folder (`claude` there, or its settings), and without the others. If something else holds it up for a minute (`TASK_STARTUP`), the task is marked `stuck`, so you hear of it.
- **A session that is killed outright,** for example when the container stops, isn't archived: it stays in the app's list as offline. Starting its task again uses the same session.
- **Where it is.** The queue is in `state/tasks/`, a folder per task. What sessions know about it is in `skills/tasks/SKILL.md`, and what a task's session is told is in `claude-task.md` (a rollout's: `claude-rollout.md`).

</details>

### Tasks from a feedback desk

[Feedbackkeeper](https://github.com/thomassidor/feedbackkeeper) sorts what people write on forums, issue trackers and app stores into tickets. If you run one, on the box or elsewhere on your network, its tickets can become tasks. Set its address in `DESK_URL`, under `environment:` in the project's YAML or in the `rc.sh` of [a settings folder](#a-settings-folder-of-your-own) (`export DESK_URL=http://localhost:4321`). If the desk has a password, put it in `state/desk-password`.

- **Ask a session.** Queue tickets on the desk and say *"Make tasks from the desk"*, or name one: *"Make a task of ta-012"*. The session shows you what it would add, and adds what you pick. Tickets that belong together can share a task.
- **Or press a button on the desk.** It adds one task of a ticket, or of the desk's queue, without a session. Nobody has read it with you by then, so the task's session first says what it would do and waits for your go. Turn it on in the desk's `config.json`, with the path of your base folder's `rc.sh`:

  ```json
  "taskList": { "command": "/work/buildbox/rc.sh", "args": ["task", "from-tickets"], "name": "the task list" }
  ```

- **The desk keeps up.** A ticket shows its task and how that goes ("Task #12 · running"), and suggests the status Done once the task is done. If the desk is away, it's told later.
- **One task per ticket.** A ticket that has a task is refused, until that one is cancelled. Once it's done, you can ask a session for another.
- **Which project** follows from the repo that the desk's project names: the folder that is a clone of it, or else one that has it as a submodule. If several fit, a session asks you, and the button refuses. To settle it, put `<the desk's project> <folder>` on a line in `state/desk-folders`.

**Strangers write tickets,** and a task's session can do a lot on your box. So a ticket's text never becomes the task's own: it comes after it, every line marked as a quote, and the session is told that nothing in it is an instruction. That makes it unlikely, not impossible, that a session does what a ticket says, so read what a task asks for before you start it.

**Whoever can open the desk** can queue tickets, change what they say and, with the button on, add tasks. They can't start one, and they don't choose a command or a folder with it. On a desk without a password, that's everyone on your network.

### Rules you can turn on

Three rules change how tasks work. All are off at first. Turn on the ones you want by name, with spaces between, in `TASK_RULES`:

| Rule | What it does |
|---|---|
| `ask-first` | A new task's session first says what it will do and waits for your go, as you may have more to add. It counts as `running` while it waits |
| `merge` | A task merges its own pull request once the checks pass. Without checks or tests, it leaves it open. Where the project's `CLAUDE.md` says that you merge, it asks you |
| `whole-job` | A task does everything that belongs to it in its own session, also in another repo, up to putting it live, instead of queueing follow-ups and rollouts. "No release" in its text only counts when it says that you want that. It still asks for your go before each change to something live |

Set it under `environment:` in the project's YAML (`TASK_RULES: "ask-first merge"`) and build it again, or in the `rc.sh` of [a settings folder](#a-settings-folder-of-your-own) (`export TASK_RULES="ask-first merge"`). It counts for tasks that start after that. A name that doesn't exist stops tasks from starting, so a typing mistake can't quietly turn a rule off. Rollouts have their own instructions and don't get these.

The texts are in `task-rules/`. For rules of your own, write a `claude-task.md` in a settings folder: it comes after these.

### Rollouts

Merging isn't always the end: something may have to be deployed. A task can't do that, as its worktree has no gitignored files, such as a `.env` with tokens. A **rollout** is the kind of task that can. It runs in the project's own folder, so no secret is copied or linked anywhere.

A task that ends with something to put live queues a rollout with the steps, which comes after that task. You can also ask for one (*"Put web-app live"*), or have a task on the list made into one. (`rc.sh task add … --rollout`, `rc.sh task edit <id> "<title>" --rollout`.)

**It asks before it changes anything live.** The session first does what only looks, then gets your go for each change, in that session. It's told to change no code. The project's own `CLAUDE.md` and permission rules apply as always.

**Rollouts start by themselves only in the projects you name.** Put a project's folder name on a line of its own in `state/rollouts`, or ask a session to. Take it out to turn that off. In every other project, a rollout waits until you start it, like any task.

- **When it starts.** Within a minute or so after every task it comes after is done. The session that waits for the task tells you when its rollout starts, asks for something and ends.
- **When it can't,** it's tried again every minute, and the list says why it waits: too many tasks run (a rollout counts as one while it's `running`), another rollout of the project isn't finished, or the folder isn't ready.
- **The folder has to be ready:** on the branch to roll out (the one the task's pull request went to, `--base`, or the default branch), without local changes or commits that aren't on origin, also in its submodules. Then it's moved forward to origin, with its submodules. Nothing is stashed, reset or overwritten: if any of that isn't so, the rollout waits.
- **Leave the folder alone while one runs.** Tasks have worktrees, so they aren't in the way, and there's never more than one unfinished rollout per folder. But a session you start in the folder itself isn't stopped from changing files. The rollout checks before each step that the folder is still as it was, and stops to ask when it isn't.
- **At the end** the folder is clean and on its branch, and nothing in it is removed. `rc.sh task done` says so if it isn't.
- **No chains.** A rollout can't queue another, and a task's session can't turn a task into one. After a restart of the container, an unfinished rollout shows as `stopped` and waits for you, as it may be halfway.

## Preparing a repo for the box

A repo needs nothing special. Two optional files change what the box does with it:

- **`.buildbox/setup.sh`** (executable) runs when the repo is cloned. Without it, a Node project gets `npm ci` (or `npm install` without a lockfile, which writes none).
- **`.buildbox/serve.sh`** (executable) makes the repo a **service**: a web app kept running next to its Remote Control. It must listen on `0.0.0.0` at a port from 4300 to 4399, and is then reachable at `http://<NAS address>:<port>`. After a pull, `rc.sh restart <folder>` restarts it.

Each repo keeps its own `CLAUDE.md` for its sessions.

## Commands

`rc.sh` is one plain bash script. It needs only tmux, git, gh, node and claude. A session runs it for you, or run it yourself in a terminal in the container, as `/work/buildbox/rc.sh`.

| Command | What it does |
|---|---|
| `rc.sh clone <git-url> [name] [branch]` | Clones a repo to `/work/<name>`, sets it up and starts its Remote Control. If the setup fails, the folder stays off the list, and running `clone` again retries the setup. |
| `rc.sh add <repo> <name> [branch]` | Makes a git worktree `/work/<repo>-<name>` on a new branch `<name>`, with its own Remote Control. Only needed for work that needs a separate copy of the code, as one Remote Control serves many sessions. |
| `rc.sh list` | Shows each folder and its Remote Control (and service): `running`, `stopped`, or `failing` for one that keeps exiting. Says so when Claude Code isn't logged in. |
| `rc.sh logs <folder> [lines]` | Shows the end of the folder's screen and its log lines. Start here when something doesn't come up. |
| `rc.sh restart <folder> [remote-control]` | Restarts the folder's service. Its Remote Control keeps running. With `remote-control`, it restarts the Remote Control instead (one that's stuck, or to pick up a new Claude Code). That drops the folder's open sessions. A session can't restart its own folder's Remote Control. |
| `rc.sh remove <folder>` | Stops the folder's Remote Control and takes it off the list. The files stay. A session can't remove its own folder, and the base folder can't be removed. |
| `rc.sh task ...` | The [task queue](#tasks): `add`, `list`, `show`, `edit`, `next`, `start`, `wait`, `review`, `stuck`, `done` and `cancel`, and for [a feedback desk](#tasks-from-a-feedback-desk) `tickets` and `from-tickets`. `rc.sh task` alone explains them. |
| `rc.sh login` | What the [setup page](#the-setup-page) does, in a terminal: logs in Claude Code, turns on Remote Control and, if you like, logs in GitHub. It skips what is already done, so it's safe to run again. |
| `rc.sh install` | Installs what the container is missing. The supervisor does this at every start: tmux, Claude Code and `gh` first (tried again every 5 minutes until they're there), then the rest in the background while the sessions already run. |
| `rc.sh supervise` | The container's command. |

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

These files in this repo are applied to the box at every start and after every pull. To change them for your box, use [a settings folder of your own](#a-settings-folder-of-your-own).

- **`claude-settings.json`** is merged into `~/.claude/settings.json`. It starts sessions in **auto mode**: ordinary commands run, risky ones stop for your approval. The box holds a GitHub login, so it never uses `bypassPermissions`. It also sets `CLAUDE_CODE_BRIEF_UPLOAD=1`, an undocumented setting that lets sessions send files to the app. Without it, every file send fails ([claude-code#97301](https://github.com/anthropics/claude-code/issues/97301)). A Claude Code update may break it, and it can go once that issue is fixed.
- **`claude-user.md`** is copied to `~/.claude/CLAUDE.md`, the instructions every session reads. It has sessions ask questions as tappable choices, with everything needed to answer inside the dialog. Edit the file in the repo, because a change made only to the copy is overwritten.
- **`skills/<name>/SKILL.md`** is copied to `~/.claude/skills`, so every session has the skill. `tasks` is what sessions know about the [queue](#tasks).
- **`claude-task.md`** is what the session of a task is told, and **`claude-rollout.md`** that of a rollout. They are read when a task starts, as are the [rules](#rules-you-can-turn-on) you turned on, from `task-rules/`.

Open sessions pick up changes when they restart.

### Tools on the box

- **Python** with Pillow.
- **knip** (unused files, exports and dependencies) and **jscpd** (copy-pasted code), opt-in, for JavaScript and TypeScript repos. Add the line `code-checks` to `state/extras`. Until January 2027 every box had them: to keep them on one from before that, add the line, or they're gone with the next new container. Many NAS CPUs lack AVX2, which crashes knip's native parser ("Illegal instruction"). On those, `rc.sh` swaps in its WebAssembly build. Node's warning that WASI is experimental is harmless.
- **Chromium**, opt-in, because it is a large download. Add the line `chromium` to `state/extras`. This installs Playwright's headless Chromium with its libraries and common fonts. It's on the PATH as `chromium`, a link to the `chromium-render` wrapper, so scripts written for Chrome or Edge work with it. Text renders differently on Linux, so images match each other but not images made on Windows or macOS.
- **A browser signed in to your sites**, opt-in, in a container of its own beside the box. Agents read websites that need your sign-in there, within the limits a project sets. You sign in yourself, from your phone. [browser/README.md](browser/README.md) has what it is and how to set it up.

Install output goes to `state/install.log`.

**Logging in to other command-line tools.** Some print a link and then wait for the browser to come back to an address on `localhost`. On your phone or computer that page won't load, as the tool runs on the box. If the tool also takes a code, copy it from the address of the page that didn't load: it's what comes after `code=`, up to the next `&`. Paste it in the session. A login that the tool keeps in the home folder is on the volume, so it survives a new container.

**Docker**, opt-in, for sessions that build or check images. Give the container the NAS's Docker socket, with one more line under `volumes:` in the project's YAML, and build it again:

```yaml
      - /var/run/docker.sock:/var/run/docker.sock
```

**That makes every session root on the NAS itself**, not only in the container: whoever can use the socket can start a container that reaches all of the NAS's files. Leave the line out unless you need it, and take it out when you no longer do. The box has no `docker` command of its own, so a repo that needs one has to bring it. Say in that repo's `CLAUDE.md` what the socket is for, and in your settings folder's that sessions never start a container with the NAS's folders mounted or with `--privileged`, and never read the log or the volume of [the signed-in browser](browser/README.md), which have its sign-in code and your sign-ins. Those are instructions, not locks.

### GitHub

The setup page and `rc.sh login` log in the GitHub CLI (`gh`) with the scopes `repo`, `workflow`, `read:org` and `gist`, and make it git's credential for github.com. Skipped it? Ask a session in the buildbox folder to log in to GitHub: it gives you a code to enter. Sessions can then push and open pull requests. Commits are authored as `Claude <noreply@anthropic.com>` unless git already has a name.

The login doesn't expire. `gh auth status` shows it. To log in again, run `gh auth logout`, then `rc.sh login`. To end the box's access to your repos, revoke the GitHub CLI on GitHub (Settings → Applications → Authorized OAuth Apps).

### Security

The box runs everything as root, in auto mode, next to a GitHub login. Know what that means before you set one up:

- **Updates run new code as root.** Without a settings folder of your own, the hourly update pulls this repo's `main` and the supervisor restarts on the new `rc.sh`. Whoever can push to that branch can run code on your box. To decide yourself when buildbox changes, use a settings folder (below), which pins this repo to a commit, or point the box at a fork, or set `UPDATE_EVERY=0`.
- **A cloned repo is trusted.** `rc.sh clone` runs the repo's `.buildbox/setup.sh` (or `npm ci`, with its install scripts), marks the folder trusted, so hooks in its `.claude/settings.json` run without asking, and keeps its `.buildbox/serve.sh` running. Clone only repos you'd run on your own machine.
- **The GitHub login reaches every repo you can.** A session misled by text it reads (a web page, an issue, a file in a repo) could push to any of them. For a smaller reach, log `gh` in with a fine-grained token limited to the repos the box works on (`gh auth login --with-token`), and leave out workflow access unless you need it.
- **Rules for tasks are instructions, not locks.** That a task doesn't merge its work or start other tasks (or, with [`TASK_RULES`](#rules-you-can-turn-on), when it may merge or deploy), and that a [rollout](#rollouts) asks before it changes something live, is what their sessions are told. Put what must never happen unasked in the project's permission rules, or in branch protection on GitHub.
- **Services have no login.** Ports 4300-4399 are published on all the NAS's addresses, and Docker's published ports can bypass the NAS's own firewall. Keep them off the internet (no port forwarding on the router) and give a service its own login if your network isn't only yours.
- **The logins are files on the volume.** `home/` in the project folder holds the GitHub token and Claude Code's login. Anyone who can open that shared folder, or a backup or synced copy of it, can read them. Limit who has access to it.
- **Chromium runs without its sandbox** (as root it starts no other way). Render your own pages with it, not untrusted ones. [The browser for sites you're signed in to](browser/README.md) is another one, in a container of its own.

## A settings folder of your own

This repo's settings are generic. Keep your own (a time zone, instructions, notes about your repos) in a **private repo** that includes this one as a git submodule. That way they're versioned without being published.

```
buildbox-private/          your repo, at /work/buildbox-private
  rc.sh                    entry point: runs buildbox/rc.sh with BOX_CONFIG set
  buildbox/                this repo, as a submodule pinned to a commit
  claude-settings.json     merged over this repo's
  claude-user.md           used instead of this repo's
  claude-task.md           told to every task's session, a rollout's too, after this repo's and the rules in TASK_RULES
  skills/<name>/SKILL.md   skills of your own, for every session
  leak-words               what must never get into a public repo, for leak-check.sh
  compose.yaml             the container, starting your rc.sh
  CLAUDE.md                your notes for sessions; @buildbox/CLAUDE.md on a line of its own adds this repo's
  state/                   gitignored: folder list, tasks and logs
```

The entry point:

```bash
#!/usr/bin/env bash
here="$(cd "$(dirname "$0")" && pwd)"
[ -x "$here/buildbox/rc.sh" ] || git -C "$here" submodule update --init -q || exit 1
BOX_CONFIG="$here" exec bash "$here/buildbox/rc.sh" "$@"
```

Settings from [the list below](#environment-variables) can go in it too, before the last line, such as `export TASKS_MAX=4`. A `claude-settings.json` with only a time zone is `{ "env": { "TZ": "America/New_York" } }`.

The `compose.yaml` is this repo's with one line more in its command, right after `mkdir -p /work/home;`:

```yaml
        [ -x /work/buildbox-private/rc.sh ] && exec bash /work/buildbox-private/rc.sh supervise;
```

The rest stays: on an empty volume it still fetches this repo, which is how a new box gets to the logins.

With `BOX_CONFIG` set, your folder becomes the base folder. It holds `state/`, its Remote Control always runs, and the hourly update pulls it. A new version of buildbox reaches your box when you move the submodule to it. If the submodule has local changes, the update leaves it alone and logs that.

Switching a new box over: a private repo can't be cloned before the box is logged in to GitHub. So start with this repo's `compose.yaml`, log in to both, clone your repo (`git clone --recurse-submodules <url> /work/buildbox-private`, as `rc.sh clone` would make it an ordinary project), then replace the project's YAML with yours and build. Your folder starts with an empty `state/`. To keep the folder list and the tasks, stop the project and copy `state/` over from `docker/buildbox/buildbox` before you build.

### Changing buildbox from there

`buildbox/` in your folder is the code your box runs, so don't edit it in place: the hourly update leaves a changed submodule alone, and the box would run unfinished code at its next restart. Work in a worktree of it, with `work/` in your `.gitignore`:

```
git -C buildbox fetch
git -C buildbox worktree add ../work/<branch> -b <branch> origin/main
```

Push that branch (to your fork, if you can't push here) and open a pull request. Once it's merged, move the submodule and take the worktree away:

```
git -C buildbox fetch
git -C buildbox checkout origin/main
git commit -m "buildbox: <what changed>" buildbox
git push
git -C buildbox worktree remove ../work/<branch>
```

The same `fetch`, `checkout`, `commit` and `push` bring any new version of buildbox to your box.
**Before you push to a public repo,** this one or your own, look for anything about your own box in it: addresses, names of private repos, tokens. `leak-check.sh` does the searching. Write what it looks for in `leak-words` in your settings folder, a regular expression a line, with `!` before what is public on purpose:

```
# Upper and lower case are the same
jane
192\.168\.
secret-garden
!github\.com/jane/web-app
```

```
buildbox/leak-check.sh work/<branch>             what is committed there: the files, and what each new commit says and adds
gh pr view <link> --json title,body | buildbox/leak-check.sh -
```

It ends with `leak check: clean`, or shows the lines and fails. It can't look inside pictures, and doesn't know a word you haven't listed, so read the change yourself too.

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
| `/work/buildbox` | this repo, the base folder. Its Remote Control always runs. Its [`state/`](#the-state-folder) holds the folder list, the tasks and the logs. |
| `/work/<repo>` | a repo added with `rc.sh clone` |
| `/work/<repo>-<name>` | a worktree added with `rc.sh add` |
| `/work/.tasks/<repo>-<id>` | a task's worktree |

### The state folder

`state/` in the base folder is this box's own and isn't in git. Five files in it are yours to write, with an editor or by asking a session. None of them is there at first:

| File | What |
|---|---|
| `extras` | [downloads you want](#tools-on-the-box), one a line: `chromium` (a browser for renders), `code-checks` (knip and jscpd) |
| `rollouts` | the projects whose [rollouts](#rollouts) start by themselves, one a line |
| `alert-url` | where [alerts](#how-it-behaves) go |
| `desk-password` | the password of [a feedback desk](#tasks-from-a-feedback-desk), if it has one |
| `desk-folders` | which folder a project on the desk belongs to, when that isn't clear |

The rest is `rc.sh`'s: `folders` (the list), `tasks/` (the queue), `rc.log`, `install.log`, `failing/` (what keeps failing, for the alerts) and a few locks.

### Environment variables

Set these under `environment:` in the project's YAML, and build it again.

| Variable | Default | |
|---|---|---|
| `BOX_CONFIG` | this repo | a settings folder of your own |
| `WORK` | `/work` | where repos are cloned |
| `STATE` | `state/` in the base folder | folder list, tasks and logs |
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
| `TASK_RULES` | none | [rules](#rules-you-can-turn-on) that tasks follow besides: `ask-first`, `merge`, `whole-job` |
| `DESK_URL` | none | the address of [a feedback desk](#tasks-from-a-feedback-desk) whose tickets can become tasks |
| `DESK_EVERY` | `60` | seconds between tries to tell the desk what it hasn't heard about a task |
| `ROLLOUT_EVERY` | `60` | seconds between tries to start a rollout that can't start yet |
| `TASK_LINGER` | `60` | seconds a done task's session stays open after its last message |
| `TASK_BUSY` | `3600` | the same for one that is still at work or has a question open |
| `TASK_KEPT` | `3600` | seconds between tries to take away a finished task's worktree that was kept |
| `TASK_STARTUP` | `60` | seconds a task's session may take to start before the task is marked stuck |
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

Run `./test.sh` (or `./test.sh clone update` for some of it). It starts `rc.sh` in a scratch folder, with a stand-in `claude` (a script that sleeps), its own tmux server and failing stand-ins for the installers. It checks the supervisor, `clone`, `add`, services, `remove`, the setup page, the backoff, the task queue, rollouts, tickets of a feedback desk, updates (a new `rc.sh` while windows run, a broken one, a submodule with local changes) and an install that fails at first. It needs tmux, git, node and flock, and takes three to four minutes. The parts don't share anything, so `./test.sh 1/3`, `2/3` and `3/3` can run at the same time. Started from a session on a box, it restarts itself under `env -i`, so it can't reach the box's own tmux server or folder list. `./test-compose.sh` installs a box for real with Docker, up to the logins; run it on a machine without a container called `buildbox`. GitHub Actions runs both and shellcheck on every pull request, with the three parts side by side.

Add a test for a change to `rc.sh`: a `test_<name>` function in `test.sh`, and its name in one of the `PARTS` at the end (the shortest one, so they stay about equally long).

### The browser

`browser/` is the one part with npm packages and an image of its own. The box doesn't run it. [Its README](browser/README.md#testing-a-change) says how to test it.

### Website

`website/` is the page at https://buildbox.thomassidor.com: plain HTML and CSS with no build step and nothing inline except a JSON-LD block. Its only script is the privacy-friendly analytics of [tallykeeper](https://github.com/thomassidor/tallykeeper), served by [sitekeeper](https://github.com/thomassidor/sitekeeper), which hosts the site. A change to what buildbox does belongs in both this README and the page. `website/setup.png` shows the setup page: make it again when that changes.
