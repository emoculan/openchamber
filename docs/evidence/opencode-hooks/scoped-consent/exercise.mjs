// Run from the checkout root after building packages/web. All sessions, tools and browser data are local fixtures.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startIsolatedServer } from '../../../../scripts/perf/isolated-server.mjs';
import { AGENT_READ_FILES } from '../../../../scripts/perf/fixture-provider.mjs';
import { CdpClient, evaluateValue, findPageTarget, launchChrome, reservePort, resolveChrome, wait } from '../../../../scripts/perf/cdp.mjs';

const root = mkdtempSync(join(tmpdir(), 'oc-consent-'));
const project = join(root, 'project');
const model = 'consent-fixture';
const shell = (command, description) => ({ name: 'shell', arguments: JSON.stringify({ command, description }) });
const status = 'Değişen dosyaları bulmak için Git durumunu kontrol edeceğim.';
const commands = [shell('git status --short', status), shell('git status -sb', status),
  shell(`git diff --stat -- ${AGENT_READ_FILES[0]}`, 'Değişikliklerin boyutunu kontrol edeceğim.')];
const readPr = `gh api graphql -f query='query { repository(owner:"studio", name:"tools") { pullRequest(number:17) { state reviewThreads(last:100) { totalCount nodes { isResolved comments(last:5) { nodes { updatedAt body } } } } } } }' --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved == false)'`;
const review = [shell(readPr, 'Yanıt bekleyen inceleme yorumlarını bulmak için PR’ı okuyacağım.')];
const newComments = readPr.replace('.isResolved == false', '.comments.nodes[0].updatedAt > "2026-12-27T00:00:00Z"');
const nextPr = newComments.replace('number:17', 'number:18').replace('12-27', '12-28');
const repeatedReviews = [
  shell(newComments, 'Yeni yorumları bulmak için ilk PR’ı okuyacağım.'),
  shell(nextPr, 'İkinci PR’daki son yorumları kontrol edeceğim.'),
  shell(nextPr.replace('name:"tools"', 'name:"other"'), 'Diğer deponun yorumlarını kontrol edeceğim.'),
];
const sources = [
  ...AGENT_READ_FILES.map(path => ({ name: 'read', arguments: JSON.stringify({ path, limit: 2 }) })),
  { name: 'glob', arguments: JSON.stringify({ pattern: '**/*.ts' }) },
  { name: 'grep', arguments: JSON.stringify({ pattern: 'export', include: '*.ts' }) },
];
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const step = body.messages.filter(m => m.role === 'tool').length;
  const prompt = JSON.stringify(body.messages.find(message => message.role === 'user')?.content ?? '');
  const scenario = prompt.includes('İki PR') ? repeatedReviews : prompt.includes('PR yorumlarını incele') ? review
    : prompt.includes('Kaynak dosyalarını oku') ? sources : commands;
  const call = body.tools?.length && scenario[step];
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    object: 'chat.completion.chunk', id: 'chatcmpl-fixture', model, created: 0, choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  frame({ role: 'assistant', content: '' });
  if (call) {
    frame({ tool_calls: [{ index: 0, id: `call_fixture_${step}`, type: 'function', function: call }] });
  } else frame({ content: 'Done' });
  frame({}, call ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
});
const until = async (label, read) => {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${label}`);
};
let app, chrome, client;
try {
  await new Promise(ok => provider.listen(0, '127.0.0.1', ok));
  const fixturePort = provider.address().port;
  const config = {
    providers: { perf: { package: '@opencode/ai/providers/openai-compatible', name: 'Local fixture',
      settings: { baseURL: `http://127.0.0.1:${fixturePort}/v1`, apiKey: 'fixture-only' },
      models: { [model]: { name: 'Fixture', tool_call: true } } } },
    model: `perf/${model}`, small_model: `perf/${model}`, autoupdate: false, share: 'disabled',
  };
  writeFileSync(join(root, 'gh'), [
    '#!/bin/sh',
    '[ "$1 $2" = "api graphql" ] || exit 1',
    'printf "%s\\n" "$4" "$6" >> "${0%/*}/gh-calls"',
  ].join('\n'), { mode: 0o700 });
  app = await startIsolatedServer({
    repo: process.cwd(), dist: resolve('packages/web/dist'), state: join(root, 'state'), project,
    port: await reservePort(), fixturePort, opencodeBinary: null, logFile: join(root, 'server.log'),
    env: {
      OPENCHAMBER_BUNDLED_OPENCODE_SERVER_DIR: resolve('packages/web/build/opencode-server'),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(config), SHELL: '/bin/bash', PATH: `${root}:/usr/local/bin:/usr/bin:/bin`,
      NO_PROXY: 'localhost,127.0.0.1', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1',
    },
  });
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(app.url + path, { method, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-opencode-directory': project }, signal: AbortSignal.timeout(30000) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 180)}`);
    return text ? JSON.parse(text) : null;
  };
  await until('OpenCode ready', async () => (await api('/health')).isOpenCodeReady);
  const settings = await api('/api/config/settings');
  const projectId = settings.projects.find(item => item.path === project)?.id;
  assert.ok(projectId);
  assert.equal((await api('/api/hooks')).global.hooks.length, 0);
  const gate = join(root, 'ask.mjs');
  writeFileSync(gate, `
    import { appendFileSync, readFileSync } from 'node:fs';
    const e = JSON.parse(readFileSync(0, 'utf8'));
    appendFileSync(new URL('./calls', import.meta.url), e.hook_event_name + '\\n');
    if (e.hook_event_name === 'PreToolUse') console.log(JSON.stringify({ hookSpecificOutput: {
      permissionDecision: 'ask', permissionDecisionReason: 'Explicit approval required for this repository operation.', lockInput: true,
    } }));
  `);
  const hooks = ['PreToolUse', 'PostToolUse'].map(event => ({ id: `fixture-${event}`, name: event, event,
    command: `node ${JSON.stringify(gate)}`, matcher: '^(shell|read|glob|grep)$', timeoutMs: 10000, enabled: true }));
  const saved = await api('/api/hooks', { hooks, approveIds: hooks.map(h => h.id) }, 'PUT');
  assert.equal(saved.global.hooks.filter(h => h.approved).length, 2);
  const counts = name => readFileSync(join(root, 'calls'), 'utf8').split('\n').filter(v => v === name).length;
  const begin = async title => {
    const { sessionId } = await api('/api/openchamber/sessions', { directory: project, title, providerID: 'perf', modelID: model });
    assert.ok(sessionId);
    await api(`/api/session/${sessionId}/prompt`, { text: title, model: { providerID: 'perf', id: model } });
    return sessionId;
  };
  const pending = (id, previous) => until('pending form', async () =>
    (await api(`/api/session/${id}/form`)).data.find(form => form.id !== previous));
  const session = await begin('Git durumunu incele');
  const first = await pending(session);
  assert.equal(first.metadata.readScope?.kind, 'git-status');
  assert.match(first.metadata.purpose, /Değişen dosyaları/);
  assert.deepEqual(first.fields[0].options.map(o => o.value), ['no', 'onaylıyorum', 'session-read']);
  console.log('PASS bundled OpenCode, managed shell description, verified Git status and scoped form');
  const port = await reservePort();
  chrome = launchChrome({ chrome: resolveChrome(), port, headless: true, profileDir: join(root, 'chrome') });
  client = new CdpClient((await findPageTarget(port)).webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');
  const evaluate = expr => evaluateValue(client, expr);
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 820, deviceScaleFactor: 1, mobile: false });
  await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('openchamber.i18n.v1', JSON.stringify({ locale: 'tr' }))` });
  const open = async id => {
    await client.send('Page.navigate', { url: `${app.url}/?session=${encodeURIComponent(id)}` });
    await until('localized card', () => evaluate(`document.body.innerText.includes('Bu oturumda izin ver')`));
  };
  await open(session);
  const loaded = client.once('Page.loadEventFired');
  await client.send('Page.reload');
  await loaded;
  await until('same card on reload', () => evaluate(`document.querySelector('details:not([open]) pre')?.textContent.includes('git status --short')`));
  assert.equal((await pending(session)).id, first.id);
  const detail = `Array.from(document.querySelectorAll('details')).find(d => d.querySelector('pre')?.textContent.includes('git status --short'))`;
  await until('visible summary', () => evaluate(`Boolean(${detail}?.querySelector('summary').checkVisibility() && document.readyState === "complete")`));
  await evaluate(`new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(() => ok(true))))`);
  await evaluate(`${detail}.querySelector('summary').focus()`);
  assert.equal(await evaluate('document.activeElement.tagName'), 'SUMMARY');
  const enter = async () => {
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await client.send('Input.dispatchKeyEvent', { ...key, type: 'keyDown', text: '\r' });
    await client.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  };
  await enter();
  await until('details open', () => evaluate(`${detail}.open`));
  await enter();
  await until('details closed', () => evaluate(`!${detail}.open`));
  console.log('PASS reload preserves pending form; Enter opens and closes the literal command');
  const click = label => until(label, () => evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button:enabled')).find(b => b.checkVisibility() && b.innerText.trim().split('\\n')[0] === ${JSON.stringify(label)});
    if (button) { button.click(); return true; }
  })()`));
  await click('Bu oturumda izin ver');
  await click('Gönder');
  const next = await pending(session, first.id);
  assert.equal(next.metadata.readScope?.kind, 'git-diff');
  assert.equal(counts('PreToolUse'), 3);
  await until('both status calls completed', () => counts('PostToolUse') === 2);
  const tools = async id => (await api(`/api/session/${id}/message?directory=${encodeURIComponent(project)}`)).data
    .reverse().flatMap(m => m.parts ?? m.content ?? []).filter(p => p.type === 'tool');
  assert.deepEqual((await tools(session)).map(call => call.state.status), ['completed', 'completed', 'running']);
  console.log('PASS two different status calls, one decision, both guards ran twice; diff asked separately');
  await click('Ret');
  await click('Gönder');
  await until('rejection', async () => (await tools(session)).at(-1).state.status === 'error');
  const second = await begin('Yeni oturum');
  const single = await pending(second);
  assert.equal(single.metadata.readScope?.kind, 'git-status');
  assert.equal(counts('PostToolUse'), 2);
  assert.equal(counts('PreToolUse'), 4);
  console.log('PASS rejected diff did not run; new session asks for status again');
  await open(second);
  await click('Bu seferlik izin ver');
  await click('Gönder');
  const retry = await pending(second, single.id);
  assert.equal(retry.metadata.readScope?.kind, 'git-status');
  assert.match(retry.metadata.target, /^git status -sb /);
  await until('first status complete', () => counts('PostToolUse') === 3);
  console.log('PASS approving once asks again for the next status check');
  const third = await begin('PR yorumlarını incele');
  const pr = await pending(third);
  assert.deepEqual(pr.metadata.readScope, { kind: 'pull-request', target: 'studio/tools', number: 17 });
  assert.ok(pr.fields[0].description.includes(readPr));
  await open(third);
  const panel = `document.querySelector('[role="dialog"][aria-label="Onay gerekli"]')`;
  await until('PR scope in the dock', () => evaluate(`${panel}?.innerText.includes("studio/tools #17")`));
  assert.doesNotMatch(await evaluate(`${panel}.innerText`), /gh api graphql/);
  const capture = async number => {
    if (!process.env.CONSENT_FRAMES) return;
    await evaluate(`Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(() => {}))).then(() => true)`);
    const { data } = await client.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(process.env.CONSENT_FRAMES, `frame-${number}.png`), Buffer.from(data, 'base64'), { flag: 'wx' });
  };
  await capture(1);
  await evaluate(`${panel}.querySelector('summary').focus()`);
  await enter();
  await until('PR technical details', () => evaluate(`${panel}.querySelector('details[open] pre')?.textContent.includes("gh api graphql")`));
  await capture(2);
  await enter();
  await click('Ret');
  await capture(3);
  await click('Gönder');
  await until('PR denial', async () => (await tools(third)).at(-1).state.status === 'error');
  assert.equal(counts('PreToolUse'), 6);
  assert.equal(counts('PostToolUse'), 3);
  console.log('PASS Turkish PR card in the dock hides the full GraphQL query until expanded; declined before execution');
  const files = await begin('Kaynak dosyalarını oku');
  const read = await pending(files);
  assert.deepEqual(read.metadata.readScope, { kind: 'source', target: project });
  await open(files);
  await click('Bu oturumda izin ver');
  await click('Gönder');
  const glob = await pending(files, read.id);
  assert.equal(glob.metadata.tool, 'glob');
  assert.equal(glob.metadata.readScope, undefined);
  assert.equal(glob.fields[0].options[2].value, 'session');
  const completed = (await tools(files)).filter(p => p.state.status === 'completed');
  assert.deepEqual(completed.map(p => p.state.input.path), AGENT_READ_FILES);
  await click('Bu oturumda izin ver');
  await click('Gönder');
  const grep = await pending(files, glob.id);
  assert.equal(grep.metadata.tool, 'grep');
  assert.equal(grep.metadata.readScope, undefined);
  assert.equal(grep.fields[0].options[2].value, 'session');
  assert.equal(counts('PreToolUse'), 6 + sources.length);
  await until('read and glob callbacks', () => counts('PostToolUse') === 4 + AGENT_READ_FILES.length);
  console.log('PASS one consent across source files; file name and content searches use separate exact grants');
  const projectEnvironment = variables => api(`/api/environment/projects/${projectId}`, { variables }, 'PUT');
  for (const name of ['GIT_WORK_TREE', 'PATH']) {
    const redirected = await begin(`Ortam değişikliği: ${name}`);
    const beforeChange = await pending(redirected);
    assert.equal(beforeChange.metadata.readScope?.kind, 'git-status');
    await open(redirected);
    await projectEnvironment({ [name]: name === 'PATH' ? project : root });
    await click('Bu oturumda izin ver');
    await click('Gönder');
    const afterChange = await pending(redirected, beforeChange.id);
    const [stopped] = await tools(redirected);
    assert.equal(stopped.state.status, 'error', name);
    assert.match(JSON.stringify(stopped.state.error), /target changed after approval/i);
    assert.equal(afterChange.metadata.readScope, undefined);
    assert.deepEqual(afterChange.fields[0].options.map(option => option.value), ['no', 'onaylıyorum']);
    await projectEnvironment({ [name]: null });
    console.log(`PASS changing ${name} while waiting blocks shell creation; the next action only offers one-time approval`);
  }
  const reviews = await begin('İki PR için yeni yorumları bul');
  const firstPr = await pending(reviews);
  assert.deepEqual(firstPr.metadata.readScope, { kind: 'pull-request', target: 'studio/tools', number: 17 });
  await open(reviews);
  await click('Bu oturumda izin ver');
  await click('Gönder');
  const otherRepository = await pending(reviews, firstPr.id);
  assert.deepEqual(otherRepository.metadata.readScope, { kind: 'pull-request', target: 'studio/other', number: 18 });
  const finished = (await tools(reviews)).filter(call => call.state.status === 'completed');
  assert.deepEqual(finished.map(call => call.state.input.command), [newComments, nextPr]);
  await click('Ret');
  await click('Gönder');
  await until('other repository denied', async () => (await tools(reviews)).at(-1).state.status === 'error');
  const queries = readFileSync(join(root, 'gh-calls'), 'utf8').trim().split('\n');
  assert.equal(queries.length, 4);
  assert.match(queries[0], /name:"tools".*pullRequest\(number:17\)/);
  assert.match(queries[1], /2026-12-27/);
  assert.match(queries[2], /name:"tools".*pullRequest\(number:18\)/);
  assert.match(queries[3], /2026-12-28/);
  console.log('PASS one decision across two PR numbers and date filters with a local gh fixture; a different repository asks again');
  const changed = await begin('Kaynak dosyalarını oku: bekleyen dosya değişecek');
  const beforeEdit = await pending(changed);
  assert.deepEqual(beforeEdit.metadata.readScope, { kind: 'source', target: project });
  await open(changed);
  writeFileSync(join(project, AGENT_READ_FILES[0]), 'export const edited = true;\n');
  await click('Bu oturumda izin ver');
  await click('Gönder');
  const afterEdit = await pending(changed, beforeEdit.id);
  const [blocked, following] = await tools(changed);
  assert.equal(blocked.state.status, 'error');
  assert.match(JSON.stringify(blocked.state.error), /approval is no longer valid/i);
  assert.equal(following.state.input.path, AGENT_READ_FILES[1]);
  assert.deepEqual(afterEdit.metadata.readScope, { kind: 'source', target: project });
  console.log('PASS changing the pending source blocks that read and leaves the next file waiting for consent');
} catch (error) {
  if (client) console.error('Locale:', await evaluateValue(client, `[document.documentElement.lang,localStorage.getItem('openchamber.i18n.v1'), performance.getEntriesByType('resource').some(r=>r.name.includes('/tr-'))]`));
  throw error;
} finally {
  client?.close();
  chrome?.kill();
  await app?.stop();
  provider.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
