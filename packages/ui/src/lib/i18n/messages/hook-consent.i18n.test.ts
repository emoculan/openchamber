import { describe, expect, test } from 'bun:test';

import { presentHookConsent } from '@/lib/opencode/hook-consent';
import type { FormRequest } from '@/lib/opencode/model';
import { LOCALES } from '../runtime';
import { formatMessage } from '../store';
import { hookConsentI18n } from './hook-consent.i18n';
import { dict } from './tr';

const form: FormRequest = {
  id: 'f', sessionID: 's', title: 'Approval required: glob',
  metadata: { kind: 'openchamber.hook-consent', tool: 'glob' },
  fields: [{
    type: 'string', key: 'approval', required: true, custom: true, description: 'checked input',
    options: [{ value: 'no', label: 'Reject' }, { value: 'onaylıyorum', label: 'Approve once' }],
  }],
};

describe('hook consent translations', () => {
  test('each supported language keeps the operation and the decision labels', () => {
    expect(Object.keys(hookConsentI18n).sort()).toEqual([...LOCALES].sort());
    for (const locale of LOCALES) {
      const messages = hookConsentI18n[locale];
      expect(messages['chat.hookConsent.request'].match(/\{\w+\}/g)).toEqual(['{operation}']);
      expect(messages['chat.hookConsent.once']).not.toBe(messages['chat.hookConsent.reject']);
      for (const text of Object.values(messages)) expect(text.trim()).toBeTruthy();
    }
  });

  test('the Turkish form keeps the input, protocol values and original draft identity', () => {
    const shown = presentHookConsent(form, (key, params) => formatMessage(dict, key, params));
    expect(shown?.title).toBe('Onay gerekli');
    expect(shown?.fields[0]).toMatchObject({
      title: 'glob için onay istiyorum. (2 dakika)',
      description: 'checked input',
      options: [{ value: 'no', label: 'Reddet' }, { value: 'onaylıyorum', label: 'Bu seferlik izin ver' }],
    });
    expect(form.title).toBe('Approval required: glob');
    expect(form.fields[0].title).toBeUndefined();
  });

  test('unrelated forms and unknown decisions keep their original wording', () => {
    const other = { ...form, metadata: undefined };
    expect(presentHookConsent(other, () => 'wrong')).toBeNull();
    const changed: FormRequest = { ...form, fields: [{ type: 'string', key: 'approval' }] };
    expect(presentHookConsent(changed, () => 'wrong')).toBeNull();
  });
});
