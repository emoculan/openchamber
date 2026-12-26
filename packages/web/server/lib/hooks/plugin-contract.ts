import { HOOKS_RUN_BUDGET_MS } from './events.js';

export const HOOKS_PLUGIN_ID = 'openchamber-hooks';
export const HOOKS_EVENT_ROUTE = '/api/openchamber/hooks/event';
export const HOOKS_CALLBACK_TIMEOUT_MS = HOOKS_RUN_BUDGET_MS + 60_000;
