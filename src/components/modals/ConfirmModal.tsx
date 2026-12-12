import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Modal from './Modal';

interface ConfirmModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void | boolean | Promise<void | boolean>;
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    isDestructive?: boolean;
    confirmDisabled?: boolean;
}

const ConfirmModal: React.FC<ConfirmModalProps> = ({
    isOpen,
    onClose,
    onConfirm,
    title,
    message,
    confirmText = "Confirm",
    cancelText = "Cancel",
    isDestructive = false,
    confirmDisabled = false
}) => {
    const [pending, setPending] = useState(false);
    return (
    <Modal
        isOpen={isOpen}
        onClose={onClose}
        busy={pending}
        title={title}
        size="md"
        // A destructive confirm should not be dismissable by a stray click.
        closeOnBackdrop={!isDestructive}
        showCloseButton={false}
        header={
            <div className="flex items-start gap-4">
                <div className={`p-3 rounded-full shrink-0 ${isDestructive
                    ? 'bg-red-100 text-red-600 dark:bg-red-500/20 dark:text-red-400'
                    : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'}`}
                >
                    <AlertTriangle size={24} />
                </div>
                <h2 className="text-lg font-bold text-[var(--color-text-main)] pt-2">
                    {title}
                </h2>
            </div>
        }
        footer={
            <div className="flex justify-end gap-3">
                <button
                    type="button"
                    onClick={onClose}
                    disabled={pending}
                    className="px-4 py-2 text-sm font-medium text-[var(--color-text-main)] hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors"
                >
                    {cancelText}
                </button>
                <button
                    type="button"
                    disabled={pending || confirmDisabled}
                    onClick={async () => {
                        if (pending || confirmDisabled) return;
                        setPending(true);
                        try {
                            if (await onConfirm() !== false) onClose();
                        } finally { setPending(false); }
                    }}
                    className={`px-4 py-2 text-sm font-bold text-white rounded-lg shadow-sm transition-all ${isDestructive
                        ? 'bg-red-500 hover:bg-red-600 shadow-red-500/20'
                        : 'bg-primary hover:bg-primary-dark shadow-primary/20'
                        }`}
                >
                    {pending ? 'Waiting for confirmation…' : confirmText}
                </button>
            </div>
        }
    >
        <p className="text-sm text-[var(--color-text-muted)] leading-relaxed">
            {message}
        </p>
    </Modal>
    );
};

export default ConfirmModal;
