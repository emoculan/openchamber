import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createHookRunner } from './runner.js';

const temporaryDirectories = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const SCRIPT_SOURCE = `import fs from "node:fs";
const [mode = "record", arg = "", extra = ""] = (process.argv[2] ?? "").split("|");
let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const payload = JSON.parse(raw);
if (mode === "record") {
  if (arg) fs.writeFileSync(arg, JSON.stringify({ cwd: process.cwd(), payload }));
} else if (mode === "exit2") {
  process.stderr.write(arg);
  process.exit(2);
} else if (mode === "exit2json") {
  process.stdout.write(JSON.stringify({ reason: arg || "json reason" }));
  process.exit(2);
} else if (mode === "block") {
  process.stdout.write(JSON.stringify({ decision: "block", reason: arg || "json blocked" }));
} else if (mode === "deny-tool") {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: arg || "tool denied" } }));
} else if (mode === "update") {
  const input = payload.tool_input && typeof payload.tool_input === "object" ? payload.tool_input : {};
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...input, changed: true } } }));
} else if (mode === "context") {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: arg || "extra context" } }));
} else if (mode === "permission") {
  process.stdout.write(JSON.stringify({ decision: arg || "deny", message: extra || "because" }));
} else if (mode === "permission-message") {
  process.stdout.write(JSON.stringify({ message: arg || "note" }));
} else if (mode === "invalid") {
  process.stdout.write("not json");
} else if (mode === "fail") {
  process.stderr.write("boom");
  process.exit(3);
} else if (mode === "sleep") {
  setTimeout(() => {}, 10000);
}
`;

const eventHook = (overrides = {}, scope = 'global') => ({
  scope,
  hook: {
    id: 'h1',
    name: 'Hook',
    event: 'PreToolUse',
    matcher: '',
    command: 'record',
    timeoutMs: 5_000,
    enabled: true,
    ...overrides,
  },
});

const createFixture = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-hooks-runner-'));
  temporaryDirectories.push(directory);
  const scriptPath = path.join(directory, 'hook-script.mjs');
  await fs.writeFile(scriptPath, SCRIPT_SOURCE);
  const runner = createHookRunner({
    spawn,
    shell: process.execPath,
    shellFlag: scriptPath,
  });
  return { directory, runner };
};

describe('hook runner', () => {
  it('runs matching hooks with the event on stdin and the hook environment', async () => {
    const { directory, runner } = await createFixture();
    const workingDirectory = path.join(directory, 'work');
    const sessionDirectory = path.join(directory, 'session');
    await fs.mkdir(workingDirectory);
    await fs.mkdir(sessionDirectory);
    const bashRecord = path.join(directory, 'bash.json');
    const editRecord = path.join(directory, 'edit.json');
    const allRecord = path.join(directory, 'all.json');
    const hooks = [
      eventHook({ id: 'bash', name: 'Bash guard', matcher: '^bash$', command: `record|${bashRecord}` }),
      eventHook({ id: 'edit', name: 'Edit guard', matcher: '^edit$', command: `record|${editRecord}` }, 'project'),
      eventHook({ id: 'all', name: 'All tools', matcher: '', command: `record|${allRecord}` }),
      eventHook({ id: 'post', name: 'Post', event: 'PostToolUse', command: `record|${path.join(directory, 'post.json')}` }),
    ];

    const result = await runner.run(hooks, {
      event: 'PreToolUse',
      directory: sessionDirectory,
      workingDirectory,
      sessionID: 'ses_1',
      data: { tool_name: 'bash', tool_input: { command: 'ls' }, agent: 'build' },
    });

    expect(result.ran).toBe(2);
    expect(result.blocked).toBeUndefined();
    expect(result.hasUpdatedInput).toBe(false);
    const recorded = JSON.parse(await fs.readFile(bashRecord, 'utf8'));
    expect(recorded.cwd).toBe(workingDirectory);
    expect(recorded.payload).toEqual({
      hook_event_name: 'PreToolUse',
      hook_id: 'bash',
      hook_name: 'Bash guard',
      hook_scope: 'global',
      cwd: workingDirectory,
      directory: sessionDirectory,
      session_id: 'ses_1',
      tool_name: 'bash',
      tool_input: { command: 'ls' },
      agent: 'build',
    });
    await expect(fs.readFile(editRecord, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.parse(await fs.readFile(allRecord, 'utf8')).payload.hook_id).toBe('all');
  });

  it('passes updated tool input to later hooks and stops at the first block', async () => {
    const { directory, runner } = await createFixture();
    const secondRecord = path.join(directory, 'second.json');
    const afterBlockRecord = path.join(directory, 'after.json');
    const hooks = [
      eventHook({ id: 'update', name: 'Update', command: 'update' }),
      eventHook({ id: 'second', name: 'Second', command: `record|${secondRecord}` }),
      eventHook({ id: 'deny', name: 'Deny', command: 'deny-tool|no writes' }),
      eventHook({ id: 'after', name: 'After', command: `record|${afterBlockRecord}` }),
    ];

    const result = await runner.run(hooks, {
      event: 'PreToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash', tool_input: { command: 'ls' } },
    });

    expect(result.ran).toBe(3);
    expect(result.blocked).toEqual({ reason: 'no writes' });
    expect(result.hasUpdatedInput).toBe(true);
    expect(result.updatedInput).toEqual({ command: 'ls', changed: true });
    expect(JSON.parse(await fs.readFile(secondRecord, 'utf8')).payload.tool_input).toEqual({ command: 'ls', changed: true });
    await expect(fs.readFile(afterBlockRecord, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('derives block reasons from stderr, JSON stdout and the hook name', async () => {
    const { directory, runner } = await createFixture();
    const run = (command, name = 'Hook') => runner.run([
      eventHook({ id: 'h1', name, command }),
    ], {
      event: 'PreToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash', tool_input: {} },
    });

    expect((await run('exit2|stderr says no')).blocked).toEqual({ reason: 'stderr says no' });
    expect((await run('exit2json|json says no')).blocked).toEqual({ reason: 'json says no' });
    expect((await run('exit2')).blocked).toEqual({ reason: 'Blocked by hook "Hook"' });
    expect((await run('block|json blocked', 'Named')).blocked).toEqual({ reason: 'json blocked' });
  });

  it('aggregates additional context for prompts and blocks on demand', async () => {
    const { directory, runner } = await createFixture();
    const hooks = [
      eventHook({ id: 'a', name: 'A', event: 'UserPromptSubmit', command: 'context|first' }),
      eventHook({ id: 'b', name: 'B', event: 'UserPromptSubmit', command: 'context|second' }),
      eventHook({ id: 'c', name: 'C', event: 'UserPromptSubmit', command: 'record' }),
    ];
    const allowed = await runner.run(hooks, {
      event: 'UserPromptSubmit',
      directory,
      workingDirectory: directory,
      data: { prompt: 'hello' },
    });
    expect(allowed.additionalContext).toBe('first\n\nsecond');
    expect(allowed.blocked).toBeUndefined();

    const blocked = await runner.run([
      eventHook({ id: 'a', name: 'A', event: 'UserPromptSubmit', command: 'context|kept' }),
      eventHook({ id: 'b', name: 'B', event: 'UserPromptSubmit', command: 'block|prompt blocked' }),
      eventHook({ id: 'c', name: 'C', event: 'UserPromptSubmit', command: 'fail' }),
    ], {
      event: 'UserPromptSubmit',
      directory,
      workingDirectory: directory,
      data: { prompt: 'hello' },
    });
    expect(blocked.blocked).toEqual({ reason: 'prompt blocked' });
    expect(blocked.ran).toBe(2);
  });

  it('merges permission decisions in order, with deny stopping later hooks', async () => {
    const { directory, runner } = await createFixture();
    const run = (hooks, effect = 'ask') => runner.run(hooks, {
      event: 'PermissionRequest',
      directory,
      workingDirectory: directory,
      data: { action: 'bash', resources: ['ls'], effect },
    });

    const allowed = await run([
      eventHook({ id: 'a', name: 'A', event: 'PermissionRequest', command: 'permission|allow|allowed' }),
      eventHook({ id: 'b', name: 'B', event: 'PermissionRequest', command: 'permission-message|note' }),
    ]);
    expect(allowed.permission).toEqual({ effect: 'allow', message: 'note' });

    const denied = await run([
      eventHook({ id: 'a', name: 'A', event: 'PermissionRequest', command: 'permission|deny|no' }),
      eventHook({ id: 'b', name: 'B', event: 'PermissionRequest', command: 'record' }),
    ]);
    expect(denied.permission).toEqual({ effect: 'deny', message: 'no' });
    expect(denied.ran).toBe(1);

    const blockedByExit = await run([
      eventHook({ id: 'a', name: 'A', event: 'PermissionRequest', command: 'exit2|blocked by code' }),
    ]);
    expect(blockedByExit.permission).toEqual({ effect: 'deny', message: 'blocked by code' });

    const untouched = await run([]);
    expect(untouched.permission).toBeUndefined();
    expect(untouched.ran).toBe(0);

    const messageOnly = await runner.run([
      eventHook({ id: 'm', name: 'M', event: 'PermissionRequest', command: 'permission-message|note' }),
    ], {
      event: 'PermissionRequest',
      directory,
      workingDirectory: directory,
      data: { action: 'bash', resources: ['ls'] },
    });
    expect(messageOnly.permission).toEqual({ message: 'note' });
  });

  it('matches the agent target for UserPromptSubmit', async () => {
    const { directory, runner } = await createFixture();
    const hooks = [
      eventHook({ id: 'plan', name: 'Plan only', event: 'UserPromptSubmit', matcher: '^plan$', command: 'block|plan only' }),
    ];
    const blocked = await runner.run(hooks, {
      event: 'UserPromptSubmit',
      directory,
      workingDirectory: directory,
      data: { agent: 'plan', prompt: 'hello' },
    });
    expect(blocked.blocked).toEqual({ reason: 'plan only' });

    const skipped = await runner.run(hooks, {
      event: 'UserPromptSubmit',
      directory,
      workingDirectory: directory,
      data: { agent: 'build', prompt: 'hello' },
    });
    expect(skipped.ran).toBe(0);
  });

  it('fails closed on blocking events when the total run budget is exhausted', async () => {
    const { directory } = await createFixture();
    const scriptPath = path.join(directory, 'hook-script.mjs');
    const runner = createHookRunner({
      spawn,
      shell: process.execPath,
      shellFlag: scriptPath,
      budgetMs: 150,
    });
    const hooks = [
      eventHook({ id: 'slow', name: 'Slow', command: 'sleep', timeoutMs: 5_000 }),
      eventHook({ id: 'after', name: 'After', command: 'block|after' }),
    ];

    const tool = await runner.run(hooks, {
      event: 'PreToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash', tool_input: {} },
    });
    expect(tool.budgetExceeded).toBe(true);
    expect(tool.blocked).toEqual({ reason: 'Hook execution exceeded the total time budget' });
    expect(tool.ran).toBe(1);

    const permission = await runner.run([
      eventHook({ id: 'slow', name: 'Slow', event: 'PermissionRequest', command: 'sleep', timeoutMs: 5_000 }),
      eventHook({ id: 'after', name: 'After', event: 'PermissionRequest', command: 'block|after' }),
    ], {
      event: 'PermissionRequest',
      directory,
      workingDirectory: directory,
      data: { action: 'bash', resources: [], effect: 'ask' },
    });
    expect(permission.budgetExceeded).toBe(true);
    expect(permission.permission).toEqual({ effect: 'deny', message: 'Hook execution exceeded the total time budget' });

    const observed = await runner.run([
      eventHook({ id: 'slow', name: 'Slow', event: 'PostToolUse', command: 'sleep', timeoutMs: 5_000 }),
    ], {
      event: 'PostToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash' },
    });
    expect(observed.budgetExceeded).toBe(true);
    expect(observed.blocked).toBeUndefined();
    expect(observed.permission).toBeUndefined();
  });

  it('ignores exit codes and decisions for observe-only events', async () => {
    const { directory, runner } = await createFixture();
    const result = await runner.run([
      eventHook({ id: 'post', name: 'Post', event: 'PostToolUse', command: 'exit2|nope' }),
      eventHook({ id: 'post2', name: 'Post 2', event: 'PostToolUse', command: 'block|nope' }),
      eventHook({ id: 'stop', name: 'Stop', event: 'Stop', command: 'deny-tool|nope' }),
    ], {
      event: 'PostToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash', status: 'completed' },
    });
    expect(result.ran).toBe(2);
    expect(result.blocked).toBeUndefined();
    expect(result.permission).toBeUndefined();
    expect(result.outcomes.map((outcome) => outcome.status)).toEqual(['blocked', 'ok']);
  });

  it('treats non-zero exits, invalid stdout and timeouts as non-blocking errors', async () => {
    const { directory, runner } = await createFixture();
    const run = (command, timeoutMs = 5_000) => runner.run([
      eventHook({ id: 'h1', name: 'Hook', command, timeoutMs }),
    ], {
      event: 'PreToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash', tool_input: {} },
    });

    const failed = await run('fail');
    expect(failed.blocked).toBeUndefined();
    expect(failed.outcomes[0]).toMatchObject({ status: 'error', exitCode: 3 });

    const invalid = await run('invalid');
    expect(invalid.blocked).toBeUndefined();
    expect(invalid.outcomes[0]).toMatchObject({ status: 'ok', exitCode: 0 });

    const started = Date.now();
    const timedOut = await run('sleep', 200);
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(timedOut.blocked).toBeUndefined();
    expect(timedOut.outcomes[0]).toMatchObject({ status: 'error', timedOut: true });
  });

  it('does not run hooks whose matcher does not match target or whose regex is invalid', async () => {
    const { directory, runner } = await createFixture();
    const result = await runner.run([
      eventHook({ id: 'a', name: 'A', matcher: '^edit$', command: 'fail' }),
      eventHook({ id: 'b', name: 'B', matcher: '([', command: 'fail' }),
      eventHook({ id: 'c', name: 'C', event: 'Interrupt', matcher: '^user$', command: 'fail' }),
    ], {
      event: 'PreToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash', tool_input: {} },
    });
    expect(result.ran).toBe(0);
    expect(result.outcomes).toEqual([]);
  });

  it('matches model and reason targets', async () => {
    const { directory, runner } = await createFixture();
    const result = await runner.run([
      eventHook({ id: 'a', name: 'A', event: 'ModelRequest', matcher: '^anthropic/claude.*', command: 'fail' }),
      eventHook({ id: 'b', name: 'B', event: 'Interrupt', matcher: '^user$', command: 'fail' }),
    ], {
      event: 'Interrupt',
      directory,
      workingDirectory: directory,
      data: { reason: 'user' },
    });
    expect(result.ran).toBe(1);
    expect(result.outcomes[0]).toMatchObject({ status: 'error', exitCode: 3 });

    const matchModel = await runner.run([
      eventHook({ id: 'a', name: 'A', event: 'ModelRequest', matcher: '^anthropic/claude.*', command: 'fail' }),
    ], {
      event: 'ModelRequest',
      directory,
      workingDirectory: directory,
      data: { model: { providerID: 'anthropic', id: 'claude-sonnet' }, kind: 'primary' },
    });
    expect(matchModel.ran).toBe(1);
  });

  it.skipIf(process.platform === 'win32')('uses the default shell to run a command string', async () => {
    const { directory } = await createFixture();
    const output = path.join(directory, 'shell.json');
    const runner = createHookRunner({ spawn });
    const quote = (value) => JSON.stringify(value);
    const command = `${quote(process.execPath)} ${quote(path.join(directory, 'hook-script.mjs'))} ${quote(`record|${output}`)}`;
    const result = await runner.run([eventHook({ id: 'h1', event: 'PostToolUse', command })], {
      event: 'PostToolUse',
      directory,
      workingDirectory: directory,
      data: { tool_name: 'bash' },
    });
    expect(result.outcomes[0]).toMatchObject({ status: 'ok', exitCode: 0 });
    expect(JSON.parse(await fs.readFile(output, 'utf8')).payload.hook_event_name).toBe('PostToolUse');
  });
});
