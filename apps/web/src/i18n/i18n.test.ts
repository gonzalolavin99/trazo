import { describe, expect, it } from 'vitest';
import { en } from './en';
import { es } from './es';
import { pickLocale } from './index';

/** Every key path of a strings object, with the kind of value at it. */
function shape(o: object, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'object' && v !== null
      ? shape(v as object, `${prefix}${k}.`)
      : [`${prefix}${k}:${typeof v}`],
  );
}

describe('languages', () => {
  it('picks Spanish or English from the browser, with an override', () => {
    expect(pickLocale(['es-CL', 'en'])).toBe('es');
    expect(pickLocale(['fr-FR', 'en-GB'])).toBe('en');
    expect(pickLocale(['fr-FR'])).toBe('en');
    expect(pickLocale(['es-ES'], 'en')).toBe('en');
    expect(pickLocale(['en-US'], 'es')).toBe('es');
    expect(pickLocale(['en-US'], 'de')).toBe('en');
  });

  it('has every string in Spanish, with the same parameters', () => {
    expect(shape(es)).toEqual(shape(en));
    expect(es.status.syncing(3)).toBe('Sincronizando (3 pendientes)');
    expect(es.recovery.body(1)).toContain('un cambio hecho');
    expect(es.recovery.body(2)).toContain('2 cambios hechos');
  });
});
