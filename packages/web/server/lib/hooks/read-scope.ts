import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Kind, parse, type SelectionSetNode } from 'graphql/language/index.js';
import { z } from 'zod';
import type { EnvironmentRuntime } from '../environment/runtime.js';
import type { JsonObject } from '../magic-prompts/runtime.js';
import { SHELL_LOCATION_VARIABLES, SHELL_TARGET_OVERRIDE } from './plugin-contract.js';

export type HookReadScope =
  | { kind: 'pull-request' | 'workflow'; target: string; number: number }
  | { kind: 'source' | 'git-status' | 'git-diff' | 'git-log'; target: string };

function githubTarget(kind: 'pull-request' | 'workflow', target: string, number: string): HookReadScope | undefined {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[\w][\w.-]*$/.test(target) || !/^[1-9]\d{0,14}$/.test(number)) return;
  return { kind, target, number: Number(number) };
}

function onlyField(set: SelectionSetNode | undefined, name: string) {
  if (set?.selections.length !== 1) return;
  const field = set.selections[0];
  if (field?.kind === Kind.FIELD && field.name.value === name && !field.alias && !field.directives?.length) return field;
}

const prFields = new Set([
  'id', 'databaseId', 'url', 'number', 'title', 'body', 'state', 'merged', 'mergedAt', 'createdAt', 'updatedAt',
  'mergeable', 'mergeStateStatus', 'isDraft', 'headRefOid', 'baseRefOid', 'headRefName', 'baseRefName',
  'reviewDecision', 'mergeCommit', 'oid', 'reviewThreads', 'reviews', 'comments', 'totalCount', 'nodes',
  'isResolved', 'isOutdated', 'path', 'line', 'viewerDidAuthor', 'author', 'login', 'submittedAt',
  'originalLine', 'startLine', 'originalStartLine', 'diffSide', 'outdated', 'publishedAt', 'lastEditedAt',
]);
const workflowFields = new Set(['status', 'conclusion', 'workflowName', 'databaseId', 'url', 'createdAt', 'updatedAt', 'headSha']);

function reviewFields(set: SelectionSetNode, depth = 0): boolean {
  return depth < 10 && set.selections.every(field => field.kind === Kind.FIELD
    && prFields.has(field.name.value) && !field.alias && !field.directives?.length
    && (!field.arguments?.length || (field.arguments.length === 1 && field.arguments.every(arg =>
      ['first', 'last'].includes(arg.name.value) && arg.value.kind === Kind.INT && /^(?:[1-9]\d?|100)$/.test(arg.value.value))))
    && (!field.selectionSet || reviewFields(field.selectionSet, depth + 1)));
}

function graphQLRead(query: string): HookReadScope | undefined {
  try {
    const { definitions } = parse(query, { noLocation: true, maxTokens: 1200 });
    const op = definitions[0];
    if (definitions.length !== 1 || op?.kind !== Kind.OPERATION_DEFINITION || op.operation !== 'query'
      || op.variableDefinitions?.length || op.directives?.length) return;
    const repo = onlyField(op.selectionSet, 'repository');
    if (repo?.arguments?.length !== 2) return;
    const owner = repo.arguments.find(arg => arg.name.value === 'owner')?.value;
    const name = repo.arguments.find(arg => arg.name.value === 'name')?.value;
    const pr = onlyField(repo.selectionSet, 'pullRequest');
    if (owner?.kind !== Kind.STRING || name?.kind !== Kind.STRING || pr?.arguments?.length !== 1
      || pr.arguments[0]?.name.value !== 'number' || pr.arguments[0].value.kind !== Kind.INT
      || !pr.selectionSet || !reviewFields(pr.selectionSet)) return;
    return githubTarget('pull-request', `${owner.value}/${name.value}`, pr.arguments[0].value.value);
  } catch {
    return;
  }
}

function githubRead(command: string): HookReadScope | undefined {
  const view = /^gh (pr|run) view (\d+) (?:--repo|-R) ([\w./-]+)(?: --json ([a-zA-Z,]+))?$/.exec(command);
  if (view?.[3] && view[2]) {
    const workflow = view[1] === 'run';
    if (workflow && !view[4]) return;
    if (view[4]?.split(',').some(field => !(workflow ? workflowFields : prFields).has(field))) return;
    return githubTarget(workflow ? 'workflow' : 'pull-request', view[3], view[2]);
  }
  const rest = /^gh api \/?repos\/([\w.-]+\/[\w.-]+)\/pulls\/(\d+)(?:\/(?:comments|reviews))?$/.exec(command);
  if (rest?.[1] && rest[2]) return githubTarget('pull-request', rest[1], rest[2]);
  const graphql = /^gh api graphql (?:-f|--raw-field) query='([^'\\#]+)'(?: --jq '([a-zA-Z0-9 ._:/{}[\](),|=!<>+?"-]+)')?$/.exec(command);
  if (graphql?.[2] && /\b(?:env|inputs?|import|include|module)\b/.test(graphql[2])) return;
  if (graphql?.[1]) return graphQLRead(graphql[1]);
}

const sensitivePath = /(?:^|\/)\.|secret|credential|password|token|private[-_]?key|(?:^|\/)id_(?:rsa|ed25519)|\.(?:pem|key|p12)$/i;

async function gitRead(command: string, target: string): Promise<HookReadScope | undefined> {
  const [binary, action, ...args] = command.split(' ');
  if (binary !== 'git') return;
  const boundary = args.indexOf('--');
  const flags = boundary < 0 ? args : args.slice(0, boundary);
  if (boundary >= 0) {
    const file = args[boundary + 1];
    if (!file || args.length !== boundary + 2 || !/^[a-zA-Z0-9_][\w./-]*$/.test(file)
      || !sourceExtension.test(file) || !await localRead(file, target)) return;
  } else if (action !== 'status') return;
  if (action === 'status' && flags.every(flag => ['-s', '-sb', '--short', '--branch', '--porcelain'].includes(flag))) {
    return { kind: 'git-status', target };
  }
  if (action === 'diff' && flags.every(flag => ['--stat', '--name-only', '--name-status', '--staged', '--cached', '--check'].includes(flag))) {
    return { kind: 'git-diff', target };
  }
  if (action === 'log' && flags.every(flag => /^(?:--oneline|--stat|--name-only|--no-merges|-\d{1,3})$/.test(flag))) {
    return { kind: 'git-log', target };
  }
}

const sourceExtension = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|cpp|h|css|html|md|mdx)$/i;
const readInput = z.strictObject({
  path: z.string().regex(sourceExtension), offset: z.int().positive().optional(), limit: z.int().positive().optional(),
});
const shellInput = z.strictObject({
  command: z.string().max(8000).regex(/^[ -~]+$/),
  description: z.string().optional(), workdir: z.string().optional(),
  timeout: z.int().nonnegative().optional(), background: z.literal(false).optional(),
});

async function localRead(file: string, root: string): Promise<HookReadScope | undefined> {
  if (!file || file.startsWith('~') || file.includes(':') || file.split(/[\\/]/).includes('..')) return;
  const absolute = path.resolve(root, file);
  const relative = path.relative(root, absolute);
  if (path.isAbsolute(relative) || sensitivePath.test(relative.split(path.sep).join('/'))) return;
  try {
    if (await realpath(absolute) !== absolute) return;
    const entry = await stat(absolute);
    if (entry.isFile()) return { kind: 'source', target: root };
  } catch {
    return;
  }
}

export async function classifyHookRead(
  data: JsonObject,
  directory: string | null,
  agentShellVariableNames?: EnvironmentRuntime['agentShellVariableNames'],
): Promise<HookReadScope | undefined> {
  if (!directory || !path.isAbsolute(directory) || directory !== path.resolve(directory) || directory === path.parse(directory).root) return;
  const tool = data.tool_name;
  if (tool === 'read') {
    const input = readInput.safeParse(data.tool_input);
    if (input.success) return localRead(input.data.path, directory);
    return;
  }
  if ((tool !== 'shell' && tool !== 'bash') || process.platform === 'win32') return;
  const input = shellInput.safeParse(data.tool_input);
  if (!input.success) return;
  const { command, workdir } = input.data;
  if (workdir !== undefined && workdir !== directory) return;
  if (agentShellVariableNames) {
    const names = await agentShellVariableNames(directory).catch(() => null);
    if (!names || names.some(name => SHELL_TARGET_OVERRIDE.test(name) || SHELL_LOCATION_VARIABLES.includes(name.toUpperCase()))) return;
  }
  if (command.startsWith('gh ')) return githubRead(command);
  const scope = await gitRead(command, directory);
  if (!scope) return;
  const checkoutMarker = path.join(directory, '.git');
  if (await realpath(checkoutMarker).catch(() => undefined) === checkoutMarker) return scope;
}
