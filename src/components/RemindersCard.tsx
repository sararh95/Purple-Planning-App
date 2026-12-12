import React, { useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { doc, setDoc, deleteDoc } from 'firebase/firestore';
import { db, functions } from '../config/firebase';
import { useAuth } from '../context/AuthContext';
import { Bell, BellOff, Send } from 'lucide-react';
import toast from 'react-hot-toast';

// Public half of the VAPID pair — must match functions/src/reminders.ts.
const VAPID_PUBLIC_KEY =
    'BAAVMwdTbwuKEiHznWJBNXzoupLdbSS4TzTenxKNsnsCUuOI8p6KyTq-dScJX2MzXaJGyaBQzm1gppLvsx4J77A';

const urlBase64ToUint8Array = (base64: string): Uint8Array<ArrayBuffer> => {
    const padding = '='.repeat((4 - (base64.length % 4)) % 4);
    const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
    const arr = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
};

/** Stable doc id per browser endpoint so re-subscribes overwrite, not duplicate. */
const endpointId = (endpoint: string): string => {
    let h = 0;
    for (let i = 0; i < endpoint.length; i++) h = (h * 31 + endpoint.charCodeAt(i)) | 0;
    return `sub_${Math.abs(h)}`;
};

/**
 * Bill reminders opt-in (Phase 4): daily 8am push with upcoming subscription
 * renewals and debt due dates for the next 3 days. Web Push — works in
 * Chrome/Edge/Firefox, and on iPhone when the app is installed to the home
 * screen.
 */
const RemindersCard: React.FC = () => {
    const { user } = useAuth();
    const [supported] = useState(() => 'serviceWorker' in navigator && 'PushManager' in window);
    const [enabled, setEnabled] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!supported) return;
        navigator.serviceWorker.ready
            .then(reg => reg.pushManager.getSubscription())
            .then(sub => setEnabled(!!sub))
            .catch(() => { /* not ready yet — leave disabled */ });
    }, [supported]);

    const enable = async () => {
        if (!user) return;
        setBusy(true);
        try {
            const permission = await Notification.requestPermission();
            if (permission !== 'granted') {
                toast.error('Notifications are blocked for this site — allow them in your browser settings.');
                return;
            }
            const reg = await navigator.serviceWorker.ready;
            const sub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
            });
            await setDoc(doc(db, 'users', user.uid, 'pushSubs', endpointId(sub.endpoint)), {
                subscription: sub.toJSON(),
                userAgent: navigator.userAgent.slice(0, 120),
                createdAt: new Date().toISOString()
            });
            setEnabled(true);
            toast.success('Bill reminders on! Daily check at 8:00 AM.');
        } catch (err) {
            if (import.meta.env.DEV) console.error('Reminder subscribe failed', err);
            toast.error('Could not enable reminders on this browser.');
        } finally {
            setBusy(false);
        }
    };

    const disable = async () => {
        if (!user) return;
        setBusy(true);
        try {
            const reg = await navigator.serviceWorker.ready;
            const sub = await reg.pushManager.getSubscription();
            if (sub) {
                await deleteDoc(doc(db, 'users', user.uid, 'pushSubs', endpointId(sub.endpoint)));
                await sub.unsubscribe();
            }
            setEnabled(false);
            toast('Bill reminders off.');
        } catch (err) {
            if (import.meta.env.DEV) console.error('Reminder unsubscribe failed', err);
            toast.error('Could not disable reminders.');
        } finally {
            setBusy(false);
        }
    };

    const sendTest = async () => {
        setBusy(true);
        try {
            await httpsCallable(functions, 'sendTestReminder')();
            toast.success('Test sent — check your notifications!');
        } catch (err) {
            if (import.meta.env.DEV) console.error('Test reminder failed', err);
            toast.error('Test failed — try re-enabling reminders.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="p-6 rounded-2xl bg-[var(--color-background-surface)] border border-[var(--color-surface-border)]">
            <h3 className="text-lg font-bold text-[var(--color-text-main)] mb-1 flex items-center gap-2">
                <Bell size={18} /> Bill Reminders
            </h3>
            <p className="text-sm text-[var(--color-text-muted)] mb-4">
                A daily 8:00 AM notification when subscription renewals or debt
                payments are due in the next 3 days. On iPhone, install the app to
                your home screen first.
            </p>
            {!supported ? (
                <p className="text-sm text-[var(--color-text-muted)] italic">
                    This browser doesn't support push notifications.
                </p>
            ) : (
                <div className="flex flex-col sm:flex-row gap-3">
                    {enabled ? (
                        <>
                            <button
                                onClick={disable}
                                disabled={busy}
                                className="flex-1 py-3 px-4 rounded-xl border border-[var(--color-surface-border)] bg-[var(--color-background-light)] hover:border-red-400 transition-colors flex items-center justify-center gap-2 font-bold text-sm text-[var(--color-text-main)] disabled:opacity-50"
                            >
                                <BellOff size={16} /> Turn off reminders
                            </button>
                            <button
                                onClick={sendTest}
                                disabled={busy}
                                className="flex-1 py-3 px-4 rounded-xl border border-[var(--color-surface-border)] bg-[var(--color-background-light)] hover:border-purple-500 transition-colors flex items-center justify-center gap-2 font-bold text-sm text-[var(--color-text-main)] disabled:opacity-50"
                            >
                                <Send size={16} /> Send test reminder
                            </button>
                        </>
                    ) : (
                        <button
                            onClick={enable}
                            disabled={busy}
                            className="flex-1 py-3 px-4 rounded-xl bg-[#8b5cf6] hover:bg-[#7c3aed] text-white transition-colors flex items-center justify-center gap-2 font-bold text-sm disabled:opacity-50"
                        >
                            <Bell size={16} /> {busy ? 'Enabling…' : 'Enable bill reminders'}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

export default RemindersCard;
