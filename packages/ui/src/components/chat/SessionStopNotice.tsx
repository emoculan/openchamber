import { getLastConversationMessage, type Message, type Session } from '@/lib/opencode/model';
import { useI18n } from '@/lib/i18n';
import { readStopSummary, type HookNotice } from '@/lib/opencode/session-notices';
import { useSessionMessagesSelector, useSessionSelector } from '@/sync/sync-context';
import { SessionNoticeBlock } from './message/SessionNoticeBlock';

const stopSummary = (session?: Session) => session?.metadata?.openchamberHookStop;
const answerTime = (messages: Message[]) => {
  const last = getLastConversationMessage(messages);
  return last?.role === 'assistant' ? last.time.completed : undefined;
};

export function SessionStopNotice({ sessionId, directory }: { sessionId: string; directory?: string }) {
  const { t } = useI18n();
  const summary = useSessionSelector(sessionId, directory, stopSummary);
  const answeredAt = useSessionMessagesSelector(summary ? sessionId : '', directory, answerTime);
  const result = readStopSummary(summary, sessionId, answeredAt);
  if (!result) return null;
  const count = t('chat.sessionNotice.hook.runCount', { count: result.count });
  const notice: HookNotice = {
    kind: 'hook', event: 'Stop', status: result.status === 'ok' ? 'ok' : 'error', outcomes: [],
    text: result.unsupported ? `${t('chat.sessionNotice.hook.stopUnsupported')}\n\n${count}` : count,
  };
  if (result.status === 'warning') notice.warning = true;
  return (
    <div className="chat-message-column" data-stop-notice="">
      <SessionNoticeBlock notice={notice} blockId={`stop:${sessionId}:${answeredAt}`} />
    </div>
  );
}
