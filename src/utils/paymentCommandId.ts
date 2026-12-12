export async function bnplPaymentId(debtId: string, planId: string, installmentId: string): Promise<string> {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([debtId, planId, installmentId])));
    return 'bnpl_' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * One stable id per refund destination (B6, `BL-O145`), so a retried refund
 * cannot write a part twice. No destination, a refund that moves no money,
 * keeps the id every refund had before.
 */
export async function bnplRefundId(debtId: string, planId: string, destination = ''): Promise<string> {
    return (await bnplPaymentId(debtId, planId, destination ? `refund:${destination}` : 'refund')).replace('bnpl_', 'bnpl_refund_');
}
