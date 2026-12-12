export const formatCurrency = (value: number): string => {
    return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
    }).format(value);
};

/** Budget rows keep whole dollars compact, and show both digits when cents exist. */
export const formatBudgetCurrency = (value: number): string => new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 2,
    minimumFractionDigits: Math.round(value * 100) % 100 === 0 ? 0 : 2,
}).format(Math.round(value * 100) === 0 ? 0 : value);
