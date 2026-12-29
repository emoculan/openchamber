import { spawn } from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import path from 'node:path';
import type { EnvironmentRuntime } from '../environment/runtime.js';
import { resolvePrimaryWorktreeRoot, resolveWorktreeTopLevel } from '../git/index.js';
import type { Application, ExpressFactory } from '../shared/http-contracts.js';
import { registerHookCallbackRoute, registerHooksRoutes, type HookCallbackRouteDependencies } from './routes.js';
import { createHookRunner } from './runner.js';
import { createHooksRuntime, type HookRuntimeDependencies } from './runtime.js';

type ServerHooksOptions = Pick<HookRuntimeDependencies, 'dataDir' | 'projectConfigRuntime' | 'listProjects'>
  & Pick<HookCallbackRouteDependencies, 'updateSessionMetadata'>;

export function createServerHooks(options: ServerHooksOptions, { agentShellVariableNames }: Pick<EnvironmentRuntime, 'agentShellVariableNames'>) {
  const runtime = createHooksRuntime({ ...options, fsPromises, path, resolvePrimaryWorktreeRoot, resolveWorktreeTopLevel });
  const runner = createHookRunner({ spawn, agentShellVariableNames });

  return {
    registerRoutes(app: Application, express: ExpressFactory, authorizeRequest: HookCallbackRouteDependencies['authorizeRequest']) {
      registerHookCallbackRoute(app, express, { authorizeRequest, runtime, runner, updateSessionMetadata: options.updateSessionMetadata });
    },
    registerSettings(app: Application) {
      registerHooksRoutes(app, { runtime });
    },
  };
}
