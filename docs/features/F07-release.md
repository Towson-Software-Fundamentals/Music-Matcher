# F07: Integration and reproducible release

Status: partial; Auth URLs and custom SMTP are configured, the recovery fix and default-on sharing update are deployed to the Cloudflare Worker, and the signup disclosure is browser-verified. The catalog CORS fix is deployed and its origin preflights pass. The user has confirmed a two-account genre comparison. Production reset verification, a signed-in artist-search retry, saved-result reopening/deep-link checks, and remaining frontend release checks remain. Dependencies: F01, F04, F06 and their completed prerequisites.

## Ownership and API boundary

Own route wiring verification, cross-feature browser journeys, reproducible setup, deployment configuration, and evidence. This feature adds **no business API or new database owner**. Found defects are fixed in the owning feature and its contract tests.

Public release inputs:

| Configuration | Consumer and exposure |
| --- | --- |
| `VITE_SUPABASE_URL` | Shared frontend client; public |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Shared frontend client; public, protected by RLS |
| Supabase service credentials | Trusted server/runtime only; never `VITE_` variables |
| `MUSICBRAINZ_USER_AGENT` | Catalog Edge Function; app/version plus maintainer contact |
| Auth redirect allowlist and SMTP settings | Supabase Auth configuration; credentials remain server-side |

Use Supabase's documented built-in Edge runtime secrets rather than inventing duplicate service-key configuration. Verify exact names when implementing.

Release output is a production build and, after deployment approval, a working application URL plus setup instructions and actual test evidence. Neither an IDE nor MCP is required to run the project.

## Context-bounded packets

**A: cross-feature acceptance.** Read public contracts and browser tests, not every implementation file. Exercise:

1. Sign up/confirm/login -> create profile -> enable sharing.
2. Add custom preferences and catalog artists/songs/genres -> save -> reload.
3. Reject an invalid save and verify the prior set remains.
4. Compare two consenting nonempty profiles -> view result -> reopen history.
5. Change preferences and opt out -> historical result unchanged; new comparisons blocked.
6. Simulate catalog failure -> explicit error and custom entry still usable.
7. Password recovery using valid then expired/reused links.
8. Session loss -> protected data hidden and local drafts cleared.

Check 375px/1280px, keyboard/focus, contrast, reduced motion, console errors, and the local 100-preference comparison timing target. Run database access tests separately; UI success does not prove security.

**B: setup/deployment.** From a clean environment, follow only documented commands to install locked dependencies, start local Supabase, apply migrations, seed isolated fixtures, run tests, and build. Verify the hosting SPA fallback so result/recovery deep links reload correctly. Set auth redirects, email delivery, CORS as needed, and confirm the hosted app is responsive.

Use approved provisioning only; do not create or alter remote projects automatically because this packet exists.

## Required acceptance output

Record revision, environment, commands, actual pass/fail/unrun status, timing observations, deployment URL if present, and evidence paths. Never publish real credentials in screenshots or fixtures. Update the Sprint 3 architecture and implementation claims to reflect what actually runs.

If a failure needs another module's internals and exceeds the context budget, create a focused follow-up packet in that module's existing handoff section, then resume release testing. Do not rewrite the architecture during final integration.

## Verification handoff — October 28, 2026

Environment: macOS, Node 24.18.0, npm 11.16.0. Verification ran before Git integration. The workspace was subsequently linked to the existing team repository, preserving its history; use the implementation commit for the source revision.

Passed:

- `npm run typecheck`, `npm run lint`, `npm run build`.
- `npm test`: **15 tests** (11 PostgreSQL/PGlite, 4 shared/provider contracts).
- `npm run test:e2e`: **10 tests**, desktop 1280px/mobile 375px, mocked APIs; axe WCAG A/AA automated scans of welcome/editor/results pass.
- 100-preference SQL comparison/persistence: **2.4 ms** locally in PGlite, below 2 seconds; not hosted timing.
- Hosted rolled-back SQL smoke: profiles, consent, preferences, 33.3% score, immutable snapshot. No fixture accounts remain.
- Anonymous hosted RPC/Edge rejection and port-5180 CORS preflight.
- Supabase advisor mutable-search-path warnings fixed. Remaining [authenticated SECURITY DEFINER advisory](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable) is intentional for the documented authenticated, ownership-checking RPC boundary; it is not an all-clear security certification.

Deployed: free project `cilswqtuswmuktzhifsn`, three migrations, catalog function v2, seven starter genres. Local dev server is responsive at http://127.0.0.1:5180.

Blocked/unrun: signup confirmation using the newly configured Resend sender, production recovery after the callback fix deploys, signed-in deployed catalog search, live two-account browser journey, multi-connection races, Docker/CLI clean setup, hosted frontend deep links, and final public release acceptance. Auth URLs and SMTP are now configured, and the public site responds over HTTPS. Provider 503s occurred during metadata retrieval. No provider uptime claim is made.

Next: verify the approved main-branch deployment and production recovery, then exercise signed-in catalog search and the live two-account comparison/history journey. Complete the remaining clean-setup and deep-link checks before marking release acceptance. This is implemented code with a deployed backend, **not a completed release gate**.

## Verification handoff — November 2, 2026 (Windows workspace)

Environment: Windows, Node 24.18.1, npm 11.16.0, Supabase CLI 3.0.0. The workspace has a local Supabase stack available at the documented ports. The existing ignored `.env` targets the approved hosted project; Playwright's browser suite uses its own local mock endpoint and does not touch hosted data.

Passed in this workspace:

- `npm run typecheck`
- `npm run lint`
- `npm test`: 15 tests across 2 files.
- `npm run test:e2e`: 10 desktop/mobile tests (Chromium), all passed. These mock Supabase responses.
- `npm run build`: production bundle generated; Vite reported advisory Zod annotation and 500 kB chunk-size warnings.
- `npx supabase status`: local API is available. No database reset or hosted project mutation was performed.

Still unverified: real signup confirmation and recovery, signed-in hosted catalog search, live two-account comparison/history, multi-connection race behavior, clean local-stack setup from reset, hosted deep-link reload, and public HTTPS deployment. These require live email/account access and a hosting target. The local Supabase CLI and stack availability does not close those gates.

Next packet: complete F07A with two consenting real accounts after Auth redirects and email delivery are configured; verify catalog search, preference persistence, comparison consent, and history. Then complete F07B against a selected static host, including deep-link fallback and public HTTPS checks. Do not mark F07 release-complete until both packets have recorded evidence.

## Verification handoff — November 8, 2026 (macOS workspace)

Scope: hosted Auth/SMTP setup and recovery testing. No production frontend deployment was performed.

- Supabase Site URL is `https://matchmymusic.app`; the allowlist includes `/login` and `/reset-password` for the public site, the existing Workers URL, and local `127.0.0.1:5180`.
- Resend domain `matchmymusic.app` was verified after adding its DKIM TXT and DNS-only CNAME records in Cloudflare.
- Supabase custom SMTP is enabled with sender `Party Music Matcher <no-reply@matchmymusic.app>`, host `smtp.resend.com`, port `465`, and username `resend`. A Resend Sending-access API key is stored in Supabase; the key's domain scope is all domains because the domain selector was unavailable.
- A Resend recovery email was marked **Delivered**. The first production reset link verified at Supabase, but the deployed frontend did not recognize the recovery session.
- Fixed the client recovery callback state in `src/features/identity/api.ts` and `src/features/identity/public.tsx`; added a full mocked recovery flow in `tests/e2e/app.spec.ts`. `npm run typecheck`, `npm run lint`, and `npx playwright test tests/e2e/app.spec.ts --grep 'recovery'` passed (4 browser cases across desktop/mobile).
- The user completed a recovery/password reset using the local app after pasting the link into the same Chrome profile that requested it. PKCE links are bound to that browser's verifier; opening a link in another profile can fail.
- The public site at `https://matchmymusic.app` responded over HTTPS, but the callback fix remains local and production password recovery is still unverified until the frontend is deployed and retested.
- Resend's one-click Supabase integration was not used because its domain list was empty. The user authorized its Auth/Projects read-write OAuth grant; it is unused by manual SMTP and should be revoked if the integration is not needed.

No Supabase schema or email-confirmation policy changed. The full automated suite was not rerun after the focused identity test.

## Deployment handoff — November 8, 2026

- Pushed commit `3ab35b4` to `main`; the connected Cloudflare Worker deployed the frontend at `https://matchmymusic.app`.
- Supabase migrations `default_comparison_sharing` and `enable_existing_comparisons` are applied. A read-only count verified 2 profiles enabled and 0 disabled.
- Opened `/signup` in a browser and verified the deployed default-on sharing disclosure.
- Tests before deployment: unit/database suite (17 passing), lint, production build, and the sharing-notice/opt-out browser journey on desktop and mobile (2 passing).
- Production password reset, directory-to-comparison, signed-in catalog, live two-account acceptance, and deep-link reload remain unverified.

Next: verify production recovery and continue F07A with signed-in catalog search and a live two-account comparison/history journey. Deep-link reload, clean setup, and other release checks remain open; do not mark F07 complete yet.

## Verification handoff — November 29, 2026 (macOS, pre-demo)

Directory (F02C/F05C) is implemented (`151e80b`) and **deployed on 2026-11-29**: migration `20261129120000_profile_directory` applied to production and recorded in its migration history, then `main` pushed (`4c2fad8`); the live site served the new build about 2 minutes later. In production, signed-out calls are rejected (permission denied), `authenticated` has execute, and a call as `demo_rock` listed all 14 profiles with only `id`, `displayName`, `handle`, `isYou`, `available` (itself marked as you, the rest available).

Passed:

- `npm test`: **59 tests** (database, directory, demo personas, genre search, AI insights, insight function, contracts).
- `npm run test:e2e`: **18 tests**, desktop and mobile, mocked APIs, axe WCAG A/AA on welcome, editor, results and directory.
- Clean setup: fresh clone, `npm ci`, lint, `npm test` and `npm run build` pass on Node 24.18.0. The local Supabase stack was not started (no Docker on this machine).
- **Hosted deep links:** every route (`/login`, `/dashboard`, `/compare`, `/comparisons/<id>`, `/reset-password`, unknown paths) returns the app shell; in a browser, protected routes redirect to sign-in, unknown paths show the app's not-found page, and no console errors appear.
- Hosted anonymous rejection: application RPCs and direct table reads return permission denied; `catalog-search` returns 401.
- Hosted data: 2,227 genres, 12 demo personas, 79 cached catalog rows (signed-in catalog search has been used live). The deployed bundle includes the ranked genre search.

Still requires a person signed in on the live site (cannot be automated here without real credentials):

1. **Production password reset:** the user confirmed reset worked from the locally running frontend connected to hosted Supabase; repeat through the deployed production frontend.
2. **Saved-result journey:** two real accounts completed a genre comparison (user-supplied screenshot: 33.3%, 3 shared favorites across 9 unique preferences). Confirm both can reopen it from Overview and reload its result URL.
3. **Catalog-backed comparison:** artist search failed on the local frontend and the Workers URL. Retry after the catalog CORS function update is deployed, then include a catalog pick in a two-account comparison.
4. **Directory:** browse, search, load more, click a demo persona, compare.

Not done: multi-connection races, hosted timing for 100 preferences, AI insights (P2).

## Verification handoff — November 30, 2026 (user-reported)

- Password recovery succeeded through the locally running frontend, which is configured to use the hosted Supabase project. This does not verify the deployed frontend's recovery callback.
- The user reports creating two accounts and completing a genre comparison; the environment was not specified. The supplied result screenshot shows 3 shared favorites across 9 unique preferences (33.3%); the result was saved on November 30, 2026.
- Artist catalog search returned "Catalog search is unavailable" for the query `ed` in the local frontend. The frontend's `.env` points to the hosted Supabase project. The Edge Function previously returned only `APP_ORIGIN` as its CORS origin, so a production value would block requests from the local app. The function now allows both documented local origins plus configured hosted origins. This diagnosis is inferred from the code and the reported local/hosted setup; deployment and a signed-in retry are still required.
- The genre comparison is user-reported, but the environment and full journey are not yet verified. Catalog-backed artist selection, reopening the saved result on both accounts, result URL reload, and directory-to-demo comparison have not all been confirmed.

## CORS implementation handoff — November 30, 2026

- The user also tried artist search at `https://music-matcher.nerva-corporation.workers.dev/preferences` and received the same unavailable message.
- The existing Edge Function CORS header used only `APP_ORIGIN` (currently the custom domain), explaining why the local frontend and legacy Workers hostname were blocked. This is an inference from the reported origins and the repository's configuration.
- `catalog-search` has an exact-origin allowlist for `APP_ORIGIN`, optional comma-separated `APP_ORIGINS`, the existing Workers URL, and the two documented local origins. No wildcard or origin reflection is used. The function was deployed to production with `supabase/functions/deno.json` as its import map.
- Added focused origin-policy coverage. Read-only HTTP 204 preflights now return the matching allowed origin for the Workers URL, custom domain, and local app. Retry signed-in artist search on local and Workers URLs to verify the full request path.

## P1 local verification — November 30, 2026

- `npm test`: 100 tests passed, including the new catalog-origin policy cases.
- `npm run typecheck`, `npm run lint`, and `npm run build` passed. The build retains the existing Zod annotation and large-chunk warnings.
- `npx playwright test --workers=4 --reporter=line`: 46 desktop/mobile browser tests passed, including catalog error/custom-entry behavior, saved comparison rendering, directory, sharing, recovery callback, and accessibility scans. These tests mock Supabase and do not prove hosted catalog search or production email behavior.
- A read-only preflight to the deployed Supabase `catalog-search` function for the Workers origin returned `Access-Control-Allow-Origin: https://matchmymusic.app`, confirming the current deployed CORS mismatch.
- P1 live follow-ups remain: retry signed-in artist search on local and Workers frontends, verify recovery through the deployed frontend, reopen the saved result from both accounts and reload its URL, and complete directory-to-demo comparison.

