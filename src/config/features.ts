/**
 * Feature switches.
 *
 * ─── AI_ENABLED ─────────────────────────────────────────────────────────────
 *
 * The CLIENT half of the Gemini kill switch, off since 2026-08-19 at Sara's
 * request. The trigger was BL-O94: the AI Hub renders hardcoded sample figures
 * ("4 of 5 categories on track", a "$5,000 emergency fund") as though they were
 * the signed-in user's real finances. Until the AI surface tells the truth
 * there is no reason to spend Gemini quota on it.
 *
 * THIS FLAG DOES NOT PROTECT THE QUOTA. It only stops the UI from dialling out,
 * so the user sees a deliberate "switched off" message instead of a failure.
 * The guarantee lives in functions/src/genai.ts, which holds the same flag at
 * the one chokepoint every Gemini request passes through.
 *
 * TO TURN AI BACK ON, both halves must flip:
 *   1. this file            -> AI_ENABLED = true
 *   2. functions/src/genai.ts -> AI_ENABLED = true
 *   3. firebase deploy --only functions
 * Step 3 is what actually changes production.
 */
export const AI_ENABLED = false;
export const CLIENT_ERROR_REPORTS_ENABLED = true;

/** Shown wherever an AI feature would normally have produced a result. */
export const AI_DISABLED_MESSAGE =
    'AI features are switched off right now. Nothing is broken — ' +
    'they are paused on purpose while some bugs get fixed.';

/**
 * ─── SNAPSHOT RESTORE ────────────────────────────────────────────────────────
 *
 * Off since 2026-08-19, at Sara's request, because a restore that half-works is
 * more dangerous than none at all.
 *
 * BL-O48 logged that restore skips BNPL plans. The real fault is one step
 * earlier: snapshots never CAPTURE them. `debts` is written to the snapshot
 * straight from context state, and BNPL plans are not on those objects — the
 * collection-group subscription (FinanceContext, "Subscribe to ALL Active BNPL
 * Plans") loads them into a separate `allBNPLPlans` list, and only where
 * `status == 'active'`. So the plans are absent from the snapshot, restore
 * cannot put them back, and the debt keeps today's plans against a restored
 * balance — which `onBNPLPlanWrite` then recomputes over. The result is a state
 * that never existed.
 *
 * Saving and deleting snapshots still work; only restoring is blocked. Backup
 * is covered better elsewhere anyway: Settings → Export downloads everything as
 * JSON/CSV, and Firestore point-in-time recovery gives a 7-day rewind.
 *
 * TO TURN IT BACK ON, fix BOTH halves first, then flip both flags:
 *   1. capture — write each debt's `bnpl_plans` subcollection into the snapshot,
 *      including non-active plans
 *   2. restore — write them back and ghost-clean the ones that should not exist
 *   3. this file -> SNAPSHOT_RESTORE_ENABLED = true
 *   4. functions/src/snapshots.ts -> SNAPSHOT_RESTORE_ENABLED = true
 *   5. firebase deploy --only functions
 */
export const SNAPSHOT_RESTORE_ENABLED = false;

export const SNAPSHOT_RESTORE_DISABLED_MESSAGE =
    'Restoring a snapshot is switched off. It could not put BNPL plans back, ' +
    'which left your data in a state that never existed. Use Settings → Export ' +
    'for a real backup.';
