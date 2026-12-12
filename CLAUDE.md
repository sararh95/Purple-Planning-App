# Purple Planning — project guide

Personal-finance web app. React 19 + Vite 8 + Tailwind 4 + Firebase
(Auth/Firestore/Functions/Storage), Gemini AI via Cloud Functions callables
(`@google/genai`, model in `functions/src/genai.ts`). Firebase project
`purple-planning`, functions region `us-west3`.

## Commands

```bash
npm run dev              # dev server on :3000 — talks to PRODUCTION Firebase
npm run dev:staging      # dev against the STAGING project (purple-planning-staging)
                         #   — screens and real indexes only. It has no Cloud Functions,
                         #   so money does not move there. Use the emulator for money work.
npm run dev:emulator     # dev against local emulators (run `npm run emulators` first).
                         #   Both use project demo-purple-planning, so money moves (BL-O140).
                         #   Never pass --project purple-planning to the emulators.
npm run typecheck        # frontend tsc
npm run build            # vite build
npm --prefix functions run build   # functions tsc (strict)
npm run test:unit        # ★ Vitest — money-math utils (src/utils/__tests__)
npm run test:e2e         # ★ Playwright Chrome smoke vs emulators (hermetic,
                         #   boots emulators + vite itself; never touches prod)
npm run test:functions   # ★ trigger cascade suite on emulators: create/update/
                         #   delete cascades, BNPL aggregation, restore guard
npm run test             # unit + e2e
```
Legacy prod-session specs live in `tests/legacy/` (excluded from runs).

## Planning

ROADMAP.md holds the phased plan (gap analysis → go-live → safety rails →
trust features → hardening → growth). Work items in phase order; check off
items there as they land. CI runs on every push (.github/workflows/ci.yml).

## The bug ledger (BUG_LEDGER.md) — non-negotiable

- Every bug fix adds a ledger entry **in the same commit**: what broke, root
  cause, what guards it now. Commit message references the ID (`Fixes BL-016`).
- Before changing code in an area, scan the ledger for entries touching it —
  the Guard column says what must keep holding.
- Open issues live in the ledger's Open table (BL-O*), not in scattered TODOs.

## Verification bar (before any commit)

1. `npm run typecheck` and `npm run build` — both clean.
2. If `functions/` changed: `npm --prefix functions run build`, then
   `npm run test:functions` must pass.
3. If the change is user-visible, boot the app and look at it.

## Data-safety rules

- Never weaken `firestore.rules` broad-rule carve-outs (BL-005) or the
  `bnpl_plans` collection-group rule (BL-015).
- Firestore writes from the client: partial updates via `patchData`/merge —
  never full-object overwrites of docs another writer touches (BL-003).
- Money math (debt balances, budget spent) cascades live in
  `functions/src/triggers.ts` — the client must not duplicate them.
- `admin.firestore()` only inside function handlers, never module top level
  (BL-010).
- Secrets: `.env.local` and `functions/.env` are gitignored — keep it that
  way. The Gemini key in production comes from Secret Manager.
- Before any production deploy: take a Firestore export; follow the deploy
  checklist in PATCH_NOTES.md (includes the 1st-gen function deletion step).

## Maintenance cadence

- Roughly monthly: `npm outdated` in root and functions/. Apply in-range
  updates freely (verify per the bar above). Do majors one at a time (BL-O8).
- After dependency changes, restart the dev server (native binaries get
  swapped underneath it).

## Git

- `main` is the one integration branch. Work on short-lived feature branches
  off `main`, push after verifying, and delete the branch once its PR merges.
