/**
 * The UI language (PLAN §8.6): Spanish when the browser prefers it, English
 * otherwise. `localStorage['trazo:lang']` (`en` / `es`) overrides the choice.
 */
import type { Strings } from './en';
import { en } from './en';
import { es } from './es';

export type Locale = 'en' | 'es';
export type { Strings };

const STRINGS: Readonly<Record<Locale, Strings>> = { en, es };

/** The first supported language among the browser's, or English. */
export function pickLocale(languages: readonly string[], override?: string | null): Locale {
  if (override === 'en' || override === 'es') return override;
  for (const lang of languages) {
    const base = lang.toLowerCase().split('-')[0];
    if (base === 'es' || base === 'en') return base;
  }
  return 'en';
}

function storedOverride(): string | null {
  try {
    return localStorage.getItem('trazo:lang');
  } catch {
    return null;
  }
}

export const locale: Locale =
  typeof navigator === 'undefined'
    ? 'en'
    : pickLocale(
        navigator.languages.length > 0 ? navigator.languages : [navigator.language],
        storedOverride(),
      );

export const t: Strings = STRINGS[locale];

export function stringsFor(l: Locale): Strings {
  return STRINGS[l];
}
