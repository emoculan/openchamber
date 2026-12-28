import type { I18nContextValue } from '@/lib/i18n/react-context';
import type { FormField, FormRequest, JsonValue } from './model';
import { hookConsentMetadataSchema } from './session-status';

type ConsentForm = Pick<FormRequest, 'title' | 'metadata'> & { fields?: FormField[] };

function actionTitle(tool: string, t: I18nContextValue['t']) {
  switch (tool.toLowerCase()) {
    case 'shell':
    case 'bash': return t('chat.hookConsent.command');
    case 'glob': return t('chat.hookConsent.glob');
    case 'grep': return t('chat.hookConsent.grep');
    case 'read': return t('chat.hookConsent.read');
    case 'edit':
    case 'apply_patch': return t('chat.hookConsent.edit');
    case 'write': return t('chat.hookConsent.write');
    case 'webfetch': return t('chat.hookConsent.fetch');
    default: return t('chat.hookConsent.request', { operation: tool });
  }
}

function legacySummary(description?: string) {
  const json = description?.match(/^~~~json\n(.*)\n~~~$/)?.[1];
  if (!json) return { target: '', reason: description ?? '' };
  try {
    const { input, reason } = JSON.parse(json);
    return { target: input?.command ?? input?.pattern ?? input?.filePath ?? input?.path ?? input?.url, reason };
  } catch {
    return { target: '', reason: '' };
  }
}

const plainText = (value: JsonValue | undefined) => typeof value === 'string'
  ? value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ').trim() : '';

function formatSummary(target: JsonValue | undefined, explanation: string) {
  const subject = plainText(target);
  const fence = '`'.repeat(1 + Math.max(0, ...(subject.match(/`+/g) ?? []).map((run) => run.length)));
  const literal = explanation.replace(/([\\`*_{}[\]()<>#+!|~])/g, '\\$1');
  return [subject && fence + ' ' + subject + ' ' + fence, literal].filter(Boolean).join('\n\n');
}

const readTitles = {
  'pull-request': 'chat.hookConsent.pr',
  workflow: 'chat.hookConsent.workflow',
  'git-status': 'chat.hookConsent.status',
  'git-diff': 'chat.hookConsent.diff',
  'git-log': 'chat.hookConsent.log',
} as const;
const readDescriptions = {
  'pull-request': 'chat.hookConsent.prScope',
  workflow: 'chat.hookConsent.workflowScope',
  'git-status': 'chat.hookConsent.gitScope',
  'git-log': 'chat.hookConsent.gitScope',
  'git-diff': 'chat.hookConsent.gitScope',
  source: 'chat.hookConsent.sourceScope',
} as const;

export function presentHookConsent(form: ConsentForm, t: I18nContextValue['t']) {
  const { fields } = form;
  if (form.metadata?.kind !== 'openchamber.hook-consent' || fields?.length !== 1) return null;
  const parsed = hookConsentMetadataSchema.safeParse(form.metadata);
  if (!parsed.success) return null;
  const metadata = parsed.data;
  const [field] = fields;
  if (field.type !== 'string' || field.key !== 'approval' || !field.options) return null;
  const { options } = field;
  const shell = /^(shell|bash)$/i.test(metadata.tool);
  const read = options.length === 3 && options[2].value === 'session-read' ? metadata.readScope : undefined;
  if (read) {
    const match = read.kind === 'source' ? metadata.tool === 'read' : shell;
    if (!match) return null;
  }
  const hasSession = options.length === 3 && options[2].value === 'session';
  if ((!read && !hasSession && options.length !== 2) || options[0].value !== 'no' || options[1].value !== 'onaylıyorum') return null;
  const { target, reason } = metadata.target === undefined ? legacySummary(field.description) : metadata;
  const why = plainText(reason).replace(/ Approve once or enter “onaylıyorum” in the approval form\.$/, '');
  const purpose = plainText(metadata.purpose);
  const explanation = why === 'Explicit approval required for this repository operation.'
    ? (read || purpose ? '' : t('chat.hookConsent.repository')) : why;
  const commandDetails = shell ? plainText(target) : undefined;
  const subject = read && [t('chat.sharedPage.status.readOnly'), read.target + ('number' in read ? ` #${read.number}` : '')].join(' · ');
  const sessionDescription = read
    ? t(readDescriptions[read.kind], { target: read.target })
    : t('chat.hookConsent.same');
  return {
    title: t('chat.hookConsent.title'),
    commandDetails,
    fields: [{
      ...field,
      custom: false,
      title: read && read.kind !== 'source' ? t(readTitles[read.kind]) : actionTitle(metadata.tool, t),
      description: commandDetails
        ? [subject, purpose && `${t('chat.goal.dialog.objectiveLabel')}: ${purpose}`, explanation].filter(Boolean).join('\n')
        : formatSummary(target, explanation),
      options: [
        { ...options[0], label: t('chat.hookConsent.reject') },
        { ...options[1], label: t('chat.hookConsent.once') },
        ...(hasSession || read ? [{ ...options[2], label: t('chat.hookConsent.session'), description: sessionDescription }] : []),
      ],
    }],
  } satisfies Pick<FormRequest, 'title' | 'fields'> & { commandDetails?: string };
}
