import React, { useEffect, useLayoutEffect, useId, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/**
 * The one modal shell.
 *
 * Replaces 16 hand-rolled overlays, none of which handled Escape, exposed
 * `role="dialog"`, trapped focus, or restored focus on close — so every dialog
 * in the app was unusable by keyboard and invisible to screen readers as a
 * dialog. The animation classes those overlays carried (`animate-in`,
 * `zoom-in-95`) were dead too: `tailwindcss-animate` is not installed.
 *
 * Behaviour:
 *  - Escape closes the TOPMOST modal only (nested dialogs are common here —
 *    e.g. a confirm inside a form modal).
 *  - Focus moves into the panel on open and returns to the trigger on close.
 *  - Tab / Shift+Tab cycle inside the panel.
 *  - Body scroll locks while any modal is open.
 *  - Rendered through a portal so parent `overflow`/`transform` cannot clip it.
 */

// Tracks nesting order so Escape and scroll-lock behave with stacked dialogs.
const modalStack: string[] = [];

const FOCUSABLE = [
    'a[href]',
    'button:not([disabled])',
    'textarea:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
].join(',');

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

const SIZES: Record<ModalSize, string> = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-2xl'
};

export interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    /** Prevent dismissing a form whose submitted write has not settled. */
    busy?: boolean;
    /** Accessible name for the dialog. Rendered as the header unless `header` is given. */
    title?: string;
    /** Replaces the default header entirely. Supply `title` too so the dialog keeps an accessible name. */
    header?: React.ReactNode;
    /** Sticky footer, typically the action buttons. */
    footer?: React.ReactNode;
    size?: ModalSize;
    /**
     * Render `header` edge-to-edge with no padding, for dialogs whose header is
     * a coloured band rather than plain text. The panel already clips to its
     * radius, so the band picks up the rounded top corners.
     */
    headerBleed?: boolean;
    /** Clicking the backdrop closes. Off for destructive or long forms. */
    closeOnBackdrop?: boolean;
    showCloseButton?: boolean;
    children: React.ReactNode;
    /** Extra classes for the panel. */
    className?: string;
}

export const Modal: React.FC<ModalProps> = ({
    isOpen,
    onClose,
    busy = false,
    title,
    header,
    footer,
    size = 'md',
    headerBleed = false,
    closeOnBackdrop = true,
    showCloseButton = true,
    children,
    className = ''
}) => {
    const panelRef = useRef<HTMLDivElement>(null);
    const previouslyFocused = useRef<HTMLElement | null>(null);
    const titleId = useId();
    const instanceId = useId();
    const dismissRef = useRef({ onClose, busy });

    // Publish committed props before the Escape listener is installed or can resume.
    useLayoutEffect(() => {
        dismissRef.current = { onClose, busy };
    }, [onClose, busy]);

    // Register before paint and before the Escape listener so the topmost check is ready.
    useLayoutEffect(() => {
        if (!isOpen) return;
        modalStack.push(instanceId);
        return () => {
            const i = modalStack.indexOf(instanceId);
            if (i !== -1) modalStack.splice(i, 1);
        };
    }, [isOpen, instanceId]);

    // Lock body scroll while any modal is open.
    useEffect(() => {
        if (!isOpen) return;
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            // Only the last modal to close restores scrolling.
            if (modalStack.length <= 1) document.body.style.overflow = previous;
        };
    }, [isOpen]);

    // Move focus in on open, restore it on close.
    useEffect(() => {
        if (!isOpen) return;
        previouslyFocused.current = document.activeElement as HTMLElement | null;

        // Defer so the panel is mounted and its children measurable.
        const raf = requestAnimationFrame(() => {
            const panel = panelRef.current;
            if (!panel) return;
            const first = panel.querySelector<HTMLElement>(FOCUSABLE);
            (first ?? panel).focus();
        });

        return () => {
            cancelAnimationFrame(raf);
            previouslyFocused.current?.focus?.();
        };
    }, [isOpen]);

    // Listen after inner controls have handled the key, even if a disabled
    // submit button left focus on the body after a refused save (BL-O194).
    useLayoutEffect(() => {
        if (!isOpen) return;
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (modalStack[modalStack.length - 1] !== instanceId) return;
            e.stopPropagation();
            const { onClose, busy } = dismissRef.current;
            if (!busy) onClose();
        };
        document.addEventListener('keydown', handleEscape);
        return () => document.removeEventListener('keydown', handleEscape);
    }, [isOpen, instanceId]);

    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (e.key !== 'Tab') return;

        const panel = panelRef.current;
        if (!panel) return;
        const items: HTMLElement[] = Array.from<HTMLElement>(panel.querySelectorAll(FOCUSABLE))
            .filter(el => el.offsetParent !== null || el === document.activeElement);
        if (items.length === 0) {
            e.preventDefault();
            return;
        }

        const first = items[0];
        const last = items[items.length - 1];

        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    }, []);

    if (!isOpen) return null;

    return createPortal(
        <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-modal-backdrop"
            onMouseDown={closeOnBackdrop ? (e) => {
                // mousedown, not click: a drag that starts inside the panel and
                // releases on the backdrop should not close the dialog.
                if (!busy && e.target === e.currentTarget) onClose();
            } : undefined}
        >
            <div
                ref={panelRef}
                role="dialog"
                aria-modal="true"
                aria-busy={busy || undefined}
                // A custom `header` replaces the default <h2 id={titleId}>, so
                // pointing aria-labelledby at that id would dangle. Name the
                // dialog directly in that case.
                aria-labelledby={!header && title ? titleId : undefined}
                aria-label={header && title ? title : undefined}
                tabIndex={-1}
                onKeyDown={handleKeyDown}
                className={`w-full ${SIZES[size]} max-h-[90vh] flex flex-col overflow-hidden outline-none rounded-3xl border border-gray-200 dark:border-purple-500/20 bg-white dark:bg-[var(--color-background-surface)] shadow-2xl shadow-purple-900/20 dark:shadow-purple-900/30 animate-modal-panel ${className}`}
            >
                {(header || title || showCloseButton) && (
                    <div className={`relative shrink-0 ${headerBleed ? '' : 'flex items-start justify-between gap-4 p-6 pb-4'}`}>
                        {header ?? (
                            title && (
                                <h2
                                    id={titleId}
                                    className="text-xl font-bold text-[var(--color-text-main)]"
                                >
                                    {title}
                                </h2>
                            )
                        )}
                        {showCloseButton && (
                            <button
                                type="button"
                                onClick={onClose}
                                disabled={busy}
                                aria-label="Close dialog"
                                className={`shrink-0 p-1.5 rounded-lg transition-colors ${headerBleed
                                    ? 'absolute top-4 right-4 text-white/80 hover:text-white hover:bg-white/15'
                                    : 'ml-auto text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] hover:bg-black/5 dark:hover:bg-white/10'}`}
                            >
                                <X size={20} />
                            </button>
                        )}
                    </div>
                )}

                <div className={`overflow-y-auto grow custom-scrollbar ${headerBleed ? 'p-6' : 'px-6 pb-6'}`}>
                    {children}
                </div>

                {footer && (
                    <div className="px-6 py-4 border-t border-gray-200 dark:border-white/10 shrink-0">
                        {footer}
                    </div>
                )}
            </div>
        </div>,
        document.body
    );
};

export default Modal;
