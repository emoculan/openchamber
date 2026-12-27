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

function formatSummary(target: JsonValue | undefined, reason: JsonValue | undefined, t: I18nContextValue['t']) {
  const subject = plainText(target);
  const why = plainText(reason).replace(/ Approve once or enter “onaylıyorum” in the approval form\.$/, '');
  const explanation = why === 'Explicit approval required for this repository operation.'
    ? t('chat.hookConsent.repository') : why;
  const fence = '`'.repeat(1 + Math.max(0, ...(subject.match(/`+/g) ?? []).map((run) => run.length)));
  const literal = explanation.replace(/([\\`*_{}[\]()<>#+!|~])/g, '\\$1');
  return [subject && fence + ' ' + subject + ' ' + fence, literal].filter(Boolean).join('\n\n');
}

export function presentHookConsent(form: ConsentForm, t: I18nContextValue['t']) {
  const { fields } = form;
  if (form.metadata?.kind !== 'openchamber.hook-consent' || fields?.length !== 1) return null;
  const parsed = hookConsentMetadataSchema.safeParse(form.metadata);
  if (!parsed.success) return null;
  const metadata = parsed.data;
  const [field] = fields;
  if (field.type !== 'string' || field.key !== 'approval' || !field.options) return null;
  const { options } = field;
  const hasSession = options.length === 3 && options[2].value === 'session';
  if ((!hasSession && options.length !== 2) || options[0].value !== 'no' || options[1].value !== 'onaylıyorum') return null;
  const { target, reason } = metadata.target === undefined ? legacySummary(field.description) : metadata;
  return {
    title: t('chat.hookConsent.title'),
    fields: [{
      ...field,
      custom: false,
      title: actionTitle(metadata.tool, t),
      description: formatSummary(target, reason, t),
      options: [
        { ...options[0], label: t('chat.hookConsent.reject') },
        { ...options[1], label: t('chat.hookConsent.once') },
        ...(hasSession ? [{ ...options[2], label: t('chat.hookConsent.session'), description: t('chat.hookConsent.same') }] : []),
      ],
    }],
  } satisfies Pick<FormRequest, 'title' | 'fields'>;
}
