import React, { useState, useMemo, useRef } from 'react';
import { useFinance } from '../../context/FinanceContext';
import { formatCurrency } from '../../utils';
import { getCurrentMonthId } from '../../utils/dateUtils';
import { loanAllocationPlan } from '../../utils/loanAllocation';

const LoanAllocator: React.FC = () => {
    const { debts, addLoanAllocation, loanAllocations, transactions } = useFinance();

    // Local state
    const [selectedDebtId, setSelectedDebtId] = useState('');
    const [allocationAmount, setAllocationAmount] = useState<string | undefined>();
    const [isSaving, setIsSaving] = useState(false);
    const saving = useRef(false);
    const [startMonth, setStartMonth] = useState(() => getCurrentMonthId()); // YYYY-MM
    const [endMonth, setEndMonth] = useState(() => {
        const today = new Date();
        const d = new Date(today.getFullYear(), today.getMonth() + 3, 1);
        // Format as YYYY-MM in local timezone
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    });

    // Computed
    const studentLoans = useMemo(() =>
        debts.filter(d => d.type === 'student_loan' || d.studentLoanDetails),
        [debts]);

    const selectedLoan = useMemo(() =>
        studentLoans.find(d => d.id === selectedDebtId),
        [studentLoans, selectedDebtId]);

    const plan = selectedLoan ? loanAllocationPlan(selectedLoan, transactions, startMonth, endMonth,
        allocationAmount === undefined ? undefined : Number(allocationAmount)) : null;

    const handleAllocate = async () => {
        if (!selectedLoan || !plan || plan.error || saving.current) return;
        saving.current = true;
        setIsSaving(true);
        try {
            const saved = await addLoanAllocation({
                debtId: selectedLoan.id, startMonth, endMonth,
                totalAmount: plan.amount,
                monthlyAmount: plan.monthlyAmount, lastMonthAmount: plan.lastMonthAmount,
                description: `${selectedLoan.name} Disbursement`
            });
            if (saved) {
                setSelectedDebtId('');
                setAllocationAmount(undefined);
            }
        } finally {
            saving.current = false;
            setIsSaving(false);
        }
    };

    if (studentLoans.length === 0) {
        return (
            <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)] text-center">
                <p className="text-[var(--color-text-muted)] text-sm mb-2">No Student Loans found.</p>
                <p className="text-xs text-[var(--color-text-muted)]">Add a Student Loan in the Debt Manager to start allocating funds.</p>
            </div>
        );
    }

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
            <div className="flex items-center gap-3 mb-6">
                <div className="size-10 rounded-lg bg-blue-500/10 text-blue-500 flex items-center justify-center">
                    <span className="material-symbols-outlined">school</span>
                </div>
                <div>
                    <h3 className="font-bold text-base text-[var(--color-text-main)]">Student Loan Allocator</h3>
                    <p className="text-xs text-[var(--color-text-muted)]">Smooth out your disbursement over the semester.</p>
                </div>
            </div>

            <div className="space-y-4">
                {/* 1. Select Loan */}
                <div>
                    <label className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Select Loan</label>
                    <select
                        value={selectedDebtId}
                        onChange={(e) => { setSelectedDebtId(e.target.value); setAllocationAmount(undefined); }}
                        disabled={isSaving}
                        className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                    >
                        <option value="">-- Choose a Loan --</option>
                        {studentLoans.map(loan => (
                            <option key={loan.id} value={loan.id}>{loan.name} - {formatCurrency(loan.balance)}</option>
                        ))}
                    </select>
                </div>

                {selectedLoan && plan && (
                    <div className="animate-fade-in space-y-4">
                        {/* 2. Select Period */}
                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label htmlFor="loan-start-month" className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Start Month</label>
                                <input
                                    id="loan-start-month"
                                    type="month"
                                    disabled={isSaving}
                                    value={startMonth}
                                    onChange={(e) => setStartMonth(e.target.value)}
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                />
                            </div>
                            <div>
                                <label htmlFor="loan-end-month" className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">End Month</label>
                                <input
                                    id="loan-end-month"
                                    type="month"
                                    disabled={isSaving}
                                    value={endMonth}
                                    onChange={(e) => setEndMonth(e.target.value)}
                                    className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)] focus:border-primary focus:outline-none"
                                />
                            </div>
                        </div>

                        <div>
                            <label htmlFor="loan-allocation-amount" className="block text-xs font-bold text-[var(--color-text-muted)] mb-2 uppercase">Amount to allocate</label>
                            <input id="loan-allocation-amount" type="number" min="0.01" max={plan.remaining} step="0.01"
                                value={allocationAmount ?? plan.remaining} disabled={isSaving || plan.remaining === 0}
                                onChange={e => setAllocationAmount(e.target.value)}
                                className="w-full px-4 py-3 rounded-xl bg-[var(--color-background-light)] border border-[var(--color-surface-border)] text-[var(--color-text-main)]" />
                        </div>

                        {/* 3. Preview Calculation */}
                        <div className="p-4 rounded-xl bg-blue-500/5 border border-blue-500/20 mt-4">
                            <h4 className="text-xs font-bold text-blue-500 mb-4 uppercase">Allocation Plan</h4>

                            <div className="flex justify-between items-center mb-2">
                                <span className="text-xs text-[var(--color-text-muted)]">Total Disbursement</span>
                                <span className="text-sm font-bold text-[var(--color-text-main)]">{formatCurrency(selectedLoan.studentLoanDetails?.originalPrincipal ?? selectedLoan.balance)}</span>
                            </div>

                            {selectedLoan.studentLoanDetails?.originationFee && (
                                <div className="flex justify-between items-center mb-2">
                                    <span className="text-xs text-[var(--color-text-muted)]">Origination Fee</span>
                                    <span className="text-sm font-bold text-red-500">-{formatCurrency(selectedLoan.studentLoanDetails.originationFee)}</span>
                                </div>
                            )}

                            <div className="flex justify-between items-center mb-4">
                                <span className="text-xs text-[var(--color-text-muted)]">Left to allocate</span>
                                <span className="text-sm font-bold text-[var(--color-text-main)]">{formatCurrency(plan.remaining)}</span>
                            </div>
                            <div className="flex justify-between items-center mb-4">
                                <span className="text-xs text-[var(--color-text-muted)]">Duration</span>
                                <span className="text-sm font-bold text-[var(--color-text-main)]">{plan.monthsCount} Months</span>
                            </div>

                            <div className="h-px bg-blue-500/20 mb-4"></div>

                            <div className="flex justify-between items-center">
                                <span className="text-xs font-bold text-blue-500 uppercase">Monthly Stipend</span>
                                <span className="text-xl font-bold text-blue-600">{formatCurrency(plan.monthlyAmount)}/mo</span>
                            </div>
                            {plan.lastMonthAmount !== plan.monthlyAmount && !plan.error && (
                                <p className="text-xs text-[var(--color-text-muted)] mt-2">Final month: {formatCurrency(plan.lastMonthAmount)} so the months add up exactly.</p>
                            )}
                            <p className="text-[10px] text-[var(--color-text-muted)] mt-2 text-right">
                                This amount will be added to your budget as income for the selected months.
                            </p>
                        </div>

                        {plan.error && <p role="status" className="text-sm text-[var(--color-text-muted)]">{plan.error}</p>}
                        <button
                            onClick={handleAllocate}
                            disabled={isSaving || !!plan.error}
                            className="w-full py-3 rounded-xl bg-blue-500 hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold transition-colors shadow-lg shadow-blue-500/25"
                        >
                            Confirm Allocation
                        </button>
                    </div>
                )}
            </div>

            {/* Active Allocations List */}
            {loanAllocations.length > 0 && (
                <div className="mt-8 pt-6 border-t border-[var(--color-surface-border)]">
                    <h4 className="text-xs font-bold text-[var(--color-text-muted)] uppercase mb-4">Active Allocations</h4>
                    <div className="space-y-3">
                        {loanAllocations.map(alloc => (
                            <div key={alloc.id} className="p-3 rounded-xl border border-[var(--color-surface-border)] bg-[var(--color-background-light)] flex justify-between items-center">
                                <div>
                                    <div className="font-bold text-sm text-[var(--color-text-main)]">{alloc.description}</div>
                                    <div className="text-xs text-[var(--color-text-muted)]">
                                        {alloc.startMonth} → {alloc.endMonth} · {formatCurrency(alloc.monthlyAmount)}/mo
                                    </div>
                                </div>
                                <div className="size-8 rounded-full bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
                                    <span className="material-symbols-outlined text-[16px]">check</span>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};

export default LoanAllocator;
