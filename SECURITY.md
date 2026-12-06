# Security policy

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting:
[Security → Report a vulnerability](https://github.com/gonzalolavin99/trazo/security/advisories/new).

You will get an acknowledgement within 72 hours. Fixes are released as soon as possible and credited in the release notes unless you prefer otherwise.

## Scope

- Server (`apps/server`): authentication by capability links, WebSocket protocol validation, rate limits.
- Web (`apps/web`): XSS through board content, token handling.
- Engine (`packages/crdt`): inputs that make replicas diverge or crash.

The threat model is documented in [`docs/adr/0005-threat-model-and-capability-links.md`](docs/adr/0005-threat-model-and-capability-links.md).

## Supported versions

Only the latest release receives security fixes.
