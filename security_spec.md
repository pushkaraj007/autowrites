# Firestore Security Specification

## Data Invariants
1. **Admin-Only Content Mutations**: Only `request.auth.token.email == 'pushkarajchaudhary@gmail.com'` with `request.auth.token.email_verified == true` may create, update, or delete `posts`, `projects`, `media`, `resume`, and `siteContent/main`.
2. **Resume Read-Only Isolation**: Visitors may only `get` the singleton `/resume/main` document (`application/pdf` payload). All `list`, `create`, `update`, and `delete` operations on `/resume/{docId}` are strictly restricted to the verified admin.
3. **Draft Isolation**: Unauthenticated visitors and non-admin users may only `get` or `list` `posts` and `projects` where `resource.data.status == 'published'`. Drafts are strictly restricted to the verified admin.
4. **User Profile & PII Isolation**: `/users/{userId}` never stores email addresses; `get` is restricted to the document owner (`request.auth.uid == userId`) or admin, `list` is admin-only, and `createdAt` is server-timestamped and immutable. `/messages/{messageId}` requires verified sign-in (`uid == request.auth.uid`) to create and is strictly admin-only for `read` and `delete`.
5. **Social Integrity**: Comments and likes require verified Google Sign-In (`email_verified == true`), bind `uid == request.auth.uid`, enforce deterministic `likeId` (`{itemType}_{itemId}_{uid}`), use server timestamps (`request.time`), and disallow arbitrary updates.
6. **Analytics & Quota Guards**: `/views/{viewId}` only permits `+1` integer increments; `/stats/{day}` requires `YYYY-MM-DD` keys and strictly bounds per-flush increments.
7. **Path, URL & Size Guards**: Every document ID matches `^[a-zA-Z0-9_-]+$` (`<= 160` chars), URLs reject `javascript:` / `data:text/html` schemes, and every string/array enforces explicit size bounds.
8. **Billing Guard & Ledger Isolation**: `/billingConfig/main` and `/billingDaily/{day}` are strictly admin-only (`email_verified == true && email == 'pushkarajchaudhary@gmail.com'`), enforce exact `hasAll`/`hasOnly` keys and numeric range bounds, and disallow public reads/writes or deletion of `/billingConfig/main`.
12. **Engineering Lab & Reproducibility Metadata Isolation**: `/autopilotLabs/{labId}` is strictly admin-only (`isAdmin()`) for `get`, `list`, `create`, `update`, and `delete`, requires `isValidId(labId)`, enforces strict `hasAll`/`hasOnly` field sets, validates nested `observations`, `draft`, `reproMetadata`, optional `colabSync` (`https://colab.research.google.com/...` only), and optional `githubSync` (`https://github.com/...` only, zero OAuth tokens stored), and keeps all lists/strings strictly bounded without raw cell output blobs.
10. **Verified Problem Radar Isolation**: `/autopilotProblems/{problemId}` is strictly admin-only (`isAdmin()`) for `get`, `list`, `create`, `update`, and `delete`, requires `isValidId(problemId)`, enforces exact `hasAll`/`hasOnly` keys, validates rubric map and bounded `sources` (`<= 8`), and prohibits public reads/writes.

## Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated or non-admin `create` / `update` / `delete` on `/resume/main` attempting to overwrite or delete the Resume PDF.
2. Unauthenticated `list` on `/resume` attempting to enumerate collection metadata.
3. Unauthenticated `create` on `/posts/evil-post` with `status: 'published'`.
4. Email spoofing attack: `email: 'pushkarajchaudhary@gmail.com'` with `email_verified: false` writing to `/posts/spoof` or `/billingConfig/main`.
5. Shadow field injection: Owner `create` on `/billingConfig/main` or `/posts/p1` with extra ghost field `isAdminOverride: true` or out-of-range caps (`dailyGeminiCallCap: 999999`).
6. Public `list` query on `/posts` without `where('status', '==', 'published')` attempting to read drafts.
7. Non-owner `get` or `list` on `/users/{otherUid}` attempting to enumerate user profiles.
8. Unauthenticated `create` on `/messages/msg1` or authenticated `create` with spoofed `uid`.
9. Public `get` or `list` on `/messages` or `/billingDaily` attempting to scrape private admin data.
10. Unverified or UID-spoofed `create` on `/likes/post_abc_otheruid` or `/comments/c1`.
11. Public `update` on `/stats/2026-11-14` attempting to inflate `reads` by `+50000` or inject negative increments.
12. Path ID poisoning: `create` on `/billingDaily/not-a-date` or `/resume/` with invalid characters (`../hack`) or > 160 chars.
13. Public or non-admin `get`, `list`, or `create` on `/autopilotLabs/lab_1` or `/autopilotProblems/prob_1`.
14. Admin `create` on `/autopilotLabs/lab_1` injecting shadow fields (`oauthAccessToken: 'ya29...'`, `githubToken: 'gho_...'`) or non-HTTPS `colabSync.colabUrl` / `githubSync.repoFolderUrl`.
15. Admin `create` on `/autopilotProblems/prob_1` with invalid `status: 'published'` or oversized `sources` (> 8 items).



