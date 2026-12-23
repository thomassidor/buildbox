// The setup page: Claude Code's login, a yes to Remote Control and GitHub's login, from a browser on the home
// network. rc.sh's supervisor runs it while Claude Code isn't logged in, and it ends once setup is finished.
//
// Whoever finishes setup decides whose Claude account can run commands on this box. So everything but the empty
// page needs the setup code, new at every start, which is only printed in the container's log: the one thing
// that someone else on the network can't see. Plain node, no packages.
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, statfsSync } from "node:fs";
import { arch, totalmem } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { RC, STATE } = process.env;
const CLAUDE = process.env.CLAUDE_BIN || "claude";
const PORT = Number(process.env.SETUP_PORT || 4399);
const IDLE = Number(process.env.SETUP_IDLE || 1800) * 1000; // open this long after the login when nobody finishes

// No 0/O, 1/I/L: it's read off one screen and typed on another.
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const code = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
const visits = new Set(); // the cookies of browsers that gave the code

// ---- What the page shows

const claude = { state: "out", url: "", error: "", email: "", plan: "", child: null };
const github = { state: "out", url: "", code: "", error: "", user: "", child: null };
const remote = { connected: false, url: "", screen: [], since: 0 };

function has(program) {
  const places = isAbsolute(program) ? [program] : (process.env.PATH || "").split(delimiter).map((d) => join(d, program));
  return places.some((p) => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } });
}

function installing() {
  const missing = [["tmux", "tmux"], [CLAUDE, "Claude Code"], ["gh", "GitHub's tool"]].filter(([p]) => !has(p)).map(([, name]) => name);
  const failed = missing.length > 0 && existsSync(join(STATE, "failing", "~install"));
  let log = [];
  if (failed) try { log = readFileSync(join(STATE, "install.log"), "utf8").trimEnd().split("\n").slice(-6); } catch {}
  return { missing, failed, log };
}

// What this machine is short of, said before someone spends time on it. Claude Code asks for 4 GB of memory.
const warnings = [];
if (!["x64", "arm64"].includes(arch())) warnings.push(`Claude Code doesn't run on this machine's processor (${arch()}). It needs a 64-bit Intel, AMD or ARM one.`);
if (totalmem() < 3.5 * 2 ** 30) warnings.push(`This machine has ${(totalmem() / 2 ** 30).toFixed(1)} GB of memory. Claude Code asks for 4 GB, so expect it to be slow or to stop.`);
try {
  const disk = statfsSync(STATE), free = (disk.bavail * disk.bsize) / 2 ** 30;
  if (free < 3) warnings.push(`Only ${free.toFixed(1)} GB of disk space is free. Make room for at least 3 GB.`);
} catch {}

const state = () => ({
  installing: installing(),
  warnings,
  claude: { state: claude.state, url: claude.url, error: claude.error, email: claude.email, plan: claude.plan },
  github: { state: github.state, url: github.url, code: github.code, error: github.error, user: github.user },
  remote: { connected: remote.connected, url: remote.url, screen: remote.connected ? [] : remote.screen,
    waited: remote.since ? Math.round((Date.now() - remote.since) / 1000) : 0 },
});

// ---- The logins: the same commands as in a terminal, with the page in between

// eslint-disable-next-line no-control-regex
const plain = (text) => String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
const lastLine = (text) => plain(text).trim().split("\n").pop().replace(/^Paste code here if prompted >\s*/, "").trim();

const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 60000 }, (error, stdout, stderr) => resolve({ ok: !error, out: plain(stdout), err: plain(stderr) }));
});
const rc = (...args) => run("bash", [RC, ...args]);

// A login that was started over leaves the old one's output and exit alone: `of.child` is the newest.
function login(of, file, args, onText) {
  of.child?.kill();
  const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"] });
  Object.assign(of, { child, state: "starting", url: "", error: "" });
  let text = "";
  const read = (part) => { text += part; if (of.child === child) onText(plain(text)); };
  child.stdout.on("data", read); child.stderr.on("data", read);
  child.stdin.on("error", () => {});
  return new Promise((resolve) => {
    const end = (ok) => { if (of.child === child) { of.child = null; resolve({ ok, text }); } };
    child.on("error", () => end(false));
    child.on("close", (exit) => end(exit === 0));
  });
}

async function claudeStatus() {
  const { out } = await run(CLAUDE, ["auth", "status"]);
  try { return JSON.parse(out); } catch { return {}; }
}

async function startClaude() {
  const { ok, text } = await login(claude, CLAUDE, ["auth", "login"], (seen) => {
    const url = seen.match(/https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/\S+(?=\s)/);
    if (url && claude.state === "starting") { claude.url = url[0]; claude.state = "link"; }
  });
  const status = ok ? await claudeStatus() : {};
  if (!status.loggedIn) {
    Object.assign(claude, { state: "out", url: "", error: lastLine(text) || "Claude Code's login stopped. Try again." });
    return;
  }
  claude.email = status.email || ""; claude.plan = status.subscriptionType || "";
  // Remote Control is for claude.ai's paid plans: said here, not by a window nobody looks at.
  if (status.authMethod === "claude.ai" && (!claude.plan || claude.plan === "free")) {
    await run(CLAUDE, ["auth", "logout"]);
    Object.assign(claude, { state: "out", url: "",
      error: `${claude.email || "This account"} has no paid Claude plan. Remote Control needs Pro, Max, Team or Enterprise.` });
    return;
  }
  await rc("claude-ready");
  claude.state = "in"; claude.error = "";
  say(`Claude Code: logged in${claude.email ? ` as ${claude.email}` : ""}`);
  remote.since = Date.now();
  lastSeen = Date.now();
  watchRemote();
}

async function watchRemote() {
  const [first, ...rest] = (await rc("remote-status")).out.trim().split("\n");
  remote.connected = first === "connected";
  if (remote.connected) remote.url = rest[0] || "https://claude.ai/code"; else remote.screen = rest;
  if (!remote.connected) setTimeout(watchRemote, 3000);
}

async function githubStatus() {
  if (!has("gh")) return false;
  const { ok, out, err } = await run("gh", ["auth", "status", "-h", "github.com"]);
  if (ok) Object.assign(github, { state: "in", error: "", user: (out + err).match(/account (\S+)/)?.[1] || "" });
  return ok;
}

async function startGithub() {
  const { ok, text } = await login(github, "gh", ["auth", "login", "-h", "github.com", "-p", "https", "-w", "-s", "workflow"], (seen) => {
    const found = seen.match(/one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/);
    if (found && github.state === "starting") Object.assign(github, { state: "code", code: found[1], url: "https://github.com/login/device" });
  });
  github.code = "";
  if (ok && await githubStatus()) { await rc("github-ready"); say(`GitHub: logged in${github.user ? ` as ${github.user}` : ""}`); return; }
  Object.assign(github, { state: "out", error: lastLine(text) || "GitHub's login stopped. Try again." });
}

// ---- The container's log

function say(text) { console.error(`setup: ${text}`); }

// Short lines, as Synology's log cuts long ones off and shows each apart.
let lastTold = 0;
function tellCode() {
  if (Date.now() - lastTold < 60000) return;
  lastTold = Date.now();
  console.error(["", "========================================",
    `  SETUP CODE:  ${code.slice(0, 4)}-${code.slice(4)}`,
    `  Open http://<this machine's address>:${PORT}`,
    "========================================", ""].join("\n"));
}

// ---- The web server

const files = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/page.js": ["page.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};
const headers = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
};

const allowed = (req) => visits.has((req.headers.cookie || "").match(/(?:^|;\s*)buildbox-setup=([a-f0-9]{64})/)?.[1]);

function body(req) {
  return new Promise((resolve, reject) => {
    let text = "";
    req.on("data", (part) => { text += part; if (text.length > 8192) { reject(new Error("too long")); req.destroy(); } });
    req.on("end", () => { try { resolve(JSON.parse(text || "{}") ?? {}); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

// At a thousand tries a second, half of all codes still takes over ten years. No lockout: that would let
// anyone on the network keep the owner out.
async function tryCode(given) {
  const typed = Buffer.from(String(given ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 64));
  const right = Buffer.from(code), ok = typed.length === right.length && timingSafeEqual(typed, right);
  if (!ok) await new Promise((resolve) => setTimeout(resolve, 1000));
  return ok;
}

const actions = {
  "/api/claude/start": () => { if (claude.state !== "in" && claude.state !== "checking") startClaude(); },
  "/api/claude/code": ({ code: given }) => {
    const text = String(given ?? "").trim();
    if (claude.state !== "link") return "That link has ended. Start again with a new one.";
    if (!/^[\x21-\x7e]{1,2000}$/.test(text)) { claude.error = "That doesn't look like the code from Claude's page. Copy all of it."; return; }
    claude.state = "checking"; claude.error = ""; claude.child?.stdin.write(text + "\n");
  },
  "/api/github/start": () => { if (github.state !== "in") startGithub(); },
  "/api/finish": () => { if (claude.state !== "in") return "Log in to Claude first."; finish("finished"); },
};

let lastSeen = Date.now();
function finish(why) {
  say(`${why}, the setup page closes`);
  github.child?.kill();
  setTimeout(() => process.exit(0), 500); // the answer first
}

const server = createServer(async (req, res) => {
  const path = (req.url || "/").split("?")[0];
  const send = (status, data, extra = {}) => {
    res.writeHead(status, { ...headers, "Content-Type": "application/json", ...extra }).end(JSON.stringify(data));
  };
  try {
    if (req.method === "GET" && files[path]) {
      if (path === "/" && !allowed(req)) tellCode();
      const [name, type] = files[path], content = readFileSync(join(here, name));
      return res.writeHead(200, { ...headers, "Content-Type": type }).end(content);
    }
    if (req.method === "POST") {
      // Only from this page: another site's can't send JSON here, nor its cookie (SameSite).
      const origin = req.headers.origin;
      if (!/^application\/json\b/.test(req.headers["content-type"] || "") || (origin && origin !== `http://${req.headers.host}`)) return send(403, { error: "Not from this page." });
      const given = await body(req);
      if (path === "/api/code") {
        if (!await tryCode(given.code)) return send(401, { error: "That's not the code. It's in the container's log, after SETUP CODE; a restart of the container makes a new one." });
        const visit = randomBytes(32).toString("hex");
        visits.add(visit);
        return send(200, state(), { "Set-Cookie": `buildbox-setup=${visit}; HttpOnly; SameSite=Strict; Path=/` });
      }
      if (!allowed(req)) return send(401, { error: "The setup code first." });
      lastSeen = Date.now();
      if (!Object.hasOwn(actions, path)) return send(404, { error: "Not found." });
      const error = actions[path](given);
      return error ? send(400, { error }) : send(200, state());
    }
    if (req.method === "GET" && path === "/api/state") {
      if (!allowed(req)) return send(401, { error: "The setup code first." });
      lastSeen = Date.now();
      return send(200, state());
    }
    send(404, { error: "Not found." });
  } catch { if (!res.headersSent) send(400, { error: "That request wasn't understood." }); }
});
server.on("error", (error) => {
  say(error.code === "EADDRINUSE" ? `port ${PORT} is in use, so the page can't open: free it, or run rc.sh login in a terminal` : error.message);
  process.exit(1);
});
server.listen(PORT, "0.0.0.0", () => { for (const w of warnings) say(w); tellCode(); });

for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { claude.child?.kill(); github.child?.kill(); process.exit(0); });
setInterval(() => { if (claude.state === "in" && Date.now() - lastSeen > IDLE) finish("nobody finished it"); }, 5000).unref();
// A login from before is on the volume, also while gh itself is still being installed.
(async function known() { if (!has("gh")) setTimeout(known, 5000); else if (github.state === "out") await githubStatus(); })();
