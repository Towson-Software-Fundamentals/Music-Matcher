# F05: Deterministic comparison creation

Status: implemented with SQL and mocked-browser verification. Dependencies: F03. Read: shared contract, F02 lookup/consent contract, and F03 normalization/storage contract. Catalog internals are irrelevant.

## Ownership

Own matching function, comparison transaction, immutable snapshot storage, idempotency, and compare screen. F06 owns saved-result reading/presentation.

Planned files: `src/features/comparison/`, matches/scoring migration, database tests, and compare-screen tests.

## Public creation API

```ts
createComparison(input: {
  targetProfileId: UUID;
  requestId: UUID;
}): Promise<ApiResult<{
  id: UUID;
  createdAt: ISODateTime;
}>>;
```

RPC: `create_comparison`. Client never submits requester, score, normalized preferences, or a result body.

The compare screen consumes F02's exact-handle lookup, shows the selected target, then calls this API. A new deliberate comparison creates a new request ID; a retry of the same attempt reuses it. Clear stale selections if the handle changes. On success, the app navigates to `/comparisons/:id`.

Initial-launch addition (implemented): the primary discovery flow consumes F02's paginated all-user directory and open this screen with the clicked target selected. Exact-handle lookup remains available as an alternate route; both entry points use the same creation API and saved-result view.

## Stored result contract for F06

```ts
type ParticipantSnapshot = {
  profileId: UUID;
  displayName: string;
  handle: string;
  preferenceRevision: number;
  preferences: PreferenceValue[];
};
type SharedPreference = {
  type: PreferenceType;
  normalizedValue: string;
  displayValueA: string;
  displayValueB: string;
};
type ComparisonSnapshot = {
  id: UUID;
  createdAt: ISODateTime;
  algorithmVersion: "jaccard-text-v1";
  participantA: ParticipantSnapshot; // requester at creation
  participantB: ParticipantSnapshot; // selected target at creation
  score: number;
  intersectionCount: number;
  unionCount: number;
  shared: SharedPreference[];
  onlyA: PreferenceValue[];
  onlyB: PreferenceValue[];
};
```

Snapshots contain labels/normalized values, not mutable preference row IDs. Both shared labels are retained if case differs. Participant order is stable, independent of which participant later opens the result.

## Transaction invariants

- Authenticate, derive requester profile, and validate target UUID. Missing own profile is `PROFILE_NOT_READY`.
- Check existing requester/requestId first; return the original result for the same target, even if current consent/preferences subsequently changed. It is access to an existing authorized snapshot, not a new comparison.
- Reject reused request ID with another target as `VALIDATION_FAILED`.
- Reject same profile as `SAME_PROFILE`; missing/disabled target as `PROFILE_UNAVAILABLE`.
- Lock both profile rows in sorted UUID order. Preference saves and consent updates must use those same row locks.
- After locks are held, check both consent flags and load both complete preference sets in one consistent query snapshot. If requester's sharing is disabled, return `FORBIDDEN` with an enable-sharing message.
- Either empty set yields `INSUFFICIENT_PREFERENCES`; no result is written.
- Use `(type, normalizedValue)` set keys and calculate shared/union counts and score in SQL. One-third is stored at suitable precision, not rounded to 33.3%.
- Insert complete immutable snapshots and idempotency key in the same transaction. Enforce distinct participants, score bounds, and unique requester/requestId.
- Concurrent duplicate requests resolve to the same result; storage failure leaves no partial result.

Helper contract for database-local tests: `calculate_overlap(A: PreferenceValue[], B: PreferenceValue[])` returns score/counts/shared/onlyA/onlyB with the same deterministic ordering. It is not a public unauthenticated RPC and must not become a second matching implementation.

## Packets and acceptance

- **A:** Schema, eligibility, pure SQL scoring cases, atomic snapshot persistence, idempotency races, opt-out concurrency, immutable historical data, unauthorized/direct-insert rejection, and the 100-item timing test.
- **B:** Exact-handle flow, selected-target confirmation, loading/disabled actions, visible eligibility/persistence errors, safe retry ID handling, and successful navigation.
- **C (required for initial launch):** Browse all completed platform profiles with pagination, display name/handle and availability; label your own profile and prevent self-comparison. Clicking an available user opens selected-target confirmation, then a saved result with shared artists/genres/songs, unique preferences, and score. Cover loading, empty, error/retry, unavailable/removed targets, and consent changes after selection. Depend on F02C and reuse F06 results rather than calculating matches in the directory.

Do not implement AI, history queries, or duplicate client-side authoritative scoring. Test shape and scoring using the same saved result contract consumed by F06.

## Implementation handoff

- [Public API](../../src/features/comparison/public.ts), [adapter](../../src/features/comparison/api.ts), and [screen](../../src/features/comparison/screen.tsx) are implemented.
- Initial migration implements `private.calculate_overlap` and transactional `create_comparison`, with sorted profile locks and requester/request ID uniqueness.
- Tests cover 0/1/one-third scores, self/missing/empty/nonconsenting targets, repeat request IDs, snapshots, and persistence. Hosted rolled-back SQL smoke independently verified one-third and snapshot immutability.
- Local 100-preference-per-profile comparison plus persistence measured **2.4 ms** in PGlite on Node 24.18.0; this is not hosted network latency.
- Live Auth two-user browser flow, simultaneous multi-connection idempotency/opt-out races, and hosted timing remain unrun. No AI or alternate matching rule was added.
- **C (directory UI):** [directory.tsx](../../src/features/comparison/directory.tsx) lists all listeners with search, paging, You/Unavailable labels, loading, empty, and error/retry states; selecting an available listener fills the confirmation panel in [screen.tsx](../../src/features/comparison/screen.tsx), which creates the comparison through the same API. If `create_comparison` returns `PROFILE_UNAVAILABLE` or `INSUFFICIENT_PREFERENCES` the selection clears and the directory reloads. Playwright covers paging, search, labels, click-through to a saved result, and a target that becomes unavailable, at mobile and desktop widths with axe.

## Weighted scoring (v2) — December 2, 2026

User testing found scores too low when two people shared most of their genres: v1 pooled every artist, genre and song, so a few shared genres were outweighed by many unshared artists and songs. Migration `20261202120000_weighted_scoring` adds `private.calculate_weighted_overlap` and points `create_comparison` at it with `algorithmVersion: "weighted-overlap-v2"`:

- Each type is scored on its own as shared ÷ the shorter list (overlap coefficient).
- Weights: genres 0.5, artists 0.3, songs 0.2. A type counts only when both people saved at least one item of it; the counted weights are rescaled to sum to 1. No counted type → score 0.
- The snapshot keeps `shared`, `onlyA`, `onlyB`, `intersectionCount` and `unionCount`, and adds `typeScores` (weight, shared, countA, countB, score per type).
- Saved `jaccard-text-v1` snapshots are unchanged; history reports each result's own algorithm version.

Example (tests/database.test.ts): 4 of 6 genres, 1 of 8 artists and 0 of 5 songs shared scores 0.371, where v1 gave 0.096.
