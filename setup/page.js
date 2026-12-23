// The setup page's side in the browser: shows what server.mjs says, every 2 seconds.
const $ = (id) => document.getElementById(id);
const show = (id, on) => { $(id).hidden = !on; };
const say = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; show(id, Boolean(text)); };
const mark = (step, on) => { document.querySelector(`#${step} .mark`).textContent = on ? "✓" : ""; };
let timer, finished = false;

async function ask(path, data) {
  const options = data ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {};
  const answer = await fetch(path, options);
  return { ok: answer.ok, status: answer.status, data: await answer.json() };
}

function draw(s) {
  show("code-step", false); show("steps", true);
  $("warnings").replaceChildren(...s.warnings.map((text) => Object.assign(document.createElement("p"), { className: "note bad", textContent: text })));

  const { missing, failed, log } = s.installing, claudeThere = !missing.includes("Claude Code") && !missing.includes("tmux");
  mark("install-step", !missing.length);
  $("install-text").textContent = !missing.length ? "Everything is installed."
    : failed ? `Couldn't install ${missing.join(", ")}. Check that this machine has internet access. It tries again every 5 minutes, or at once when you restart the container. The end of the log:`
    : `Installing ${missing.join(", ")}. This takes a few minutes the first time.`;
  $("install-log").textContent = log.join("\n"); show("install-log", failed && log.length > 0);

  const c = s.claude, inNow = c.state === "in";
  mark("claude-step", inNow && s.remote.connected);
  show("claude-out", c.state === "out"); show("claude-link", c.state === "link");
  $("claude-start").disabled = !claudeThere;
  if (c.url) $("claude-url").href = c.url;
  say("claude-in", inNow ? `Logged in${c.email ? ` as ${c.email}` : ""}.${s.remote.connected ? " The Claude app can reach this box." : ""}` : "");
  const slow = inNow && !s.remote.connected && s.remote.waited > 90;
  say("claude-busy", c.state === "starting" ? "Asking Claude for a link…" : c.state === "checking" ? "Checking the code…"
    : inNow && !s.remote.connected && !slow ? "Connecting to the Claude app. This takes up to a minute…" : "");
  say("claude-error", slow ? "Remote Control doesn't connect. On a Team or Enterprise plan, an owner first has to turn it on, at claude.ai/admin-settings/claude-code. Its own words:" : c.error);
  $("remote-log").textContent = s.remote.screen.join("\n"); show("remote-log", slow && s.remote.screen.length > 0);

  const g = s.github;
  mark("github-step", g.state === "in");
  show("github-out", g.state === "out"); show("github-code", g.state === "code"); show("github-busy", g.state === "starting");
  $("github-start").disabled = missing.includes("GitHub's tool");
  $("github-digits").textContent = g.code;
  if (g.url) $("github-url").href = g.url;
  say("github-in", g.state === "in" ? `Logged in${g.user ? ` as ${g.user}` : ""}.` : "");
  say("github-error", g.error);

  $("finish").disabled = !inNow || !(s.remote.connected || slow);
  $("finish-text").textContent = !inNow ? "First log in to Claude."
    : slow ? "You can finish, but no session shows up in the Claude app until step 2 is solved."
    : !s.remote.connected ? "Wait until step 2 says that the Claude app can reach this box."
    : g.state === "in" ? "All set." : "All set, without GitHub. You can add that later.";
  $("done-url").href = s.remote.url || "https://claude.ai/code";
}

async function look() {
  clearTimeout(timer);
  if (finished) return;
  try {
    const { ok, status, data } = await ask("api/state");
    show("gone", false);
    if (ok) draw(data);
    else if (status === 401) { show("steps", false); show("code-step", true); return; } // the box has restarted, or a first visit
  } catch { show("gone", true); }
  timer = setTimeout(look, 2000);
}

async function act(path, data = {}, errorAt) {
  try {
    const { ok, data: answer } = await ask(path, data);
    if (errorAt) say(errorAt, ok ? "" : answer.error);
    if (ok) draw(answer);
    return ok;
  } catch { show("gone", true); return false; }
}

$("code-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  if (await act("api/code", { code: $("code").value }, "code-error")) { $("code").value = ""; look(); }
  button.disabled = false;
});
$("claude-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (await act("api/claude/code", { code: $("claude-code").value })) $("claude-code").value = "";
});
$("claude-start").addEventListener("click", () => act("api/claude/start"));
$("claude-again").addEventListener("click", () => { $("claude-code").value = ""; act("api/claude/start"); });
$("github-start").addEventListener("click", () => act("api/github/start"));
$("github-again").addEventListener("click", () => act("api/github/start"));
$("finish").addEventListener("click", async () => {
  finished = true; clearTimeout(timer);
  if (!await act("api/finish", {}, "finish-error")) { finished = false; look(); return; }
  show("steps", false); show("done", true); scrollTo(0, 0);
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) look(); });
look();
