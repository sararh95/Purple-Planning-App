
/**
 * Calculates the percentage change between a current value and a previous value.
 * @param current The value for the current period.
 * @param previous The value for the previous period.
 * @returns Percentage change relative to the previous magnitude; null for a
 * nonzero value against a zero baseline, and 0 when both values are zero.
 */
export const calculateTrend = (current: number, previous: number): number | null => {
    if (previous === 0) return current === 0 ? 0 : null;
    return ((current - previous) / Math.abs(previous)) * 100;
};

