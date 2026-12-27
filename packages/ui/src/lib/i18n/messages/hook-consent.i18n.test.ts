import { describe, expect, test } from 'bun:test';

import { presentHookConsent } from '@/lib/opencode/hook-consent';
import type { FormRequest } from '@/lib/opencode/model';
import { LOCALES } from '../runtime';
import { formatMessage } from '../store';
import { hookConsentI18n } from './hook-consent.i18n';
import { dict } from './tr';

const form: FormRequest = {
  id: 'f', sessionID: 's', title: 'Approval required: glob',
  metadata: { kind: 'openchamber.hook-consent', tool: 'glob', target: 'packages/*/package.json', reason: 'Paketleri bulmak için.' },
  fields: [{
    type: 'string', key: 'approval', required: true, custom: false, description: 'fallback',
    options: [{ value: 'no', label: 'Reject' }, { value: 'onaylıyorum', label: 'Approve once' }, { value: 'session', label: 'Allow for this session' }],
  }],
};

describe('hook consent translations', () => {
  test('each supported language keeps the operation and the decision labels', () => {
    expect(Object.keys(hookConsentI18n).sort()).toEqual([...LOCALES].sort());
    for (const locale of LOCALES) {
      const messages = hookConsentI18n[locale];
      expect(messages['chat.hookConsent.request'].match(/\{\w+\}/g)).toEqual(['{operation}']);
      expect(new Set([messages['chat.hookConsent.once'], messages['chat.hookConsent.reject'], messages['chat.hookConsent.session']]).size).toBe(3);
      expect(messages['chat.hookConsent.request']).not.toContain('2');
      for (const text of Object.values(messages)) expect(text.trim()).toBeTruthy();
    }
  });

  test('the Turkish form keeps the input, protocol values and original draft identity', () => {
    const shown = presentHookConsent(form, (key, params) => formatMessage(dict, key, params));
    expect(shown?.title).toBe('Onay gerekli');
    expect(shown?.fields[0]).toMatchObject({
      title: 'Dosyaları ada göre arayacağım.',
      custom: false,
      options: [{ value: 'no', label: 'Ret' }, { value: 'onaylıyorum', label: 'Bu seferlik izin ver' },
        { value: 'session', label: 'Bu oturumda izin ver' }],
    });
    expect(shown?.fields[0].description).toContain('packages/*/package.json');
    expect(shown?.fields[0].description).toContain('Paketleri bulmak için.');
    expect(shown?.fields[0].description).not.toContain('~~~json');
    expect(form.title).toBe('Approval required: glob');
    expect(form.fields[0].title).toBeUndefined();
  });

  test('old pending forms avoid raw JSON and never offer a grant the old bridge cannot honor', () => {
    const old: FormRequest = {
      ...form, metadata: { kind: 'openchamber.hook-consent', tool: 'shell' },
      fields: [{ type: 'string', key: 'approval', custom: true,
        description: '~~~json\n{"input":{"command":"git push"},"reason":"Explicit approval required for this repository operation."}\n~~~',
        options: [{ value: 'no', label: 'Reject' }, { value: 'onaylıyorum', label: 'Approve once' }] }],
    };
    const field = presentHookConsent(old, (key, params) => formatMessage(dict, key, params))?.fields[0];
    expect(field?.title).toBe('Şu komutu çalıştıracağım.');
    expect(field?.description).toContain('git push');
    expect(field?.description).toContain('Bu depo işlemi için iznin gerekiyor.');
    expect(field?.description).not.toContain('~~~json');
    expect(field?.options).toHaveLength(2);
    expect(field?.custom).toBe(false);
  });

  test('unrelated forms and unknown decisions keep their original wording', () => {
    const other = { ...form, metadata: undefined };
    expect(presentHookConsent(other, () => 'wrong')).toBeNull();
    const changed: FormRequest = { ...form, fields: [{ type: 'string', key: 'approval' }] };
    expect(presentHookConsent(changed, () => 'wrong')).toBeNull();
  });
});
