/** Display name and colour shown to collaborators; kept on this device (PLAN §7.4). */
import { t } from '../i18n';

const PALETTE = ['#3157d5', '#c2410c', '#15803d', '#a21caf', '#0e7490', '#b45309', '#be123c'];

export interface Identity {
  readonly name: string;
  readonly color: string;
}

export function loadIdentity(storage: Storage, random: () => number): Identity {
  try {
    const parsed: unknown = JSON.parse(storage.getItem('trazo:identity') ?? 'null');
    if (typeof parsed === 'object' && parsed !== null) {
      const { name, color } = parsed as Record<string, unknown>;
      if (
        typeof name === 'string' &&
        /^.{1,64}$/u.test(name) &&
        typeof color === 'string' &&
        /^#[0-9a-f]{6}$/i.test(color)
      ) {
        return { name, color };
      }
    }
  } catch {
    // fall through to a new identity
  }
  const identity = {
    name: t.guest(Math.floor(random() * 9000 + 1000)),
    color: PALETTE[Math.floor(random() * PALETTE.length)] ?? '#3157d5',
  };
  storage.setItem('trazo:identity', JSON.stringify(identity));
  return identity;
}

/** WebSocket URL of the sync server: same origin by default, overridable at build time. */
export function syncUrl(location: Location, override: string | undefined): string {
  if (override) return override;
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/ws`;
}
