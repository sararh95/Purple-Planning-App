import { getFirestore } from "firebase-admin/firestore";
import { warn } from "firebase-functions/logger";
import { beforeUserCreated as onBeforeUserCreated, HttpsError } from "firebase-functions/v2/identity";
import { FUNCTIONS_REGION } from "./genai";

const INVITE_LOOKUP_TIMEOUT_MS = 2_500;

export function eligibleSignupEmail(
    email: string | undefined,
    verified: boolean | undefined,
    exists: boolean,
): string | undefined {
    const normalized = email?.trim().toLowerCase();
    if (verified !== true || !exists || !normalized || normalized.includes("/")
        || normalized === "." || normalized === ".." || /^__[\s\S]*__$/.test(normalized)
        || Buffer.byteLength(normalized, "utf8") > 1_500) {
        return undefined;
    }
    return normalized;
}

async function inviteExists(email: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const invite = await Promise.race([
            getFirestore().doc(`_signupAllow/${email}`).get(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error("Sign-up invitation lookup timed out.")), INVITE_LOOKUP_TIMEOUT_MS);
            }),
        ]);
        return invite.exists;
    } finally {
        clearTimeout(timer);
    }
}

export const beforeUserCreated = onBeforeUserCreated({ region: FUNCTIONS_REGION }, async ({ data }) => {
    const verified = data?.emailVerified;
    const email = eligibleSignupEmail(data?.email, verified, true);
    if (email) {
        try {
            if (eligibleSignupEmail(email, verified, await inviteExists(email))) return;
        } catch {
            // Lookup failures and timeouts receive the same refusal as a missing invite.
        }
    }

    warn("Sign-up invitation check refused account creation.");
    throw new HttpsError("permission-denied", "Sign-up is by invitation only.");
});
