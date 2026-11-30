# F09: Streaming import (Spotify beta)

Status: F09A (Spotify client and mapping) and F09B (button, callback route and review list) implemented and tested; F09C (Spotify app, Client ID and live check) not started. Dependencies: F03 (preference editor and validation), F01 (signed-in routes). Read: the shared contract, F03's `PreferenceInput` and `validatePreferences`, and `src/features/preferences/screen.tsx`.

This is a new scope addition. The MVP plan deferred streaming imports. It speeds up profile setup but doesn't replace it: manual entry and catalog search stay the main path.

## Goal

A signed-in user can connect Spotify once, see their top artists and songs, the artists they follow, what they played recently and their liked songs (plus genres taken from those artists), tick the ones they want, and add them to the preference editor's **unsaved draft**. They then review the draft and click Save as usual. Nothing is saved automatically, and nothing about the Spotify account is kept.

## Constraints that shape the design

These were checked on 2026-11-19 and rechecked on 2026-11-29 against the February 2026 changelog, which lists all four read endpoints below as still available in Development Mode.

| Constraint | Source | Consequence |
| --- | --- | --- |
| Spotify's tester mode allows **5 users per app**, each added by hand in the Spotify dashboard. The app owner needs **Spotify Premium**. | [Spotify, Feb 2026](https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security) | Ship as a **"Beta: limited testers"** feature. Opening it to everyone requires Spotify's approval for wider access, which reportedly needs a registered business with about 250k monthly users. A class project can't qualify. |
| `GET /v1/me/top/{artists,tracks}` needs `user-top-read`. `time_range` is `short_term` (~4 weeks), `medium_term` (~6 months, the default) or `long_term` (~1 year). At most 50 items. | [API reference](https://developer.spotify.com/documentation/web-api/reference/get-users-top-artists-and-tracks) | Fetch 50 artists and 50 tracks for one time range. |
| **Follows:** `GET /v1/me/following?type=artist` needs `user-follow-read`. Cursor-paged, 50 per page. | [Feb 2026 changelog](https://developer.spotify.com/documentation/web-api/references/changes/february-2026) | Fetch up to 200 followed artists (4 pages). |
| **Listens:** `GET /v1/me/player/recently-played` needs `user-read-recently-played`. Returns only the **last 50 plays**; Spotify offers no full history. | Feb 2026 changelog | Fetch the last 50 plays and merge repeats. |
| **Liked songs:** `GET /v1/me/tracks` needs `user-library-read`. Offset-paged, 50 per page. | Feb 2026 changelog | Fetch up to 200 liked songs (4 pages). |
| Artist `followers` and `popularity` and track `popularity` were removed in Feb 2026; "Get Several Artists" was removed. | [migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide) | Use names only; genres only from artist objects already returned. |
| The artist `genres` field is **deprecated** and can be empty. Artist `popularity` was removed in the Feb 2026 changes. | [API reference](https://developer.spotify.com/documentation/web-api/reference/get-users-top-artists-and-tracks), [migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide) | Genres are a bonus: hide the Genres section when there's no data. Don't rely on popularity. |
| PKCE sign-in (Authorization Code with PKCE) needs no client secret. The redirect URI must match a registered URI exactly. | [PKCE guide](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow) | Everything runs in the browser. No Edge Function, no stored secret and no database changes. Request exactly four read scopes: `user-top-read user-follow-read user-read-recently-played user-library-read`. |
| Users who aren't on the allowlist can sign in to Spotify, but their API calls fail. | Tester-mode behavior | Show a clear message: "Spotify import is in limited beta." |

## Data flow

```text
Preferences screen ──"Import from Spotify (beta)"──► accounts.spotify.com/authorize (PKCE, state, scope=user-top-read)
        ▲                                                         │
        │ in-memory router state (never the URL)                  ▼
Review list ◄── map + dedupe ◄── top artists/tracks, followed artists, recently played, liked songs ◄── /import/spotify/callback (exchange code)
        │                                                         └── discard token, verifier, state
        └── "Add selected" ──► preference draft (custom entries) ──► existing Save → save_my_preferences
```

- **Browser only.** The access token stays in memory for the API calls and is then dropped. It's never sent to our backend, stored in localStorage or the database, or logged. The refresh token is ignored. Importing again means signing in to Spotify again, which is acceptable for a once-per-setup action.
- **PKCE values.** The code verifier and `state` go in `sessionStorage`, which is per-tab. They're deleted as soon as the code is exchanged or the flow fails. The callback rejects a missing or mismatched `state`. After the exchange it calls `history.replaceState` to remove `code` from the address bar.
- **Unsaved edits.** Starting the import leaves the page, so the button is disabled while there are unsaved edits ("Save or cancel your edits first"). This avoids losing the draft.
- **No server changes.** Imported items become ordinary `custom` preferences, so the existing validation, the 100-item cap, duplicate checks and comparison all apply unchanged.

## Mapping rules

Mapping is done by pure functions, which makes it easy to unit test.

- **Artist** → `{type: 'artist', source: 'custom', displayValue: artist.name}`. Top artists come first in Spotify's order, then followed artists not already listed. Each candidate records where it came from (`top`, `followed`) so the review list can show "Top · Followed".
- **Track** → `{type: 'song', source: 'custom', displayValue: track.name}`. The artist names are shown as a subtitle in the review list but **not saved**. Catalog-picked songs store only the title, so text matching (`jaccard-text-v1`) works the same both ways. Same-title songs by different artists are an existing limitation. Order: top tracks, then recently played, then liked songs; repeats merge and keep every source (`top`, `recent`, `liked`).
- **Genre** → count `genres` across all imported artists (top and followed) and offer the top 10 by count. If every artist has empty genres, the section is hidden.
- **Cleanup:** trim, drop empty names or names over 200 characters, and remove duplicates by `type + normalize(name)`.
- **Already in your draft:** items whose normalized value is already there are shown as "Already added" and can't be selected.
- **Default ticks:** items are pre-ticked in rank order, up to 15 artists, 15 songs and 5 genres, taken in turns (artist, song, genre…) so a nearly full profile still gets a mix, and never more than the remaining room under the 100-item limit. The counter shows "N selected · M of 100 used".

## Ownership and files

```text
src/features/streaming-import/
  public.ts          # ImportCandidate type, SpotifyImportButton, SpotifyCallback screen, isSpotifyImportEnabled()
  spotify.ts         # PKCE helpers, authorize URL, token exchange, top-items fetch (fetch injected for tests)
  mapping.ts         # pure mapping/dedupe/genre-derivation/default-selection
  review.tsx         # selectable review list
src/app/App.tsx      # adds protected route /import/spotify/callback
src/features/preferences/screen.tsx  # button + accepts candidates from router state into the draft
tests/streaming-import.test.ts       # unit tests (mocked fetch)
tests/e2e/streaming-import.spec.ts   # Playwright with intercepted Spotify routes
```

```ts
type ImportSource = "top" | "followed" | "recent" | "liked";
type ImportCandidate = {
  key: string;             // type:normalized name
  type: "artist" | "genre" | "song";
  name: string;            // saved as displayValue
  subtitle: string | null; // e.g. track artists; display only
  rank: number;            // order within its type, 1-based
  sources: ImportSource[]; // where Spotify listed it (genres: [])
  alreadyAdded: boolean;   // already in the draft; not selectable
  selected: boolean;       // default tick
  provider: "spotify";
};
type ImportError = "CANCELLED" | "STATE_MISMATCH" | "NOT_ALLOWLISTED" | "PROVIDER_UNAVAILABLE" | "NO_DATA";
```

The candidate type doesn't depend on any one provider. A later Last.fm or Apple Music adapter would only need to produce `ImportCandidate[]` to reuse the review screen.

## Configuration

| Name | Where | Notes |
| --- | --- | --- |
| `VITE_SPOTIFY_CLIENT_ID` | frontend env and the Cloudflare build | PKCE client IDs are **public**, not secrets. If it's unset, the import button is hidden. |
| Redirect URIs | Spotify dashboard | `https://matchmymusic.app/import/spotify/callback` and `http://127.0.0.1:5180/import/spotify/callback`. Use `127.0.0.1`, not `localhost`, to match the dev server. |
| Tester allowlist | Spotify dashboard → User Management | At most 5 Spotify accounts. Their emails stay in the dashboard and are never committed. |

The callback is a deep link, so it relies on the Worker's SPA fallback (`not_found_handling: single-page-application`). Direct-link reloads are still listed as unverified in F07B, so test this route as part of that check.

## Errors and states

- The user denies access, or Spotify returns `error=access_denied` → back to Preferences with "Spotify import was cancelled". Nothing changes.
- `state` missing or mismatched, or the verifier is missing (for example the callback opened in a different tab) → "Import link expired. Start again."
- 403 from `/me/top` → "Spotify import is in limited beta and your account isn't enabled yet."
- 429, 5xx, network error or timeout → "Spotify is unavailable. Try again or add music manually." The editor stays usable.
- Both lists empty, which happens for new Spotify accounts → "Spotify doesn't have enough listening history yet."
- Every error clears the PKCE values in `sessionStorage`.

## Privacy and terms

- Disclose next to the button: "We read your top artists and songs from Spotify once. We don't store your Spotify login or listening history. Only the items you choose are added, and only after you click Save."
- Show "Data from Spotify" with Spotify's attribution in the review list. Follow Spotify's branding guidelines for the button.
- **Open question (decision 3 below):** Spotify's developer terms restrict using Spotify content with AI or machine learning, and F08 sends saved preferences to DeepSeek. Once saved, imported items are indistinguishable from typed ones. Either confirm the terms allow this, or add an `origin` marker to preferences (new migration, save RPC and snapshot change) and leave imported items out of AI input.

## Packets and acceptance

- **F09A: Spotify client and mapping (no UI).** PKCE verifier and challenge (base64url SHA-256), the authorize URL (the four read scopes above), the token exchange, and fetching top items, followed artists, recent plays and liked songs with a timeout and page caps, all with `fetch` injected. Mapping, removing duplicates, deriving genres and default ticks against the 100-item limit. Unit tests: challenge test vectors, state mismatch, `access_denied`, 403 → `NOT_ALLOWLISTED`, 429/5xx/timeout, empty lists, empty genres, overlong and blank names, items already in the draft, the limit when 95 items are already used, and that the token never reaches storage (spy on `localStorage` and `sessionStorage`).
- **F09B: Callback route and review UI.** The protected `/import/spotify/callback` route, URL cleanup, passing candidates to `/preferences` through router state, the review list with tick boxes, "Already added" items, the counter and "Add selected" into the draft, and the button disabled while there are unsaved edits. Playwright tests mock `accounts.spotify.com` and `api.spotify.com` for the happy path, cancel, not-allowlisted and provider errors. Run them at 375px and 1280px with axe. Check that nothing is saved until Save is clicked.
- **F09C: Beta setup and live check.** With your approval: register the Spotify app (the owner needs Premium), add the redirect URIs and allowlist the demo accounts, then set `VITE_SPOTIFY_CLIENT_ID` in the Cloudflare build. On the live site, import with one allowlisted account and one account that isn't allowlisted. Save, reload, compare with a second account, and record the results. Update the README setup notes.

Estimated effort: about 1–2 days in total. That's a rough figure; re-estimate after F09A.

## Decisions to confirm before coding

1. Accept Spotify import as a **5-tester beta**. The real fix, Spotify's approval for wider access, isn't available to this project.
2. Who owns the Spotify developer app (they need Premium), and which up to 5 accounts are the testers?
3. AI and Spotify terms: confirm that saved imported preferences may go to F08 insights, or add the `origin` marker and leave them out.
4. Which time range to fetch by default: `medium_term` (~6 months, proposed) or a selector for all three. (F09A accepts any of the three; F09B decides the UI.)
5. Out of scope: Apple Music ($99/yr developer account, no "top artists" data) and Last.fm (only covers people who track their listening with Last.fm). Either can reuse `ImportCandidate` and the review UI later.

## Implementation handoff

**F09A (2026-11-29):**
- [spotify.ts](../../src/features/streaming-import/spotify.ts): PKCE verifier/challenge, `startAuthorization` (four read scopes; one-time values in an injected per-tab store), `completeAuthorization` (cancel, state mismatch, missing values, expired code → `STATE_MISMATCH`; always clears stored values; token returned in memory only), and `fetchListening` (top artists/tracks for the range, followed artists and liked songs up to 200 each, last 50 plays; 10 s timeout; 403 → `NOT_ALLOWLISTED`; other failures → `PROVIDER_UNAVAILABLE`; all-empty → `NO_DATA`; pagination links followed only on `api.spotify.com`).
- [mapping.ts](../../src/features/streaming-import/mapping.ts): cleaning, merging across lists with sources, genre derivation (top 10 by artist count, each artist counted once), "already added" against the draft, default ticks taken in turns within the 100-item limit, and conversion to custom `PreferenceInput`s.
- [public.ts](../../src/features/streaming-import/public.ts): entry point and `isSpotifyImportEnabled()` (needs a 32-character `VITE_SPOTIFY_CLIENT_ID`; added to `.env.example`).
- [tests/streaming-import.test.ts](../../tests/streaming-import.test.ts): 19 tests with a fake Spotify, including the RFC 7636 challenge vector (cross-checked with OpenSSL), token never written to storage, every error path, page caps, off-host pagination, timeout, merging, genres, already-added items, the 95-used limit case, and output passing `validatePreferences`.

**F09B (done 2026-11-29):**

- [screens.tsx](../../src/features/streaming-import/screens.tsx): `SpotifyImportButton` (disclosure text; starts PKCE with `sessionStorage` and redirect `<origin>/import/spotify/callback`), `SpotifyCallback` (removes `code`/`state` from the address bar first, exchanges once even under StrictMode, fetches listening, then returns to `/preferences` with `{spotifyImport: {listening} | {error}}` in router state; the token is never stored), and `ImportReview` (Artists / Songs / Genres tick lists with sources and subtitles, "Already added" disabled, select-all/clear per section, first 20 then "Show all", "N selected · M of 100 used", cap enforced, "Add N selected to draft").
- [App.tsx](../../src/app/App.tsx) adds the protected callback route. [Preferences](../../src/features/preferences/screen.tsx) shows the button (only when `VITE_SPOTIFY_CLIENT_ID` is set; disabled with unsaved edits), opens the review from router state, then clears that state so reload/Back doesn't reopen it. Imported items are ordinary custom entries; nothing is saved until Save.
- Default time range is `medium_term` (about 6 months); no selector yet.
- Playwright (desktop 1280px and mobile 375px, axe): happy path with token/PKCE checks and no token in storage, existing items, untick and counter, add then Save; cancel (`access_denied`); 403 not-allowlisted; forged callback → "link expired". The e2e server uses a fake client ID and mocks every Spotify host.

**Resilience fix (2026-11-29):** a live import failed once with "Spotify is unavailable" and worked on the next try. `fetchListening` now retries each request once on 429 (honouring `Retry-After`, capped at 5 s), 5xx, network failure or timeout; keeps earlier pages if a later page fails; and if one list still fails, imports the rest and names the missing lists in the review (`Listening.incomplete`). 403 still means not allowlisted, and it's only "unavailable" when nothing loads. Failures log the endpoint and status (never the token) to the console. The token exchange is not retried, because an authorization code can only be used once.

**Beta notice (2026-11-30):** the Spotify button says the beta is limited to 5 approved accounts and links `hello@billymitchell.dev` (mailto) for requests; the not-allowlisted error says the same. To add someone, enter their name and **Spotify account email** under User Management in the Spotify developer dashboard. Constants: `BETA_SEATS` and `BETA_CONTACT` in [spotify.ts](../../src/features/streaming-import/spotify.ts).

**Next (F09C):** register the Spotify app (owner needs Premium), add both redirect URIs, allowlist up to 5 accounts, set `VITE_SPOTIFY_CLIENT_ID` in `.env.local` and the Cloudflare build, then run the live check above.

## F09D: SoundCloud import (2026-11-29)

**Why it needs a server piece.** SoundCloud's API treats every app as confidential: the code-for-token swap needs the client secret, and the secret must never be in browser code. Registering an app needs an Artist Pro subscription (the app owner only; per SoundCloud's docs, people who sign in don't need one). The button was first labelled "Pro only"; that was dropped because any SoundCloud account can connect. It reads "Connect to SoundCloud (beta)".

**Flow.**
1. "Connect to SoundCloud (beta)" on Preferences (shown only when `VITE_SOUNDCLOUD_CLIENT_ID` is set) starts OAuth 2.1 + PKCE at `secure.soundcloud.com/authorize`, with the one-time values in `sessionStorage`.
2. `/import/soundcloud/callback` strips the code from the address bar and calls the **`soundcloud-token` Edge Function** with the code, verifier and redirect URI.
3. The function requires a signed-in user, only accepts `<APP_ORIGIN>/import/soundcloud/callback` as the redirect, adds `SOUNDCLOUD_CLIENT_SECRET`, calls `secure.soundcloud.com/oauth/token`, and returns only the access token (`Cache-Control: no-store`; the refresh token is dropped; the code, secret and token are never logged; nothing is stored).
4. The browser reads `api.soundcloud.com` with `Authorization: OAuth <token>` (memory only): followings, liked tracks (one page of 200 each; likes share a 500-requests-a-day budget per app) and recently played (up to 25). Same retry and partial-result rules as Spotify; 403 → "SoundCloud didn't allow access".
5. The shared review screen opens, labelled SoundCloud. Followed accounts become artists, track uploaders are shown as the song's artist, and genres come from the tracks' genre tags.

**Code.** [soundcloud.ts](../../src/features/streaming-import/soundcloud.ts), [api.ts](../../src/features/streaming-import/api.ts) (calls the function), [supabase/functions/soundcloud-token](../../supabase/functions/soundcloud-token/handler.ts). The Spotify client was split so both providers share [types.ts](../../src/features/streaming-import/types.ts), [pkce.ts](../../src/features/streaming-import/pkce.ts) and [http.ts](../../src/features/streaming-import/http.ts) (retrying GET, partial results). Router state is now `{streamingImport: {provider, listening | error}}`.

**Tests.** [tests/soundcloud-import.test.ts](../../tests/soundcloud-import.test.ts) (11: consent URL, exchange and storage clearing, cancel/forged state/exchange failure, data mapping and odd entries, incomplete/403/off-host links/no data, genre derivation, and the function's secret handling, auth, redirect check, error mapping and no-secret logging). Playwright (desktop + mobile, axe): happy path with `OAuth` header and no token in storage, cancel, expired code.

**Configuration.**

| Setting | Where | Notes |
|---|---|---|
| `VITE_SOUNDCLOUD_CLIENT_ID` | `.env.local` and the Cloudflare build | Public client ID. Unset hides the button. |
| `SOUNDCLOUD_CLIENT_ID` | Supabase secret | Same value, used by the function. |
| `SOUNDCLOUD_CLIENT_SECRET` | Supabase secret (the owner sets it) | Never in git, chat, or a `VITE_` variable. |
| Redirect URIs | SoundCloud app settings | `https://matchmymusic.app/import/soundcloud/callback` and `http://127.0.0.1:5180/import/soundcloud/callback` |

**Not yet verified live:** whether SoundCloud requires a `scope` parameter on the consent URL (the guide's example has none), and the field names on real responses (`title`, `user.username`, `genre`). Check both on the first live import.
