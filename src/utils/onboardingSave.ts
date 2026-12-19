import { accountSchema, debtSchema } from '../schemas/finance.schemas';
import type { Account, Debt } from '../types';

type SaveKind = 'account' | 'card' | 'goal';
export type CorrectionField = 'name' | 'balance' | 'apr' | 'limit';
type FieldReason = { field: CorrectionField; sentence: string };
export type SaveResult = { label: string; ok: boolean; id?: string; kind?: SaveKind };
export type SaveFailure = { label: string; id: string; kind: SaveKind } & Partial<FieldReason>;

export function failedSteps(results: readonly SaveResult[]): string[] {
    return [...new Set(results.filter(result => !result.ok).map(result => result.label))];
}

export function saveProblemMessage(failed: readonly string[], anyOtherSaved: boolean): string {
    if (failed.length === 0) return '';

    const items = failed.length > 4
        ? `${failed.slice(0, 4).join(', ')} and ${failed.length - 4} more`
        : joinLabels(failed);
    return retryMessage(items, '', anyOtherSaved);
}

function joinLabels(labels: readonly string[]): string {
    if (labels.length === 1) return labels[0];
    return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

function retryMessage(items: string, reasons: string, anyOtherSaved: boolean): string {
    const saved = anyOtherSaved ? ' Your other items were saved.' : '';
    return `We could not save ${items}.${reasons}${saved} Press Go to Dashboard to try again.`;
}

export function saveFailureLabels(failures: readonly { label: string }[]): string[] {
    const totals = new Map<string, number>();
    const occurrences = new Map<string, number>();
    for (const { label } of failures) {
        totals.set(label, (totals.get(label) ?? 0) + 1);
    }
    return failures.map(({ label }) => {
        const total = totals.get(label) ?? 1;
        if (total === 1) return label;
        const occurrence = (occurrences.get(label) ?? 0) + 1;
        occurrences.set(label, occurrence);
        return `${label} (${occurrence} of ${total})`;
    });
}

export function saveItemProblemMessage(failures: readonly { label: string; sentence?: string }[], anyOtherSaved: boolean): string {
    if (failures.length === 0) return '';

    const labels = saveFailureLabels(failures);
    const reasons = failures.map(({ sentence }, index) => {
        if (!sentence) return '';
        return failures.length === 1 ? ` ${sentence}` : ` ${labels[index]}: ${sentence}`;
    }).join('');
    return retryMessage(joinLabels(labels), reasons, anyOtherSaved);
}

export function buildCardPayload(card: Account): Debt {
    // The form collects how much is owed. Use the positive magnitude for debts.
    const balance = Math.abs(card.balance);
    return {
        id: card.id,
        name: card.name,
        balance,
        rate: card.apr ?? 0,
        // Onboarding has no minimum-payment field. Use 2% with a $25 floor.
        minPayment: Math.max(25, Math.round(balance * 0.02 * 100) / 100),
        dueDate: 15,
        type: 'credit_card',
        creditLimit: card.limit
    };
}

export function saveFailureReason(kind: 'account' | 'card', item: Account | Debt): FieldReason | null {
    const parsed = kind === 'account' ? accountSchema.safeParse(item) : debtSchema.safeParse(item);
    if (parsed.success) return null;

    const { path, code } = parsed.error.issues[0];
    const field = path[0];
    if (field === 'name' && code === 'too_small') {
        return { field: 'name', sentence: 'The name cannot be empty.' };
    }
    if (kind === 'account' && field === 'name' && code === 'too_big') {
        return { field: 'name', sentence: 'The name can be at most 50 letters.' };
    }
    if (field === 'balance' && code === 'invalid_type') {
        return { field: 'balance', sentence: 'The balance must be a number.' };
    }
    if (field === (kind === 'card' ? 'rate' : 'apr')) {
        if (code === 'invalid_type') {
            return { field: 'apr', sentence: 'The interest rate must be a number.' };
        }
        if (kind === 'card' && (code === 'too_small' || code === 'too_big')) {
            return { field: 'apr', sentence: 'The interest rate must be between 0 and 100.' };
        }
    }
    if (field === (kind === 'card' ? 'creditLimit' : 'limit') && code === 'invalid_type') {
        return { field: 'limit', sentence: 'The credit limit must be a number.' };
    }
    return null;
}
