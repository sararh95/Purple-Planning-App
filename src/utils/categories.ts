export const EXPENSE_CATEGORIES = {
    needs: [
        'Rent/Mortgage',
        'Utilities',
        'Groceries',
        'Transportation',
        'Insurance',
        'Healthcare',
        'Debt Minimums',
        'Education',
        'Childcare',
        'Home Maintenance'
    ],
    wants: [
        'Dining Out',
        'Entertainment',
        'Shopping',
        'Hobbies',
        'Travel',
        'Subscriptions',
        'Personal Care',
        'Gifts',
        'Electronics'
    ],
    savings: [
        'Emergency Fund',
        'Retirement',
        'Investments',
        'Down Payment',
        'Vacation Fund',
        'New Car Fund'
    ]
};

export const ALL_EXPENSE_CATEGORIES = [
    ...EXPENSE_CATEGORIES.needs,
    ...EXPENSE_CATEGORIES.wants,
    ...EXPENSE_CATEGORIES.savings
];
