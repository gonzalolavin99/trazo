/**
 * Encoding and validation of WebSocket frames. JSON text frames in v1 (PLAN §4).
 */
import type { z } from 'zod';
import type { ErrorCode } from './messages';
import { clientMessageSchema, serverMessageSchema } from './messages';
import type { ClientMessage, ServerMessage } from './messages';
import { utf8Length } from './json';
import { LIMITS } from './limits';

export type DecodeResult<T> =
  | { readonly ok: true; readonly message: T }
  | { readonly ok: false; readonly code: ErrorCode; readonly error: string };

function decode<T>(schema: z.ZodType<T>, frame: string): DecodeResult<T> {
  if (frame.length > LIMITS.maxMessageBytes || utf8Length(frame) > LIMITS.maxMessageBytes) {
    return {
      ok: false,
      code: 'MESSAGE_TOO_LARGE',
      error: `Message exceeds ${LIMITS.maxMessageBytes} bytes`,
    };
  }
  let data: unknown;
  try {
    data = JSON.parse(frame);
  } catch {
    return { ok: false, code: 'INVALID_MESSAGE', error: 'Message is not valid JSON' };
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    const isOp = issue?.path[0] === 'ops';
    return {
      ok: false,
      code: isOp ? 'INVALID_OP' : 'INVALID_MESSAGE',
      error: `${issue?.message ?? 'Invalid message'}${where}`,
    };
  }
  return { ok: true, message: result.data };
}

export function decodeClientMessage(frame: string): DecodeResult<ClientMessage> {
  return decode(clientMessageSchema, frame);
}

export function decodeServerMessage(frame: string): DecodeResult<ServerMessage> {
  return decode(serverMessageSchema, frame);
}

export function encodeMessage(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message);
}
