import { defineSecret } from "firebase-functions/params";
import { HttpsError } from "firebase-functions/v2/https";
import { GoogleGenAI, ContentListUnion } from "@google/genai";

/**
 * Gemini configuration — single source of truth.
 *
 * WHY THIS FILE EXISTS
 * The old setup read `process.env.GOOGLE_GEN_AI_KEY` but the docs told you to
 * set it with `firebase functions:config:set …`. Runtime config never mapped
 * into process.env, and Google has shut that legacy API down — so in
 * production the key was always undefined and every AI feature failed with
 * "API Key is missing in backend configuration".
 *
 * The supported mechanism is Secret Manager via params:
 *   firebase functions:secrets:set GOOGLE_GEN_AI_KEY
 * Each function that needs it must declare `secrets: [geminiApiKey]` in its
 * options (see ai.ts). For local emulators, functions/.env with
 * GOOGLE_GEN_AI_KEY=... continues to work.
 *
 * SDK NOTE (2026-07): this file now uses @google/genai, the current unified
 * Gemini SDK. The previous package (@google/generative-ai) is deprecated and
 * frozen at 0.24.x — no new models or fixes land there.
 */
export const geminiApiKey = defineSecret("GOOGLE_GEN_AI_KEY");

// One constant for the model ID. gemini-3.5-flash is the current GA (stable)
// Flash model — verified against https://ai.google.dev/gemini-api/docs/models
// in July 2026. The previous value here ("gemini-3-flash") was never a real
// stable ID (only gemini-3-flash-preview existed), so every AI call would
// have failed with model-not-found once deployed.
export const GEMINI_MODEL = "gemini-3.5-flash";

export const FUNCTIONS_REGION = "us-west3";

/**
 * ─── GEMINI KILL SWITCH ──────────────────────────────────────────────────────
 *
 * Set to `false` on 2026-08-19 at Sara's request: pause all Gemini spend until
 * the AI surface is trustworthy again. The trigger was BL-O94 — the AI Hub
 * renders hardcoded sample figures ("4 of 5 categories on track", "$5,000
 * emergency fund") as though they were the signed-in user's real finances.
 *
 * THIS IS THE AUTHORITATIVE SWITCH. Every Gemini request in this codebase goes
 * through `generate()` below, and there is no client-side Gemini key — the
 * browser cannot reach Google directly. So while this is `false`, no request
 * can leave, whatever the client does.
 *
 * `src/config/features.ts` holds the client half. That one only stops the UI
 * from calling, so the user sees a clear "off" message instead of an error —
 * it is cosmetic, and it is NOT what protects the quota.
 *
 * TO TURN AI BACK ON: set this to `true`, set `AI_ENABLED` in
 * src/config/features.ts to `true`, then redeploy:
 *   firebase deploy --only functions
 * Nothing takes effect in production until that deploy runs.
 */
export const AI_ENABLED = false;

export const AI_DISABLED_MESSAGE =
    "AI features are switched off right now. Nothing is broken — " +
    "they are paused on purpose while some bugs get fixed.";

/**
 * Guard for the top of every AI callable. Call it BEFORE the try block, so the
 * message survives — the catch blocks in ai.ts rewrite failures into a generic
 * "please try again", which would be a lie here: retrying will never help.
 */
export function assertAIEnabled(): void {
    if (!AI_ENABLED) {
        throw new HttpsError("failed-precondition", AI_DISABLED_MESSAGE);
    }
}

interface GenerateOptions {
    /** Ask Gemini to return raw JSON — no markdown fences to strip. */
    json?: boolean;
    maxOutputTokens?: number;
}

/** Single entry point for all Gemini calls. Returns the response text. */
export async function generate(
    contents: ContentListUnion,
    options: GenerateOptions = {}
): Promise<string> {
    // Backstop. The callables in ai.ts guard first (so the user gets a clear
    // message), but this catches any future caller that forgets to.
    assertAIEnabled();
    const ai = new GoogleGenAI({ apiKey: geminiApiKey.value() });
    const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents,
        config: {
            ...(options.json ? { responseMimeType: "application/json" } : {}),
            ...(options.maxOutputTokens
                ? { maxOutputTokens: options.maxOutputTokens }
                : {})
        }
    });
    return response.text ?? "";
}

/** Defensive fence-stripping for the rare model that ignores JSON mode. */
export function parseModelJson<T>(text: string): T {
    const clean = text.replace(/```json/gi, "").replace(/```/g, "").trim();
    return JSON.parse(clean) as T;
}
