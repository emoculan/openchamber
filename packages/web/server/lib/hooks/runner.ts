import type { spawn as nodeSpawn, ChildProcess } from 'node:child_process';
import { killCommandTree } from '../fs/exec-command.js';
import { createExecOutput } from '../fs/exec-output.js';
import type { JsonObject, JsonValue } from '../magic-prompts/runtime.js';
import { HOOKS_RUN_BUDGET_MS, hookMatchTarget, hookMatches } from './events.js';
import type { HookDefinition, HookEventName } from './events.js';
import type { EffectiveHook, HookScope } from './runtime.js';

const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_REASON_LENGTH = 2_000;

export type HookRunOutcomeStatus = 'ok' | 'blocked' | 'error';

export interface HookRunOutcome {
  hookId: string;
  hookName: string;
  scope: HookScope;
  status: HookRunOutcomeStatus;
  exitCode?: number;
  timedOut?: boolean;
  reason?: string;
}

export type HookPermissionResult = { effect?: 'allow' | 'ask' | 'deny'; message?: string };

export interface HookRunResult {
  ran: number;
  outcomes: HookRunOutcome[];
  hasUpdatedInput: boolean;
  updatedInput?: JsonValue | undefined;
  blocked?: { reason: string };
  additionalContext?: string;
  permission?: HookPermissionResult;
  budgetExceeded?: boolean;
}

export interface HookRunInput {
  event: HookEventName;
  directory: string | null;
  workingDirectory: string;
  sessionID?: string;
  data: JsonObject;
}

export interface HookRunnerDependencies {
  spawn: typeof nodeSpawn;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  shell?: string;
  shellFlag?: string;
  maxOutputBytes?: number;
  budgetMs?: number;
  killTree?: (child: ChildProcess) => Promise<void>;
}

type RawExecution =
  | { outcome: 'exited'; exitCode: number | undefined; stdout: string; stderr: string }
  | { outcome: 'timedOut'; stdout: string; stderr: string }
  | { outcome: 'spawnError'; stdout: string; stderr: string; error: string };

const isJsonObject = (value: JsonValue | undefined): value is JsonObject => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const isJsonString = (value: JsonValue | undefined): value is string => typeof value === 'string';

const hasOwn = (input: JsonObject, key: string) => Object.prototype.hasOwnProperty.call(input, key);

const stringField = (value: JsonValue | undefined) => (
  isJsonString(value) && value.trim().length > 0 ? value.trim() : undefined
);

const clipReason = (value: string) => (
  value.length > MAX_REASON_LENGTH ? `${value.slice(0, MAX_REASON_LENGTH)}…` : value
);

const defaultBlockReason = (hook: HookDefinition) => `Blocked by hook "${hook.name}"`;

const parseJsonObject = (stdout: string): JsonObject | undefined => {
  const text = stdout.trim();
  if (!text) return undefined;
  try {
    const parsed: JsonValue = JSON.parse(text);
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export const createHookRunner = (dependencies: HookRunnerDependencies) => {
  const {
    spawn,
    platform = process.platform,
    maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
    budgetMs = HOOKS_RUN_BUDGET_MS,
  } = dependencies;

  const runHookCommand = (hook: HookDefinition, payload: JsonObject, cwd: string, timeoutMs: number): Promise<RawExecution> => new Promise((resolve) => {
    const baseEnv = dependencies.env ?? process.env;
    const shell = dependencies.shell ?? process.env.SHELL ?? (platform === 'win32' ? 'cmd.exe' : '/bin/sh');
    const shellFlag = dependencies.shellFlag ?? (platform === 'win32' ? '/c' : '-c');
    const killTree = dependencies.killTree ?? ((child: ChildProcess) => killCommandTree(child, spawn, { platform }));

    let child: ChildProcess;
    try {
      child = spawn(shell, [shellFlag, hook.command], {
        cwd,
        env: {
          ...baseEnv,
          OPENCHAMBER_HOOK_EVENT: hook.event,
          OPENCHAMBER_HOOK_ID: hook.id,
          OPENCHAMBER_HOOK_NAME: hook.name,
        },
        windowsHide: true,
        detached: platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({
        outcome: 'spawnError',
        stdout: '',
        stderr: '',
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const output = createExecOutput(maxOutputBytes);
    let settled = false;

    const settle = (result: RawExecution) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      void killTree(child);
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle({ outcome: 'timedOut', stdout: '', stderr: '' });
    }, timeoutMs);

    child.stdout?.on('data', output.stdout);
    child.stderr?.on('data', output.stderr);
    child.stdin?.on('error', () => {});
    try {
      child.stdin?.end(`${JSON.stringify(payload)}\n`);
    } catch {
      void 0;
    }

    child.on('error', (error) => {
      settle({
        outcome: 'spawnError',
        stdout: '',
        stderr: '',
        error: error instanceof Error ? error.message : String(error),
      });
    });

    child.on('close', (code) => {
      const captured = output.finish();
      settle({
        outcome: 'exited',
        exitCode: code === null ? undefined : code,
        stdout: captured.stdout,
        stderr: captured.stderr,
      });
    });
  });

  const run = async (hooks: readonly EffectiveHook[], input: HookRunInput): Promise<HookRunResult> => {
    const target = hookMatchTarget(input.event, input.data);
    const matching = hooks.filter(({ hook }) => hook.event === input.event && hookMatches(hook, target));
    const outcomes: HookRunOutcome[] = [];

    let blocked: { reason: string } | undefined;
    let hasUpdatedInput = false;
    let updatedInput: JsonValue | undefined;
    const additionalContexts: string[] = [];
    let budgetExceeded = false;
    const deadline = Date.now() + Math.max(0, budgetMs);

    const initialEffect = input.data.effect === 'allow' || input.data.effect === 'ask' ? input.data.effect : undefined;
    let effect: 'allow' | 'ask' | 'deny' | undefined = input.event === 'PermissionRequest' ? initialEffect : undefined;
    let permissionTouched = false;
    let permissionMessage: string | undefined;

    for (const { scope, hook } of matching) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        budgetExceeded = true;
        break;
      }
      const timeoutMs = Math.min(hook.timeoutMs, remainingMs);
      const timeoutClamped = timeoutMs < hook.timeoutMs;
      const eventData = { ...input.data };
      if (input.event === 'PreToolUse' && hasUpdatedInput) Object.assign(eventData, { tool_input: updatedInput });
      if (input.event === 'PermissionRequest' && effect) Object.assign(eventData, { effect });

      const payload = {
        ...eventData,
        hook_event_name: input.event,
        hook_id: hook.id,
        hook_name: hook.name,
        hook_scope: scope,
        cwd: input.workingDirectory,
        directory: input.directory ?? input.workingDirectory,
      };
      if (input.sessionID) Object.assign(payload, { session_id: input.sessionID });

      const execution = await runHookCommand(hook, payload, input.workingDirectory, timeoutMs);
      const outcomeBase = { hookId: hook.id, hookName: hook.name, scope };

      if (execution.outcome === 'timedOut') {
        outcomes.push({
          ...outcomeBase,
          status: 'error',
          timedOut: true,
          reason: `Hook timed out after ${timeoutMs}ms`,
        });
        if (timeoutClamped) {
          budgetExceeded = true;
          break;
        }
        continue;
      }
      if (execution.outcome === 'spawnError') {
        outcomes.push({ ...outcomeBase, status: 'error', reason: 'Hook command could not be started' });
        continue;
      }
      if (execution.exitCode === 2) {
        const parsed = parseJsonObject(execution.stdout);
        const hookSpecific = parsed && isJsonObject(parsed.hookSpecificOutput) ? parsed.hookSpecificOutput : undefined;
        const reason = clipReason(
          stringField(execution.stderr)
          ?? stringField(parsed?.reason)
          ?? stringField(hookSpecific?.permissionDecisionReason)
          ?? stringField(hookSpecific?.reason)
          ?? defaultBlockReason(hook),
        );
        outcomes.push({ ...outcomeBase, status: 'blocked', exitCode: 2, reason });
        if (input.event === 'UserPromptSubmit' || input.event === 'PreToolUse') {
          blocked = { reason };
          break;
        }
        if (input.event === 'PermissionRequest') {
          effect = 'deny';
          permissionTouched = true;
          permissionMessage = reason;
          break;
        }
        continue;
      }
      if (execution.exitCode !== 0) {
        const outcome: HookRunOutcome = {
          ...outcomeBase,
          status: 'error',
          reason: execution.exitCode === undefined
            ? 'Hook command ended without an exit code'
            : `Hook command exited with code ${execution.exitCode}`,
        };
        if (execution.exitCode !== undefined) outcome.exitCode = execution.exitCode;
        outcomes.push(outcome);
        continue;
      }

      const parsed = parseJsonObject(execution.stdout);
      outcomes.push({ ...outcomeBase, status: 'ok', exitCode: 0 });
      if (!parsed) continue;

      const hookSpecific = isJsonObject(parsed.hookSpecificOutput) ? parsed.hookSpecificOutput : undefined;

      if (input.event === 'UserPromptSubmit') {
        const decision = stringField(parsed.decision) ?? stringField(hookSpecific?.decision);
        if (decision === 'block' || decision === 'deny') {
          blocked = {
            reason: clipReason(
              stringField(parsed.reason)
              ?? stringField(hookSpecific?.reason)
              ?? defaultBlockReason(hook),
            ),
          };
          break;
        }
        const context = stringField(hookSpecific?.additionalContext) ?? stringField(parsed.additionalContext);
        if (context) additionalContexts.push(context);
        continue;
      }

      if (input.event === 'PreToolUse') {
        const decision = stringField(parsed.decision) ?? stringField(hookSpecific?.decision);
        const permissionDecision = stringField(hookSpecific?.permissionDecision);
        if (decision === 'block' || decision === 'deny' || permissionDecision === 'deny') {
          blocked = {
            reason: clipReason(
              stringField(parsed.reason)
              ?? stringField(hookSpecific?.permissionDecisionReason)
              ?? defaultBlockReason(hook),
            ),
          };
          break;
        }
        if (hookSpecific && hasOwn(hookSpecific, 'updatedInput')) {
          hasUpdatedInput = true;
          updatedInput = hookSpecific.updatedInput;
        } else if (hasOwn(parsed, 'updatedInput')) {
          hasUpdatedInput = true;
          updatedInput = parsed.updatedInput;
        }
        continue;
      }

      if (input.event === 'PermissionRequest') {
        const rawDecision = stringField(parsed.decision)
          ?? stringField(hookSpecific?.decision)
          ?? stringField(hookSpecific?.permissionDecision);
        const nextEffect = rawDecision === 'block'
          ? 'deny'
          : rawDecision === 'allow' || rawDecision === 'ask' || rawDecision === 'deny'
            ? rawDecision
            : undefined;
        const message = stringField(parsed.message)
          ?? stringField(parsed.reason)
          ?? stringField(hookSpecific?.reason);
        if (nextEffect) {
          effect = nextEffect;
          permissionTouched = true;
          if (message) permissionMessage = clipReason(message);
          if (nextEffect === 'deny') break;
        } else if (message) {
          permissionTouched = true;
          permissionMessage = clipReason(message);
        }
      }
    }

    if (budgetExceeded) {
      const reason = 'Hook execution exceeded the total time budget';
      if (input.event === 'UserPromptSubmit' || input.event === 'PreToolUse') {
        if (!blocked) blocked = { reason };
      } else if (input.event === 'PermissionRequest') {
        if (effect !== 'deny') {
          effect = 'deny';
          permissionTouched = true;
          permissionMessage = reason;
        }
      }
    }

    const result: HookRunResult = {
      ran: outcomes.length,
      outcomes,
      hasUpdatedInput,
    };
    if (blocked) result.blocked = blocked;
    if (hasUpdatedInput) result.updatedInput = updatedInput;
    if (additionalContexts.length > 0) result.additionalContext = additionalContexts.join('\n\n');
    if (input.event === 'PermissionRequest' && permissionTouched && (effect || permissionMessage)) {
      const permission: HookPermissionResult = {};
      if (effect) permission.effect = effect;
      if (permissionMessage) permission.message = permissionMessage;
      result.permission = permission;
    }
    if (budgetExceeded) result.budgetExceeded = true;
    return result;
  };

  return { run };
};

export type HookRunner = ReturnType<typeof createHookRunner>;
