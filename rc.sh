#!/usr/bin/env bash
# The NAS build box's Remote Control sessions (see README.md).
#
#   rc.sh supervise                       the container's command: keeps a `claude remote-control`
#                                         running in tmux for this folder and every one on the list
#   rc.sh clone <git-url> [name] [branch] clones a repo to /work/<name> (default: the repo's name),
#                                         sets it up and starts its Remote Control (again for a folder
#                                         that's there but not on the list: a setup that failed)
#   rc.sh add <repo> <name> [branch]      a git worktree /work/<repo>-<name> of /work/<repo>, on a
#                                         new branch <name> from origin/<branch> (default: the
#                                         repo's current branch), set up, with its Remote Control
#   rc.sh remove <folder>                 stops a folder's Remote Control and takes it off the list
#                                         (the folder stays; this one can't be removed)
#   rc.sh list                            the folders and whether each one's Remote Control runs
#   rc.sh logs <folder> [lines]           the end of a folder's Remote Control screen (and its service's)
#                                         and its log lines
#   rc.sh restart <folder> [remote-control]
#                                         restarts a folder's service, or its Remote Control (which
#                                         drops its sessions; not the one of the session asking)
#   rc.sh login                           logs Claude Code and the GitHub CLI in (what isn't already),
#                                         has git use gh's login and sets git's name: a new box's one step
#   rc.sh install                         installs what the container lacks: tmux, Claude Code, the
#                                         GitHub CLI (gh), python (python-is-python3, Pillow), knip and
#                                         jscpd (dead code, copy-paste), and what state/extras lists
#                                         (`chromium`: a browser for renders, also on the PATH)
#
# One `claude remote-control` serves every session in its folder, so a worktree is only for
# work that needs its own copy of the code. Setting up a folder runs its .buildbox/setup.sh
# if it has one, else `npm ci` (or `npm install` without a lockfile) for a Node project. A folder
# with an executable .buildbox/serve.sh has a service too: that script, kept running in a window
# of its own (<folder>~serve), e.g. a web app on a port compose.yaml publishes (4300-4399).
#
# BOX_CONFIG names a settings folder of your own, a private repo with this one as a submodule (its
# rc.sh sets it; README.md's "A settings folder of your own"). It is the base folder, with state/,
# and its claude-settings.json and claude-user.md go over this repo's. Without it, this folder is.
set -u

# No command (or an unknown one): only the help, before anything touches the disk.
help() { awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"; }

case "${1:-}" in
  supervise|run|serve|clone|add|remove|restart|list|logs|login|install) ;;
  *) help; exit 1 ;;
esac

BOX="$(cd "$(dirname "$0")" && pwd)"            # this repo: the code
CONFIG="$(cd "${BOX_CONFIG:-$BOX}" && pwd)" || exit 1   # the base folder: state/ and the settings
export BOX_CONFIG="$CONFIG"
WORK="${WORK:-/work}"
STATE="${STATE:-$CONFIG/state}"
LIST="$STATE/folders"
CLAUDE_BIN="${CLAUDE_BIN:-claude}"
TMUX_SESSION="${TMUX_SESSION:-rc}"
CHECK_EVERY="${CHECK_EVERY:-15}"
UPDATE_EVERY="${UPDATE_EVERY:-3600}"   # seconds between pulls of this repo; 0 turns them off
HEALTHY_AFTER="${HEALTHY_AFTER:-60}"   # seconds a run must last to count as up, not a quick exit
ALERT_AFTER="${ALERT_AFTER:-900}"      # seconds something keeps failing before an alert goes out
BOX_HOME="${BOX_HOME:-$WORK/home}"
export TERM="${TERM:-xterm-256color}"

mkdir -p "$STATE"
touch "$LIST"

log() { echo "$(date '+%F %T') $*" | tee -a "$STATE/rc.log" >&2; }
die() { echo "$*" >&2; exit 1; }

# The home folder lives on the volume, so the logins (Claude, git, gh, other CLIs) survive a
# re-created container. The first time, it starts as a copy of the container's own.
if [ "$HOME" != "$BOX_HOME" ]; then
  if [ ! -d "$BOX_HOME" ]; then
    mkdir -p "$BOX_HOME" && cp -a "$HOME/." "$BOX_HOME/" 2>/dev/null
    log "home: $BOX_HOME made from $HOME"
  fi
  export HOME="$BOX_HOME"
fi

# The base folder first, always, then the list.
folders() { echo "$CONFIG"; grep -v '^\s*\(#\|$\)' "$LIST" | grep -vx "$CONFIG"; }

# A window per folder, named after it, and one per service: <folder>~serve (no folder name has a ~).
window() { basename "$1"; }
serve_window() { echo "$(window "$1")~serve"; }
serves() { [ -x "$1/.buildbox/serve.sh" ]; }

# The tmux ID of a window by its name. tmux can't target a name with a dot (app-1.2.0): it reads
# what follows the dot as a pane.
window_id() {
  tmux list-windows -t "$TMUX_SESSION" -F '#{window_id} #{window_name}' 2>/dev/null |
    while read -r id name; do [ "$name" = "$1" ] && echo "$id"; done
}

has_window() {
  tmux has-session -t "$TMUX_SESSION" 2>/dev/null &&
    tmux list-windows -t "$TMUX_SESSION" -F '#{window_name}' | grep -qxF "$1"
}
running() { has_window "$(window "$1")"; }
service_running() { has_window "$(serve_window "$1")"; }

# Claude Code asks whether to trust a folder the first time; a supervised one has
# nobody to answer, so it's marked trusted (the key Claude Code keeps in ~/.claude.json).
trust() {
  node -e '
    const fs = require("fs"), f = require("os").homedir() + "/.claude.json";
    // A file that is there but does not parse (Claude Code halfway through writing it) is left
    // alone: writing {projects} over it would lose the rest. The next start tries again.
    let text = "{}"; try { text = fs.readFileSync(f, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
    const c = JSON.parse(text);
    c.projects ??= {}; c.projects[process.argv[1]] ??= {};
    if (c.projects[process.argv[1]].hasTrustDialogAccepted === true) process.exit();
    c.projects[process.argv[1]].hasTrustDialogAccepted = true;
    fs.writeFileSync(f + ".tmp", JSON.stringify(c, null, 2)); fs.renameSync(f + ".tmp", f);
  ' "$1" 2>/dev/null || log "couldn't mark $1 trusted"
}

# The supervisor and a clone or add run at the same time can both find a folder not running;
# the lock makes the second one see the first one's window, so a folder never gets two.
start() {
  # tmux's server lives on and would keep the lock, so what start_window runs gets it closed.
  ( flock 9 && { running "$1" || start_window "$1" 9>&-; } ) 9>"$STATE/start.lock"
}

start_service() {
  ( flock 9 && { service_running "$1" || start_window "$1" serve 9>&-; } ) 9>"$STATE/start.lock"
}

# A folder's window (`run`: its Remote Control) or its service's (`serve`).
start_window() {
  local dir="$1" what="${2:-run}" name cmd
  if [ "$what" = serve ]; then name="$(serve_window "$dir")"; else name="$(window "$dir")"; fi
  [ -d "$dir" ] || { log "$dir is missing; skipped"; return 1; }
  [ "$what" = run ] && trust "$dir"
  # A tmux window gets the tmux server's environment, not ours, so the settings go along.
  printf -v cmd '%q ' env "HOME=$HOME" "WORK=$WORK" "STATE=$STATE" "BOX_HOME=$BOX_HOME" "BOX_CONFIG=$CONFIG" \
    "CLAUDE_BIN=$CLAUDE_BIN" "TMUX_SESSION=$TMUX_SESSION" "HEALTHY_AFTER=$HEALTHY_AFTER" bash "$BOX/rc.sh" "$what" "$dir"
  if tmux has-session -t "$TMUX_SESSION" 2>/dev/null; then
    tmux new-window -d -t "$TMUX_SESSION" -n "$name" "$cmd"
  else
    tmux new-session -d -s "$TMUX_SESSION" -n "$name" "$cmd"
  fi
  log "$name: started in $dir"
}

# What runs in a folder's window: its Remote Control, started again when it exits; supervise
# brings back the window itself. One that keeps exiting right away (a login that expired, a
# question nobody answers) is retried less and less often, up to every 5 minutes.
run() { keep_running "$1" "$(window "$1")" remote-control "$CLAUDE_BIN" remote-control --spawn=same-dir; }

# A service: the folder's .buildbox/serve.sh, run in the folder and kept running the same way.
serve() { keep_running "$1" "$(serve_window "$1")" serve.sh ./.buildbox/serve.sh; }

keep_running() {
  local dir="$1" name="$2" what="$3" began took code quick=0 wait watcher
  shift 3
  cd "$dir" || exit 1
  while true; do
    began=$SECONDS watcher=""
    # While it's failing, a run that lasts is what ends it (for the alerts), not only its exit.
    if [ -e "$FAILING/$name" ]; then ( sleep "$HEALTHY_AFTER"; working "$name" ) & watcher=$!; fi
    "$@"
    code=$? took=$((SECONDS - began))
    [ -n "$watcher" ] && kill "$watcher" 2>/dev/null
    if [ "$took" -lt "$HEALTHY_AFTER" ]; then quick=$((quick + 1)); failing "$name"; else quick=0; working "$name"; fi
    wait=$((5 << (quick > 6 ? 6 : quick))); [ "$wait" -gt 300 ] && wait=300
    [ "$quick" -le 1 ] && wait=5
    log "$name: $what exited ($code) after ${took}s, restarting in ${wait}s"
    if [ "$quick" -eq 3 ]; then
      [ "$what" = remote-control ] && ! logged_in &&
        log "$name: Claude Code isn't logged in; run rc.sh login in a terminal"
      log "$name: keeps exiting right away; see rc.sh logs $(window "$dir")"
    fi
    sleep "$wait"
  done
}

stop() { stop_window "$(window "$1")"; }
stop_service() { stop_window "$(serve_window "$1")"; }

stop_window() {
  local id
  id="$(window_id "$1")"
  [ -n "$id" ] && tmux kill-window -t "$id" 2>/dev/null && log "$1: stopped"
}

ensure() {
  local dir
  while read -r dir; do
    running "$dir" || start "$dir"
    if serves "$dir"; then service_running "$dir" || start_service "$dir"
    else stop_service "$dir"; fi
  done < <(folders)
}

setup() {
  local dir="$1"
  if [ -x "$dir/.buildbox/setup.sh" ]; then (cd "$dir" && ./.buildbox/setup.sh)
  elif [ -f "$dir/package-lock.json" ]; then (cd "$dir" && npm ci)
  elif [ -f "$dir/package.json" ]; then (cd "$dir" && npm install)
  fi || die "setting up $dir failed"
}

# What the container lacks after it's re-created (the volume keeps the rest). Locked, as a login
# typed into a new container's terminal can come while the supervisor is still installing.
install_missing() {
  ( flock 9 && install_missing_now 9>&- ) 9>"$STATE/install.lock"
}

install_missing_now() {
  command -v tmux >/dev/null || { log "installing tmux"; apt-get update -q && apt-get install -y -q tmux; } ||
    log "installing tmux failed"
  command -v "$CLAUDE_BIN" >/dev/null || { log "installing Claude Code"; npm install -g @anthropic-ai/claude-code; } ||
    log "installing Claude Code failed"
  command -v gh >/dev/null || install_gh || log "installing the GitHub CLI failed"
  # `python` (python -m http.server, scripts that call python) and Pillow for the odd image snippet.
  { command -v python >/dev/null && python3 -c 'import PIL' 2>/dev/null; } ||
    { log "installing python-is-python3 and python3-pil"; apt-get update -q && apt-get install -y -q python-is-python3 python3-pil; } ||
    log "installing python failed"
  code_checks_work || { log "installing knip and jscpd"; install_code_checks >> "$STATE/install.log" 2>&1; } ||
    log "installing knip and jscpd failed; see state/install.log"
  extra chromium && install_chromium
  return 0
}

# The GitHub CLI, from GitHub's apt repository. Its login (~/.config/gh) is on the volume, and
# `gh auth setup-git` has git use it for github.com, so only the program needs installing again.
install_gh() {
  log "installing the GitHub CLI"
  local key=/etc/apt/keyrings/githubcli-archive-keyring.gpg
  mkdir -p /etc/apt/keyrings &&
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o "$key" &&
    echo "deb [arch=$(dpkg --print-architecture) signed-by=$key] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list &&
    apt-get update -q && apt-get install -y -q gh
}

# Code checks for any JS/TS repo: knip (unused files, exports and dependencies) and jscpd (copy-paste).
# knip parses with oxc-parser, whose native build dies with "Illegal instruction" on a CPU without
# AVX2, such as the low-power CPUs in many NAS models. There it gets oxc-parser's WebAssembly build: installed
# globally (with its own dependencies) and linked into knip, and the native build removed, so
# oxc-parser falls back to it by itself. oxc-resolver's native build works, so it stays.
code_checks_work() {
  command -v jscpd >/dev/null && command -v knip >/dev/null &&
    node -e 'require(process.argv[1]).parseSync("a.ts", "const a: number = 1")' \
      "$(npm root -g)/knip/node_modules/oxc-parser" 2>/dev/null
}

install_code_checks() {
  npm install -g knip jscpd || return 1
  grep -qw avx2 /proc/cpuinfo && return 0
  local mods version
  mods="$(npm root -g)/knip/node_modules" &&
    version=$(node -p 'require(process.argv[1]).version' "$mods/oxc-parser/package.json") &&
    npm install -g --force "@oxc-parser/binding-wasm32-wasi@$version" &&
    rm -rf "$mods"/@oxc-parser/binding-linux-x64-* &&
    ln -sfn "$(npm root -g)/@oxc-parser/binding-wasm32-wasi" "$mods/@oxc-parser/binding-wasm32-wasi" &&
    code_checks_work
}

# What state/extras asks for, one word a line (an opt-in, as it downloads a lot from outside).
extra() { grep -qx "$1" "$STATE/extras" 2>/dev/null; }

# chromium: Playwright's Chromium headless shell for renders (chromium-render here), its system libraries
# and the fonts the pages use, and /usr/local/bin/chromium linked to chromium-render. The browser lands in
# ~/.cache on the volume, so a re-created container only needs the libraries, the fonts and the link again.
PLAYWRIGHT_VERSION="${PLAYWRIGHT_VERSION:-1.64.1}"
install_chromium() {
  local fonts=(fonts-roboto fonts-liberation2 fonts-noto-color-emoji) pw=(npx -y "playwright@$PLAYWRIGHT_VERSION")
  # On the PATH as `chromium` too, so a session looking for a browser finds one (not `msedge`: it isn't Edge).
  [ "$(readlink /usr/local/bin/chromium 2>/dev/null)" = "$BOX/chromium-render" ] ||
    ln -sfn "$BOX/chromium-render" /usr/local/bin/chromium || log "linking /usr/local/bin/chromium failed"
  "$BOX/chromium-render" --version >/dev/null 2>&1 && dpkg -s "${fonts[@]}" >/dev/null 2>&1 && return 0
  log "installing Chromium for renders (Playwright $PLAYWRIGHT_VERSION) and fonts"
  if ! { { "${pw[@]}" install chromium-headless-shell && "${pw[@]}" install-deps chromium-headless-shell &&
    apt-get install -y -q "${fonts[@]}"; } >> "$STATE/install.log" 2>&1 &&
    "$BOX/chromium-render" --version >/dev/null 2>&1; }; then
    log "installing Chromium failed; see state/install.log"; return 0
  fi
  log "Chromium: $("$BOX/chromium-render" --version 2>/dev/null)"
}

# claude-user.md is the box's ~/.claude/CLAUDE.md, the instructions of every session in every
# folder: the settings folder's if it has one, else this repo's. It's the original, so a change
# made only to the copy is overwritten.
apply_instructions() {
  local src="$CONFIG/claude-user.md"
  [ -f "$src" ] || src="$BOX/claude-user.md"
  [ -f "$src" ] || return 0
  mkdir -p "$HOME/.claude"
  cmp -s "$src" "$HOME/.claude/CLAUDE.md" && return 0
  cp "$src" "$HOME/.claude/CLAUDE.md" &&
    log "instructions: $HOME/.claude/CLAUDE.md updated from $src"
}

# claude-settings.json here, then the settings folder's, merged into the box's ~/.claude/settings.json
# (objects merged, lists joined, the rest of that file kept), written only when it changes. New
# sessions read it.
apply_settings() {
  local srcs=() out
  [ -f "$BOX/claude-settings.json" ] && srcs+=("$BOX/claude-settings.json")
  [ "$CONFIG" != "$BOX" ] && [ -f "$CONFIG/claude-settings.json" ] && srcs+=("$CONFIG/claude-settings.json")
  [ ${#srcs[@]} -gt 0 ] || return 0
  mkdir -p "$HOME/.claude"
  out="$(node -e '
    const fs = require("fs"), dst = process.argv[1], srcs = process.argv.slice(2);
    let text = "{}"; try { text = fs.readFileSync(dst, "utf8"); } catch {}
    let current; try { current = JSON.parse(text); } catch { console.log("broken"); process.exit(); }
    const isObj = v => v && typeof v === "object" && !Array.isArray(v);
    const merge = (a, b) => {
      for (const [k, v] of Object.entries(b)) {
        if (isObj(v) && isObj(a[k])) merge(a[k], v);
        else if (Array.isArray(v) && Array.isArray(a[k])) a[k] = [...new Set([...a[k], ...v])];
        else a[k] = v;
      }
      return a;
    };
    const after = srcs.reduce((a, src) => merge(a, JSON.parse(fs.readFileSync(src, "utf8"))), JSON.parse(text));
    if (JSON.stringify(current) !== JSON.stringify(after)) {
      fs.writeFileSync(dst, JSON.stringify(after, null, 2) + "\n");
      console.log("changed");
    }
  ' "$HOME/.claude/settings.json" "${srcs[@]}" 2>&1)" || true
  case "$out" in
    changed) log "settings: $HOME/.claude/settings.json updated from ${srcs[*]}" ;;
    broken) log "settings: $HOME/.claude/settings.json isn't valid JSON; left as it is" ;;
    ?*) log "settings: couldn't apply claude-settings.json: $out" ;;
  esac
  return 0
}

# Pulls the base folder's repo (this one, or the settings folder's, which then moves this submodule
# to the commit it pins); a new rc.sh takes over the supervisor (the windows keep running).
update() {
  local before after pin moved=0 sum
  before="$(git -C "$CONFIG" rev-parse HEAD 2>/dev/null)" || return 0
  sum="$(rc_sums)"
  git -C "$CONFIG" pull --ff-only -q >/dev/null 2>&1 ||
    { log "update: pulling $CONFIG failed (local changes?)"; failing "~update"; return 0; }
  after="$(git -C "$CONFIG" rev-parse HEAD)"
  [ "$before" != "$after" ] && log "update: $CONFIG at ${after:0:7}"
  working "~update"
  # Checked every time, so a move skipped for local changes happens once they're gone.
  if [ "$CONFIG" != "$BOX" ]; then
    pin="$(git -C "$CONFIG" rev-parse "HEAD:$(realpath --relative-to="$CONFIG" "$BOX")" 2>/dev/null)"
    if [ -n "$pin" ] && [ "$pin" != "$(git -C "$BOX" rev-parse HEAD 2>/dev/null)" ]; then
      # A session editing the submodule in place would lose its work: then it waits.
      if [ -n "$(git -C "$BOX" status --porcelain 2>/dev/null)" ]; then
        log "update: $BOX has local changes; not moved to ${pin:0:7}"; failing "~update"
      elif git -C "$CONFIG" submodule update --init -q >/dev/null 2>&1; then
        log "update: $BOX at ${pin:0:7}"; moved=1
      else
        log "update: moving $BOX to ${pin:0:7} failed"; failing "~update"
      fi
    fi
  fi
  [ "$before" = "$after" ] && [ "$moved" = 0 ] && return 0
  apply_settings
  apply_instructions
  if [ "$sum" != "$(rc_sums)" ]; then
    log "update: rc.sh changed, supervisor restarting"
    exec bash "$BOX/rc.sh" supervise
  fi
}

# Alerts, when state/alert-url has a URL: a Remote Control or service that keeps exiting within
# HEALTHY_AFTER seconds, or the hourly update that keeps failing, for ALERT_AFTER seconds (and at
# least twice), is sent to it as a plain-text POST (ntfy's Title header for the title), or in the
# URL where it says {text}, and sent
# again once it works. state/failing/<name> gets a line (the time) per failure; a run that lasts or
# a pull that works removes it. <name> is a window's name, or ~update.
FAILING="$STATE/failing"
failing() { mkdir -p "$FAILING" && date +%s >> "$FAILING/$1"; }
working() { rm -f "$FAILING/$1"; }

alert_what() {
  case "$1" in
    "~update") echo "the hourly update of $CONFIG" ;;
    *~serve) echo "${1%~serve}'s service" ;;
    *) echo "$1's Remote Control" ;;
  esac
}

# A URL with {text} in it gets the title and the message there, URL-encoded, by GET (a webhook that
# reads the text from a query parameter, such as ?tag={text}); any other gets them POSTed.
alert_send() {
  local url out text
  url="$(head -n 1 "$STATE/alert-url" 2>/dev/null)"
  if [[ "$url" == *"{text}"* ]]; then
    text="$(node -p 'encodeURIComponent(process.argv[1])' "$1"$'\n'"$2")" || return 1
    out="$(curl -fsS -m 20 -- "${url//\{text\}/$text}" 2>&1 >/dev/null)"
  else
    out="$(curl -fsS -m 20 -H "Title: $1" -H "Content-Type: text/plain; charset=utf-8" \
      --data-binary "$2" -- "$url" 2>&1 >/dev/null)"
  fi || { log "alert: sending failed: $out"; return 1; }
}

check_alerts() {
  [ -s "$STATE/alert-url" ] && [ -d "$FAILING" ] || return 0
  local f name since last now host
  now="$(date +%s)" host="$(hostname 2>/dev/null || echo buildbox)"
  for f in "$FAILING"/*; do
    [ -f "$f" ] || continue
    name="${f##*/}"
    case "$name" in
      *.tried) continue ;;
      *.alerted)
        [ -e "${f%.alerted}" ] && continue
        name="${name%.alerted}"; rm -f "$f"
        alert_send "$host: $(alert_what "$name") works again" "$(alert_what "$name") works again." &&
          log "alert: $name works again, sent"
        continue ;;
    esac
    [ -e "$f.alerted" ] && continue
    since="$(head -n 1 "$f")"
    [ "$(wc -l < "$f")" -ge 2 ] && [ $((now - since)) -ge "$ALERT_AFTER" ] || continue
    # A send that failed is tried again every 5 minutes.
    [ -e "$f.tried" ] && [ $((now - $(stat -c %Y "$f.tried"))) -lt 300 ] && continue
    touch "$f.tried"
    if [ "$name" = "~update" ]; then last="$(grep -F ' update: ' "$STATE/rc.log" | tail -n 1)"
    else last="$(grep -F " $name: " "$STATE/rc.log" | tail -n 1)"; fi
    if alert_send "$host: $(alert_what "$name") keeps failing" \
      "$(alert_what "$name") has failed $(wc -l < "$f") times since $(date -d "@$since" '+%F %H:%M').
Last: ${last#* * }
More: $([ "$name" = "~update" ] && echo "$STATE/rc.log" || echo "rc.sh logs ${name%~serve}")"; then
      mv "$f.tried" "$f.alerted"; log "alert: $name keeps failing, sent"
    fi
  done
}

# rc.sh and the settings folder's (its entry, which runs this one).
rc_sums() { cat "$BOX/rc.sh" "$CONFIG/rc.sh" 2>/dev/null | cksum; }

# rc.log and install.log keep their last 1000 lines.
trim_log() {
  local f
  for f in "$STATE/rc.log" "$STATE/install.log"; do
    [ -f "$f" ] && [ "$(wc -l < "$f")" -gt 2000 ] && tail -n 1000 "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  done
  return 0
}

logged_in() { "$CLAUDE_BIN" auth status >/dev/null 2>&1; }

# The one step a new box needs from someone: the logins, each only when it's missing. Claude Code's
# and gh's each print a link to open and take a code back; both stay in the home folder on the volume.
login() {
  local fresh=0 dir
  if ! { command -v "$CLAUDE_BIN" && command -v gh && command -v tmux; } >/dev/null; then
    echo "installing what's missing first (a minute or two)"; install_missing
  fi
  if logged_in; then echo "Claude Code: logged in"
  else
    echo "== Claude Code: open the link, log in, paste the code back"
    "$CLAUDE_BIN" auth login || die "Claude Code's login failed; run rc.sh login again"
    logged_in || die "Claude Code still isn't logged in; run rc.sh login again"
    fresh=1; log "login: Claude Code logged in"
  fi
  if gh auth status -h github.com >/dev/null 2>&1; then echo "GitHub: logged in"
  else
    echo "== GitHub: enter the code it shows at https://github.com/login/device"
    gh auth login -h github.com -p https -w -s workflow || die "GitHub's login failed; run rc.sh login again"
    log "login: GitHub logged in"
  fi
  gh auth setup-git || die "gh auth setup-git failed"
  git config --global user.name >/dev/null || git config --global user.name Claude
  git config --global user.email >/dev/null || git config --global user.email noreply@anthropic.com
  # The Remote Controls were waiting for the login, up to 5 minutes apart: started again now, so
  # they come up at once. None of them was connected, so no session drops.
  if [ "$fresh" = 1 ]; then
    while read -r dir; do stop "$dir"; done < <(folders)
    if [ -n "$(pgrep -f 'rc\.sh supervise' 2>/dev/null)" ]; then
      echo "the Remote Controls start again within ${CHECK_EVERY}s"
    else
      echo "no supervisor running: the container's command starts it"
    fi
  fi
  echo "== done"
}

# A folder name: no slashes, no leading dot, nothing a shell or tmux would trip on.
plain() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "'$1': letters, digits, . _ - only"; }

# Two folders with one name would share a tmux window.
unique() {
  local dir="$1" other
  while read -r other; do
    [ "$other" != "$dir" ] && [ "$(window "$other")" = "$(window "$dir")" ] &&
      die "$(window "$dir") is already the name of $other"
  done < <(folders)
  return 0
}

# A folder that's there but not on the list is set up (again): a clone or add whose setup failed
# stopped before the list, so running it again retries the setup.
listed() { [ "$1" = "$CONFIG" ] || grep -qxF "$1" "$LIST"; }

supervise_folder() {
  local dir="$1"
  unique "$dir"
  [ "$dir" = "$CONFIG" ] || grep -qxF "$dir" "$LIST" || echo "$dir" >> "$LIST"
  running "$dir" || start "$dir"
  echo "$dir: Remote Control running"
  if serves "$dir"; then service_running "$dir" || start_service "$dir"; echo "$dir: service running"; fi
}

case "${1:-}" in
  supervise)
    trap 'log "supervisor stopped"; exit 0' TERM INT
    log "supervisor started"
    install_missing
    logged_in || log "Claude Code isn't logged in; run rc.sh login in a terminal"
    apply_settings
    apply_instructions
    last_update=-$UPDATE_EVERY
    while true; do
      if [ "$UPDATE_EVERY" -gt 0 ] && [ $((SECONDS - last_update)) -ge "$UPDATE_EVERY" ]; then
        last_update=$SECONDS; update
      fi
      ensure; check_alerts; trim_log
      sleep "$CHECK_EVERY" & wait $!
    done
    ;;
  install)
    install_missing
    ;;
  login)
    login
    ;;
  run)
    run "${2:?usage: rc.sh run <folder>}"
    ;;
  serve)
    serve "${2:?usage: rc.sh serve <folder>}"
    ;;
  restart)
    name="${2:?usage: rc.sh restart <folder> [remote-control]}"
    dir="$WORK/$(basename "$name")"
    [ "$(basename "$name")" = "$(window "$CONFIG")" ] && dir="$CONFIG"
    folders | grep -qx "$dir" || die "$dir isn't on the list"
    case "${3:-}" in
      "")
        serves "$dir" || die "$dir has no executable .buildbox/serve.sh"
        stop_service "$dir"
        start_service "$dir" && echo "$dir: service restarted"
        ;;
      remote-control)
        # A session runs in its folder's window: restarting that would cut the session asking.
        if [ -n "${TMUX_PANE:-}" ] &&
          [ "$(tmux display-message -p -t "$TMUX_PANE" '#{session_name} #{window_name}' 2>/dev/null)" = "$TMUX_SESSION $(window "$dir")" ]; then
          die "$dir is this session's own Remote Control; restart it from another folder's session or a terminal"
        fi
        stop "$dir"
        start "$dir" && echo "$dir: Remote Control restarted (its sessions dropped; open them again in the app)"
        ;;
      *) die "usage: rc.sh restart <folder> [remote-control]" ;;
    esac
    ;;
  clone)
    url="${2:?usage: rc.sh clone <git-url> [name] [branch]}"
    name="${3:-$(basename "${url%/}" .git)}"
    plain "$name"
    dir="$WORK/$name"
    if [ ! -d "$dir" ]; then
      git clone ${4:+-b "$4"} -- "$url" "$dir" || die "cloning $url failed"
    fi
    listed "$dir" || setup "$dir"
    supervise_folder "$dir"
    ;;
  add)
    repo="${2:?usage: rc.sh add <repo> <name> [branch]}"
    name="${3:?usage: rc.sh add <repo> <name> [branch]}"
    plain "$repo"; plain "$name"
    src="$WORK/$repo"
    git -C "$src" rev-parse --git-dir >/dev/null 2>&1 || die "$src isn't a git clone (rc.sh clone it first)"
    dir="$WORK/$repo-$name"
    if [ ! -d "$dir" ]; then
      base="${4:-$(git -C "$src" rev-parse --abbrev-ref HEAD)}"
      git -C "$src" fetch origin "$base" || die "fetching $base failed"
      git -C "$src" worktree add -b "$name" "$dir" "origin/$base" 2>/dev/null ||
        git -C "$src" worktree add "$dir" "$name" || die "making the worktree failed"
    fi
    listed "$dir" || setup "$dir"
    supervise_folder "$dir"
    ;;
  remove)
    name="${2:?usage: rc.sh remove <folder>}"
    dir="$WORK/$(basename "$name")"
    [ "$dir" = "$CONFIG" ] && die "the base folder always keeps its Remote Control"
    grep -qx "$dir" "$LIST" || die "$dir isn't on the list"
    grep -vx "$dir" "$LIST" > "$LIST.tmp"; mv "$LIST.tmp" "$LIST"
    stop "$dir"; stop_service "$dir"
    rm -f "$FAILING/$(window "$dir")"* "$FAILING/$(serve_window "$dir")"*
    echo "$dir: off the list (the folder is still there)"
    ;;
  logs)
    name="$(basename "${2:?usage: rc.sh logs <folder> [lines]}")"
    lines="${3:-40}"
    for w in "$name" "$name~serve"; do
      id="$(window_id "$w")"
      [ "$w" != "$name" ] && [ -z "$id" ] && continue
      echo "== $w: the end of its screen"
      if [ -n "$id" ]; then
        tmux capture-pane -p -J -t "$id" -S "-$lines" | awk 'NF { while (n) { print ""; n-- } print; next } { n++ }'
      else
        echo "(no window: rc.sh list shows whether it runs)"
      fi
    done
    echo "== $name in rc.log"
    grep -E " $(printf '%s' "$name" | sed 's/[.]/\\./g')(~serve)?: " "$STATE/rc.log" | tail -n 10
    ;;
  list)
    while read -r dir; do
      if running "$dir"; then echo "running  $dir"; else echo "stopped  $dir"; fi
      if serves "$dir"; then
        if service_running "$dir"; then echo "running  $dir (service)"; else echo "stopped  $dir (service)"; fi
      fi
    done < <(folders)
    ;;
  *)
    help
    exit 1
    ;;
esac
