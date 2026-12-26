import React from 'react';
import { toast } from '@/components/ui';
import { fetchHooks, saveHooks, type HookDefinition, type HookScope, type HookView, type HooksResponse } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';

type HooksLoadState =
  | { status: 'loading' }
  | { status: 'failed'; reason: string }
  | { status: 'ready'; data: HooksResponse };

const LOADING: HooksLoadState = { status: 'loading' };

const useRuntimeKey = (): string => React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeKey, getRuntimeKey);

const toDefinition = (hook: HookDefinition | HookView): HookDefinition => ({
  id: hook.id,
  name: hook.name,
  event: hook.event,
  matcher: hook.matcher,
  command: hook.command,
  timeoutMs: hook.timeoutMs,
  enabled: hook.enabled,
});

export const useHooksSettings = ({
  directory,
  projectId,
}: {
  directory: string | null | undefined;
  projectId: string | null;
}) => {
  const { t } = useI18n();
  const runtimeKey = useRuntimeKey();
  const targetKey = `${runtimeKey}\u0000${directory ?? ''}\u0000${projectId ?? ''}`;
  const targetKeyRef = React.useRef(targetKey);
  targetKeyRef.current = targetKey;
  const [stored, setStored] = React.useState<{ key: string; value: HooksLoadState }>(() => ({
    key: targetKey,
    value: LOADING,
  }));
  const load = stored.key === targetKey ? stored.value : LOADING;
  const loadCountRef = React.useRef(0);
  const savingKeysRef = React.useRef<Set<string>>(new Set());
  const [savingKeys, setSavingKeys] = React.useState<readonly string[]>([]);
  const saving = savingKeys.includes(targetKey);

  const markSaving = React.useCallback((key: string, active: boolean) => {
    if (active) savingKeysRef.current.add(key);
    else savingKeysRef.current.delete(key);
    setSavingKeys([...savingKeysRef.current]);
  }, []);

  const reload = React.useCallback(async () => {
    const requestId = ++loadCountRef.current;
    const key = targetKey;
    setStored((current) => (
      current.key === key && current.value.status === 'ready' ? current : { key, value: LOADING }
    ));
    try {
      const data = await fetchHooks({ projectId, directory });
      if (loadCountRef.current !== requestId || targetKeyRef.current !== key) return;
      setStored({ key, value: { status: 'ready', data } });
    } catch (error) {
      if (loadCountRef.current !== requestId || targetKeyRef.current !== key) return;
      setStored({
        key,
        value: { status: 'failed', reason: error instanceof Error ? error.message : String(error) },
      });
    }
  }, [directory, projectId, targetKey]);

  React.useEffect(() => {
    void runtimeKey;
    void reload();
  }, [reload, runtimeKey]);

  const save = React.useCallback(async ({
    scope,
    hooks,
    approveIds,
  }: {
    scope: HookScope;
    hooks: readonly (HookDefinition | HookView)[];
    approveIds?: readonly string[];
  }): Promise<boolean> => {
    if (load.status !== 'ready' || savingKeysRef.current.has(targetKey)) return false;
    const key = targetKey;
    const requestId = loadCountRef.current;
    markSaving(key, true);
    try {
      const data = await saveHooks({
        scope,
        projectId,
        hooks: hooks.map(toDefinition),
        approveIds,
        directory,
      });
      if (targetKeyRef.current === key && loadCountRef.current === requestId) {
        setStored({ key, value: { status: 'ready', data } });
      }
      return true;
    } catch (error) {
      toast.error(t('settings.hooks.error.saveFailed', { reason: error instanceof Error ? error.message : String(error) }));
      return false;
    } finally {
      markSaving(key, false);
    }
  }, [directory, load.status, markSaving, projectId, t, targetKey]);

  return { load, reload, saving, save };
};
