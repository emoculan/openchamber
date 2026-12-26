import { describe, expect, test } from 'bun:test';

import { hooksSettingsI18n } from './hooks-settings.i18n';

const locales = ['en', 'de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl', 'zh-CN', 'zh-TW', 'tr', 'ar', 'he', 'it', 'gl'] as const;

const placeholdersOf = (text: string) => (text.match(/\{[\w]+\}/g) ?? []).sort();

describe('hooks settings translations', () => {
  test('every locale has every key with the same placeholders', () => {
    const english = Object.entries(hooksSettingsI18n.en);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(hooksSettingsI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        const value = dictionary.get(key)?.trim();
        expect(value).toBeTruthy();
        expect(placeholdersOf(value ?? '')).toEqual(placeholdersOf(englishText));
      }
    }
  });
});
