# Sync protocol (v2)

Source of truth for the code: `packages/protocol` (Zod schemas). This document explains the semantics. Any incompatible change bumps `PROTOCOL_VERSION`; the server keeps accepting versions `>= MIN_PROTOCOL_VERSION`. Version 2 (Fugue text: `textInsert.before`, snapshot format 2) is the minimum: version 1 clients would place text differently, so they get `UPGRADE_REQUIRED`.

## Transport

- One WebSocket per board per tab: `wss://<server>/ws`. The board id and token travel in `hello`, **never in the URL** (keeps them out of proxy logs).
- Text frames containing one JSON object each, at most **1 MB** (UTF-8). Larger syncs are split into several `ops` messages of at most 5 000 ops.
- Heartbeat: either side sends `ping` every 25 s; a peer that misses 2 `pong`s is closed.

## Session

```
client                                   server
  │ hello {protocol, board, replicaId,      │
  │        vv, token, name, color}          │
  │ ───────────────────────────────────────▶│ validate token + protocol
  │◀─────────────────────────────────────── │ welcome {protocol, vv, role, serverTime, snapshot?}
  │◀─────────────────────────────────────── │ ops {ops the client is missing}   (opsSince(client.vv))
  │ ops {ops the server is missing} ───────▶│ (opsSince(welcome.vv), from the outbox)
  │                                         │ persist → ack {vv} to sender, ops {…} to the others
  │◀─────────────── ack {vv} ────────────── │ client trims its outbox up to vv
  │ ops / presence (live) ◀───────────────▶ │
```

- If the client is new or too far behind (its VV is not covered by what the server can serve from its op log), `welcome` carries a `snapshot` and the client replaces its state with it, then re-sends its outbox.
- `role: 'view'` connections receive everything but any `ops` they send is rejected with `READ_ONLY`.
- The server **persists before broadcasting** and answers each `ops` message with an `ack` of its version vector.

## Messages

### Client → server

| Type            | Fields                                                                                    | Notes                                                                              |
| --------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `hello`         | `protocol`, `board`, `replicaId`, `vv`, `token`, `name` (1–64 chars), `color` (`#rrggbb`) | Must be the first message.                                                         |
| `ops`           | `ops[]` (≤ 5 000)                                                                         | Ops authored by **this** replica only (`op.id.r === replicaId`), in counter order. |
| `ack`           | `vv`                                                                                      | What the client has applied; used for tombstone GC.                                |
| `presence`      | `cursor?`, `selection?`, `viewport?`, `typing?`, `draft?`                                 | Ephemeral, ≤ 20 Hz, never persisted.                                               |
| `ping` / `pong` | `t?`                                                                                      | Heartbeat.                                                                         |

### Server → client

| Type            | Fields                                              | Notes                                                   |
| --------------- | --------------------------------------------------- | ------------------------------------------------------- |
| `welcome`       | `protocol`, `vv`, `role`, `serverTime`, `snapshot?` |                                                         |
| `ops`           | `ops[]`                                             | Missing ops at join, then live ops from other replicas. |
| `ack`           | `vv`                                                | Everything up to `vv` is durably stored.                |
| `presence`      | `replicaId`, `name`, `color`, presence fields       | Relayed from other clients.                             |
| `leave`         | `replicaId`                                         | A peer disconnected; drop its cursor.                   |
| `purge`         | `shapes[]`                                          | GC removed these deleted shapes (MR-14): drop them.     |
| `error`         | `code`, `message`, `retryable`                      | See below. Non-retryable errors are followed by close.  |
| `ping` / `pong` | `t?`                                                |                                                         |

## Validation (server side)

1. Frame size ≤ 1 MB → else `MESSAGE_TOO_LARGE`.
2. JSON + schema (`clientMessageSchema`) → else `INVALID_MESSAGE` / `INVALID_OP`. Op schemas are strict (no extra fields), ids and Lamport values are positive safe integers, known props have typed values (coordinates finite, colours `#rrggbb[aa]`/`transparent`/token, `opacity` 0–1, `z` a valid fractional index…), unknown props are bounded JSON (depth ≤ 8, ≤ 10 000 nodes, strings ≤ 10 000 chars).
3. Semantic checks (server, TZ-13/TZ-25): `op.id.r` equals the connection's replica id; `lamport ≤ serverLamport + 1 000 000`; a counter already stored is accepted only if the payload is identical (retransmit), otherwise `INVALID_OP`; shape count ≤ 20 000 (`LIMIT_EXCEEDED`); rate limits (`RATE_LIMIT`).

### Limits (TZ-25)

- Per connection, token buckets on messages (60/s, burst 300), received bytes (1 MB/s, burst 4 MB) and ops (2 000/s, burst 20 000). A connection over its rate is first **throttled**: its messages are handled late, in order. If it would have to wait more than 2 s it gets `RATE_LIMIT` (retryable) and is closed with 4029.
- Per client IP: at most 32 concurrent WebSocket connections (`WS_MAX_CONNECTIONS_PER_IP`; the upgrade gets HTTP 429), and 30 board creations per hour, 10 at once (`BOARD_CREATES_PER_HOUR`; `POST /api/boards` answers 429 `RATE_LIMIT` with `Retry-After`).
- The upgrade is refused (403) when the `Origin` header is present and not in `ALLOWED_ORIGINS`. Non-browser clients send no `Origin`; they still need a board token.
- View-only connections: `ops` → `READ_ONLY` (closed); their presence is relayed without `typing` and `draft`.

`welcome.snapshot` is sent instead of missing ops when the client's ops were compacted away, or when it may have missed a `purge` broadcast (MR-14). Ops on purged shapes are accepted and stored as no-ops.

`null` as the value of a known prop (other than `z`) unsets it (undo of a first write, MR-13).

Text ops (MR-10): `textInsert.after` is `HEAD` or a char id `<counter>@<replica>:<offset>`; the optional `textInsert.before` is a char id (the run becomes its left child, Fugue); `chars` holds 1–10 000 well-formed code points. `textDelete.targets` holds 1–10 000 char ids. Every referenced char must already be stored on the server or be created earlier in the same message by the same replica.

## Error codes

| Code                | Retryable | Meaning                                                                                                          |
| ------------------- | --------- | ---------------------------------------------------------------------------------------------------------------- |
| `BAD_TOKEN`         | no        | Token does not match the board.                                                                                  |
| `BOARD_NOT_FOUND`   | no        | Unknown or deleted board.                                                                                        |
| `TOO_FAR_BEHIND`    | no        | This replica was dead (MR-14) and GC ran since: offer its unsent ops as a download, drop the local copy, reload. |
| `RATE_LIMIT`        | yes       | Over the connection's rate (close code 4029): reconnect with backoff.                                            |
| `INVALID_MESSAGE`   | no        | Malformed frame.                                                                                                 |
| `INVALID_OP`        | no        | An op failed validation.                                                                                         |
| `MESSAGE_TOO_LARGE` | no        | Frame over 1 MB.                                                                                                 |
| `UPGRADE_REQUIRED`  | no        | Client protocol older than `MIN_PROTOCOL_VERSION`: reload the app.                                               |
| `READ_ONLY`         | no        | `ops` sent on a view-only link.                                                                                  |
| `LIMIT_EXCEEDED`    | no        | Board limits (e.g. max shapes) reached.                                                                          |
| `INTERNAL`          | yes       | Server error.                                                                                                    |
