import { afterAll, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { ThemeContextValue } from '@/contexts/theme-system-context';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, CustomEvent: browser.CustomEvent, navigator: browser.navigator,
  localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
  Event: browser.Event, FocusEvent: browser.FocusEvent,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement, HTMLTextAreaElement: browser.HTMLTextAreaElement,
  HTMLFormElement: browser.HTMLFormElement,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const catalog = [
  { event: 'PreToolUse', blocking: true, experimental: false, matcherTarget: 'tool' },
  { event: 'SessionStart', blocking: false, experimental: true, matcherTarget: null },
  { event: 'Stop', blocking: false, experimental: true, matcherTarget: null },
];

type TestHook = {
  id: string;
  name: string;
  event: string;
  matcher: string;
  command: string;
  timeoutMs: number;
  enabled: boolean;
  scope?: string;
  approved?: boolean;
};

type HooksTestState = {
  version: number;
  events: typeof catalog;
  approvals: { status: 'ok' };
  global: { status: 'ok'; hooks: TestHook[] };
  project?: {
    id: string;
    path: string;
    file: string;
    scope: { status: 'ok'; hooks: TestHook[] };
  };
};

type RecordedRequest = {
  pathname: string;
  method: string;
  search: string;
  body: { hooks?: TestHook[]; approveIds?: string[] } | null;
};

type DeferredRelease = { current: (() => void) | null };

type FetchOverride = (request: {
  url: URL;
  method: string;
  body: { hooks?: TestHook[]; approveIds?: string[] } | null;
}) => Promise<Response> | Response | null;

const hook = (overrides: Partial<TestHook> = {}): TestHook => ({
  id: 'h1',
  name: 'Guard',
  event: 'PreToolUse',
  matcher: '^bash$',
  command: 'exit 0',
  timeoutMs: 60_000,
  enabled: true,
  scope: 'global',
  approved: false,
  ...overrides,
});

const stateFor = (hooks: TestHook[], project?: HooksTestState['project']): HooksTestState => {
  const state: HooksTestState = {
    version: 1,
    events: catalog,
    approvals: { status: 'ok' },
    global: { status: 'ok', hooks },
  };
  if (project) state.project = project;
  return state;
};

const projectState = (id: string, path: string, hooks: TestHook[]): HooksTestState => stateFor([], {
  id,
  path,
  file: '.openchamber/project.json',
  scope: { status: 'ok', hooks: hooks.map((entry) => ({ ...entry, scope: 'project' })) },
});

let state: HooksTestState = stateFor([hook()]);
let fetchOverride: FetchOverride | null = null;

const requests: RecordedRequest[] = [];
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
  const method = init?.method ?? 'GET';
  const body: { hooks?: TestHook[]; approveIds?: string[] } | null = init?.body ? JSON.parse(String(init.body)) : null;
  if (url.pathname !== '/api/hooks') {
    if (url.pathname === '/api/session') return Response.json({ data: [], cursor: {} });
    if (url.pathname === '/api/location') return Response.json({ directory: '/test', project: { directory: '/test' } });
    return Response.json({});
  }
  requests.push({ pathname: url.pathname, method, search: url.search, body });
  if (fetchOverride) {
    const overridden = fetchOverride({ url, method, body });
    if (overridden) return overridden;
  }
  if (method === 'GET') return Response.json(state);
  if (method === 'PUT' && body?.hooks) {
    const query = new URLSearchParams(url.search);
    const scope = query.get('scope');
    const approvedIds = new Set(body.approveIds ?? []);
    if (scope === 'project') {
      state = {
        ...state,
        project: {
          id: query.get('projectId') ?? 'p1',
          path: '/repo',
          file: '.openchamber/project.json',
          scope: { status: 'ok', hooks: body.hooks.map((entry) => ({ ...entry, scope: 'project', approved: approvedIds.has(entry.id) })) },
        },
      };
    } else {
      state = {
        ...state,
        global: { status: 'ok', hooks: body.hooks.map((entry) => ({ ...entry, scope: 'global', approved: approvedIds.has(entry.id) })) },
      };
    }
    return Response.json(state);
  }
  throw new Error(`Unexpected method: ${method}`);
});

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemContext } = await import('@/contexts/theme-system-context');
const { getDefaultTheme } = await import('@/lib/theme/themes');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { selectSettingsTarget } = await import('@/lib/settings/machine-target');
const { HooksPage } = await import('./HooksPage');

const theme = getDefaultTheme(true);
const themeValue: ThemeContextValue = {
  currentTheme: theme,
  availableThemes: [theme],
  customThemeIds: [],
  setTheme: () => {},
  customThemesLoading: false,
  reloadCustomThemes: async () => {},
  importTheme: async () => theme,
  deleteImportedTheme: async () => {},
  isSystemPreference: false,
  setSystemPreference: () => {},
  themeMode: 'dark',
  setThemeMode: () => {},
  lightThemeId: theme.metadata.id,
  darkThemeId: theme.metadata.id,
  setLightThemePreference: () => {},
  setDarkThemePreference: () => {},
};

const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

afterAll(async () => {
  await act(async () => root.unmount());
  fetchSpy.mockRestore();
  browser.close();
});

const flush = async () => {
  for (let index = 0; index < 10; index += 1) {
    await act(async () => { await Promise.resolve(); });
  }
};

let renderKey = 0;

const renderPage = async () => {
  renderKey += 1;
  await act(async () => {
    root.render(
      <I18nProvider>
        <ThemeSystemContext.Provider value={themeValue}>
          <HooksPage key={renderKey} />
        </ThemeSystemContext.Provider>
      </I18nProvider>,
    );
  });
  await flush();
};

const buttonsWithText = (text: string) => [...document.body.querySelectorAll('button')].filter((button) => button.textContent?.trim() === text);

const setFieldValue = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
};

test('groups hooks by package with a custom fallback group', async () => {
  requests.length = 0;
  fetchOverride = null;
  await act(async () => {
    useProjectsStore.setState({ projects: [], activeProjectId: null });
    selectSettingsTarget('opencode', null, null);
  });
  state = stateFor([
    hook({ id: 'rg-1', name: 'repo-guard (PreToolUse)', approved: true }),
    hook({ id: 'rg-2', name: 'repo-guard (SessionStart)', event: 'SessionStart', approved: true }),
    hook({ id: 'am-1', name: 'agent-memory (Stop)', event: 'Stop', approved: true }),
    hook({ id: 'custom-1', name: 'Lint first', approved: true }),
  ]);
  await renderPage();

  const groups = [...document.body.querySelectorAll<HTMLElement>('[data-hook-group]')];
  expect(groups.map((group) => group.getAttribute('data-hook-group'))).toEqual([
    'package:repo-guard',
    'package:agent-memory',
    'custom',
  ]);
  expect(groups[0]?.textContent).toContain('repo-guard');
  expect(groups[0]?.textContent).toContain('Hooks: 2');
  expect(groups[0]?.querySelectorAll('[data-hook-id]')).toHaveLength(2);
  expect(groups[1]?.textContent).toContain('agent-memory');
  expect(groups[1]?.textContent).toContain('Hooks: 1');
  expect(groups[2]?.textContent).toContain('Custom');
  expect(groups[2]?.textContent).toContain('Lint first');
});

test('lists hooks with their approval state and approves all through the dialog', async () => {
  requests.length = 0;
  fetchOverride = null;
  await act(async () => {
    useProjectsStore.setState({ projects: [], activeProjectId: null });
    selectSettingsTarget('opencode', null, null);
  });
  state = stateFor([hook()]);
  await renderPage();

  expect(document.body.textContent).toContain('Guard');
  expect(document.body.textContent).toContain('Needs approval');
  const approveAllButtons = buttonsWithText('Approve all');
  expect(approveAllButtons.length).toBeGreaterThan(0);
  await act(async () => approveAllButtons[0].click());

  const confirmButtons = buttonsWithText('Approve all');
  await act(async () => confirmButtons[confirmButtons.length - 1].click());
  await flush();

  const put = requests.filter((entry) => entry.method === 'PUT').at(-1);
  expect(put?.search).toBe('?scope=global');
  expect(put?.body).toEqual({
    hooks: [{ id: 'h1', name: 'Guard', event: 'PreToolUse', matcher: '^bash$', command: 'exit 0', timeoutMs: 60_000, enabled: true }],
    approveIds: ['h1'],
  });
  expect(document.body.textContent).not.toContain('Needs approval');
});

test('creates a hook from the editor dialog with approval and toggles it off with approval', async () => {
  requests.length = 0;
  fetchOverride = null;
  await act(async () => {
    useProjectsStore.setState({ projects: [], activeProjectId: null });
    selectSettingsTarget('opencode', null, null);
  });
  state = stateFor([hook({ approved: true })]);
  await renderPage();

  const addButtons = buttonsWithText('Add hook');
  expect(addButtons.length).toBe(1);
  await act(async () => addButtons[0].click());

  const nameInput = document.querySelector('#hook-editor-name');
  const commandInput = document.querySelector('#hook-editor-command');
  if (!(nameInput instanceof HTMLInputElement) || !(commandInput instanceof HTMLTextAreaElement)) throw new Error('Editor fields missing');
  await act(async () => setFieldValue(nameInput, 'Lint first'));
  await act(async () => setFieldValue(commandInput, 'npm test'));

  const form = document.querySelector('[data-slot="dialog-content"] form');
  if (!(form instanceof HTMLFormElement)) throw new Error('Editor form missing');
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await flush();

  const createPut = requests.filter((entry) => entry.method === 'PUT').at(-1);
  expect(createPut?.body?.hooks).toHaveLength(2);
  expect(createPut?.body?.hooks?.[1]).toMatchObject({
    name: 'Lint first',
    event: 'PreToolUse',
    command: 'npm test',
    timeoutMs: 60_000,
    enabled: true,
  });
  expect(createPut?.body?.approveIds).toEqual([createPut?.body?.hooks?.[1].id]);
  expect(document.body.textContent).toContain('Lint first');

  const switches = [...document.body.querySelectorAll<HTMLElement>('[role="switch"]')];
  expect(switches).toHaveLength(2);
  await act(async () => switches[0].click());
  await flush();
  const togglePut = requests.filter((entry) => entry.method === 'PUT').at(-1);
  expect(togglePut?.body?.approveIds).toEqual(['h1']);
  expect(togglePut?.body?.hooks?.[0]).toMatchObject({ id: 'h1', enabled: false });
});

test('switching projects never exposes or saves the previous project hooks', async () => {
  requests.length = 0;
  fetchOverride = null;
  const stateA = projectState('p1', '/repo-a', [hook({ id: 'a1', name: 'Project A hook', approved: true })]);
  const stateB = projectState('p2', '/repo-b', [hook({ id: 'b1', name: 'Project B hook', approved: true })]);
  state = stateA;
  await act(async () => {
    useProjectsStore.setState({
      projects: [{ id: 'p1', path: '/repo-a' }, { id: 'p2', path: '/repo-b' }],
      activeProjectId: 'p1',
    });
    selectSettingsTarget('opencode', null, '/repo-a');
  });

  let p2Requests = 0;
  let releaseSlowP2: (() => void) | null = null;
  fetchOverride = ({ url, method, body }) => {
    if (method === 'GET') {
      const projectId = new URLSearchParams(url.search).get('projectId');
      if (projectId === 'p2') {
        p2Requests += 1;
        if (p2Requests === 1) {
          return new Promise<Response>((resolve) => {
            releaseSlowP2 = () => resolve(Response.json(stateB));
          });
        }
        return Response.json(stateB);
      }
      return Response.json(stateA);
    }
    if (method === 'PUT') {
      const query = new URLSearchParams(url.search);
      const hooks = (body?.hooks ?? []).map((entry) => ({ ...entry, scope: 'project', approved: true }));
      return Response.json({
        ...stateB,
        project: { ...stateB.project!, id: query.get('projectId') ?? 'p2', scope: { status: 'ok', hooks } },
      });
    }
    return null;
  };

  await renderPage();
  const projectButtons = buttonsWithText('Project');
  expect(projectButtons.length).toBeGreaterThan(0);
  await act(async () => projectButtons[0].click());
  await flush();
  expect(document.body.textContent).toContain('Project A hook');

  const editButton = document.querySelector<HTMLButtonElement>('[data-hook-id="a1"] button');
  if (!editButton) throw new Error('Hook row button missing');
  await act(async () => editButton.click());
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();

  await act(async () => {
    selectSettingsTarget('opencode', null, '/repo-b');
  });
  await flush();
  expect(document.body.textContent).not.toContain('Project A hook');
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
  expect(buttonsWithText('Add hook')).toHaveLength(0);

  await act(async () => {
    selectSettingsTarget('opencode', null, '/repo-a');
  });
  await flush();
  expect(document.body.textContent).toContain('Project A hook');

  await act(async () => releaseSlowP2?.());
  await flush();
  expect(document.body.textContent).toContain('Project A hook');
  expect(document.body.textContent).not.toContain('Project B hook');

  await act(async () => {
    selectSettingsTarget('opencode', null, '/repo-b');
  });
  await flush();
  expect(document.body.textContent).toContain('Project B hook');

  const switches = [...document.body.querySelectorAll<HTMLElement>('[role="switch"]')];
  expect(switches).toHaveLength(1);
  await act(async () => switches[0].click());
  await flush();

  const put = requests.filter((entry) => entry.method === 'PUT').at(-1);
  expect(put?.search).toBe('?scope=project&projectId=p2');
  expect(put?.body?.hooks?.map((entry) => entry.id)).toEqual(['b1']);
  expect(put?.body?.hooks?.[0]).toMatchObject({ id: 'b1', enabled: false });
});

test('keeps the project selector reachable after choosing the global target', async () => {
  requests.length = 0;
  fetchOverride = null;
  await act(async () => {
    useProjectsStore.setState({
      projects: [{ id: 'p1', path: '/repo-a' }],
      activeProjectId: 'p1',
    });
    selectSettingsTarget('opencode', null, '/repo-a');
  });
  state = stateFor([hook({ approved: true })]);
  await renderPage();

  expect(document.body.querySelector('[aria-label="Switch project"]')).not.toBeNull();

  await act(async () => {
    selectSettingsTarget('opencode', null, null);
  });
  await flush();
  expect(document.body.querySelector('[aria-label="Switch project"]')).not.toBeNull();
});

test('preserves a non-whole timeout value when editing a hook', async () => {
  requests.length = 0;
  fetchOverride = null;
  await act(async () => {
    useProjectsStore.setState({ projects: [], activeProjectId: null });
    selectSettingsTarget('opencode', null, null);
  });
  state = stateFor([hook({ timeoutMs: 1500, approved: true })]);
  await renderPage();

  const editButton = document.querySelector<HTMLButtonElement>('[data-hook-id="h1"] button');
  if (!editButton) throw new Error('Hook row button missing');
  await act(async () => editButton.click());

  const timeoutInput = document.querySelector('#hook-editor-timeout');
  const nameInput = document.querySelector('#hook-editor-name');
  if (!(timeoutInput instanceof HTMLInputElement) || !(nameInput instanceof HTMLInputElement)) throw new Error('Editor fields missing');
  expect(timeoutInput.value).toBe('1.5');
  await act(async () => setFieldValue(nameInput, 'Guard renamed'));

  const form = document.querySelector('[data-slot="dialog-content"] form');
  if (!(form instanceof HTMLFormElement)) throw new Error('Editor form missing');
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await flush();

  const put = requests.filter((entry) => entry.method === 'PUT').at(-1);
  expect(put?.body?.hooks?.[0]).toMatchObject({ name: 'Guard renamed', timeoutMs: 1500 });
});

test('disables hook editing and adding while a save is in flight', async () => {
  requests.length = 0;
  await act(async () => {
    useProjectsStore.setState({ projects: [], activeProjectId: null });
    selectSettingsTarget('opencode', null, null);
  });
  state = stateFor([hook({ approved: true })]);
  const releaseRef: DeferredRelease = { current: null };
  fetchOverride = ({ method }) => {
    if (method !== 'PUT') return null;
    return new Promise<Response>((resolve) => {
      releaseRef.current = () => resolve(Response.json(state));
    });
  };
  await renderPage();

  const switches = [...document.body.querySelectorAll<HTMLElement>('[role="switch"]')];
  await act(async () => switches[0].click());
  await flush();
  const release = releaseRef.current;
  if (!release) throw new Error('PUT did not start');
  expect(buttonsWithText('Add hook')[0]?.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[data-hook-id="h1"] button')?.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>('[aria-label="Actions for Guard"]')?.disabled).toBe(true);

  await act(async () => { release(); });
  await flush();
  fetchOverride = null;
  expect(buttonsWithText('Add hook')[0]?.disabled).toBe(false);
});

test('resets project scope when the selected target has no project', async () => {
  requests.length = 0;
  fetchOverride = null;
  state = projectState('p1', '/repo-a', [hook({ id: 'p1h', name: 'Project A hook', approved: true })]);
  await act(async () => {
    useProjectsStore.setState({
      projects: [{ id: 'p1', path: '/repo-a' }],
      activeProjectId: 'p1',
    });
    selectSettingsTarget('opencode', null, '/repo-a');
  });
  await renderPage();

  const projectButtons = buttonsWithText('Project');
  await act(async () => projectButtons[0].click());
  await flush();
  expect(document.body.textContent).toContain('Project A hook');

  await act(async () => {
    selectSettingsTarget('opencode', null, null);
  });
  await flush();
  await act(async () => {
    selectSettingsTarget('opencode', null, '/repo-a');
  });
  await flush();
  expect(document.body.textContent).not.toContain('Project A hook');

  const projectButtonsAgain = buttonsWithText('Project');
  await act(async () => projectButtonsAgain[0].click());
  await flush();
  expect(document.body.textContent).toContain('Project A hook');
});
