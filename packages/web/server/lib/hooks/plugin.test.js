import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HOOKS_EVENT_ROUTE, materializeHooksPlugin } from './plugin.js';

const temporaryDirectories = [];
const originalUrl = process.env.OPENCHAMBER_AGENT_TOOL_URL;
const originalToken = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;

afterEach(async () => {
  const pending = globalThis[Symbol.for('openchamber.hooks.pendingContext')];
  if (pending) {
    pending.sessions?.clear?.();
    pending.tools?.clear?.();
    pending.sessionEpochs?.clear?.();
    if ('totalBytes' in pending) pending.totalBytes = 0;
    if ('order' in pending) pending.order = 0;
  }
  const dedupe = globalThis[Symbol.for('openchamber.hooks.eventDedupe')];
  if (dedupe instanceof Map) dedupe.clear();
  vi.unstubAllGlobals();
  if (originalUrl === undefined) delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
  else process.env.OPENCHAMBER_AGENT_TOOL_URL = originalUrl;
  if (originalToken === undefined) delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
  else process.env.OPENCHAMBER_AGENT_TOOL_TOKEN = originalToken;
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const createMockContext = () => {
  const sessionHooks = new Map();
  const toolHooks = new Map();
  const permissionHooks = [];
  const queuedEvents = [];
  let eventWaiter = null;
  let subscription = null;
  let sessionRecord = null;

  const pushEvent = (event) => {
    if (eventWaiter) {
      const resolve = eventWaiter;
      eventWaiter = null;
      resolve({ value: event, done: false });
    } else {
      queuedEvents.push(event);
    }
  };

  const iterator = {
    next: () => {
      if (queuedEvents.length > 0) return Promise.resolve({ value: queuedEvents.shift(), done: false });
      return new Promise((resolve) => {
        eventWaiter = resolve;
      });
    },
  };

  const ctx = {
    location: { directory: '/work/repo' },
    session: {
      hook: async (name, fn) => {
        const list = sessionHooks.get(name) ?? [];
        list.push(fn);
        sessionHooks.set(name, list);
        return { dispose: async () => {} };
      },
      get: async ({ sessionID }) => (sessionRecord && sessionRecord.id === sessionID ? sessionRecord : null),
    },
    tool: {
      hook: async (name, fn) => {
        const list = toolHooks.get(name) ?? [];
        list.push(fn);
        toolHooks.set(name, list);
        return { dispose: async () => {} };
      },
    },
    permission: {
      hook: async (name, fn) => {
        if (name === 'evaluate') permissionHooks.push(fn);
        return { dispose: async () => {} };
      },
    },
    event: {
      subscribe: (options) => {
        subscription = options;
        return { [Symbol.asyncIterator]: () => iterator };
      },
    },
  };

  return {
    ctx,
    sessionHooks,
    toolHooks,
    permissionHooks,
    pushEvent,
    getSubscription: () => subscription,
    setSession: (record) => { sessionRecord = record; },
  };
};

const loadPlugin = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-hooks-plugin-'));
  temporaryDirectories.push(directory);
  const pluginDirectory = await materializeHooksPlugin({ fsPromises: fs, path, instanceDir: directory });
  expect(JSON.parse(await fs.readFile(path.join(pluginDirectory, 'package.json'), 'utf8'))).toMatchObject({ name: 'openchamber-hooks' });
  const mod = await import(`${pathToFileURL(path.join(pluginDirectory, 'index.js')).href}?t=${Date.now()}-${Math.random()}`);
  return mod.default;
};

const configureCallback = () => {
  process.env.OPENCHAMBER_AGENT_TOOL_URL = 'http://127.0.0.1:41234/api/openchamber/agent-tool';
  process.env.OPENCHAMBER_AGENT_TOOL_TOKEN = 'hook-token';
};

const stubFetch = (answer) => {
  const fetchMock = vi.fn(async (_url, init) => new Response(JSON.stringify(answer(JSON.parse(init.body))), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const createDeferred = () => {
  let resolve;
  const promise = new Promise((next) => { resolve = next; });
  return { promise, resolve };
};

const flushMicrotasks = async (count = 8) => {
  for (let index = 0; index < count; index += 1) await Promise.resolve();
};

describe('hooks plugin', () => {
  it('calls the callback route for prompt, tool and permission hooks', async () => {
    configureCallback();
    const answers = [];
    const fetchMock = stubFetch((body) => {
      answers.push(body);
      if (body.event === 'UserPromptSubmit') return { blocked: { reason: 'blocked prompt' } };
      if (body.event === 'PreToolUse') return { updatedInput: { command: 'safe' } };
      if (body.event === 'PermissionRequest') return { effect: 'deny', message: 'denied' };
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const prompt = { sessionID: 'ses_1', messageID: 'msg_1', prompt: { text: 'hello' }, delivery: 'steer', metadata: { source: 'user' } };
    await expect(mock.sessionHooks.get('prompt')[0](prompt)).rejects.toThrow('blocked prompt');
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:41234/api/openchamber/hooks/event');
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe('Bearer hook-token');
    expect(answers[0]).toEqual({
      event: 'UserPromptSubmit',
      directory: '/work/repo',
      sessionID: 'ses_1',
      data: { message_id: 'msg_1', prompt: 'hello', delivery: 'steer', metadata: { source: 'user' } },
    });

    const toolEvent = { tool: 'bash', sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1', codemode: false, input: { command: 'ls' } };
    await mock.toolHooks.get('execute.before')[0](toolEvent);
    expect(toolEvent.input).toEqual({ command: 'safe' });
    expect(answers[1]).toMatchObject({
      event: 'PreToolUse',
      data: { tool_name: 'bash', tool_use_id: 'call_1', tool_input: { command: 'ls' }, agent: 'build' },
    });

    const permission = { sessionID: 'ses_1', agent: 'build', action: 'bash', resources: ['ls'], effect: 'ask' };
    await mock.permissionHooks[0](permission);
    expect(permission).toMatchObject({ effect: 'deny', message: 'denied' });
    expect(answers[2]).toMatchObject({
      event: 'PermissionRequest',
      data: { action: 'bash', resources: ['ls'], effect: 'ask' },
    });
  });

  it('resolves the prompt agent from the session when the prompt event omits it', async () => {
    configureCallback();
    const answers = [];
    stubFetch((body) => {
      answers.push(body);
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    mock.setSession({ id: 'ses_1', agent: 'plan' });
    await plugin.setup(mock.ctx);

    const prompt = { sessionID: 'ses_1', messageID: 'msg_1', prompt: { text: 'hello' }, delivery: 'steer' };
    await mock.sessionHooks.get('prompt')[0](prompt);
    expect(answers[0].data.agent).toBe('plan');
  });

  it('bounds large callback fields and still applies blocking decisions', async () => {
    configureCallback();
    const answers = [];
    stubFetch((body) => {
      answers.push({ body, bytes: Buffer.byteLength(JSON.stringify(body)) });
      if (body.event === 'UserPromptSubmit') return { blocked: { reason: 'prompt too big' } };
      if (body.event === 'PreToolUse') return { blocked: { reason: 'tool too big' } };
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const huge = 'x'.repeat(2 * 1024 * 1024);
    const prompt = { sessionID: 'ses_1', messageID: 'msg_1', prompt: { text: huge }, delivery: 'steer', metadata: { blob: huge } };
    await expect(mock.sessionHooks.get('prompt')[0](prompt)).rejects.toThrow('prompt too big');
    expect(answers[0].bytes).toBeLessThan(2 * 1024 * 1024);
    expect(answers[0].body.inputIncomplete).toBe(true);
    expect(typeof answers[0].body.data.prompt).toBe('string');
    expect(answers[0].body.data.prompt.length).toBeLessThan(huge.length);
    expect(typeof answers[0].body.data.metadata.blob).toBe('string');
    expect(answers[0].body.data.metadata.blob.length).toBeLessThan(huge.length);

    const toolEvent = { tool: 'bash', sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1', codemode: false, input: { command: huge, workdir: '/work/repo' } };
    await expect(mock.toolHooks.get('execute.before')[0](toolEvent)).rejects.toThrow('tool too big');
    expect(answers[1].bytes).toBeLessThan(2 * 1024 * 1024);
    expect(answers[1].body.inputIncomplete).toBe(true);
    expect(answers[1].body.data.tool_input.command).toBeTypeOf('string');
    expect(answers[1].body.data.tool_input.command.length).toBeLessThan(huge.length);
    expect(answers[1].body.data.tool_input.workdir).toBe('/work/repo');
  });

  it('preserves callback fields that already fit within the byte budget', async () => {
    configureCallback();
    const requests = [];
    stubFetch((body) => {
      requests.push(body);
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const largeInput = { filePath: '/work/a.ts', oldString: 'x'.repeat(200 * 1024), newString: 'y' };
    const largeEvent = { tool: 'edit', sessionID: 'ses_fit_large', agent: 'build', messageID: 'm1', id: 'call_fit_large', codemode: false, input: largeInput };
    await mock.toolHooks.get('execute.before')[0](largeEvent);
    expect(requests[0].inputIncomplete).toBeUndefined();
    expect(requests[0].data.tool_input).toEqual(largeInput);

    let deepInput = 'leaf';
    for (let index = 0; index < 13; index += 1) deepInput = { x: deepInput };
    const deepEvent = { tool: 'bash', sessionID: 'ses_fit_deep', agent: 'build', messageID: 'm2', id: 'call_fit_deep', codemode: false, input: deepInput };
    await mock.toolHooks.get('execute.before')[0](deepEvent);
    expect(requests[1].inputIncomplete).toBeUndefined();
    expect(requests[1].data.tool_input).toEqual(deepInput);

    const arrayInput = Array.from({ length: 1001 }, (_, index) => index % 10);
    const arrayEvent = { tool: 'bash', sessionID: 'ses_fit_array', agent: 'build', messageID: 'm3', id: 'call_fit_array', codemode: false, input: arrayInput };
    await mock.toolHooks.get('execute.before')[0](arrayEvent);
    expect(requests[2].inputIncomplete).toBeUndefined();
    expect(requests[2].data.tool_input).toEqual(arrayInput);
    expect(requests[2].data.tool_input).toHaveLength(1001);
  });

  it('appends additional prompt context and fails closed when the callback cannot answer blocking events', async () => {
    configureCallback();
    stubFetch((body) => (
      body.event === 'UserPromptSubmit' ? { additionalContext: 'policy context' } : {}
    ));
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const prompt = { sessionID: 'ses_1', messageID: 'msg_1', prompt: { text: 'hello' }, delivery: 'steer' };
    await mock.sessionHooks.get('prompt')[0](prompt);
    expect(prompt.prompt.text).toBe('hello\n\npolicy context');

    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw timeout; }));
    const blockedPrompt = { sessionID: 'ses_1', messageID: 'msg_2', prompt: { text: 'still works' }, delivery: 'steer' };
    await expect(mock.sessionHooks.get('prompt')[0](blockedPrompt)).rejects.toThrow(/timed out/);
    const toolEvent = { tool: 'bash', sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1', codemode: false, input: { command: 'ls' } };
    await expect(mock.toolHooks.get('execute.before')[0](toolEvent)).rejects.toThrow(/timed out/);
    const permission = { sessionID: 'ses_1', action: 'bash', resources: ['ls'], effect: 'ask' };
    await mock.permissionHooks[0](permission);
    expect(permission).toMatchObject({ effect: 'deny' });
    expect(permission.message).toContain('timed out');

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const offlinePrompt = { sessionID: 'ses_1', messageID: 'msg_3', prompt: { text: 'offline' }, delivery: 'steer' };
    await expect(mock.sessionHooks.get('prompt')[0](offlinePrompt)).rejects.toThrow(/could not be evaluated/);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const failedPrompt = { sessionID: 'ses_1', messageID: 'msg_4', prompt: { text: 'still works' }, delivery: 'steer' };
    await expect(mock.sessionHooks.get('prompt')[0](failedPrompt)).rejects.toThrow(/http 500/);
  });

  it('stays inactive without managed callback credentials', async () => {
    delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
    delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);
    const prompt = { sessionID: 'ses_1', messageID: 'msg_1', prompt: { text: 'hello' }, delivery: 'steer' };
    await expect(mock.sessionHooks.get('prompt')[0](prompt)).resolves.toBeUndefined();
    expect(prompt.prompt.text).toBe('hello');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('carries PreToolUse context with the tool result and SessionStart context into the first step', async () => {
    configureCallback();
    const requests = [];
    stubFetch((body) => {
      requests.push(body);
      if (body.event === 'PreToolUse') return { additionalContext: 'tool policy' };
      if (body.event === 'SessionStart') return { additionalContext: 'session policy' };
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const toolEvent = { tool: 'bash', sessionID: 'ses_tool_ctx', agent: 'build', messageID: 'msg_1', id: 'call_ctx', codemode: false, input: { command: 'ls' } };
    await mock.toolHooks.get('execute.before')[0](toolEvent);
    const completed = {
      ...toolEvent,
      status: 'completed',
      result: { content: [{ type: 'text', text: 'ok' }] },
    };
    mock.toolHooks.get('execute.after')[0](completed);
    expect(completed.result.content).toEqual([
      { type: 'text', text: 'ok' },
      { type: 'text', text: 'tool policy' },
    ]);
    const unrelated = {
      tool: 'bash',
      sessionID: 'ses_tool_ctx',
      agent: 'build',
      messageID: 'msg_2',
      id: 'call_other',
      codemode: false,
      input: { command: 'ls' },
      status: 'completed',
      result: { content: [{ type: 'text', text: 'other' }] },
    };
    mock.toolHooks.get('execute.after')[0](unrelated);
    expect(unrelated.result.content).toEqual([{ type: 'text', text: 'other' }]);

    mock.pushEvent({
      id: 'evt_child_context',
      type: 'session.created',
      data: {
        sessionID: 'ses_child_ctx',
        parentID: 'ses_parent',
        agent: 'build',
        location: { directory: '/work/repo' },
      },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      expect(requests.some((entry) => entry.event === 'SessionStart' && entry.sessionID === 'ses_child_ctx')).toBe(true);
    });
    const step = { sessionID: 'ses_child_ctx', first: true, messages: [] };
    await mock.sessionHooks.get('experimental.step')[0](step);
    expect(step.messages).toHaveLength(1);
    expect(step.messages[0].text).toBe('session policy');
    const repeated = { sessionID: 'ses_child_ctx', first: false, messages: [] };
    await mock.sessionHooks.get('experimental.step')[0](repeated);
    expect(repeated.messages).toEqual([]);
    const parentStep = { sessionID: 'ses_parent', first: true, messages: [] };
    await mock.sessionHooks.get('experimental.step')[0](parentStep);
    expect(parentStep.messages).toEqual([]);
  });

  it('never turns observe-only Stop decisions into blocking errors', async () => {
    configureCallback();
    const requests = [];
    stubFetch((body) => {
      requests.push(body);
      return { blocked: { reason: 'should be ignored' }, decision: 'block', reason: 'should be ignored' };
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const idle = { sessionID: 'ses_stop_observe', background: [] };
    expect(() => mock.sessionHooks.get('experimental.idle')[0](idle)).not.toThrow();
    await vi.waitFor(() => {
      expect(requests.some((entry) => entry.event === 'Stop')).toBe(true);
    });
    const step = { sessionID: 'ses_stop_observe', first: true, messages: [] };
    mock.sessionHooks.get('experimental.step')[0](step);
    expect(step.messages).toEqual([]);
  });

  it('reports observation events and session lifecycle events without waiting on hooks', async () => {
    configureCallback();
    const requests = [];
    const fetchMock = stubFetch((body) => {
      requests.push(body);
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    expect(mock.getSubscription().types).toEqual(['session.created', 'session.deleted', 'session.execution.interrupted']);

    mock.toolHooks.get('execute.after')[0]({
      tool: 'bash',
      sessionID: 'ses_1',
      agent: 'build',
      messageID: 'msg_1',
      id: 'call_1',
      codemode: false,
      input: { command: 'ls' },
      status: 'completed',
      result: { output: 'ok' },
    });
    mock.sessionHooks.get('compaction')[0]({ sessionID: 'ses_1', agent: 'build', model: { providerID: 'anthropic', id: 'claude' }, messages: [1, 2] });
    mock.sessionHooks.get('model.request')[0]({ sessionID: 'ses_1', agent: 'build', kind: 'primary', model: { providerID: 'anthropic', id: 'claude' }, headers: { authorization: 'secret' } });
    mock.sessionHooks.get('experimental.model.resolve')[0]({ sessionID: 'ses_1', agent: 'build', kind: 'primary', model: { providerID: 'anthropic', id: 'claude' } });
    mock.sessionHooks.get('experimental.idle')[0]({ sessionID: 'ses_1', background: [] });

    mock.pushEvent({ type: 'session.created', data: { sessionID: 'ses_2', agent: 'build', location: { directory: '/work/other' } }, location: { directory: '/work/other' } });
    mock.pushEvent({ type: 'session.deleted', data: { sessionID: 'ses_2' }, location: { directory: '/work/other' } });
    mock.pushEvent({ type: 'session.execution.interrupted', data: { sessionID: 'ses_3', reason: 'user' }, location: { directory: '/work/other' } });

    await vi.waitFor(() => {
      expect(requests.map((entry) => entry.event)).toEqual([
        'PostToolUse',
        'PreCompact',
        'ModelRequest',
        'ModelResolve',
        'Stop',
        'SessionStart',
        'SessionEnd',
        'Interrupt',
      ]);
    });
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:41234/api/openchamber/hooks/event');
    expect(requests[0].directory).toBe('/work/repo');
    expect(requests[0].data).toMatchObject({ tool_name: 'bash', status: 'completed', tool_result: { output: 'ok' } });
    expect(requests[1].data).toEqual({ agent: 'build', model: { providerID: 'anthropic', id: 'claude' }, message_count: 2 });
    expect(requests[2].data).toEqual({ agent: 'build', kind: 'primary', model: { providerID: 'anthropic', id: 'claude' } });
    expect(requests[2].data).not.toHaveProperty('headers');
    expect(requests[4].data).toEqual({ background: [] });
    for (const request of requests.slice(5)) {
      expect(request.directory).toBe('/work/other');
    }
    expect(requests[5]).toMatchObject({ event: 'SessionStart', sessionID: 'ses_2', data: { agent: 'build' } });
    expect(requests[6]).toEqual({ event: 'SessionEnd', directory: '/work/other', sessionID: 'ses_2', data: {} });
    expect(requests[7]).toEqual({ event: 'Interrupt', directory: '/work/other', sessionID: 'ses_3', data: { reason: 'user' } });
  });

  it('reports a subscribed lifecycle event once across plugin instances loaded per location', async () => {
    configureCallback();
    const requests = [];
    stubFetch((body) => {
      requests.push(body);
      return {};
    });
    const plugin = await loadPlugin();
    const first = createMockContext();
    const second = createMockContext();
    await plugin.setup(first.ctx);
    await plugin.setup(second.ctx);

    const event = {
      id: 'evt_dedupe_session_start',
      type: 'session.created',
      created: 1790000000000,
      data: { sessionID: 'ses_dedupe', agent: 'build' },
      location: { directory: '/work/repo' },
    };
    first.pushEvent(event);
    second.pushEvent(event);
    await vi.waitFor(() => {
      expect(requests.filter((entry) => entry.event === 'SessionStart')).toHaveLength(1);
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(requests.filter((entry) => entry.event === 'SessionStart')).toHaveLength(1);
  });

  it('marks truncated and unserializable blocking inputs incomplete and ignores decisions derived from them', async () => {
    configureCallback();
    const requests = [];
    let permissionAnswer = { effect: 'allow', message: 'should-not-apply' };
    stubFetch((body) => {
      requests.push(body);
      if (body.event === 'UserPromptSubmit') return { additionalContext: 'should-not-apply' };
      if (body.event === 'PreToolUse') return { updatedInput: { command: 'should-not-apply' }, additionalContext: 'should-not-apply' };
      if (body.event === 'PermissionRequest') return permissionAnswer;
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const huge = 'x'.repeat(2 * 1024 * 1024);
    const promptEvent = { sessionID: 'ses_incomplete_prompt', messageID: 'msg_prompt', prompt: { text: huge }, delivery: 'steer' };
    await mock.sessionHooks.get('prompt')[0](promptEvent);
    const promptRequest = requests.find((entry) => entry.event === 'UserPromptSubmit' && entry.sessionID === 'ses_incomplete_prompt');
    expect(promptRequest.inputIncomplete).toBe(true);
    expect(promptRequest.data.prompt.length).toBeLessThan(huge.length);
    expect(promptEvent.prompt.text).toBe(huge);

    const toolInput = { command: huge, workdir: '/work/repo' };
    const toolEvent = { tool: 'bash', sessionID: 'ses_incomplete_tool', agent: 'build', messageID: 'msg_1', id: 'call_incomplete', codemode: false, input: toolInput };
    await mock.toolHooks.get('execute.before')[0](toolEvent);
    const toolRequest = requests.find((entry) => entry.event === 'PreToolUse' && entry.data.tool_use_id === 'call_incomplete');
    expect(toolRequest.inputIncomplete).toBe(true);
    expect(toolRequest.data.tool_input.command).toBeTypeOf('string');
    expect(toolRequest.data.tool_input.command.length).toBeLessThan(huge.length);
    expect(toolRequest.data.tool_input.workdir).toBe('/work/repo');
    expect(toolEvent.input).toBe(toolInput);
    expect(toolEvent.input.command).toBe(huge);
    const completed = { ...toolEvent, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } };
    mock.toolHooks.get('execute.after')[0](completed);
    expect(completed.result.content).toEqual([{ type: 'text', text: 'ok' }]);

    const circular = { command: 'ls' };
    circular.self = circular;
    const cyclicEvent = { tool: 'bash', sessionID: 'ses_incomplete_cycle', agent: 'build', messageID: 'msg_2', id: 'call_cycle', codemode: false, input: circular };
    await mock.toolHooks.get('execute.before')[0](cyclicEvent);
    const cyclicRequest = requests.find((entry) => entry.event === 'PreToolUse' && entry.data.tool_use_id === 'call_cycle');
    expect(cyclicRequest.inputIncomplete).toBe(true);
    expect(cyclicRequest.data.tool_input.self).toBe('[unserializable]');
    expect(cyclicEvent.input).toBe(circular);

    const permission = { sessionID: 'ses_incomplete_perm', action: 'bash', resources: Array.from({ length: 200 }, () => huge), effect: 'ask' };
    await mock.permissionHooks[0](permission);
    const permissionRequest = requests.find((entry) => entry.event === 'PermissionRequest' && entry.sessionID === 'ses_incomplete_perm');
    expect(permissionRequest.inputIncomplete).toBe(true);
    expect(permission).toEqual({ sessionID: 'ses_incomplete_perm', action: 'bash', resources: expect.any(Array), effect: 'ask' });

    permissionAnswer = { effect: 'deny', message: 'incomplete denied' };
    const denied = { sessionID: 'ses_incomplete_perm2', action: 'bash', resources: Array.from({ length: 200 }, () => huge), effect: 'ask' };
    await mock.permissionHooks[0](denied);
    expect(denied).toMatchObject({ effect: 'deny', message: 'incomplete denied' });
  });

  it('returns before reading or bounding payloads when no hook callback is available', async () => {
    delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
    delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    let reads = 0;
    const read = (value) => {
      reads += 1;
      return value;
    };
    const prompt = { sessionID: 'ses_early', messageID: 'msg_early', delivery: 'steer' };
    Object.defineProperty(prompt, 'prompt', { enumerable: true, get: () => read({ text: 'hello' }) });
    Object.defineProperty(prompt, 'metadata', { enumerable: true, get: () => read({ source: 'user' }) });
    await expect(mock.sessionHooks.get('prompt')[0](prompt)).resolves.toBeUndefined();

    const toolEvent = { tool: 'bash', sessionID: 'ses_early', agent: 'build', messageID: 'msg_early', id: 'call_early', codemode: false, status: 'completed' };
    Object.defineProperty(toolEvent, 'input', { enumerable: true, get: () => read({ command: 'ls' }) });
    Object.defineProperty(toolEvent, 'result', { enumerable: true, get: () => read({ output: 'ok' }) });
    await expect(mock.toolHooks.get('execute.before')[0](toolEvent)).resolves.toBeUndefined();
    mock.toolHooks.get('execute.after')[0](toolEvent);

    const permission = { sessionID: 'ses_early', action: 'bash', effect: 'ask' };
    Object.defineProperty(permission, 'resources', { enumerable: true, get: () => read(['ls']) });
    await mock.permissionHooks[0](permission);

    mock.sessionHooks.get('compaction')[0]({ sessionID: 'ses_early', get agent() { reads += 1; return 'build'; } });
    mock.sessionHooks.get('model.request')[0]({ sessionID: 'ses_early', get model() { reads += 1; return {}; } });
    mock.sessionHooks.get('experimental.model.resolve')[0]({ sessionID: 'ses_early', get agent() { reads += 1; return 'build'; } });
    mock.sessionHooks.get('experimental.idle')[0]({ sessionID: 'ses_early', get background() { reads += 1; return []; } });

    expect(reads).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shares pending SessionStart context immediately and waits for it at the first step', async () => {
    configureCallback();
    const gate = createDeferred();
    const requests = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (body.event === 'SessionStart') {
        await gate.promise;
        return new Response(JSON.stringify({ additionalContext: 'shared policy' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const plugin = await loadPlugin();
    const creator = createMockContext();
    const consumer = createMockContext();
    await plugin.setup(creator.ctx);
    await plugin.setup(consumer.ctx);

    creator.pushEvent({
      id: 'evt_race_shared',
      type: 'session.created',
      created: 1790000000001,
      data: { sessionID: 'ses_race_shared', agent: 'build' },
      location: { directory: '/work/repo' },
    });
    await flushMicrotasks();
    await vi.waitFor(() => {
      expect(requests.some((entry) => entry.event === 'SessionStart' && entry.sessionID === 'ses_race_shared')).toBe(true);
    });

    const step = { sessionID: 'ses_race_shared', first: true, messages: [] };
    const stepPromise = consumer.sessionHooks.get('experimental.step')[0](step);
    await flushMicrotasks();
    expect(step.messages).toEqual([]);
    gate.resolve();
    await stepPromise;
    expect(step.messages.map((message) => message.text)).toEqual(['shared policy']);
    const creatorStep = { sessionID: 'ses_race_shared', first: true, messages: [] };
    await creator.sessionHooks.get('experimental.step')[0](creatorStep);
    expect(creatorStep.messages).toEqual([]);
  });

  it('stops waiting at the first step and does not move a late SessionStart response to a later step', async () => {
    configureCallback();
    const gate = createDeferred();
    const requests = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (body.event === 'SessionStart') {
        await gate.promise;
        return new Response(JSON.stringify({ additionalContext: 'late policy' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    mock.pushEvent({
      id: 'evt_race_timeout',
      type: 'session.created',
      created: 1790000000002,
      data: { sessionID: 'ses_race_timeout', agent: 'build' },
      location: { directory: '/work/repo' },
    });
    await flushMicrotasks();
    await vi.waitFor(() => {
      expect(requests.some((entry) => entry.event === 'SessionStart' && entry.sessionID === 'ses_race_timeout')).toBe(true);
    });
    vi.useFakeTimers();
    try {
      const first = { sessionID: 'ses_race_timeout', first: true, messages: [] };
      const stepPromise = mock.sessionHooks.get('experimental.step')[0](first);
      await vi.advanceTimersByTimeAsync(1000);
      await stepPromise;
      expect(first.messages).toEqual([]);
      gate.resolve();
      await flushMicrotasks(12);
      const nextTurn = { sessionID: 'ses_race_timeout', first: true, messages: [] };
      await mock.sessionHooks.get('experimental.step')[0](nextTurn);
      expect(nextTurn.messages).toEqual([]);
      const later = { sessionID: 'ses_race_timeout', first: false, messages: [] };
      await mock.sessionHooks.get('experimental.step')[0](later);
      expect(later.messages).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not deliver a late SessionStart context after the first step already ran', async () => {
    configureCallback();
    const requests = [];
    stubFetch((body) => {
      requests.push(body);
      if (body.event === 'SessionStart') return { additionalContext: 'late policy' };
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const stepHook = mock.sessionHooks.get('experimental.step')[0];
    const first = { sessionID: 'ses_step_before_create', first: true, messages: [] };
    await stepHook(first);
    expect(first.messages).toEqual([]);

    mock.pushEvent({
      id: 'evt_step_before_create',
      type: 'session.created',
      created: 1790000000030,
      data: { sessionID: 'ses_step_before_create', agent: 'build' },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      expect(requests.some((entry) => entry.event === 'SessionStart' && entry.sessionID === 'ses_step_before_create')).toBe(true);
    });
    await flushMicrotasks(12);
    const next = { sessionID: 'ses_step_before_create', first: true, messages: [] };
    await stepHook(next);
    expect(next.messages).toEqual([]);
    const state = globalThis[Symbol.for('openchamber.hooks.pendingContext')];
    expect(state.sessions.has('ses_step_before_create')).toBe(false);
  });

  it('does not wait at the first step for existing sessions without a pending SessionStart', async () => {
    configureCallback();
    stubFetch(() => ({}));
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    vi.useFakeTimers();
    try {
      const step = { sessionID: 'ses_existing_no_wait', first: true, messages: [] };
      let settled = false;
      const promise = mock.sessionHooks.get('experimental.step')[0](step).then(() => { settled = true; });
      await flushMicrotasks();
      expect(settled).toBe(true);
      expect(step.messages).toEqual([]);
      await promise;
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks truncated observe-only callback inputs incomplete', async () => {
    configureCallback();
    const requests = [];
    stubFetch((body) => {
      requests.push(body);
      return {};
    });
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const huge = 'x'.repeat(2 * 1024 * 1024);
    mock.toolHooks.get('execute.after')[0]({
      tool: 'bash',
      sessionID: 'ses_observe_incomplete',
      agent: 'build',
      messageID: 'm1',
      id: 'call_1',
      codemode: false,
      input: { command: 'ls' },
      status: 'completed',
      result: { output: huge },
    });
    mock.sessionHooks.get('experimental.idle')[0]({ sessionID: 'ses_observe_incomplete', background: huge });
    mock.pushEvent({
      id: 'evt_observe_incomplete',
      type: 'session.created',
      created: 1790000000031,
      data: { sessionID: 'ses_observe_incomplete', agent: 'build', title: huge },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      expect(requests.map((entry) => entry.event)).toEqual(['PostToolUse', 'Stop', 'SessionStart']);
    });
    for (const request of requests) expect(request.inputIncomplete).toBe(true);
    expect(requests[0].data.tool_result.output.length).toBeLessThan(huge.length);
    expect(requests[1].data.background.length).toBeLessThan(huge.length);
    expect(requests[2].data.title.length).toBeLessThan(huge.length);
  });

  it('caps stored session epochs on every bump', async () => {
    delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
    delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);
    const state = globalThis[Symbol.for('openchamber.hooks.pendingContext')];

    for (let index = 0; index < 2005; index += 1) {
      mock.pushEvent({
        id: `evt_epoch_cap_${index}`,
        type: 'session.execution.interrupted',
        data: { sessionID: `ses_epoch_cap_${index}`, reason: 'user' },
        location: { directory: '/work/repo' },
      });
    }
    await vi.waitFor(() => {
      expect(state.sessionEpochs.has('ses_epoch_cap_2004')).toBe(true);
    });
    expect(state.sessionEpochs.size).toBe(2000);
    expect(state.sessionEpochs.has('ses_epoch_cap_0')).toBe(false);
  });

  it('does not consume lifecycle dedupe records while inactive or without a callback', async () => {
    delete process.env.OPENCHAMBER_AGENT_TOOL_URL;
    delete process.env.OPENCHAMBER_AGENT_TOOL_TOKEN;
    const requests = [];
    const fetchMock = vi.fn(async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);
    const event = {
      id: 'evt_inactive_dedupe',
      type: 'session.created',
      created: 1790000000003,
      data: { sessionID: 'ses_inactive_dedupe', agent: 'build' },
      location: { directory: '/work/repo' },
    };
    mock.pushEvent(event);
    await flushMicrotasks(12);
    expect(requests).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    configureCallback();
    mock.pushEvent(event);
    await vi.waitFor(() => {
      expect(requests.filter((entry) => entry.event === 'SessionStart' && entry.sessionID === 'ses_inactive_dedupe')).toHaveLength(1);
    });
    mock.pushEvent(event);
    await flushMicrotasks(12);
    expect(requests.filter((entry) => entry.event === 'SessionStart' && entry.sessionID === 'ses_inactive_dedupe')).toHaveLength(1);
  });

  it('caps stored hook context bytes and evicts the oldest entries over the shared budget', async () => {
    configureCallback();
    const big = 'c'.repeat(100000);
    stubFetch((body) => (body.event === 'PreToolUse' ? { additionalContext: big } : {}));
    const plugin = await loadPlugin();
    const mock = createMockContext();
    await plugin.setup(mock.ctx);

    const first = { tool: 'bash', sessionID: 'ses_context_cap', agent: 'build', messageID: 'm1', id: 'call_cap_1', codemode: false, input: { command: 'ls' } };
    await mock.toolHooks.get('execute.before')[0](first);
    const firstAfter = { ...first, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } };
    mock.toolHooks.get('execute.after')[0](firstAfter);
    expect(Buffer.byteLength(firstAfter.result.content[1].text, 'utf8')).toBeLessThanOrEqual(65536);

    for (let index = 2; index <= 12; index += 1) {
      const call = { tool: 'bash', sessionID: 'ses_context_cap_fill', agent: 'build', messageID: `m${index}`, id: `call_fill_${index}`, codemode: false, input: { command: 'ls' } };
      await mock.toolHooks.get('execute.before')[0](call);
    }
    const state = globalThis[Symbol.for('openchamber.hooks.pendingContext')];
    expect(state.totalBytes).toBeLessThanOrEqual(524288);
    const oldest = { tool: 'bash', sessionID: 'ses_context_cap_fill', agent: 'build', messageID: 'm2', id: 'call_fill_2', codemode: false, input: { command: 'ls' }, status: 'completed', result: { content: [{ type: 'text', text: 'kept' }] } };
    mock.toolHooks.get('execute.after')[0](oldest);
    expect(oldest.result.content).toEqual([{ type: 'text', text: 'kept' }]);
    const newest = { tool: 'bash', sessionID: 'ses_context_cap_fill', agent: 'build', messageID: 'm12', id: 'call_fill_12', codemode: false, input: { command: 'ls' }, status: 'completed', result: { content: [{ type: 'text', text: 'latest' }] } };
    mock.toolHooks.get('execute.after')[0](newest);
    expect(newest.result.content).toHaveLength(2);
    expect(newest.result.content[1].text).toHaveLength(65536);
  });

  it('cleans queued session and tool context on delete or interrupt across instances', async () => {
    configureCallback();
    stubFetch((body) => {
      if (body.event === 'SessionStart') return { additionalContext: 'session cleanup' };
      if (body.event === 'PreToolUse') return { additionalContext: 'tool cleanup' };
      return {};
    });
    const plugin = await loadPlugin();
    const first = createMockContext();
    const second = createMockContext();
    await plugin.setup(first.ctx);
    await plugin.setup(second.ctx);
    const state = globalThis[Symbol.for('openchamber.hooks.pendingContext')];

    first.pushEvent({
      id: 'evt_cleanup_create',
      type: 'session.created',
      created: 1790000000010,
      data: { sessionID: 'ses_cleanup', agent: 'build' },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      const entry = state.sessions.get('ses_cleanup');
      expect(entry && entry.context).toBe('session cleanup');
    });
    const tool = { tool: 'bash', sessionID: 'ses_cleanup', agent: 'build', messageID: 'm1', id: 'call_cleanup', codemode: false, input: { command: 'ls' } };
    await first.toolHooks.get('execute.before')[0](tool);
    second.pushEvent({
      id: 'evt_cleanup_delete',
      type: 'session.deleted',
      data: { sessionID: 'ses_cleanup' },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      expect(state.sessions.has('ses_cleanup')).toBe(false);
      expect(Array.from(state.tools.values()).some((entry) => entry.sessionID === 'ses_cleanup')).toBe(false);
    });
    const step = { sessionID: 'ses_cleanup', first: true, messages: [] };
    await first.sessionHooks.get('experimental.step')[0](step);
    expect(step.messages).toEqual([]);
    const after = { ...tool, status: 'completed', result: { content: [{ type: 'text', text: 'tool result' }] } };
    first.toolHooks.get('execute.after')[0](after);
    expect(after.result.content).toEqual([{ type: 'text', text: 'tool result' }]);

    first.pushEvent({
      id: 'evt_cleanup_create2',
      type: 'session.created',
      created: 1790000000011,
      data: { sessionID: 'ses_cleanup_interrupt', agent: 'build' },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      const entry = state.sessions.get('ses_cleanup_interrupt');
      expect(entry && entry.context).toBe('session cleanup');
    });
    second.pushEvent({
      id: 'evt_cleanup_interrupt',
      type: 'session.execution.interrupted',
      data: { sessionID: 'ses_cleanup_interrupt', reason: 'user' },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      expect(state.sessions.has('ses_cleanup_interrupt')).toBe(false);
    });
    const interruptedStep = { sessionID: 'ses_cleanup_interrupt', first: true, messages: [] };
    await first.sessionHooks.get('experimental.step')[0](interruptedStep);
    expect(interruptedStep.messages).toEqual([]);
  });

  it('ignores late SessionStart and PreToolUse context responses after delete or interrupt', async () => {
    configureCallback();
    const sessionGate = createDeferred();
    const toolGate = createDeferred();
    const requests = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (body.event === 'SessionStart') {
        await sessionGate.promise;
        return new Response(JSON.stringify({ additionalContext: 'late session' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (body.event === 'PreToolUse') {
        await toolGate.promise;
        return new Response(JSON.stringify({ additionalContext: 'late tool' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    const plugin = await loadPlugin();
    const first = createMockContext();
    const second = createMockContext();
    await plugin.setup(first.ctx);
    await plugin.setup(second.ctx);
    const state = globalThis[Symbol.for('openchamber.hooks.pendingContext')];

    first.pushEvent({
      id: 'evt_late_session_create',
      type: 'session.created',
      created: 1790000000020,
      data: { sessionID: 'ses_late_session', agent: 'build' },
      location: { directory: '/work/repo' },
    });
    await flushMicrotasks();
    await vi.waitFor(() => {
      expect(requests.some((entry) => entry.event === 'SessionStart' && entry.sessionID === 'ses_late_session')).toBe(true);
    });
    second.pushEvent({
      id: 'evt_late_session_delete',
      type: 'session.deleted',
      data: { sessionID: 'ses_late_session' },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      expect(state.sessions.has('ses_late_session')).toBe(false);
    });
    sessionGate.resolve();
    await flushMicrotasks(12);
    const lateStep = { sessionID: 'ses_late_session', first: true, messages: [] };
    await first.sessionHooks.get('experimental.step')[0](lateStep);
    expect(lateStep.messages).toEqual([]);
    expect(state.sessions.has('ses_late_session')).toBe(false);

    const tool = { tool: 'bash', sessionID: 'ses_late_tool', agent: 'build', messageID: 'm1', id: 'call_late_tool', codemode: false, input: { command: 'ls' } };
    const beforePromise = first.toolHooks.get('execute.before')[0](tool);
    await vi.waitFor(() => {
      expect(requests.some((entry) => entry.event === 'PreToolUse' && entry.sessionID === 'ses_late_tool')).toBe(true);
    });
    second.pushEvent({
      id: 'evt_late_tool_interrupt',
      type: 'session.execution.interrupted',
      data: { sessionID: 'ses_late_tool', reason: 'user' },
      location: { directory: '/work/repo' },
    });
    await vi.waitFor(() => {
      expect(state.sessionEpochs.get('ses_late_tool')?.epoch).toBe(1);
    });
    toolGate.resolve();
    await beforePromise;
    await flushMicrotasks(12);
    const after = { ...tool, status: 'completed', result: { content: [{ type: 'text', text: 'tool ok' }] } };
    first.toolHooks.get('execute.after')[0](after);
    expect(after.result.content).toEqual([{ type: 'text', text: 'tool ok' }]);
    expect(Array.from(state.tools.values()).some((entry) => entry.sessionID === 'ses_late_tool')).toBe(false);
  });
});
