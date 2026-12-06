/**
 * Capability tokens (docs/adr/0005). Tokens are 128-bit random values; only
 * their SHA-256 hashes are stored and comparisons are constant-time.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function generateToken(): string {
  return randomBytes(16).toString('base64url');
}

/** Board ids are public (they appear in URLs) but unguessable: 96 random bits. */
export function generateBoardId(): string {
  return randomBytes(12).toString('base64url');
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function tokenMatches(token: string, hash: Uint8Array): boolean {
  const candidate = hashToken(token);
  return candidate.length === hash.length && timingSafeEqual(candidate, hash);
}
