import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const [candidatePath, originalPath] = process.argv.slice(2);
assert.ok(candidatePath && originalPath, 'Pass candidate and original generated plugin paths');
const marker = '  // OpenCode 2 runtime: default.server is ignored and setup(ctx) registers';
const candidate = await fs.readFile(candidatePath, 'utf8');
const original = await fs.readFile(originalPath, 'utf8');
assert.equal(candidate.slice(0, candidate.indexOf(marker)), original.slice(0, original.indexOf(marker)), 'shared and V1 source bytes are unchanged');

const root = await fs.mkdtemp(path.join(tmpdir(), 'cbm-v2-acceptance-'));
const oldDir = path.join(root, 'old');
const newDir = path.join(root, 'new');
const alias = path.join(root, 'alias');
const fixture = { calls: [], respond: defaultResponse };
function defaultResponse(payload) {
  const label = path.basename(payload.cwd);
  return { context: payload.hook_event_name === 'SessionStart' ? `LIFECYCLE:${label}` : `LOOKUP:${payload.tool_name}:${label}` };
}
const sessions = new Map();
const session = (id, directory) => ({ id, location: { directory } });
const event = (id, tool = 'read', options = {}) => ({
  sessionID: id, status: 'completed', tool,
  input: tool === 'read' ? { filePath: 'fixture.ts' } : { pattern: 'fixture' },
  result: { content: [{ type: 'text', text: 'ORIGINAL' }] }, ...options,
});
const output = (result) => result.result.content?.map((part) => part.text ?? '').join('\n') ?? '';
const calls = (eventName, dir) => fixture.calls.filter((item) => item.hook_event_name === eventName && (!dir || item.cwd === dir));
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
async function until(predicate) {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('Timed out waiting for fixture callback');
}

try {
  await fs.mkdir(oldDir);
  await fs.mkdir(newDir);
  await fs.symlink(newDir, alias, 'dir');
  const fixturePath = path.join(root, 'candidate.mjs');
  const spawnImport = "from 'node:child_process'";
  assert.ok(candidate.includes(spawnImport));
  // Execute the reviewed source unchanged apart from substituting only the
  // child process import. No graph subprocess or index ever runs in this test.
  await fs.writeFile(fixturePath, candidate.replace(spawnImport, "from './fake-spawn.mjs'"));
  await fs.writeFile(path.join(root, 'fake-spawn.mjs'), `
import { EventEmitter } from 'node:events';
export function spawn() {
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.destroy = () => {};
  child.kill = () => {};
  child.stdin.end = (input) => queueMicrotask(async () => {
    const request = JSON.parse(input);
    globalThis.__cbmFixture.calls.push(request);
    try {
      const result = await globalThis.__cbmFixture.respond(request);
      if (result.error) { child.emit('error', new Error('fixture subprocess error')); return; }
      child.stdout.emit('data', Buffer.from(result.invalid ? 'invalid JSON' : JSON.stringify({ hookSpecificOutput: { additionalContext: result.context } })));
      child.emit('close', Object.hasOwn(result, 'code') ? result.code : 0, result.signal);
    } catch (error) { child.emit('error', error); }
  });
  return child;
}
`);
  globalThis.__cbmFixture = fixture;
  const plugin = (await import(pathToFileURL(fixturePath).href)).default;
  const oldServer = await plugin.server({ directory: oldDir });
  const legacyOutput = { output: 'LEGACY' };
  await oldServer['tool.execute.after']({ sessionID: 'legacy', tool: 'read', args: { filePath: 'fixture.ts' } }, legacyOutput);
  assert.match(legacyOutput.output, /LEGACY\nLIFECYCLE:old\nLOOKUP:Read:old/);
  fixture.calls.length = 0;

  const context = { session: { get: async ({ sessionID }) => {
    const current = sessions.get(sessionID);
    if (current instanceof Error) throw current;
    return current;
  } } };
  async function register() {
    let callback;
    await plugin.setup({ ...context, tool: { hook: async (name, handler) => {
      assert.equal(name, 'execute.after');
      callback = handler;
    } } });
    assert.equal(typeof callback, 'function');
    return callback;
  }
  const after = await register();
  const secondRegistration = await register();

  // A warmed session physically moved to a different directory uses the new
  // directory for each read/grep/glob and emits one new lifecycle.
  sessions.set('moving', session('moving', oldDir));
  const beforeMove = event('moving');
  await after(beforeMove);
  assert.equal(output(beforeMove), 'ORIGINAL\nLIFECYCLE:old\nLOOKUP:Read:old');
  sessions.set('moving', session('moving', newDir));
  for (const tool of ['grep', 'glob', 'read']) {
    const request = event('moving', tool);
    await after(request);
    assert.match(output(request), new RegExp(`LOOKUP:${{ grep: 'Grep', glob: 'Glob', read: 'Read' }[tool]}:new`));
    assert.doesNotMatch(output(request), /:old/);
  }
  assert.equal(calls('SessionStart', oldDir).length, 1);
  assert.equal(calls('SessionStart', newDir).length, 1);
  assert.equal(fixture.calls.filter((p) => p.cwd === newDir).length, 4);
  sessions.set('moving', session('moving', alias));
  const symlinkTool = event('moving', 'glob');
  await secondRegistration(symlinkTool);
  assert.equal(output(symlinkTool), 'ORIGINAL\nLOOKUP:Glob:new');
  assert.equal(calls('SessionStart', newDir).length, 1, 'canonical alias and second registration do not repeat lifecycle');
  sessions.set('moving', session('moving', oldDir));
  const back = event('moving');
  await after(back);
  assert.equal(output(back), 'ORIGINAL\nLOOKUP:Read:old', 'returning to an already delivered directory does not repeat lifecycle');

  // There is no stale fallback when session resolution is unavailable or its
  // identity/path is inconsistent, including after a warm session.
  for (const invalid of [new Error('lookup failed'), session('different', oldDir), session('moving', 'relative'), session('moving', path.join(root, 'missing')), undefined]) {
    const priorCalls = fixture.calls.length;
    sessions.set('moving', invalid);
    const request = event('moving');
    await after(request);
    assert.equal(output(request), 'ORIGINAL');
    assert.equal(fixture.calls.length, priorCalls);
  }
  const nonDirectory = path.join(root, 'regular-file');
  await fs.writeFile(nonDirectory, 'fixture');
  sessions.set('moving', session('moving', nonDirectory));
  const priorCalls = fixture.calls.length;
  await after(event('moving'));
  assert.equal(fixture.calls.length, priorCalls);

  // Empty, invalid JSON, and subprocess errors must not consume lifecycle.
  for (const [id, failure] of [['empty', { context: '' }], ['invalid', { invalid: true }], ['error', { error: true }], ['exit-error', { context: 'NOTE_FROM_FAILED_CHILD', code: 1 }], ['terminated', { context: 'NOTE_FROM_SIGNALED_CHILD', code: null, signal: 'SIGTERM' }]]) {
    sessions.set(id, session(id, newDir));
    let failOnce = true;
    fixture.respond = (payload) => {
      if (payload.hook_event_name === 'SessionStart' && failOnce) { failOnce = false; return failure; }
      return defaultResponse(payload);
    };
    const first = event(id), second = event(id), third = event(id);
    await after(first);
    assert.equal(output(first), 'ORIGINAL\nLOOKUP:Read:new');
    await after(second);
    assert.equal(output(second), 'ORIGINAL\nLIFECYCLE:new\nLOOKUP:Read:new');
    await after(third);
    assert.equal(output(third), 'ORIGINAL\nLOOKUP:Read:new');
  }
  fixture.respond = defaultResponse;

  // A successful subprocess is not a successful delivery if its tool result
  // cannot be augmented. A later supported tool can retry.
  sessions.set('shape', session('shape', newDir));
  const unsupported = event('shape', 'read', { result: { other: 'unchanged' } });
  await after(unsupported);
  assert.deepEqual(unsupported.result, { other: 'unchanged' });
  const malformed = event('shape', 'read', { result: { content: [{ type: 'text', text: { fixture: true } }] } });
  await after(malformed);
  assert.deepEqual(malformed.result, { content: [{ type: 'text', text: { fixture: true } }] }, 'malformed text is never coerced');
  const supported = event('shape');
  await after(supported);
  assert.match(output(supported), /LIFECYCLE:new/);

  // Abort while a lifecycle attempt is running. Nothing is delivered for the
  // aborted callback, and a following callback can try again.
  sessions.set('abort', session('abort', newDir));
  const holdAbort = deferred();
  let abortLifecycleCalls = 0;
  fixture.respond = (payload) => {
    if (payload.hook_event_name === 'SessionStart' && ++abortLifecycleCalls === 1) return holdAbort.promise;
    return defaultResponse(payload);
  };
  const controller = new AbortController();
  const aborted = event('abort', 'read', { signal: controller.signal });
  const aborting = after(aborted);
  await until(() => abortLifecycleCalls === 1);
  controller.abort();
  holdAbort.resolve({ context: 'LIFECYCLE:new' });
  await aborting;
  assert.equal(output(aborted), 'ORIGINAL');
  const retry = event('abort');
  await after(retry);
  assert.match(output(retry), /LIFECYCLE:new/);
  assert.equal(abortLifecycleCalls, 2);

  // An in-flight result can finish after a move; discard it and leave the
  // new canonical directory eligible for its own lifecycle and lookup.
  sessions.set('in-flight', session('in-flight', oldDir));
  const heldMove = deferred();
  let moveStarted = false;
  fixture.respond = (payload) => {
    if (payload.cwd === oldDir && payload.hook_event_name === 'SessionStart') { moveStarted = true; return heldMove.promise; }
    return defaultResponse(payload);
  };
  const stale = event('in-flight');
  const moving = after(stale);
  await until(() => moveStarted);
  sessions.set('in-flight', session('in-flight', newDir));
  heldMove.resolve({ context: 'LIFECYCLE:old' });
  await moving;
  assert.equal(output(stale), 'ORIGINAL');
  fixture.respond = defaultResponse;
  const fresh = event('in-flight');
  await after(fresh);
  assert.equal(output(fresh), 'ORIGINAL\nLIFECYCLE:new\nLOOKUP:Read:new');

  // Coalesced success produces one lifecycle, with each individual lookup
  // still delivered. Coalesced failure remains retryable.
  for (const [id, lifecycleNote] of [['concurrent-ok', 'LIFECYCLE:new'], ['concurrent-empty', '']]) {
    sessions.set(id, session(id, newDir));
    const hold = deferred();
    let attempts = 0;
    fixture.respond = (payload) => {
      if (payload.hook_event_name === 'SessionStart') { attempts += 1; return hold.promise; }
      return defaultResponse(payload);
    };
    const events = ['read', 'grep', 'glob'].map((tool) => event(id, tool));
    const lookupsBefore = fixture.calls.filter((p) => p.hook_event_name !== 'SessionStart').length;
    const running = events.map((item) => after(item));
    await until(() => fixture.calls.filter((p) => p.hook_event_name !== 'SessionStart').length >= lookupsBefore + 3);
    assert.equal(attempts, 1);
    hold.resolve({ context: lifecycleNote });
    await Promise.all(running);
    assert.equal(events.filter((item) => output(item).includes('LIFECYCLE:')).length, lifecycleNote ? 1 : 0);
    assert.ok(events.every((item) => output(item).includes('LOOKUP:')));
    fixture.respond = defaultResponse;
    const next = event(id);
    await after(next);
    assert.equal(output(next).includes('LIFECYCLE:'), !lifecycleNote);
  }

  console.log('PASS: V1 unchanged; V2 read/grep/glob authoritative canonical cwd, no stale fallback, move during lookup, retries, failed or signalled subprocess JSON, cancellation, unsupported and malformed result, concurrent once and canonical alias.');
} finally {
  delete globalThis.__cbmFixture;
  await fs.rm(root, { recursive: true, force: true });
}
