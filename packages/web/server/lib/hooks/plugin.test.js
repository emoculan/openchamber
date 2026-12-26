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
    expect(answers[0].body.data.prompt).toMatchObject({ truncated: true });
    expect(answers[0].body.data.metadata).toMatchObject({ truncated: true });

    const toolEvent = { tool: 'bash', sessionID: 'ses_1', agent: 'build', messageID: 'msg_1', id: 'call_1', codemode: false, input: { command: huge } };
    await expect(mock.toolHooks.get('execute.before')[0](toolEvent)).rejects.toThrow('tool too big');
    expect(answers[1].bytes).toBeLessThan(2 * 1024 * 1024);
    expect(answers[1].body.data.tool_input).toMatchObject({ truncated: true });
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
});
