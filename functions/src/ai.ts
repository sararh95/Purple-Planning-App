import * as admin from "firebase-admin";
import { onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { FieldValue } from "firebase-admin/firestore";
import { geminiApiKey, generate, parseModelJson, assertAIEnabled, FUNCTIONS_REGION } from "./genai";

// pdf-parse v2 exports a class, not a callable function. The old code did
// `const pdfParse = require("pdf-parse"); await pdfParse(buffer)` against
// "^2.4.5", which throws `pdfParse is not a function` on every PDF upload.
import { PDFParse } from "pdf-parse";

// ─────────────────────────────────────────────────────────────────────────────
// Shared helpers
// ─────────────────────────────────────────────────────────────────────────────

const CALLABLE_OPTS = {
    region: FUNCTIONS_REGION,
    secrets: [geminiApiKey],
    cors: true
};

function requireAuth(request: CallableRequest): string {
    if (!request.auth) {
        throw new HttpsError("unauthenticated", "You must be signed in.");
    }
    return request.auth.uid;
}

/**
 * Daily rate limit, now applied to EVERY Gemini-backed callable (the old code
 * only limited statement parsing; insights/chat/categorize were unmetered).
 * The counter doc is server-only — enforced by the new firestore.rules.
 */
async function enforceDailyLimit(userId: string, kind: string, limit: number): Promise<void> {
    const today = new Date().toISOString().split("T")[0];
    const usageRef = admin.firestore().doc(`users/${userId}/usage/${kind}`);

    await admin.firestore().runTransaction(async (t) => {
        const snap = await t.get(usageRef);
        const data = snap.data();
        const count = data?.lastReset === today ? (data?.dailyCount || 0) : 0;

        if (count >= limit) {
            throw new HttpsError(
                "resource-exhausted",
                `Daily limit reached (${limit}/day). Please try again tomorrow.`
            );
        }

        t.set(usageRef, {
            dailyCount: count + 1,
            lastReset: today,
            lastUsed: FieldValue.serverTimestamp()
        }, { merge: true });
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Financial insights
//    NOTE: keep the exported name generateFinancialInsightsCall so the client
//    keeps working; the old onRequest stub `generateFinancialInsights` (which
//    only returned a 400) is deleted, not ported.
// ─────────────────────────────────────────────────────────────────────────────

export const generateFinancialInsightsCall = onCall(CALLABLE_OPTS, async (request) => {
    // Kill switch first: do not authenticate or spend the user's daily
    // quota on a feature that is switched off. See genai.ts.
    assertAIEnabled();
    const userId = requireAuth(request);
    await enforceDailyLimit(userId, "insights", 20);

    const { transactions, subscriptions, goals } = request.data ?? {};

    const prompt = `
Act as a senior financial advisor. Analyze the following user financial data (JSON).
Return a JSON array of 'Insight' objects with this schema:
{
  "type": "warning" | "opportunity" | "kudos",
  "title": string,
  "message": string (short, actionable),
  "score": number (1-100 relevance)
}

DATA:
Transactions: ${JSON.stringify(transactions?.slice(0, 50) ?? [])}
Subscriptions: ${JSON.stringify(subscriptions ?? [])}
Goals: ${JSON.stringify(goals ?? [])}

Focus on:
1. Recurring charges that could be cancelled (Opportunities).
2. High spending categories (Warnings).
3. Progress on goals (Kudos).

Return ONLY valid JSON.`;

    try {
        return parseModelJson(await generate(prompt, { json: true }));
    } catch (error) {
        console.error("[insights] Gemini error:", error);
        throw new HttpsError("internal", "Insight generation failed. Please try again.");
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Financial chat
// ─────────────────────────────────────────────────────────────────────────────

export const chatWithFinancialAI = onCall(CALLABLE_OPTS, async (request) => {
    // Kill switch first: do not authenticate or spend the user's daily
    // quota on a feature that is switched off. See genai.ts.
    assertAIEnabled();
    const userId = requireAuth(request);
    await enforceDailyLimit(userId, "chat", 50);

    const { message, contextData } = request.data ?? {};
    if (typeof message !== "string" || !message.trim()) {
        throw new HttpsError("invalid-argument", "A message is required.");
    }

    const systemPrompt = `
You are a helpful personal-finance assistant inside the Purple Planning app.

GUIDELINES:
- Be concise but helpful. Use bullet points where appropriate.
- If asked about predictions or advice, provide general guidance and clearly
  state it's not professional financial advice.

GUARDRAILS:
- NEVER recommend specific stocks, crypto, or securities.
- NEVER provide tax advice. Suggest consulting a CPA if asked.
- If you don't have enough data to answer, say so politely.

USER'S FINANCIAL DATA (for context):
${JSON.stringify(contextData ?? {}, null, 2)}

Respond in a conversational, supportive tone. Today's date is ${new Date().toISOString().split("T")[0]}.`;

    try {
        // The old code opened a chat with empty history for every call, so a
        // plain generateContent with the combined prompt is equivalent.
        const reply = await generate(
            `${systemPrompt}\n\nUser: ${message.trim()}`,
            { maxOutputTokens: 1024 }
        );
        return { reply };
    } catch (error) {
        console.error("[chat] Gemini error:", error);
        throw new HttpsError("internal", "AI chat failed. Please try again.");
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Transaction categorization
// ─────────────────────────────────────────────────────────────────────────────

export const categorizeTransactions = onCall(CALLABLE_OPTS, async (request) => {
    // Kill switch first: do not authenticate or spend the user's daily
    // quota on a feature that is switched off. See genai.ts.
    assertAIEnabled();
    const userId = requireAuth(request);
    await enforceDailyLimit(userId, "categorize", 30);

    const { transactions } = request.data ?? {};
    if (!Array.isArray(transactions) || transactions.length === 0) {
        throw new HttpsError("invalid-argument", "transactions must be a non-empty array.");
    }

    const prompt = `
Act as a budgeting assistant. Categorize these transactions based on their description.
Transactions: ${JSON.stringify(transactions)}

Return ONLY a JSON object mapping Transaction ID to categorization details:
{
  "<transactionId>": {
    "category": "String (e.g. Dining Out, Groceries, Rent, Salary, etc.)",
    "type": "need" | "want" | "savings",
    "confidence": number (0-1),
    "reason": "Short explanation"
  }
}

Rules:
- Use standard categories where possible (Groceries, Dining Out, Transportation, Utilities, Rent, etc).
- Infer 'type' (Need vs Want) based on common sense (Netflix is a Want, Rent is a Need).
- If completely unknown, use "Uncategorized" with low confidence.`;

    try {
        return parseModelJson(await generate(prompt, { json: true }));
    } catch (error) {
        console.error("[categorize] Gemini error:", error);
        throw new HttpsError("internal", "Categorization failed");
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Bank-statement parsing
// ─────────────────────────────────────────────────────────────────────────────

interface ParsedTransaction {
    date: string;
    description: string;
    amount: number;
    type: "income" | "expense" | "transfer";
    category: string;
    confidence?: number;
    isSelected: boolean;
    isDuplicate: boolean;
}

const STATEMENT_PROMPT = `
You are a financial transaction parser. Extract all transactions from this bank statement.

CRITICAL: Identify TRANSFERS separately from income and expenses.

TRANSFER INDICATORS:
- Transfer keywords: "Transfer", "Xfer", "Trnsfr", "ACH Transfer", "Wire Transfer", "Online Transfer"
- Peer-to-peer: "Zelle", "Venmo", "Cash App", "PayPal", "Apple Cash"
- Savings movements: "Savings Transfer", "Internal Transfer", "Deposit to Savings", "Withdrawal from Savings", "Transfer to/from Savings"
- Account-to-account: "Transfer between accounts", "Move to", "Move from"

TRANSACTION TYPES:
- "income": Money received from external sources (salary, freelance, refunds, gifts)
- "expense": Money paid to external parties (purchases, bills, subscriptions)
- "transfer": Money moved between your own accounts or sent to others (NOT income or expense)

IMPORTANT: Return ONLY a valid JSON array, nothing else.

Categories: Groceries, Dining Out, Transportation, Utilities, Entertainment, Shopping, Healthcare, Rent & Housing, Salary, Freelance, Investment, Transfer - Internal, Transfer - External, Other.

Each element:
{
  "date": "YYYY-MM-DD",
  "description": "...",
  "amount": number (positive, absolute value),
  "type": "income" | "expense" | "transfer",
  "category": "...",
  "confidence": number (0.0-1.0)
}

Rules:
1. Transfer keywords or peer-to-peer services → type="transfer".
2. Savings account movements → type="transfer", category="Transfer - Internal".
3. Zelle/Venmo/PayPal sent to others → type="transfer", category="Transfer - External".
4. Only classify as "income" if it's clearly money earned (paycheck, freelance payment, refund).
5. Only classify as "expense" if it's clearly money spent on goods/services.
6. confidence: 1.0 for obvious cases, 0.5-0.8 for ambiguous ones.`;

export const parseBankStatement = onCall({
    ...CALLABLE_OPTS,
    timeoutSeconds: 300,
    memory: "1GiB" as const
}, async (request) => {
    // Kill switch first: do not authenticate or spend the user's daily
    // quota on a feature that is switched off. See genai.ts.
    assertAIEnabled();
    const userId = requireAuth(request);
    await enforceDailyLimit(userId, "ai", 10); // same doc/limit as before

    const { storagePath, mimeType } = request.data ?? {};
    if (typeof storagePath !== "string" || !storagePath) {
        throw new HttpsError("invalid-argument", "Storage path is required");
    }
    // Never trust a client-supplied path blindly — pin it to the caller's own
    // upload folder so one user can't point the parser at another's file.
    if (!storagePath.startsWith(`user-uploads/${userId}/`)) {
        throw new HttpsError("permission-denied", "Invalid storage path.");
    }

    try {
        const bucket = admin.storage().bucket();
        const [fileBuffer] = await bucket.file(storagePath).download();

        // ── PDF path: extract text, try fast path, else Gemini on text ──────
        if (mimeType === "application/pdf") {
            const parser = new PDFParse({ data: new Uint8Array(fileBuffer) });
            let text = "";
            try {
                const result = await parser.getText();
                text = result.text ?? "";
            } finally {
                await parser.destroy?.();
            }

            const fastPath = tryFastPath(text);
            if (fastPath && fastPath.length > 0) {
                return { transactions: fastPath };
            }

            const raw = await generate(
                `${STATEMENT_PROMPT}\n\nBank Statement Text:\n${text.substring(0, 100000)}`,
                { json: true }
            );
            return { transactions: finalize(parseModelJson<any[]>(raw)) };
        }

        // ── Image path: send the image itself to Gemini ─────────────────────
        if (typeof mimeType === "string" && mimeType.startsWith("image/")) {
            const raw = await generate([{
                role: "user",
                parts: [
                    { text: STATEMENT_PROMPT },
                    { inlineData: { mimeType, data: fileBuffer.toString("base64") } }
                ]
            }], { json: true });
            return { transactions: finalize(parseModelJson<any[]>(raw)) };
        }

        // Storage rules only admit pdf|image/*, so anything else never got
        // uploaded — but fail loudly instead of mysteriously.
        throw new HttpsError(
            "invalid-argument",
            "Unsupported file type. Please upload a PDF or an image of the statement."
        );
    } catch (error: any) {
        if (error instanceof HttpsError) throw error;
        console.error("[parseBankStatement] error:", error);
        throw new HttpsError("internal", "Failed to parse the statement. Please try again.");
    }
});

/** Normalize Gemini output into the client's ParsedTransaction shape. */
function finalize(raw: any[]): ParsedTransaction[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter(t => t && typeof t.amount === "number" && t.date && t.description)
        .map(t => ({
            date: String(t.date),
            description: String(t.description),
            amount: Math.abs(Number(t.amount)),
            type: t.type === "income" || t.type === "transfer" ? t.type : "expense",
            category: typeof t.category === "string" ? t.category : "Other",
            confidence: typeof t.confidence === "number" ? t.confidence : undefined,
            isSelected: t.type !== "transfer", // auto-deselect transfers (original behavior)
            isDuplicate: false
        }));
}

/**
 * Fast path for the NotebookLM-style export table (headers:
 * statement_month transaction_date description amount direction currency …).
 * Parser logic ported verbatim from the original implementation.
 * Returns null when the file doesn't match, so we fall through to Gemini.
 */
function tryFastPath(text: string): ParsedTransaction[] | null {
    const required = ["statement_month", "transaction_date", "description", "amount", "direction"];
    const lower = text.toLowerCase();
    if (!required.every(h => lower.includes(h))) return null;

    const lines = text.split('\n');
    const transactions: ParsedTransaction[] = [];

    // Expected row: "2025-11 2025-11-07 Description... 1168.02 debit USD ..."
    const dateRegex = /^\d{4}-\d{2}\s+(\d{4}-\d{2}-\d{2})/; // capture transaction_date

    for (const line of lines) {
        const match = line.trim().match(dateRegex);
        if (!match) continue;
        try {
            const date = match[1];
            const amountMatch = line.match(/(\d+\.\d{2})\s+(debit|credit)/i);
            if (!amountMatch) continue;

            const amountVal = parseFloat(amountMatch[1]);
            const direction = amountMatch[2].toLowerCase();
            const type: ParsedTransaction["type"] = direction === 'credit' ? 'income' : 'expense';

            const dateEndIndex = line.indexOf(date) + date.length;
            const amountStartIndex = line.indexOf(amountMatch[0]);
            let description = line.substring(dateEndIndex, amountStartIndex).trim();
            if (!description) description = "Unknown Transaction";

            transactions.push({
                date,
                description,
                amount: Math.abs(amountVal),
                type,
                category: "Other", // fast path doesn't categorize
                isSelected: true,
                isDuplicate: false
            });
        } catch {
            // continue to next line
        }
    }
    return transactions.length > 0 ? transactions : null;
}
