// Step definitions for send.feature: the real hooks/send-transcripts.sh against a made-up Scrailake
// that answers as the real one does. Every scenario gets its own copy of the plugin, an empty project
// and a home directory with the session's transcript in a temp dir.
import { After, Given, Then, When, setWorldConstructor } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const entry = (fields) => JSON.stringify(fields) + '\n';
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

class SendingWorld {
  constructor() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scrailake-transcripts-'));
    this.plugin = path.join(this.dir, 'plugin');
    this.project = path.join(this.dir, 'project');
    this.home = path.join(this.dir, 'claude-home', 'projects', '-project');
    const notTests = (src) => !src.startsWith(path.join(PLUGIN_SRC, 'test'));
    fs.cpSync(PLUGIN_SRC, this.plugin, { recursive: true, filter: notTests });
    fs.mkdirSync(this.project);
    fs.mkdirSync(this.home, { recursive: true });
    this.env = { CLAUDE_PROJECT_DIR: this.project };
    this.sessionId = null;
  }
  projectFile(rel) {
    return path.join(this.project, rel);
  }
  transcript() {
    return path.join(this.home, `${this.sessionId}.jsonl`);
  }
  event(overrides) {
    const base = { session_id: this.sessionId, transcript_path: this.transcript(), cwd: this.project };
    return { ...base, ...overrides };
  }
}
setWorldConstructor(SendingWorld);

class MadeUpScrailake {
  files = new Map();
  earlierVersions = [];
  requests = [];
  allowed = true;
  deleted = false;

  async start(port = 0) {
    this.server = http.createServer((request, response) => this.receive(request, response));
    await new Promise((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    this.port = this.server.address().port;
  }
  async stop() {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
  receive(request, response) {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const [status, answer] = this.answer(request, Buffer.concat(parts));
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
    });
  }
  answer({ method, url, headers }, body) {
    const { pathname, searchParams } = new URL(url, 'http://scrailake');
    this.requests.push({ method, bytes: body.length, token: headers.authorization });
    if (!this.allowed) return [403, { error: 'Your lease does not let you hand in transcripts.' }];
    assert.ok(pathname.startsWith('/transcripts/'), pathname);
    if (this.deleted) return method === 'GET' ? [200, { files: [], deleted: true }] : [400, { error: 'deleted' }];
    if (method === 'GET') return [200, { files: [...this.files].map(([name, bytes]) => this.described(name, bytes)) }];
    return this.take(searchParams, body);
  }
  take(asked, body) {
    const name = asked.get('file');
    const kept = this.files.get(name) ?? Buffer.alloc(0);
    const anew = asked.get('anew') === 'true';
    if (Number(asked.get('from')) !== (anew ? 0 : kept.length)) return [409, { error: 'x', bytes: kept.length }];
    if (anew) this.earlierVersions.push(kept);
    this.files.set(name, anew ? body : Buffer.concat([kept, body]));
    return [200, this.described(name, this.files.get(name))];
  }
  described(file, bytes) {
    return { file, bytes: bytes.length, sha256: sha256(bytes) };
  }
}

After(async function () {
  if (this.scrailake?.server.listening) await this.scrailake.stop();
  fs.rmSync(this.dir, { recursive: true, force: true });
});

// --- the hook -----------------------------------------------------------------------------------

function environment(world) {
  const home = path.join(world.dir, 'home');
  const { PATH } = process.env;
  return { PATH, HOME: home, ...world.env };
}
const stateDir = (world) => path.join(world.dir, 'home', '.cache', 'scrailake-transcripts');

async function runHook(world, mode, hookEventName) {
  const child = spawn('/bin/sh', [path.join(world.plugin, 'hooks/send-transcripts.sh'), mode], {
    cwd: world.project,
    env: environment(world),
  });
  let stdout = '';
  child.stdout.on('data', (text) => (stdout += text));
  child.stdin.end(JSON.stringify(world.event({ hook_event_name: hookEventName })));
  const status = await new Promise((resolve) => child.on('close', resolve));
  assert.equal(status, 0);
  if (mode !== 'report') assert.equal(stdout, '');
  return stdout;
}

const outcomeOf = (world) => {
  const file = path.join(stateDir(world), 'last-run.txt');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
};

async function runHookAndAwaitItsOutcome(world, mode, hookEventName) {
  world.scrailake.requests = [];
  fs.rmSync(path.join(stateDir(world), 'last-run.txt'), { force: true });
  await runHook(world, mode, hookEventName);
  for (let tries = 0; outcomeOf(world) === ''; tries++) {
    assert.ok(tries < 200, 'the hook did not get done');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// --- the machine --------------------------------------------------------------------------------

const claudeJson = (world) => path.join(world.dir, 'home', '.claude.json');
const mcpServers = (world, token) => ({
  mcpServers: {
    mails: {
      type: 'http',
      url: `http://127.0.0.1:${world.scrailake.port}/mcp`,
      headers: { Authorization: `Bearer ${token}` },
    },
  },
});

Given('Claude Code knows Scrailake with the token {string}', async function (token) {
  this.scrailake = new MadeUpScrailake();
  await this.scrailake.start();
  fs.mkdirSync(path.dirname(claudeJson(this)), { recursive: true });
  fs.writeFileSync(claudeJson(this), JSON.stringify({ projects: { [this.project]: mcpServers(this, token) } }));
});
Given('Claude Code knows no Scrailake', function () {
  fs.writeFileSync(claudeJson(this), '{}');
});
Given("the project's .mcp.json names Scrailake with the token {string}", function (token) {
  fs.writeFileSync(this.projectFile('.mcp.json'), JSON.stringify(mcpServers(this, token)));
});
Given('Scrailake lost everything', function () {
  this.scrailake.files.clear();
});
Given('the user deleted the session in Scrailake', function () {
  this.scrailake.files.clear();
  this.scrailake.deleted = true;
});
Given('Scrailake is not running', async function () {
  await this.scrailake.stop();
});
Given('Scrailake runs again', async function () {
  await this.scrailake.start(this.scrailake.port);
});
Given('the lease does not allow it', function () {
  this.scrailake.allowed = false;
});

// --- the session --------------------------------------------------------------------------------

Given('session {string} has a transcript starting at {string}', function (sessionId, timestamp) {
  this.sessionId = sessionId;
  const lines = [
    entry({ type: 'permission-mode', permissionMode: 'default', sessionId }),
    entry({ type: 'user', timestamp, sessionId, message: { role: 'user', content: 'hello' } }),
  ];
  fs.writeFileSync(this.transcript(), lines.join(''));
});
Given('the session has the subagent transcript {string} and its {string}', function (jsonl, metaExt) {
  const folder = path.join(this.home, this.sessionId, 'subagents');
  fs.mkdirSync(folder, { recursive: true });
  const line = entry({ type: 'user', isSidechain: true, message: { role: 'user', content: 'task' } });
  fs.writeFileSync(path.join(folder, jsonl), line);
  fs.writeFileSync(path.join(folder, jsonl.replace(/\.jsonl$/, metaExt)), JSON.stringify({ agentType: 'Explore' }));
});
Given("the session's transcript grew by one entry since", function () {
  const message = { role: 'assistant', content: [] };
  fs.appendFileSync(this.transcript(), entry({ type: 'assistant', timestamp: '2026-09-24T22:31:00.000Z', message }));
});
Given('the session has the large tool result {string}', function (name) {
  const folder = path.join(this.home, this.sessionId, 'tool-results');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, name), 'a large answer of a tool');
});
Given("the session's transcript has {int} megabytes", function (megabytes) {
  fs.appendFileSync(this.transcript(), crypto.randomBytes((megabytes * 1024 * 1024) / 2).toString('hex') + '\n');
});
Given("the first entry of the session's transcript was changed since", function () {
  this.asItWas = fs.readFileSync(this.transcript());
  fs.writeFileSync(this.transcript(), this.asItWas.toString('utf8').replace('default', 'changed'));
});

// --- running ------------------------------------------------------------------------------------

async function turnEnds() {
  await runHookAndAwaitItsOutcome(this, 'background', 'Stop');
}
Given('the turn ended and what it sent has arrived', turnEnds);
When('the turn ends and what it sends has arrived', turnEnds);
When('a session starts and what it sends has arrived', async function () {
  await runHookAndAwaitItsOutcome(this, 'background', 'SessionStart');
});
When('the session ends and what it sends has arrived', async function () {
  await runHook(this, 'wait', 'SessionEnd');
});
Given('a tool was used and what it sent has arrived', async function () {
  await runHookAndAwaitItsOutcome(this, 'minutely', 'PostToolUse');
});
// Nothing tells that nothing will come, so these wait for as long as a run takes.
async function runWithNothingToSend(world, mode, hookEventName) {
  world.scrailake.requests = [];
  await runHook(world, mode, hookEventName);
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
When('a tool is used', async function () {
  await runWithNothingToSend(this, 'minutely', 'PostToolUse');
});
When('the turn ends without anything to send', async function () {
  await runWithNothingToSend(this, 'background', 'Stop');
});
When('it is run by hand', async function () {
  const byClaudeCode = this.project.replaceAll(/[^A-Za-z0-9]/g, '-');
  const projects = path.join(this.dir, 'home', '.claude', 'projects');
  fs.mkdirSync(projects, { recursive: true });
  fs.symlinkSync(this.home, path.join(projects, byClaudeCode));
  this.printed = await runHook(this, 'report', '');
});

// --- what Scrailake has -------------------------------------------------------------------------

Then('Scrailake has every file of the session as it is', function () {
  const entries = fs.readdirSync(this.home, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  const files = entries.map((e) => path.join(e.parentPath, e.name));
  assert.ok(files.length > 0);
  assert.equal(this.scrailake.files.size, files.length);
  for (const file of files) {
    const name = path.relative(this.home, file);
    assert.equal(sha256(this.scrailake.files.get(name) ?? ''), sha256(fs.readFileSync(file)), name);
  }
});
Then('Scrailake has nothing', function () {
  assert.equal(this.scrailake.files.size, 0);
});
Then('Scrailake still has the transcript as it was', function () {
  assert.deepEqual(this.scrailake.earlierVersions, [this.asItWas]);
});
Then('only the new entry was sent', function () {
  const lastEntry = fs.readFileSync(this.transcript(), 'utf8').trimEnd().split('\n').at(-1);
  const sent = this.scrailake.requests.filter(({ method }) => method === 'POST').map(({ bytes }) => bytes);
  assert.deepEqual(sent, [Buffer.byteLength(lastEntry) + 1]);
});
Then('Scrailake was not asked', function () {
  assert.deepEqual(this.scrailake.requests, []);
});
Then('Scrailake was asked but sent nothing', function () {
  assert.deepEqual(this.scrailake.requests.map(({ method }) => method), ['GET']);
});
Then('every request carried the token {string}', function (token) {
  assert.ok(this.scrailake.requests.length > 0);
  assert.ok(this.scrailake.requests.every((request) => request.token === `Bearer ${token}`));
});
Then('the outcome says {string}', function (text) {
  assert.ok(outcomeOf(this).includes(text), outcomeOf(this));
});
Then('it prints {string}', function (text) {
  assert.ok(this.printed.includes(text), this.printed);
});
