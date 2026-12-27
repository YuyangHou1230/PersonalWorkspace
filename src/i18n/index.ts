import zhCN from './zh-CN';
import enUS from './en-US';
import type { AppLanguage } from '@/api/types';

let currentLanguage: AppLanguage = 'zh-CN';

export function setLanguage(language: AppLanguage): void {
  currentLanguage = language;
}

export function getLanguage(): AppLanguage {
  return currentLanguage;
}

/**
 * Translate a dictionary key. Supports `{name}` interpolation.
 * Falls back to zh-CN, then to the key itself.
 */
export function t(key: string, vars?: Record<string, string | number>): string {
  const dict = currentLanguage === 'en-US' ? enUS : zhCN;
  let text = dict[key] ?? zhCN[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{${name}\\}`, 'g'), String(value));
    }
  }
  return text;
}

export type TranslateFn = typeof t;
