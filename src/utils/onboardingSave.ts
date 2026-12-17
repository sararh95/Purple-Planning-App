export type SaveResult = { label: string; ok: boolean };

export function failedSteps(results: readonly SaveResult[]): string[] {
    return [...new Set(results.filter(result => !result.ok).map(result => result.label))];
}

export function saveProblemMessage(failed: readonly string[], anyOtherSaved: boolean): string {
    if (failed.length === 0) return '';

    const last = failed[failed.length - 1];
    const items = failed.length > 4
        ? `${failed.slice(0, 4).join(', ')} and ${failed.length - 4} more`
        : failed.length === 1 ? last : `${failed.slice(0, -1).join(', ')} and ${last}`;
    const saved = anyOtherSaved ? ' Your other items were saved.' : '';
    return `We could not save ${items}.${saved} Press Go to Dashboard to try again.`;
}
