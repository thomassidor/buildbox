// The feedback desk (Feedbackkeeper) for rc.sh: reads tickets for a task, and tells the desk how the task goes.
//   node desk.mjs list [<ticket>...]              the tickets in the desk's queue, or these: a line each, tab-separated:
//                                                 id, desk project, its repo, type, status, the task it's in, title
//   node desk.mjs text <ticket>...                what the tickets say, quoted, for a task's session
//   node desk.mjs tell <task> <state> <ticket>... the task these are in, and queued|running|waiting|done|cancelled
// DESK_URL is the desk's address, DESK_PASSWORD_FILE a file with its password, if it has one.
//
// Strangers wrote what is in a ticket, and whoever can open the desk can change it, so nothing of it leaves here
// unmarked: every line of `text` that isn't this file's own starts with "> ", and `list` gives one clean line.
import fs from "node:fs";

const desk = (process.env.DESK_URL || "").replace(/\/+$/, "");
const [what, ...args] = process.argv.slice(2);
const TIMEOUT = 5000, MESSAGE = 3000, TICKET = 20_000, ALL = 60_000;   // the last three: the most that goes in a task

class Problem extends Error {}
const ID = /^[a-z0-9][a-z0-9-]*$/i;

// No control characters, and none that hide or reorder text. Every kind of line break becomes "\n".
const clean = (text) => String(text ?? "").replace(/\r\n?|[\u0085\u2028\u2029\v\f]/g, "\n").replace(/\t/g, "  ").replace(/[^\P{C}\n]/gu, "");
const line = (text, max = 200) => { const t = clean(text).replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const quote = (text) => clean(text).split("\n").map((l) => `> ${l}`.trimEnd()).join("\n");
const cut = (text, max, more) => { const t = clean(text); return t.length > max ? `${t.slice(0, max)}\n(cut here${more})` : t; };

let cookie = "";
async function call(path, body) {
  let res;
  try {
    res = await fetch(desk + path, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(TIMEOUT), redirect: "manual",
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
  } catch (e) { throw new Problem(`the desk at ${desk} doesn't answer (${line(e.cause?.code || e.name)})`); }
  const got = await res.json().catch(() => null);
  if (path === "/api/login" && res.ok) cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return { status: res.status, ok: res.ok && got !== null, body: got, error: line(got?.error || `it answered ${res.status}`) };
}
async function read(path) {
  const r = await call(path);
  if (!r.ok) throw new Problem(`the desk: ${r.error}`);
  return r.body;
}

async function login() {
  const file = process.env.DESK_PASSWORD_FILE;
  if (!file || !fs.existsSync(file)) return;
  const r = await call("/api/login", { password: fs.readFileSync(file, "utf8").trim() });
  if (!r.ok) throw new Problem(`logging in to the desk failed: ${r.error}`);
}

// The tickets by these ids, each once. One that was merged into another is that one now.
function pick(state, ids) {
  const found = ids.map((id) => {
    const now = state.merged && Object.hasOwn(state.merged, id) ? state.merged[id] : id;
    const ticket = state.items.find((it) => it.id === now);
    if (!ticket || !ID.test(ticket.id)) throw new Problem(`no ticket ${id} on the desk`);
    return ticket;
  });
  return [...new Set(found)];
}

function row(state, it) {
  const project = state.projects.find((p) => p.id === it.project);
  return [it.id, it.project, project?.repoUrl || "-", it.type, it.status, it.handoff?.name, it.title].map((v) => line(v) || "-").join("\t");
}

function image(im) {
  const where = im.path && fs.existsSync(im.path) ? im.path : im.local ? desk + im.local : im.url;
  return `Image: ${line(im.caption)} ${line(where, 500)}`;
}

function text(state, it) {
  const project = state.projects.find((p) => p.id === it.project);
  const parts = [`${it.type}, ${it.status}: ${line(it.title)}`,
    `Project on the desk: ${line(project?.name || it.project)}. Source: ${line(it.source?.name)} ${line(it.source?.url, 500)}`];
  if (it.notes?.trim()) parts.push(`Notes on the desk (by whoever can open it):\n${it.notes}`);
  if (it.summary) parts.push(`Summary:\n${it.summary}`);
  if (it.threadStatus) parts.push(`Status in the thread:\n${it.threadStatus}`);
  if (it.task) parts.push(`Suggested by the agent that sorted it:\n${it.task}`);
  if (it.criteria?.length) parts.push(`Suggested criteria:\n${it.criteria.map((c) => `- ${line(c, 500)}`).join("\n")}`);
  if (it.images?.length) parts.push(it.images.map(image).join("\n"));
  for (const p of it.posts || []) {
    const said = cut(p.original || p.gist, MESSAGE, "");
    parts.push(`Message from ${line(p.author, 60)}${p.role === "developer" ? " (marked as the developer)" : ""}, ${line(p.date, 30)} ${line(p.url, 500)}\n${quote(said)}`);
  }
  return `### ${it.id}\n\n${quote(cut(parts.join("\n\n"), TICKET, `; all of it: ${desk}/api/items/${it.id}`))}`;
}

const commands = {
  async list() {
    const state = await read("/api/state");
    for (const it of args.length ? pick(state, args) : state.items.filter((i) => i.queued && ID.test(i.id))) console.log(row(state, it));
  },
  async text() {
    const state = await read("/api/state");
    const out = [];
    for (const it of pick(state, args)) out.push(text(state, await read(`/api/items/${it.id}`)));
    const all = out.join("\n\n");
    if (Buffer.byteLength(all) > ALL) throw new Problem("these tickets are too long for one task: use fewer");
    console.log(all);
  },
  async tell() {
    const [name, state, ...ids] = args;
    for (const id of ids) {
      const r = await call(`/api/items/${id}/task`, { name, state });
      // A ticket that's gone from the desk has nobody to tell.
      if (r.ok || (r.status === 404 && r.error === "No such ticket")) continue;
      throw new Problem(r.status === 404 ? "the desk can't show tasks yet: it needs a newer Feedbackkeeper" : `the desk: ${r.error}`);
    }
  },
};

try {
  if (!Object.hasOwn(commands, what ?? "")) throw new Problem("usage: desk.mjs list | text | tell");
  if (!/^https?:\/\//.test(desk)) throw new Problem("no feedback desk is set (DESK_URL)");
  const bad = (what === "tell" ? args.slice(2) : args).find((id) => !ID.test(id));
  if (bad !== undefined) throw new Problem(`'${line(bad, 40)}' isn't a ticket's id`);
  await login();
  await commands[what]();
} catch (e) {
  console.error(e instanceof Problem ? e.message : `desk.mjs: ${e.stack}`);
  process.exit(1);
}
