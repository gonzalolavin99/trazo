/**
 * Hard limits enforced at the edge (docs/PLAN.md §6, §10). Shared by server and
 * web so the client never produces something the server will reject.
 */
export const LIMITS = {
  /** Max size of one WebSocket message, in UTF-8 bytes. */
  maxMessageBytes: 1_000_000,
  /** Max ops in one `ops` message. Larger syncs are split. */
  maxOpsPerMessage: 5_000,
  /** Max points of a freehand path (and of a presence draft). */
  maxPathPoints: 10_000,
  /** Max characters inserted by one text op. */
  maxTextChars: 10_000,
  /** Max length of any string value. */
  maxStringLength: 10_000,
  /** Max nesting depth of a JSON value. */
  maxJsonDepth: 8,
  /** Max nodes (values) in one JSON value. */
  maxJsonNodes: 10_000,
  /** Max properties in one create/setMany. */
  maxPropsPerOp: 64,
  /** Max shapes in a presence selection. */
  maxSelection: 1_000,
  /** How far ahead of the server's clock a client Lamport value may be. */
  maxLamportSkew: 1_000_000,
  /** Max shapes per board. */
  maxShapesPerBoard: 20_000,
} as const;

/** Presence updates are throttled to this rate by the sender. */
export const PRESENCE_HZ = 20;
/** Heartbeat interval; a peer missing 2 pongs is considered dead. */
export const HEARTBEAT_MS = 25_000;
