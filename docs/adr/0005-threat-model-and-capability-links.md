# 0005 — Threat model and capability links

- Status: accepted
- Date: 2026-12-06

## Context

v1 has no accounts. Anyone with a link can view or edit a board. Board content is user-generated and rendered in other people's browsers.

## Decision

- Access is by **capability links**: 128-bit random edit and view tokens, stored as SHA-256 hashes, compared in constant time.
- Tokens travel in the URL **fragment** and in the WebSocket `hello` message, never in a URL path/query sent to the server.
- The server trusts nothing from clients: schema validation, size limits, Lamport bounds, `op.id.r` must match the connection's replica id, rate limits, `Origin` allow-list.

## Threats and mitigations

| Threat                               | Mitigation                                                                       |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| Link leaks (screenshots, chat)       | Edit token can rotate links and delete the board (TZ-35).                        |
| Token leaks via logs/Referer         | Fragment-only tokens; `Referrer-Policy: no-referrer`; logs never include tokens. |
| XSS via shape text                   | Text rendered as text nodes; strict CSP; SVG export escapes content.             |
| Divergence/poisoning via crafted ops | Server validation (PLAN §6); fuzz tests with arbitrary ops.                      |
| "Win forever" Lamport values         | `MAX_LAMPORT_SKEW` check.                                                        |
| Resource exhaustion                  | Message, shape and buffer limits; per-connection and per-IP rate limits.         |
| Cross-site WebSocket hijacking       | `Origin` check; token required in `hello`.                                       |

## Consequences

Anyone with an edit link has full control of that board; this is stated in the UI when sharing.
