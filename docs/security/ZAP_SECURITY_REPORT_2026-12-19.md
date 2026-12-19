# QuoteDesk security scan: OWASP ZAP and code review

**Date:** 19 Dec 2026  **Branch:** `security/zap-hardening` (from `main` @ `4cf910c`)  **Tools:** OWASP ZAP 2.17.1 (spider, passive scan and full active scan), manual code review, `npm audit`

## 1. Scope and method

- **Target:** an isolated copy of the app on `http://localhost:4100`, run from the same code as `localhost:4000`. It used a **copy** of `backend/data` and had no email, AI or payment provider keys. Active-scan payloads therefore could not change your real data, send email or use AI credit.
- **ZAP:** seeded with the dashboard, enquiry page, public document/pay links, auth endpoints and public enquiry POST. Then spidered and actively scanned with all default rules (SQLi, XSS, path traversal, command injection, header injection and others). The scan was **unauthenticated**; no admin credentials were used. Admin-only endpoints were covered by code review instead.
- **Code review:** every `/api` route, the CSRF/origin gate, client-link tokens, step-up auth, Google/Auth0 sign-in, outbound fetches (SSRF), HTML escaping, CSV export, cookies, CORS and error handling. Items already covered in `SECURITY_AUDIT_REPORT.md` were not re-reported.
- **Dependencies:** `npm audit` found **0 vulnerabilities**.

## 2. Results summary

| | High | Medium | Low | Info |
|---|---|---|---|---|
| ZAP, before fixes | 0 | 3 (one rule on 3 pages) | 0 | 60 |
| ZAP, after fixes | 0 | 2 (accepted, see F-2) | 0 | 29 |
| Code review | 1 (configuration-dependent; **fixed**, see F-1) | 1 (fixed) | 5 | – |

## 3. Findings

### F-1 · HIGH (when `ADMIN_EMAIL_OTP_ENABLED=false`): the password alone can redirect payments · **FIXED: Google OAuth is the second factor**

> **Background:** email codes are off on purpose because no working admin mailbox exists yet.
>
> **Fix:** while email codes are off and Google sign-in is configured, the owner's Google account (OAuth, verified ID token, pinned Google subject) replaces the email code:
> - Admin opens only after **Google sign-in as `GOOGLE_OWNER_EMAIL` + the admin password**.
> - The password-only form returns 403. This check runs *before* the password check, so the form cannot be used to guess the password.
> - Approved staff who learn the password still cannot open Admin.
> - Changing the UPI ID/payee, admin email/password or the staff list requires an admin session opened through the owner's Google account.
> - The password-only fallback remains only when Google sign-in is not configured at all.
>
> **Deployment requirements (Vercel):** `GOOGLE_CLIENT_ID` set; `GOOGLE_OWNER_EMAIL` = the owner's Gmail. Turn on Google 2-Step Verification for that account. When an admin mailbox exists, set `ADMIN_EMAIL_OTP_ENABLED=true` to use email codes instead.
>
> **Tests:** `tests/authorization.test.cjs` (password alone refused; owner Google + password allowed; staff with the password refused) and `tests/security.test.cjs` (password-only fallback only without Google).
`backend/src/admin-mfa.js:33`, `backend/src/security.js` (`requireSecondFactor`), `backend/server.js` (`PUT /api/admin/payment`)

Since commits 5b60489/4cf910c, setting `ADMIN_EMAIL_OTP_ENABLED=false` switches off the email code **in production as well** (`mandatory` is still computed but no longer enforced). In that mode:
- the password alone authorises changes to the UPI ID / payee, admin password, admin email and Google staff list;
- no authenticator or recovery code can be set up ("Enable email verification first").

**Impact:** anyone with the admin password (phished, reused or guessed) can sign in and change the UPI ID. From then on, every client QR code pays them, and changing the admin email locks the owner out.
**Not changed**, because this mode was added on purpose. Options:
1. Keep email codes mandatory in production: `enabled = mandatory || value('ADMIN_EMAIL_OTP_ENABLED') !== 'false'` (opt-out works only in dev/preview).
2. Keep password-only sign-in, but require a second factor (email code **or** authenticator) for payee/email/password changes, and allow authenticator setup while email codes are off.

The Admin page also shows "Required for production" while the setting is not enforced (misleading).

### F-2 · MEDIUM (ZAP 10055): CSP allows `style-src 'unsafe-inline'` · **FIXED on the enquiry page, ACCEPTED on the dashboard**
- **Public enquiry page (`/enquiry.html`):** it never loads Google Sign-In, so it now gets a strict CSP with no `'unsafe-inline'` and no Google hosts (`vercel.json` + local server). Checked in a browser: the form renders and loads services with no CSP errors.
- **Dashboard (`/`):** still needs `'unsafe-inline'` styles for the Google Sign-In button (your commit 3b65c7f). Scripts remain locked to `'self'` + Google GSI and `script-src-attr 'none'`, so the remaining risk is limited to CSS injection, not script execution.

### F-3 · MEDIUM: standalone admin password guesses never counted towards a lockout · **FIXED**
`backend/src/security.js` (`loginPassword`)

A wrong password on `/api/auth/direct/login` was only written to the audit log. The only brake was the per-IP rate limit (10 per IP / 100 overall per 15 min), so a botnet could make roughly 9,600 guesses a day.
**Fix:** a separate per-account budget of 10 wrong passwords per 15 minutes, counted across all IPs, now pauses this form (HTTP 429). It is cleared on a correct login. It deliberately does **not** use the shared 5-strike account lock, so a stranger can pause only the password form, never the Google/team sign-in.
**Test:** `tests/admin-mfa.test.cjs` › "standalone password guesses are capped per account…"

### F-4 · LOW (ZAP 10019): 404 responses had no Content-Type or security headers · **FIXED**
Static 404s now send `text/plain`, `nosniff`, `X-Frame-Options`, `Referrer-Policy` and `no-store`. The static path check is also tightened to `FRONTEND + path.sep`, so a sibling folder such as `frontend-x` cannot match. Traversal was already blocked, and ZAP plus manual probes (`../`, `%2e%2e`, `..%2f`) all returned 404.
**Test:** `tests/defenses.test.cjs` › "missing static files return a typed, headered 404"

### Other lows (reported, not changed)
1. **`ADMIN_RESET_FROM` handover runs before the email code is verified.** The old admin's sessions are wiped on the env password alone. It can repeat if the admin email is ever set back to the `ADMIN_RESET_FROM` value while that variable is still set. Remove `ADMIN_RESET_FROM` once the handover is done.
2. **Shared 100-per-15-minute standalone sign-in budget.** Unrelated clients can use it up (same class as QD-11 in the earlier audit).
3. **Behind Railway or another proxy without `TRUST_PROXY=1`,** all visitors share one rate-limit bucket. Set `TRUST_PROXY=1` behind a trusted proxy.
4. **After a mailbox handover,** the old owner keeps Google staff access if `GOOGLE_OWNER_EMAIL` still names them.
5. **ZAP informational "suspicious comments"** in `frontend/js/main.js`: ordinary developer comments, no secrets.

## 4. Verified as sound (no issues found)
- ZAP active scan found **no** SQL/NoSQL injection, XSS, path traversal, command injection, header injection or open redirect.
- Every `/api` route is in the authorization table. Non-GET requests need `X-Requested-With` plus a same-origin Origin/Referer, and there is no CORS policy.
- Client document/pay links use 128-bit tokens compared in constant time. Quote ids are random.
- Google ID tokens are fully verified with `jose` (signature, iss, aud, exp, nonce, azp, email_verified). Auth0 uses state + PKCE + nonce.
- Outbound requests go through an allowlist and refuse redirects (no SSRF).
- Server-rendered pages escape all inserted values and use per-response nonce CSPs. Frontend `innerHTML` uses `esc()`.
- CSV export neutralises formula characters. Cookies are HttpOnly and SameSite=Strict, plus Secure when hosted. Errors are generic.

## 5. Tests
- `workflow`, `admin-mfa`, `sessions`, `authorization`, `defenses`, `operations`, `meeting`: **all pass** (including the 2 new tests).
- `security.test.cjs`: 62 pass, **3 fail**. The same 3 tests also fail on the unchanged `main` code (#17 QR credit/manual payment, #37 email opening line / AI summary, #47 team read access), so they are pre-existing and not caused by these changes.

## 6. Files changed
- `backend/server.js`: strict CSP for the enquiry page; headered 404; stricter static path check
- `backend/src/security.js`: per-account standalone login failure cap
- `vercel.json`: `/enquiry.html` CSP rule
- `tests/defenses.test.cjs`, `tests/admin-mfa.test.cjs`: new and updated tests
- `docs/security/zap-rescan-2026-12-19.html`: ZAP's own report of the re-scan
