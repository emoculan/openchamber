import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = path.resolve(process.argv[2] ?? process.cwd());
const fromServer = (file) => import(pathToFileURL(path.join(repo, 'packages/web/server/lib', file)).href);
const { createAgentMemoryRuntime } = await fromServer('agent-memory/runtime.ts');
const { createAgentMemoryActions } = await fromServer('agent-memory/actions.ts');
const { createMemoryProjectResolver } = await fromServer('agent-memory/project-resolution.ts');
const { createMemoryDreaming } = await fromServer('agent-memory/dreaming.ts');
const { createHiddenSessionRegistry } = await fromServer('opencode/hidden-sessions.ts');
const { createSessionKnowledgeRuntime, KNOWLEDGE_ENTRY_KEYS, measureMemoryIndex } = await fromServer('session-knowledge/runtime.ts');

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-native-memory-acceptance-'));
const primary = path.join(temp, 'repo');
const worktree = path.join(temp, 'worktree');
const distinct = path.join(temp, 'distinct');
try {
  let nextId = 0;
  let enabled = true;
  const resolveProjectId = createMemoryProjectResolver({
    listProjectPaths: async () => [primary, distinct],
    resolvePrimaryWorktreeRoot: async (directory) => ({ root: directory === worktree ? primary : directory }),
  });
  const id = await resolveProjectId(primary);
  assert.equal(await resolveProjectId(worktree), id);
  assert.notEqual(await resolveProjectId(distinct), id);
  const store = createAgentMemoryRuntime({
    fsPromises: fs, path, userConfigRoot: path.join(temp, 'config'),
    projectsDirPath: path.join(temp, 'config', 'projects'), createId: () => `m${++nextId}`,
  });
  const actions = createAgentMemoryActions({
    agentMemoryRuntime: store, resolveProjectId, isAgentMemoryEnabled: () => enabled,
    createError: (message, status) => Object.assign(new Error(message), { status }),
  });
  const save = (scope, title, body, directory) => actions.execute('memory.save', { scope, title, body, type: 'fact' }, directory);
  const global = await save('global', 'A generic global preference', 'Global fixture body', primary);
  const project = await save('project', 'A project fixture fact', 'Project-only fixture body', worktree);
  const list = await actions.execute('memory.list', {}, primary);
  assert.deepEqual(list.memories.map(({ memoryId }) => memoryId), [global.memory.memoryId, project.memory.memoryId]);
  assert.equal((await actions.execute('memory.list', {}, distinct)).memories.length, 1);
  assert.equal((await actions.execute('memory.read', { memoryId: project.memory.memoryId }, primary)).memory.body, 'Project-only fixture body');
  const entries = new Map();
  const entryFor = (session, key) => entries.get(`${session}/${key}`);
  const knowledge = createSessionKnowledgeRuntime({
    agentMemoryRuntime: store, resolveProjectId,
    projectContextRuntime: { readContext: async () => ({ notes: [], plans: [], todos: [] }), readPlan: async () => ({ body: '' }) },
    readSessionMetadata: async (session) => session === 'child' ? { openchamber: { kind: 'workflow-agent', poolId: 'fixture' } } : {},
    isMemoryToolAvailable: async () => enabled, isAgentMemoryEnabled: async () => enabled,
    isToolHost: async () => true, readAgentRules: async () => [],
    instructionEntries: { put: async (session, directory, key, value) => entries.set(`${session}/${key}`, value), remove: async (session, directory, key) => entries.delete(`${session}/${key}`) },
  });
  assert.equal(await knowledge.sync('root', primary), true);
  assert.equal(await knowledge.sync('child', worktree), true);
  for (const session of ['root', 'child']) {
    const titleIndex = entryFor(session, KNOWLEDGE_ENTRY_KEYS.memory);
    assert.match(titleIndex, /A generic global preference/);
    assert.match(titleIndex, /A project fixture fact/);
    assert.doesNotMatch(titleIndex, /Project-only fixture body/);
    assert.match(entryFor(session, KNOWLEDGE_ENTRY_KEYS.memoryRules), /openchamber_memory/);
  }
  enabled = false;
  assert.equal(await knowledge.sync('root', primary), true);
  assert.equal(entryFor('root', KNOWLEDGE_ENTRY_KEYS.memory), undefined);
  await assert.rejects(actions.execute('memory.list', {}, primary), /switched off/);
  enabled = true;
  const requestPaths = [];
  const dreaming = createMemoryDreaming({
    agentMemoryRuntime: store, resolveProjectId, measureIndex: measureMemoryIndex,
    readSettings: async () => ({ agentMemoryToolEnabled: true, agentMemoryDreamingEnabled: true, projects: [{ id, path: primary }] }),
    hiddenSessions: createHiddenSessionRegistry(), buildOpenCodeUrl: (pathname) => `http://fixture.invalid${pathname}`,
    getOpenCodeAuthHeaders: () => ({}), resolveSessionDefaults: () => ({}),
    fetchImpl: async (url, init = {}) => {
      const { pathname } = new URL(url);
      requestPaths.push([init.method ?? 'GET', pathname]);
      if (pathname === '/api/session') return new Response(JSON.stringify({ data: [] }));
      if (pathname === '/api/session/active') return new Response(JSON.stringify({ data: {} }));
      throw new Error('unexpected native dreaming generation');
    },
  });
  try { await dreaming.check(); } finally { dreaming.stop(); }
  assert.ok(requestPaths.every(([method]) => method === 'GET'));
  assert.equal((await store.readDreamState({ scope: 'global' })).lastRunAt, null);
  assert.equal((await store.readDreamState({ scope: 'project', projectId: id })).lastRunAt, null);
  console.log('PASS: Native memory action store, worktree sharing, separate projects, root+explicit child instruction index, feature gate, dream threshold without model.');
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
