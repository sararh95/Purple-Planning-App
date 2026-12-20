import DashboardScreen from '../../src/pages/Dashboard';
import { useCalendarEvents } from '../../src/hooks/useCalendarEvents';
import { upcomingSubscriptionBills } from '../../src/utils/subscriptionMatching';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { TestAuth } from './finance-harness-auth';
import { FinanceProvider, useFinance } from '../../src/context/FinanceContext';
import ManageAccountsModal from '../../src/components/ManageAccountsModal';
import BNPLProviderCard from '../../src/components/BNPLProviderCard';
import LoanRepairCard from '../../src/components/LoanRepairCard';
import AccountMirrorCard from '../../src/components/AccountMirrorCard';
import { budgetDocId } from '../../src/utils/budgetId';
import { AddExpenseModal } from '../../src/components/AddExpenseModal';
import { Toaster } from 'react-hot-toast';
import BudgetScreen from '../../src/pages/Budget';
import PlanningScreen from '../../src/pages/Planning';
import SubscriptionsScreen from '../../src/pages/Subscriptions';
import IncomeScreen from '../../src/pages/Income';
import AddDebtModal from '../../src/components/AddDebtModal';
import ExpensesScreen from '../../src/pages/Expenses';
import SafeToSpendWidget from '../../src/components/dashboard/SafeToSpendWidget';
import SinkingFundsList from '../../src/components/SinkingFundsList';
import GoalsScreen from '../../src/pages/Goals';
import SinkingFundsScreen from '../../src/pages/SinkingFunds';
import DebtCalculator from '../../src/pages/DebtCalculator';
import RecurringConfirmationModal from '../../src/components/RecurringConfirmationModal';

function SubscriptionStatusProbe() {
    const finance = useFinance();
    const result = useCalendarEvents({ transactions: finance.transactions, subscriptions: finance.subscriptions, debts: [], budgets: [], currentDate: new Date(), bnplPlans: [] });
    return <pre data-testid="subscription-status">{JSON.stringify({ stats: result.monthlyStats, events: [...result.eventsByDay.values()].flat(), upcoming: upcomingSubscriptionBills(finance.subscriptions, finance.transactions, new Date()), cash: finance.projectedSafeToSpend })}</pre>;
}

function Probe() {
    const [paymentDone, setPaymentDone] = React.useState(false);
    const [writeResult, setWriteResult] = React.useState('');
    const finance = useFinance();
    (window as any).monthCommands = { close: finance.finalizeMonth, reopen: finance.reopenMonth, draft: finance.saveMonthDraft };
    const params = new URLSearchParams(location.search);
    const mode = params.get('mode');
    return <>
        <Toaster />
        {mode === 'debt-forecast' && !finance.loading && <DebtCalculator />}
        {mode === 'month-close' && <><output data-testid="write-result">{writeResult}</output><button onClick={async () => {
            const closure = { id: '2026-09', isClosed: true, status: 'finalized' as const, dateClosed: '2026-09-30T12:00:00Z', totalSpend: 0, totalLimit: 50, surplus: 50, selectedAction: 'sinking_fund' as const, targetGoalId: 'goal' };
            const results = await Promise.all([finance.finalizeMonth(closure, 'first'), finance.finalizeMonth(closure, 'second')]);
            setWriteResult(JSON.stringify(results));
        }}>Close month twice</button><button onClick={async () => setWriteResult(JSON.stringify(await finance.reopenMonth('2026-09')))}>Reopen month</button></>}
        {mode === 'funds' && !finance.loading && <SinkingFundsList />}
        {mode === 'goals' && !finance.loading && <GoalsScreen />}
        {mode === 'fund-editor' && !finance.loading && <SinkingFundsScreen />}
        {mode === 'goal-commands' && <><output data-testid="write-result">{writeResult}</output><button onClick={async () => {
            const results = await Promise.all([finance.contributeToGoal('goal', 50, 'same'), finance.contributeToGoal('goal', 50, 'same'), finance.contributeToGoal('goal', 25, 'other')]);
            setWriteResult(JSON.stringify(results));
        }}>Retry concurrent goal contributions</button></>}
        <pre data-testid="finance">{JSON.stringify({
            uid: finance.user?.uid ?? null, loading: finance.loading, syncError: finance.syncError,
            accounts: finance.accounts, goals: finance.goals, debts: finance.debts,
            budgets: finance.budgets, transactions: finance.transactions,
            subscriptions: finance.subscriptions, incomeSources: finance.incomeSources,
            sinkingFunds: finance.sinkingFunds, loanAllocations: finance.loanAllocations,
            monthlyClosures: finance.monthlyClosures, plans: finance.allBNPLPlans,
            budgetActive: finance.budgetActive, budgetStrategy: finance.budgetStrategy,
            safeToSpend: finance.projectedSafeToSpend,
            onboardingCompleted: finance.onboardingCompleted,
            recurring: finance.pendingRecurringConfirmations
        })}</pre>
        {mode === 'account' && !finance.loading && <ManageAccountsModal isOpen onClose={() => {}} initialEditId="account" />}
        {mode === 'account-list' && !finance.loading && <ManageAccountsModal isOpen onClose={() => {}} />}
        {mode === 'legacy' && !finance.loading && finance.debts.map(debt => <BNPLProviderCard key={debt.id} debt={debt} />)}
        {mode === 'maintenance' && <><LoanRepairCard /><AccountMirrorCard /></>}
        {mode === 'payment' && <button onClick={async () => { await Promise.all([finance.payBNPLInstallment('provider', 'plan', 'installment'), finance.payBNPLInstallment('provider', 'plan', 'installment')]); setPaymentDone(true); }}>{paymentDone ? 'Payment attempts complete' : 'Retry installment payment'}</button>}
        {mode === 'save' && <>
            <output data-testid="write-result">{writeResult}</output>
            <button onClick={async () => setWriteResult(String(await finance.updateBudget({ ...finance.budgets[0], category: ' RENT ' })))}>Rename to existing category</button>
            <button onClick={async () => setWriteResult(JSON.stringify(await Promise.all([' Food/Dining 10% ', 'food/dining 10%'].map(category => finance.addBudget({ id: budgetDocId(category, '2026-09'), category, month: '2026-09', limit: 50, spent: 0 })))))}>Save normalized budgets concurrently</button>
            <button onClick={async () => { try { setWriteResult(JSON.stringify(await finance.addExpense({ amount: -1, date: '2026-09-01', category: 'Food', description: 'Invalid synthetic expense' }))); } catch { setWriteResult('threw'); } }}>Save invalid expense</button>
            <button onClick={async () => setWriteResult(String(await finance.addBudget({ id: budgetDocId('Food/Dining 10%', '2026-09'), category: 'Food/Dining 10%', month: '2026-09', limit: 50, spent: 0 })))}>Save escaped budget</button>
            <button onClick={async () => { await finance.deleteBudget(finance.budgets[0].id!); setWriteResult('deleted'); }}>Delete escaped budget</button>
        </>}
        {mode === 'recurring-modal' && !finance.loading && <RecurringConfirmationModal />}
        {mode === 'recurring-retry' && <>
            <output data-testid="recurring-result">{writeResult}</output>
            <button onClick={async () => {
                const item = finance.pendingRecurringConfirmations[0];
                if (!item) return;
                const confirm: (id: string, date: string, payer: { kind: 'account' | 'debt'; id: string }) => Promise<void> = finance.confirmRecurringTransaction;
                const checking = { kind: 'account', id: 'checking' } as const;
                const second = params.get('secondPayer') === 'card' ? { kind: 'debt', id: 'card' } as const : checking;
                await Promise.all([confirm(item.subscription.id, item.date, checking), confirm(item.subscription.id, item.date, second)]);
                setWriteResult('complete');
            }}>Confirm recurring twice</button>
        </>}
        {mode === 'dashboard' && !finance.loading && <DashboardScreen />}
        {mode === 'subscription-status'  && !finance.loading && <SubscriptionStatusProbe />}
        {mode === 'subscription-expense' && !finance.loading && <AddExpenseModal allowedTabs={['subscription']} onSave={finance.addExpense} onCancel={() => setWriteResult('closed')} />}
        {mode === 'expense' && !finance.loading && <AddExpenseModal transaction={finance.transactions[0]} onSave={finance.addExpense} onUpdate={finance.updateTransaction} onCancel={() => setWriteResult('closed')} />}
        {mode === 'budget' && !finance.loading && <BudgetScreen />}
        {mode === 'subscriptions' && !finance.loading && <SubscriptionsScreen />}
        {mode === 'planning' && !finance.loading && <PlanningScreen />}
        {mode === 'refund-protection' && <><output data-testid="write-result">{writeResult}</output><button onClick={async () => setWriteResult(String(await finance.deleteTransaction('payment')))}>Delete refunded payment</button></>}
        {mode === 'bnpl-reschedule' && <><output data-testid="write-result">{writeResult}</output>
            <button onClick={async () => { await Promise.all([finance.rescheduleBNPLInstallment('provider', 'plan', 'one', '2026-10-01'), finance.rescheduleBNPLInstallment('provider', 'plan', 'two', '2026-11-01')]); setWriteResult('done'); }}>Move both dates</button>
            <button onClick={async () => { await finance.rescheduleBNPLInstallment('provider', 'plan', 'one', '2026-02-31'); setWriteResult('invalid done'); }}>Move to invalid date</button>
        </>}
        {mode === 'debt-editor' && !finance.loading && <AddDebtModal isOpen editingDebt={finance.debts[0]} onClose={() => setWriteResult('closed')} />}
        {mode === 'bnpl-edit' && <><output data-testid="write-result">{writeResult}</output><button onClick={async () => {
            await finance.updateBNPLPlan('plan', 'provider', { remainingBalance: 100, installments: [
                { id: 'paid', amount: 100, dueDate: '2026-09-01', status: 'paid', paidDate: '2026-09-01' },
                { id: 'pending', amount: 150, dueDate: '2026-10-01', status: 'pending' }
            ] }); setWriteResult('done');
        }}>Edit pending installment amount</button></>}
        {mode === 'income' && !finance.loading && <IncomeScreen />}
        {mode === 'available' && !finance.loading && <><div data-testid="available-widget"><SafeToSpendWidget /></div><ExpensesScreen /></>}
        {mode === 'invoice' && <><button onClick={async () => { await Promise.all([finance.payInvoice('gig', 'invoice', '2026-09-14'), finance.payInvoice('gig', 'invoice', '2026-09-14')]); setPaymentDone(true); }}>{paymentDone ? 'Invoice attempts complete' : 'Retry invoice'}</button><button onClick={() => finance.addInvoice('gig', { amount: 50, description: 'Other invoice', dueDate: '2026-09-15', status: 'pending' })}>Add another invoice</button></>}
        {mode === 'invoice' && <>
            <output data-testid="write-result">{writeResult}</output>
            <button onClick={async () => {
                const invoice = {
                    description: 'Invoice with supplied payment', amount: 50, dueDate: '2026-09-15',
                    status: 'paid' as const, paidAmount: 60, paidDate: '2026-09-14', transactionId: 'stale-payment',
                };
                const saved = await finance.addInvoice('gig', invoice, 'supplied');
                setWriteResult(String(saved));
            }}>Add invoice with supplied payment</button>
        </>}
    </>;
}
createRoot(document.getElementById('root')!).render(<TestAuth><FinanceProvider><MemoryRouter><Probe /></MemoryRouter></FinanceProvider></TestAuth>);
