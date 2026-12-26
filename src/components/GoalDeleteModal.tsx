import { useState } from 'react';
import { useFinance } from '../context/FinanceContext';
import type { Goal } from '../types';
import { goalDeleteQuestion } from '../utils/deleteQuestion';
import ConfirmModal from './modals/ConfirmModal';

/** Goals and Sinking Funds are two pages over the same goals, so they ask the same question. */
export default function GoalDeleteModal({ goal, onClose }: { goal: Goal; onClose: () => void }) {
    const { deleteGoal } = useFinance();
    // The words and the amount stay as they were read. After a refused delete they follow the saved amount.
    const [read, setRead] = useState<Goal | null>(goal);
    const asked = read ?? goal;
    const confirm = async () => {
        const deleted = await deleteGoal(asked.id, asked.savedAmount);
        if (!deleted) setRead(null);
        return deleted;
    };
    return <ConfirmModal isOpen isDestructive {...goalDeleteQuestion(asked)} onClose={onClose} onConfirm={confirm} />;
}
