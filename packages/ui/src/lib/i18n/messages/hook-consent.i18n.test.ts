import { describe, expect, test } from 'bun:test';

import { hookConsentLocales, hookConsentMessages } from './hook-consent.i18n';

const fields = [
  'title',
  'request',
  'action',
  'reject',
  'once',
  'session',
  'always',
  'submit',
  'denied',
  'timeout',
  'invalid',
] as const;

const placeholdersOf = (text: string) => (text.match(/\{[\w]+\}/g) ?? []).sort();

describe('hook consent translations', () => {
  test('every locale has every field as a non-empty string', () => {
    expect([...hookConsentLocales].sort()).toEqual([
      'ar',
      'de',
      'en',
      'es',
      'fr',
      'gl',
      'he',
      'it',
      'ja',
      'ko',
      'nl',
      'pl',
      'pt-BR',
      'tr',
      'uk',
      'zh-CN',
      'zh-TW',
    ]);
    for (const locale of hookConsentLocales) {
      const messages = hookConsentMessages(locale);
      for (const field of fields) {
        expect(typeof messages[field]).toBe('string');
        expect(messages[field].trim()).toBeTruthy();
      }
    }
  });

  test('request keeps the operation placeholder in every locale', () => {
    for (const locale of hookConsentLocales) {
      expect(placeholdersOf(hookConsentMessages(locale).request)).toEqual(['{operation}']);
    }
  });

  test('every non-English locale translates every field', () => {
    const english = hookConsentMessages('en');
    for (const locale of hookConsentLocales) {
      if (locale === 'en') continue;
      const messages = hookConsentMessages(locale);
      for (const field of fields) {
        expect(messages[field]).not.toBe(english[field]);
      }
    }
  });

  test('Turkish consent strings match the interface contract', () => {
    expect(hookConsentMessages('tr')).toEqual({
      title: 'Onay gerekli',
      request: '{operation} için onay istiyorum.',
      action: 'bu işlem',
      reject: 'Reddet',
      once: 'Bu seferlik izin ver',
      session: 'Bu oturumda izin ver',
      always: 'Her zaman izin ver',
      submit: 'Gönder',
      denied: 'Reddedildi',
      timeout: 'Süre doldu',
      invalid: 'Geçersiz seçim',
    });
  });

  test('unknown or differently cased locales resolve safely', () => {
    const english = hookConsentMessages('en');
    expect(hookConsentMessages('xx')).toEqual(english);
    expect(hookConsentMessages('')).toEqual(english);
    expect(hookConsentMessages('tr-TR')).toEqual(hookConsentMessages('tr'));
    expect(hookConsentMessages('pt_br')).toEqual(hookConsentMessages('pt-BR'));
    expect(hookConsentMessages('ZH-tw')).toEqual(hookConsentMessages('zh-TW'));
  });
});
