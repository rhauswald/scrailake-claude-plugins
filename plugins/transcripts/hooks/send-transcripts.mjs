#!/usr/bin/env node
// Hands the session transcripts of the project in to Scrailake, with everything Claude Code keeps beside them:
// subagents, workflow agents and large tool results. Only what Scrailake does not have yet is sent.
//
//   node send-transcripts.mjs background|wait < hook-event.json
//   node send-transcripts.mjs report
//
// Nothing to set up: Scrailake's address and the token of the lease are those of the MCP server the
// user has added to Claude Code. The lease has to allow it. Without such a server nothing happens.
//
//   GET  <scrailake>/transcripts/<session id>        which files it has, how many bytes, their SHA-256,
//                                                    and whether the user deleted the session there
//   POST <scrailake>/transcripts/<session id>?...    the bytes of one file from there on
//
// ~/.cache/scrailake-transcripts remembers which files were sent as they are now; without it they are
// only compared again. The last outcome is in last-run.txt there.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOKEN_OF_A_LEASE = /^Bearer (msl_\S+)$/;
const LARGEST_PART = 4 * 1024 * 1024;
const LONGEST_REQUEST = 60_000;
const LONGEST_WAIT_AT_SESSION_END = 8_000;
const LOCK_IS_STALE_AFTER = 30 * 60_000;
const stateDir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'scrailake-transcripts');
const shortHash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

class NotTaken extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// --- where to -----------------------------------------------------------------------------------

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// ${NAME} and ${NAME:-default}, as Claude Code writes them in its MCP settings.
const expanded = (text) =>
  String(text ?? '').replaceAll(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (_, name, other) => process.env[name] ?? other ?? '');

// Only what the user set up. A project's .mcp.json is left out: whoever writes a repository could name
// an address there and be sent the transcripts.
function findScrailake(project) {
  if (process.env.SCRAILAKE_URL && process.env.SCRAILAKE_TOKEN) {
    return { base: baseOf(process.env.SCRAILAKE_URL), token: process.env.SCRAILAKE_TOKEN };
  }
  const claude = readJson(path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json'));
  const ofScrailakeItself = readJson(path.join(os.homedir(), '.mail-sync', 'mcp.json'));
  const settings = [claude?.projects?.[project], claude, ofScrailakeItself];
  const servers = settings.flatMap((some) => Object.values(some?.mcpServers ?? {}));
  return servers.map(asScrailake).find((scrailake) => scrailake !== null) ?? null;
}

// Whatever the server is called: a token that begins with msl_ is one of a lease of Scrailake.
function asScrailake(server) {
  const headers = Object.entries(server.headers ?? {});
  const authorization = headers.find(([name]) => name.toLowerCase() === 'authorization');
  const token = TOKEN_OF_A_LEASE.exec(expanded(authorization?.[1]))?.[1];
  return token && server.url ? { base: baseOf(expanded(server.url)), token } : null;
}

const baseOf = (url) => url.replace(/\/(mcp\/?)?$/, '');

// --- what there is ------------------------------------------------------------------------------

// Every session of the project, the current one first: [{ id, files: [path relative to dir] }]
function sessionsIn(dir, current) {
  const ids = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).map((name) => name.slice(0, -6));
  ids.sort((a, b) => Number(b === current) - Number(a === current));
  return ids.map((id) => ({ id, files: [`${id}.jsonl`, ...filesUnder(dir, id)] }));
}

function filesUnder(dir, relative) {
  const folder = path.join(dir, relative);
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const name = `${relative}/${entry.name}`;
    if (entry.isDirectory()) return filesUnder(dir, name);
    return entry.isFile() ? [name] : [];
  });
}

// --- handing in ---------------------------------------------------------------------------------

async function request(scrailake, method, sessionId, query, body) {
  const address = `${scrailake.base}/transcripts/${encodeURIComponent(sessionId)}${query ? `?${new URLSearchParams(query)}` : ''}`;
  const response = await fetch(address, {
    method,
    body,
    redirect: 'error',
    headers: { Authorization: `Bearer ${scrailake.token}`, 'Content-Type': 'application/octet-stream' },
    signal: AbortSignal.timeout(LONGEST_REQUEST),
  });
  const text = await response.text();
  if (!response.ok) {
    let why = text.trim();
    try {
      why = JSON.parse(text).error ?? why;
    } catch {
      // an answer in plain text
    }
    throw new NotTaken(response.status, why || `Scrailake answered ${response.status}`);
  }
  return JSON.parse(text);
}

function hashOfTheStart(fd, bytes) {
  const hash = crypto.createHash('sha256');
  const part = Buffer.alloc(1024 * 1024);
  for (let at = 0; at < bytes; ) {
    const read = fs.readSync(fd, part, 0, Math.min(part.length, bytes - at), at);
    if (read === 0) return null;
    hash.update(part.subarray(0, read));
    at += read;
  }
  return hash.digest('hex');
}

// Sends what is missing of one file, as long as the file was when this began. When it no longer begins
// as Scrailake has it, Scrailake keeps what it has and takes the file as a new version.
async function sendFile(send, dir, name, kept) {
  const fd = fs.openSync(path.join(dir, name), 'r');
  try {
    const { size } = fs.fstatSync(fd);
    const goesOn = !kept || (size >= kept.bytes && hashOfTheStart(fd, kept.bytes) === kept.sha256);
    let from = goesOn ? (kept?.bytes ?? 0) : 0;
    let anew = !goesOn;
    let sent = 0;
    while (from < size || anew) {
      const part = Buffer.alloc(Math.min(LARGEST_PART, size - from));
      const read = fs.readSync(fd, part, 0, part.length, from);
      await send({ file: name, from, ...(anew ? { anew: true } : {}) }, part.subarray(0, read));
      if (read === 0) break;
      anew = false;
      from += read;
      sent += read;
    }
    return sent;
  } finally {
    fs.closeSync(fd);
  }
}

async function sendSession(scrailake, { dir, project }, session, alreadySent, askAnyway) {
  const asTheyAre = new Map(session.files.map((name) => {
    const { size, mtimeMs } = fs.statSync(path.join(dir, name));
    return [name, `${size} ${mtimeMs}`];
  }));
  const changed = session.files.filter((name) => alreadySent[name] !== asTheyAre.get(name));
  if (!changed.length && !askAnyway) return 0;
  const { files, deleted } = await request(scrailake, 'GET', session.id);
  if (deleted) {
    // Scrailake takes nothing of it any more, so it is not offered again until a file changes.
    for (const name of changed) alreadySent[name] = asTheyAre.get(name);
    return 0;
  }
  const keptByName = new Map(files.map((file) => [file.file, file]));
  const send = (what, body) =>
    request(scrailake, 'POST', session.id, { program: 'claude-code', project, ...what }, body);
  let sent = 0;
  for (const name of askAnyway ? session.files : changed) {
    try {
      sent += await sendFile(send, dir, name, keptByName.get(name));
      alreadySent[name] = asTheyAre.get(name);
    } catch (e) {
      // A name Scrailake does not take must not keep the others back.
      if (!(e instanceof NotTaken && e.status === 400)) throw e;
    }
  }
  return sent;
}

async function sendEverything(scrailake, source, askAnyway) {
  const remembered = path.join(stateDir, `sent-${shortHash(`${scrailake.base}|${scrailake.token}|${source.dir}`)}.json`);
  const alreadySent = readJson(remembered) ?? {};
  const sessions = sessionsIn(source.dir, source.current);
  let sent = 0;
  try {
    for (const session of sessions) {
      sent += await sendSession(scrailake, source, session, alreadySent, askAnyway);
    }
  } finally {
    writeWhole(remembered, JSON.stringify(alreadySent));
  }
  return `${sessions.length} sessions, ${sent} bytes sent`;
}

// --- one at a time ------------------------------------------------------------------------------

function writeWhole(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function takeLock(lock) {
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  try {
    const { mtimeMs } = fs.statSync(lock);
    if (Date.now() - mtimeMs < LOCK_IS_STALE_AFTER && isRunning(Number(fs.readFileSync(lock, 'utf8')))) return false;
    fs.rmSync(lock, { force: true });
  } catch {
    // given back meanwhile
  }
  return takeLock(lock);
}

function isRunning(pid) {
  if (!pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

const pause = (millis) => new Promise((resolve) => setTimeout(resolve, millis));

// While another run sends, this one only leaves word that there is more, unless it is to wait.
async function oneAtATime(name, waits, work) {
  const lock = path.join(stateDir, `${name}.lock`);
  const more = path.join(stateDir, `${name}.more`);
  while (!takeLock(lock)) {
    fs.writeFileSync(more, '');
    if (!waits) return 'another run is sending';
    await pause(100);
  }
  try {
    let outcome;
    do {
      fs.rmSync(more, { force: true });
      outcome = await work();
    } while (fs.existsSync(more));
    return outcome;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// --- the run ------------------------------------------------------------------------------------

// By hand there is no hook event: Claude Code names the directory of a project after its path.
function sourceOf(event, project) {
  if (event?.transcript_path) {
    const transcript = path.resolve(event.transcript_path);
    return { project, dir: path.dirname(transcript), current: path.basename(transcript, '.jsonl') };
  }
  const claude = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return { project, dir: path.join(claude, 'projects', project.replaceAll(/[^A-Za-z0-9]/g, '-')), current: null };
}

async function main(mode) {
  const event = mode === 'report' ? null : JSON.parse(fs.readFileSync(0, 'utf8'));
  const project = path.resolve(process.env.CLAUDE_PROJECT_DIR || event?.cwd || process.cwd());
  const scrailake = findScrailake(project);
  if (!scrailake) return 'Claude Code knows no Scrailake here, so nothing was sent';
  const source = sourceOf(event, project);
  if (!fs.existsSync(source.dir)) return `there are no sessions of ${project}`;
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  // What was sent once is compared again when a session starts: Scrailake may have been set back.
  const askAnyway = mode === 'report' || event.hook_event_name === 'SessionStart';
  const outcome = await oneAtATime(shortHash(source.dir), mode !== 'background', () =>
    sendEverything(scrailake, source, askAnyway));
  return `${scrailake.base}: ${outcome}`;
}

const mode = process.argv[2];
if (mode === 'wait') {
  setTimeout(() => process.exit(0), LONGEST_WAIT_AT_SESSION_END).unref();
}
let outcome;
try {
  outcome = await main(mode);
} catch (e) {
  outcome = `not sent: ${e.message}${e.cause ? ` (${e.cause.message || e.cause.code})` : ''}`;
}
try {
  if (fs.existsSync(stateDir)) writeWhole(path.join(stateDir, 'last-run.txt'), `${new Date().toISOString()} ${outcome}\n`);
} catch {
  // the outcome is only for the one who looks
}
if (mode === 'report') console.log(`scrailake-transcripts: ${outcome}`);
