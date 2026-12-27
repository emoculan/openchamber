import type { I18nContextValue } from '@/lib/i18n/react-context';
import type { FormField, FormRequest } from './model';

type ConsentForm = Pick<FormRequest, 'title' | 'metadata'> & { fields?: FormField[] };

export function presentHookConsent(form: ConsentForm, t: I18nContextValue['t']) {
  const { metadata, fields } = form;
  if (metadata?.kind !== 'openchamber.hook-consent' || typeof metadata.tool !== 'string' || fields?.length !== 1) return null;
  const [field] = fields;
  if (field.type !== 'string' || field.key !== 'approval' || field.options?.length !== 2 ||
    field.options[0].value !== 'no' || field.options[1].value !== 'onaylıyorum') return null;
  return {
    title: t('chat.hookConsent.title'),
    fields: [{
      ...field,
      title: t('chat.hookConsent.request', { operation: metadata.tool }),
      options: [
        { ...field.options[0], label: t('chat.hookConsent.reject') },
        { ...field.options[1], label: t('chat.hookConsent.once') },
      ],
    }],
  } satisfies Pick<FormRequest, 'title' | 'fields'>;
}
