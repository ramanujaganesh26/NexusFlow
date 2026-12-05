# Security Architecture & Audit

## Implemented Controls

1. **Authentication & Session Security**:
   - Passwords hashed with Node `crypto.scrypt` (`N=32768, r=8, p=3`, 16-byte random salt) and verified using `timingSafeEqual`.
   - Short-lived `15m` HS256 JWT access tokens in memory; `7d` refresh tokens stored as SHA-256 hashes in PostgreSQL `Session` and delivered in `HttpOnly`, `SameSite=Strict`, `Path=/api/auth` cookies with rotation on every refresh.
   - Google OAuth2 uses `state`, `nonce`, and `S256` PKCE verification, refusing silent takeover of existing password accounts.
2. **Authorization & RBAC**:
   - Every workflow, graph, schedule, and execution endpoint checks `ownerId === res.locals.userId` across both REST and GraphQL.
   - Administrative endpoints (`/api/admin/*`) enforce `requireRole("ADMIN")` on the backend.
   - SSE monitoring issues short-lived (`60s`) single-execution scoped tickets (`purpose: "sse"`) after verifying workflow ownership.
3. **Node Execution Sandboxing**:
   - **SSRF Guard (`api/src/engine/ssrfGuard.ts`)**: Blocks non-HTTP(S) schemes, embedded credentials, `localhost`, `.local`/`.internal`, cloud metadata (`169.254.169.254`), private RFC1918/loopback/ULA IPs (pre- and post-DNS resolution), and HTTP 3xx redirects.
   - **Restricted PostgreSQL Node**: Never executes raw user SQL; only executes four allowlisted parameterized operations scoped to `ctx.ownerId`.
   - **No Arbitrary Eval**: Declarative transform/condition operators and path-only `{{...}}` interpolation.
4. **HTTP Hardening & Log Redaction**:
   - `helmet` security headers, explicit `CORS_ORIGINS` allowlist, origin checks on auth POST routes, `express-rate-limit` (30 req/15m on `/api/auth`, 300 req/min on `/api`), and `2mb` JSON body limit.
   - Pino logger and `redactSensitive()` mask `authorization`, `cookie`, `password`, `token`, `secret`, `apiKey`, and `smtpPass`.

## Dependency Audit Status (`npm audit --omit=dev`)

- **`web/`**: `0` vulnerabilities reported.
- **`api/`**: `4` high advisories inherited from transitive dependencies (`@graphql-tools/utils` via `@apollo/server` and `effect` via `@prisma/config`). Resolving `effect` via `npm audit fix --force` would downgrade `prisma` from `7.10.1` to `6.12.0` (breaking change), so these are documented rather than force-downgraded.
