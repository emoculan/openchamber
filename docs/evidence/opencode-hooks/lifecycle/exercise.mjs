// Run from a built checkout. All hook commands, model responses and sessions are local fixtures.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { reservePort, wait } from '../../../../scripts/perf/cdp.mjs';
import { startIsolatedServer } from '../../../../scripts/perf/isolated-server.mjs';
import { hasHookDiagnostic } from '../result-integration/model-input.mjs';

const root = mkdtempSync(join(tmpdir(), 'oc-lifecycle-'));
const project = join(root, 'project');
const history = join(root, 'events');
const joinChildren = process.argv.includes('--join');
const requests = [];
let sawRecap = false;
let leaked = false;
const provider = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { model, messages, tools } = JSON.parse(raw);
  const agent = tools?.length > 0;
  const next = { parent: 'child', root: 'middle', middle: 'leaf' }[model];
  const launch = agent && next && !requests.some(call => call.model === model);
  const read = agent && model === 'child' && !requests.some(call => call.model === model);
  const body = JSON.stringify(messages);
  leaked ||= hasHookDiagnostic(body);
  sawRecap ||= !agent && body.includes('User message with attached context:') && body.includes('SESSION_NOTE');
  if (agent) {
    requests.push({ model, session: body.includes('SESSION_NOTE'), child: body.includes('CHILD_NOTE') });
    if (model === 'middle' && body.includes('LEAF_RESULT')) {
      writeFileSync(join(root, 'leaf-reported'), '');
      await until('late child callback', () => existsSync(join(root, 'late-return')));
    }
    if (model === 'root' && body.includes('MIDDLE_RESULT')) writeFileSync(join(root, 'middle-reported'), '');
  }
  if (agent && model === 'overlap' && requests.filter(call => call.model === model).length === 2) {
    writeFileSync(join(root, 'second-request'), '');
    await until('overlapping Stop completed', () => existsSync(join(root, 'release-answer')));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    object: 'chat.completion.chunk', id: 'chatcmpl-local', model, created: 0, choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  frame({ role: 'assistant', content: '' });
  if (launch) {
    const args = { agent: 'general', model: `perf/${next}`, description: 'Check child context', prompt: 'Report ready.' };
    frame({ tool_calls: [{ index: 0, id: 'call_child', type: 'function', function: { name: 'subagent', arguments: JSON.stringify(args) } }] });
  } else if (read) {
    const args = { path: 'perf-read/alpha.ts', limit: 1 };
    frame({ tool_calls: [{ index: 0, id: 'call_read', type: 'function', function: { name: 'read', arguments: JSON.stringify(args) } }] });
  } else frame({ content: model === 'leaf' ? 'LEAF_RESULT' : model === 'middle' ? 'MIDDLE_RESULT' : 'Ready' });
  frame({}, launch || read ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
});

const events = () => existsSync(history) ? readFileSync(history, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const until = async (name, check) => {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await wait(100);
  }
  throw new Error(`Timeout: ${name}. Events: ${events().map(e => e.event).join(', ')}. Requests: ${JSON.stringify(requests)}`);
};

let app;
try {
  await new Promise(done => provider.listen(0, '127.0.0.1', done));
  const fixturePort = provider.address().port;
  const models = Object.fromEntries(['parent', 'child', 'solo', 'overlap', 'root', 'middle', 'leaf'].map(name => [name, { name, tool_call: true }]));
  const config = {
    providers: { perf: { package: '@opencode/ai/providers/openai-compatible', name: 'Local fixture', models,
      settings: { baseURL: `http://127.0.0.1:${fixturePort}/v1`, apiKey: 'fixture-only' } } },
    model: 'perf/solo', small_model: 'perf/solo', autoupdate: false, share: 'disabled',
  };
  app = await startIsolatedServer({
    repo: process.cwd(), dist: resolve('packages/web/dist'), state: join(root, 'state'), project,
    port: await reservePort(), fixturePort, opencodeBinary: null, logFile: join(root, 'server.log'),
    env: {
      OPENCHAMBER_BUNDLED_OPENCODE_SERVER_DIR: resolve('packages/web/build/opencode-server'),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(config), SHELL: '/bin/bash',
      OPENCODE_FLAGS: joinChildren ? 'subagent_join' : '-subagent_join',
      NO_PROXY: 'localhost,127.0.0.1', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1',
    },
  });
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(app.url + path, { method, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', 'x-opencode-directory': project } });
    assert.ok(response.ok, `${method} ${path}: ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  await until('bundled OpenCode', async () => (await api('/health')).isOpenCodeReady);
  assert.equal((await api('/api/hooks')).global.hooks.length, 0);
  const script = join(root, 'fixture.mjs');
  writeFileSync(script, `
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    const { hook_event_name: event, hook_id: id, session_id: session, parent_id: parent, agent } = JSON.parse(readFileSync(0, 'utf8'));
    appendFileSync(new URL('./events', import.meta.url), JSON.stringify({ event, id, session, parent, agent }) + '\\n');
    if (event === 'SubagentStart' && readFileSync(new URL('./events', import.meta.url), 'utf8')
      .trim().split('\\n').some(line => { const item = JSON.parse(line); return item.session === parent && item.parent; })) {
      while (!existsSync(new URL('./leaf-reported', import.meta.url))) await delay(25);
      writeFileSync(new URL('./late-return', import.meta.url), '');
    }
    const overlap = new URL('./overlap', import.meta.url);
    if (id === 'Stop' && existsSync(overlap) && readFileSync(overlap, 'utf8') === session) {
      while (!existsSync(new URL('./second-request', import.meta.url))) await delay(25);
    }
    if (id === 'skip') console.log(JSON.stringify({ hookSpecificOutput: { skipped: true } }));
    else if (event === 'Stop') console.log(JSON.stringify({ decision: 'block', reason: 'PRIVATE_REASON' }));
    else console.log(JSON.stringify({ additionalContext: event === 'SessionStart' ? 'SESSION_NOTE' : 'CHILD_NOTE' }));
  `);
  const hooks = ['SessionStart', 'SubagentStart', 'Stop', 'skip'].map(id => ({
    id, name: id, event: id === 'skip' ? 'Stop' : id, command: `node ${JSON.stringify(script)}`,
    enabled: true, timeoutMs: 5000, matcher: '',
  }));
  const saved = await api('/api/hooks', { hooks, approveIds: hooks.map(h => h.id) }, 'PUT');
  assert.equal(saved.global.hooks.filter(h => h.approved).length, hooks.length);
  const begin = async id => {
    const { sessionId } = await api('/api/openchamber/sessions', { directory: project, title: id, providerID: 'perf', modelID: id });
    if (id === 'overlap') writeFileSync(join(root, 'overlap'), sessionId);
    await api(`/api/session/${sessionId}/prompt`, { text: `Run ${id}.`, model: { providerID: 'perf', id } });
    return sessionId;
  };
  const warning = sessionID => until('non-resuming Stop warning', async () => {
    const info = await api(`/api/openchamber/sessions/${sessionID}/metadata?directory=${encodeURIComponent(project)}`);
    const summary = info.metadata?.openchamberHookStop;
    if (!summary) {
      assert.ok(Object.hasOwn(info, 'metadata'), `Unexpected response: ${Object.keys(info)}`);
      assert.ok(!readFileSync(join(root, 'server.log'), 'utf8').includes('Could not save the Stop summary'));
      return false;
    }
    assert.ok(!JSON.stringify(info).includes('PRIVATE_REASON'));
    assert.ok(Number.isSafeInteger(summary.at) && summary.at > 0);
    assert.deepEqual(summary, {
      sessionID, status: 'warning', count: 1, unsupported: true, at: summary.at,
      outcomes: [{ hookId: 'Stop', hookName: 'Stop', scope: 'global', status: 'error', exitCode: 0, warning: true }],
    });
    assert.deepEqual((await api(`/api/session/${sessionID}/inbox`)).data, []);
    return true;
  });
  const solo = await begin('solo');
  await warning(solo);
  assert.deepEqual(events().filter(e => e.session === solo).map(e => e.id), ['SessionStart', 'Stop', 'skip']);
  console.log('PASS Stop warning with no private reason and no completion for a skipped hook');
  const parent = await begin('parent');
  await until('child turn and Stop', () => events().some(e => e.parent === parent && e.event === 'SubagentStart')
    && events().some(e => e.event === 'Stop' && e.session !== parent && e.session !== solo));
  const child = events().filter(e => e.event === 'SubagentStart');
  assert.equal(child.length, 1);
  assert.equal(child[0].parent, parent);
  assert.equal(child[0].agent, 'general');
  assert.equal(events().filter(e => e.event === 'SessionStart' && e.session === child[0].session).length, 1);
  await warning(child[0].session);
  assert.deepEqual(requests.filter(r => r.model === 'child'), [
    { model: 'child', session: true, child: true }, { model: 'child', session: true, child: false },
  ]);
  assert.ok(!JSON.stringify(await api(`/api/session/${child[0].session}/message`)).includes('CHILD_NOTE'));
  assert.ok(requests.some(r => r.model === 'parent' && r.session));
  assert.ok(requests.every(r => r.model === 'child' || !r.child));
  assert.equal(requests.filter(r => r.model === 'solo').length, 1);
  console.log('PASS both contexts reached the child once, child context stayed out of the parent, Stop did not resume the solo model');
  const overlap = await begin('overlap');
  const stopped = () => events().filter(e => e.session === overlap && e.event === 'Stop');
  await until('first Stop started', () => stopped().length === 1);
  await api(`/api/session/${overlap}/prompt`, { text: 'Another turn.', model: { providerID: 'perf', id: 'overlap' } });
  await warning(overlap);
  writeFileSync(join(root, 'release-answer'), '');
  await until('second Stop completed', () => stopped().length >= 4);
  assert.equal(requests.filter(r => r.model === 'overlap').length, 2);
  console.log('PASS a delayed Stop finished during the next answer without an inbox item or extra model step');
  if (joinChildren) {
    const top = await begin('root');
    await until('joined middle report reached root', () => existsSync(join(root, 'middle-reported')));
    const childOf = parentID => events().find(e => e.event === 'SubagentStart' && e.parent === parentID)?.session;
    const middle = childOf(top);
    const leaf = childOf(middle);
    assert.ok(middle && leaf && existsSync(join(root, 'late-return')));
    await warning(leaf);
    assert.deepEqual(requests.filter(r => r.model === 'leaf'), [{ model: 'leaf', session: true, child: false }]);
    assert.equal(requests.filter(r => r.model === 'middle' && r.child).length, 1);
    assert.ok(requests.every(r => r.model !== 'root' || !r.child));
    console.log('PASS nested reports reached the root with subagent_join and a late leaf callback');
  }
  await until('recap with startup context', () => sawRecap);
  assert.equal(leaked, false);
  console.log('PASS startup context reached the recap and hook diagnostics stayed out of all model requests');
  if (process.argv.includes('--keep')) {
    console.log(`Inspect ${app.url}/?session=${solo} (PID ${process.pid})`);
    await new Promise(done => {
      process.once('SIGTERM', done);
      process.once('SIGINT', done);
      setTimeout(done, 180_000).unref();
    });
  }
} finally {
  await app?.stop();
  provider.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
