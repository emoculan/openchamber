// Run from a built checkout. All hook commands, model responses and sessions are local fixtures.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { reservePort, wait } from '../../../../scripts/perf/cdp.mjs';
import { startIsolatedServer } from '../../../../scripts/perf/isolated-server.mjs';

const root = mkdtempSync(join(tmpdir(), 'oc-lifecycle-'));
const project = join(root, 'project');
const history = join(root, 'events');
const requests = [];
const provider = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { model, messages, tools } = JSON.parse(raw);
  const agent = tools?.length > 0;
  if (agent) {
    const body = JSON.stringify(messages);
    if (body.includes('Stop cannot block') || body.includes('PRIVATE_REASON')) requests.push({ model: 'unexpected notice' });
    requests.push({ model, session: body.includes('SESSION_NOTE') });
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
  frame({ content: 'Ready' });
  frame({}, 'stop');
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
  const models = Object.fromEntries(['solo', 'overlap'].map(name => [name, { name, tool_call: true }]));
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
      OPENCODE_DISABLE_MODELS_FETCH: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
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
    const { hook_event_name: event, hook_id: id, session_id: session } = JSON.parse(readFileSync(0, 'utf8'));
    appendFileSync(new URL('./events', import.meta.url), JSON.stringify({ event, id, session }) + '\\n');
    const overlap = new URL('./overlap', import.meta.url);
    if (id === 'Stop' && existsSync(overlap) && readFileSync(overlap, 'utf8') === session) {
      while (!existsSync(new URL('./second-request', import.meta.url))) await delay(25);
    }
    if (id === 'skip') console.log(JSON.stringify({ hookSpecificOutput: { skipped: true } }));
    else if (event === 'Stop') console.log(JSON.stringify({ decision: 'block', reason: 'PRIVATE_REASON' }));
    else console.log(JSON.stringify({ additionalContext: 'SESSION_NOTE' }));
  `);
  const hooks = ['SessionStart', 'Stop', 'skip'].map(id => ({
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
  let lastAt;
  const warning = (sessionID, previous = 0) => until('non-resuming Stop warning', async () => {
    const info = await api(`/api/openchamber/sessions/${sessionID}/metadata?directory=${encodeURIComponent(project)}`);
    const summary = info.metadata?.openchamberHookStop;
    if (!summary) {
      assert.ok(Object.hasOwn(info, 'metadata'), `Unexpected response: ${Object.keys(info)}`);
      assert.ok(!readFileSync(join(root, 'server.log'), 'utf8').includes('Could not save the Stop summary'));
      return false;
    }
    if (summary.at <= previous) return false;
    lastAt = summary.at;
    assert.equal(summary.outcomes.length,1);
    const { outcomes, ...rest }=summary;
    assert.equal(outcomes[0].warning,true);
    assert.equal(outcomes[0].status,'error');
    assert.ok(!('reason' in outcomes[0]) && !('notice' in outcomes[0]));
    assert.deepEqual(rest, { sessionID, status: 'warning', count: 1, unsupported: true, at: summary.at });
    assert.ok(!JSON.stringify(info).includes('PRIVATE_REASON'));
    assert.deepEqual((await api(`/api/session/${sessionID}/inbox`)).data, []);
    return true;
  });
  const solo = await begin('solo');
  await warning(solo);
  assert.deepEqual(events().filter(e => e.session === solo).map(e => e.id), ['SessionStart', 'Stop', 'skip']);
  console.log('PASS Stop warning with no private reason and no completion for a skipped hook');
  assert.equal(requests.filter(r => r.model === 'solo').length, 1);
  assert.ok(requests[0].session);
  console.log('PASS only one fixture request including startup context');
  const overlap = await begin('overlap');
  const stopped = () => events().filter(e => e.session === overlap && e.event === 'Stop');
  await until('first Stop started', () => stopped().length === 1);
  await api(`/api/session/${overlap}/prompt`, { text: 'Another turn.', model: { providerID: 'perf', id: 'overlap' } });
  await warning(overlap);
  writeFileSync(join(root, 'release-answer'), '');
  await until('second Stop completed', () => stopped().length >= 4);
  await warning(overlap, lastAt);
  assert.equal(requests.filter(r => r.model === 'overlap').length, 2);
  assert.ok(!requests.some(r => r.model === 'unexpected notice'));
  console.log('PASS a delayed Stop finished during the next answer without an inbox item or extra model step');
  assert.equal(requests.filter(r => r.model === 'solo').length, 1);
} finally {
  await app?.stop();
  provider.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
