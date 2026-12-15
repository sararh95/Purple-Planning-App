/**
 * Behavioural tests for firestore.rules.
 *
 * Run via the emulator (which injects FIRESTORE_EMULATOR_HOST):
 *   npm run test:rules
 *
 * These exist because the AI rate-limit fix is a claim about *behaviour*, not
 * syntax. Firestore ORs every matching rule, so a narrow `allow write: if false`
 * cannot subtract from a broad grant — the previous rules therefore left the
 * usage counter fully client-writable despite appearing to deny it. Assertions
 * below pin both the fix and the access it must NOT have broken.
 */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test, before, after, describe } from 'node:test';
import {
    initializeTestEnvironment,
    assertFails,
    assertSucceeds
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc, updateDoc, collection, collectionGroup, getDocs, query, where, writeBatch } from 'firebase/firestore';
import { updateIncomeSourceCommand } from '../src/services/incomeSourceRename.ts';

const ALICE = 'alice-uid';
const BOB = 'bob-uid';

let testEnv;
let alice;
let bob;
let anon;

describe('BL-O218 server month lock', () => {
    for (const [months, retry] of [[18, false], [19, false], [19, true]]) test(`income source rename finishes across ${months} open months${retry ? ' after a refused part and retry' : ''} (BL-O218)`, async () => {
        const uid = `rename-${months}-months-${retry}`;
        const db = testEnv.authenticatedContext(uid).firestore();
        const base = `users/${uid}`;
        await testEnv.withSecurityRulesDisabled(async context => {
            const admin = context.firestore();
            await setDoc(doc(admin, `_accountLifecycle/${uid}`), { clearing: false });
            await setDoc(doc(admin, `${base}/incomeSources/source`), { name: 'Old label' });
            for (let i = 0; i < months; i++) {
                const month = `${2030 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`;
                await setDoc(doc(admin, `${base}/monthlyClosures/${month}`), { status: 'open' });
                await setDoc(doc(admin, `${base}/transactions/income-${i}`), {
                    date: `${month}-01`, amount: 100, type: 'income', category: 'Old label', sourceId: 'source'
                });
            }
        });
        if (retry) {
            // Simulate a stale open-month view: the last month closed elsewhere.
            const closure = doc(db, `${base}/monthlyClosures/2031-07`);
            await updateDoc(closure, { status: 'finalized', isClosed: true });
            await assert.rejects(updateIncomeSourceCommand(db, uid, 'source', { name: 'New label' }, () => false), /Saved parts are kept/);
            const partial = await getDocs(collection(db, `${base}/transactions`));
            assert.equal(partial.docs.filter(row => row.data().category === 'New label').length, 15);
            assert.equal(partial.docs.filter(row => row.data().category === 'Old label').length, 4);
            assert.equal((await getDoc(doc(db, `${base}/incomeSources/source`))).data().name, 'New label');
            await updateDoc(closure, { status: 'draft', isClosed: false });
        }
        // Execute the same command as the provider, against the real rules.
        await assertSucceeds(updateIncomeSourceCommand(db, uid, 'source', { name: 'New label' }, () => false));
        const saved = await getDocs(collection(db, `${base}/transactions`));
        if (saved.size !== months || saved.docs.some(row => row.data().category !== 'New label')) throw new Error('Rename left old labels');
        assert.equal((await getDoc(doc(db, `${base}/incomeSources/source`))).data()._categoryRename, undefined);
        await assertSucceeds(updateIncomeSourceCommand(db, uid, 'source', { name: 'New label' }, () => false));
    });
    const uid = 'closed-month-rules';
    const path = `users/${uid}`;
    let owner;
    before(() => { owner = testEnv.authenticatedContext(uid).firestore(); });
    const expense = date => ({ date, amount: 50, type: 'expense', category: 'Food', sourceAccountId: 'cash' });
    async function seed(status = { status: 'finalized', isClosed: true }) {
        await testEnv.withSecurityRulesDisabled(async context => {
            const db = context.firestore();
            await setDoc(doc(db, `${path}/monthlyClosures/2026-07`), status);
            await setDoc(doc(db, `${path}/transactions/closed`), expense('2026-07-15'));
            await setDoc(doc(db, `${path}/transactions/open`), expense('2026-08-15'));
        });
    }
    for (const operation of ['create', 'edit', 'move in', 'move out', 'delete']) {
        test(`refuses expense ${operation} in a finalized month`, async () => {
            await seed();
            const ref = doc(owner, `${path}/transactions/closed`);
            const write = operation === 'create' ? setDoc(doc(owner, `${path}/transactions/new`), expense('2026-07-16'))
                : operation === 'edit' ? updateDoc(ref, { amount: 60 })
                : operation === 'move in' ? updateDoc(doc(owner, `${path}/transactions/open`), { date: '2026-07-16' })
                : operation === 'move out' ? updateDoc(ref, { date: '2026-08-16' }) : deleteDoc(ref);
            await assertFails(write);
        });
    }
    for (const [label, status] of [
        ['absent closure', null], ['draft', { status: 'draft', isClosed: false }],
        ['open', { status: 'open', isClosed: false }],
        ['draft overrides legacy flag', { status: 'draft', isClosed: true }],
        ['legacy open', { isClosed: false }],
    ]) {
        test(`allows expense create, edit, move in/out and delete: ${label}`, async () => {
            await seed(status ?? {});
            if (status === null) await testEnv.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), `${path}/monthlyClosures/2026-07`)));
            const ref = doc(owner, `${path}/transactions/open-new`);
            await assertSucceeds(setDoc(ref, expense('2026-07-15')));
            await assertSucceeds(updateDoc(ref, { amount: 60 }));
            await assertSucceeds(updateDoc(ref, { date: '2026-08-15' }));
            await assertSucceeds(updateDoc(ref, { date: '2026-07-16' }));
            await assertSucceeds(deleteDoc(ref));
        });
    }
    for (const status of [{ status: 'finalized', isClosed: false }, { isClosed: true }, { status: '', isClosed: true }]) {
        test(`locks finalized/legacy closure ${JSON.stringify(status)}`, async () => {
            await seed(status);
            await assertFails(setDoc(doc(owner, `${path}/transactions/legacy`), expense('2026-07-15')));
        });
    }
    test('reopening permits writes again', async () => {
        await seed();
        await assertSucceeds(updateDoc(doc(owner, `${path}/monthlyClosures/2026-07`), { status: 'draft', isClosed: false }));
        await assertSucceeds(updateDoc(doc(owner, `${path}/transactions/closed`), { amount: 60 }));
    });
    test('Admin clearing deletes closed-month transactions; client clearing guard remains', async () => {
        await seed();
        await testEnv.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), `_accountLifecycle/${uid}`), { clearing: true }));
        await assertFails(deleteDoc(doc(owner, `${path}/transactions/closed`)));
        await assertFails(setDoc(doc(owner, `${path}/transactions/open-clearing`), expense('2026-08-15')));
        await testEnv.withSecurityRulesDisabled(async context => {
            await assertSucceeds(deleteDoc(doc(context.firestore(), `${path}/transactions/closed`)));
            await deleteDoc(doc(context.firestore(), `_accountLifecycle/${uid}`));
        });
    });
    test('closed row refusal rejects its entire allocation batch', async () => {
        await seed();
        const batch = writeBatch(owner);
        batch.set(doc(owner, `${path}/loanAllocations/refused`), { totalAmount: 100 });
        batch.set(doc(owner, `${path}/transactions/allocation-open`), expense('2026-08-01'));
        batch.set(doc(owner, `${path}/transactions/allocation-closed`), expense('2026-07-01'));
        await assertFails(batch.commit());
        const saved = await getDoc(doc(owner, `${path}/loanAllocations/refused`));
        if (saved.exists()) throw new Error('Refused allocation left a history record');
    });
    test('a batch cannot finalize a month and sneak in an expense together', async () => {
        await seed({ status: 'draft', isClosed: false });
        const batch = writeBatch(owner);
        batch.update(doc(owner, `${path}/monthlyClosures/2026-07`), { status: 'finalized', isClosed: true });
        batch.set(doc(owner, `${path}/transactions/closing-batch`), expense('2026-07-15'));
        await assertFails(batch.commit());
    });
    // Include the allocator's full-year limit with a present lifecycle document.
    for (const months of [6, 12, 20]) {
        test(`access-call budget: ${months} distinct open months in an allocation batch`, async () => {
            const uid = `month-limit-${months}`;
            const owner = testEnv.authenticatedContext(uid).firestore();
            const dates = Array.from({ length: months }, (_, i) => `${2030 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}-01`);
            await testEnv.withSecurityRulesDisabled(async context => {
                const db = context.firestore();
                await setDoc(doc(db, `_accountLifecycle/${uid}`), { clearing: false });
                for (const date of dates) await setDoc(doc(db, `users/${uid}/monthlyClosures/${date.slice(0, 7)}`), { status: 'open' });
            });
            const batch = writeBatch(owner);
            const history = doc(owner, `users/${uid}/loanAllocations/history`);
            batch.set(history, { totalAmount: months });
            dates.forEach((date, i) => batch.set(doc(owner, `users/${uid}/transactions/loan-${i}`), expense(date)));
            if (months <= 12) await assertSucceeds(batch.commit());
            else {
                await assertFails(batch.commit());
                if ((await getDoc(history)).exists()) throw new Error('Over-limit allocation was partly saved');
            }
        });
    }
    test('many rows in one month reuse the same lifecycle and closure reads', async () => {
        await seed({ status: 'open' });
        const batch = writeBatch(owner);
        for (let i = 0; i < 100; i++) batch.set(doc(owner, `${path}/transactions/import-${i}`), expense('2026-07-15'));
        await assertSucceeds(batch.commit());
    });
});

test('clients cannot forge payment receipts or restoration baselines', async () => {
    await assertFails(setDoc(doc(alice, `users/${ALICE}/_paymentState/tx_payment`), { version: 1, row: null, effects: {} }));
    await assertFails(setDoc(doc(alice, `users/${ALICE}/transactions/forged-restore`), { amount: 100, type: 'expense', _isRestore: true }));
});

test('ordinary transaction reads and writes still work with receipt protection', async () => {
    const ref = doc(alice, `users/${ALICE}/transactions/ordinary`);
    await assertSucceeds(setDoc(ref, { amount: 10, type: 'expense' }));
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(getDocs(collection(alice, `users/${ALICE}/transactions`)));
    await assertSucceeds(updateDoc(ref, { amount: 20 }));
    await assertSucceeds(deleteDoc(ref));
});

test('clearing blocks transaction mutations and clients cannot change server lifecycle or receipts', async () => {
    const transactionPath = `users/${ALICE}/transactions/during-clear`;
    const receiptPath = `users/${ALICE}/_paymentState/tx_guard`;
    await testEnv.withSecurityRulesDisabled(async context => {
        const db = context.firestore();
        await setDoc(doc(db, `_accountLifecycle/${ALICE}`), { clearing: true });
        await setDoc(doc(db, transactionPath), { amount: 10, type: 'expense' });
        await setDoc(doc(db, receiptPath), { version: 1 });
    });
    await assertSucceeds(getDoc(doc(alice, transactionPath)));
    await assertFails(setDoc(doc(alice, `users/${ALICE}/transactions/new-during-clear`), { amount: 10 }));
    await assertFails(updateDoc(doc(alice, transactionPath), { amount: 20 }));
    await assertFails(deleteDoc(doc(alice, transactionPath)));
    await assertFails(updateDoc(doc(alice, `_accountLifecycle/${ALICE}`), { clearing: false }));
    await assertFails(getDoc(doc(alice, receiptPath)));
    await assertFails(updateDoc(doc(alice, receiptPath), { version: 2 }));
    await assertFails(deleteDoc(doc(alice, receiptPath)));
    await testEnv.withSecurityRulesDisabled(async context => deleteDoc(doc(context.firestore(), `_accountLifecycle/${ALICE}`)));
});

before(async () => {
    testEnv = await initializeTestEnvironment({
        projectId: 'demo-purple-planning-rules-test',
        firestore: {
            rules: readFileSync('firestore.rules', 'utf8'),
            host: '127.0.0.1',
            port: Number(process.env.FIRESTORE_EMULATOR_HOST?.split(':').at(-1) || 8080)
        }
    });
    alice = testEnv.authenticatedContext(ALICE).firestore();
    bob = testEnv.authenticatedContext(BOB).firestore();
    anon = testEnv.unauthenticatedContext().firestore();
});

after(async () => {
    await testEnv?.cleanup();
});

describe('owner access to their own data', () => {
    test('can write their own transactions', async () => {
        await assertSucceeds(
            setDoc(doc(alice, `users/${ALICE}/transactions/tx1`), { amount: 10 })
        );
    });

    test('can read their own transactions', async () => {
        await assertSucceeds(getDoc(doc(alice, `users/${ALICE}/transactions/tx1`)));
    });

    test('can write deeply nested subcollections (BNPL plans under a debt)', async () => {
        await assertSucceeds(
            setDoc(doc(alice, `users/${ALICE}/debts/d1/bnpl_plans/p1`), {
                userId: ALICE,
                merchant: 'Test'
            })
        );
    });

    test('can write the user document itself', async () => {
        await assertSucceeds(setDoc(doc(alice, `users/${ALICE}`), { name: 'Alice' }));
    });
});

describe('settings/preferences must keep working', () => {
    // Deliberately NOT tightened: Settings.tsx deletes this document, so an
    // authoritative validation rule would need an explicit allow-delete clause.
    test('can write preferences', async () => {
        await assertSucceeds(
            setDoc(doc(alice, `users/${ALICE}/settings/preferences`), {
                budgetStrategy: 'zero-based',
                debtStrategy: 'snowball',
                budgetActive: true
            })
        );
    });

    test('can DELETE preferences (the Settings reset flow)', async () => {
        await assertSucceeds(deleteDoc(doc(alice, `users/${ALICE}/settings/preferences`)));
    });
});

describe('usage counters are server-managed (the rate-limit fix)', () => {
    test('owner may READ their usage counter', async () => {
        await assertSucceeds(getDoc(doc(alice, `users/${ALICE}/usage/ai`)));
    });

    test('owner may NOT write usage/ai — this is the bypass that was open', async () => {
        await assertFails(
            setDoc(doc(alice, `users/${ALICE}/usage/ai`), { timestamps: [] })
        );
    });

    test('owner may NOT write usage/aiChat — the doc the chat limiter actually uses', async () => {
        // The old rule named only `usage/ai`, so this document was never even
        // nominally protected.
        await assertFails(
            setDoc(doc(alice, `users/${ALICE}/usage/aiChat`), { timestamps: [] })
        );
    });

    test('owner may NOT clear an arbitrary usage document', async () => {
        await assertFails(
            setDoc(doc(alice, `users/${ALICE}/usage/somethingElse`), { timestamps: [] })
        );
    });
});

describe('cross-user isolation', () => {
    test("cannot read another user's transactions", async () => {
        await assertFails(getDoc(doc(bob, `users/${ALICE}/transactions/tx1`)));
    });

    test("cannot write another user's transactions", async () => {
        await assertFails(
            setDoc(doc(bob, `users/${ALICE}/transactions/tx2`), { amount: 999 })
        );
    });

    test("cannot read another user's usage counter", async () => {
        await assertFails(getDoc(doc(bob, `users/${ALICE}/usage/ai`)));
    });
});

describe('unauthenticated access', () => {
    test('cannot read', async () => {
        await assertFails(getDoc(doc(anon, `users/${ALICE}/transactions/tx1`)));
    });

    test('cannot write', async () => {
        await assertFails(
            setDoc(doc(anon, `users/${ALICE}/transactions/tx3`), { amount: 1 })
        );
    });
});

describe('BNPL ownership cannot be forged through overlapping rules', () => {
    for (const suffix of ['debts/card/bnpl_plans/forged', 'bnpl_plans/forged', 'goals/g/bnpl_plans/forged', 'debts/card/notes/n/bnpl_plans/forged']) {
        test(`rejects foreign ownership at ${suffix}`, async () => {
            await assertFails(setDoc(doc(alice, `users/${ALICE}/${suffix}`), {
                userId: BOB, status: 'active', remainingBalance: 100
            }));
        });
    }

    test('owner can create, edit, query and delete their plan; cannot change/remove ownership', async () => {
        const ref = doc(alice, `users/${ALICE}/debts/card/bnpl_plans/owned`);
        await assertSucceeds(setDoc(ref, { userId: ALICE, status: 'active', remainingBalance: 100 }));
        await assertSucceeds(updateDoc(ref, { remainingBalance: 75 }));
        await assertFails(updateDoc(ref, { userId: BOB }));
        await assertFails(setDoc(ref, { status: 'active', remainingBalance: 75 }));
        await assertFails(getDoc(doc(bob, ref.path)));
        await assertFails(setDoc(doc(bob, ref.path), { userId: BOB }));
        const ownPlans = await assertSucceeds(getDocs(query(collectionGroup(alice, 'bnpl_plans'), where('userId', '==', ALICE))));
        if (!ownPlans.docs.some(d => d.id === 'owned')) throw new Error('Owner query lost the plan');
        const foreignPlans = await assertSucceeds(getDocs(query(collectionGroup(bob, 'bnpl_plans'), where('userId', '==', BOB))));
        if (foreignPlans.docs.some(d => d.id === 'owned')) throw new Error('Foreign query contains owner plan');
        await assertSucceeds(deleteDoc(ref));
    });

    test('missing ownership and unauthenticated plan creation are rejected', async () => {
        await assertFails(setDoc(doc(alice, `users/${ALICE}/debts/card/bnpl_plans/no-owner`), { status: 'active' }));
        await assertFails(setDoc(doc(anon, `users/${ALICE}/debts/card/bnpl_plans/anonymous`), { userId: ALICE }));
    });
});

describe('sign-up invites are server-only', () => {
    for (const [label, getClient] of [['signed-in', () => alice], ['signed-out', () => anon]]) {
        for (const seeded of [true, false]) {
            test(`${label} clients cannot get, list, create, update, or delete ${seeded ? 'seeded' : 'absent'} sign-up invites`, async () => {
                const path = '_signupAllow/x';
                await testEnv.withSecurityRulesDisabled(async context => {
                    const ref = doc(context.firestore(), path);
                    if (seeded) await setDoc(ref, { active: true });
                    else await deleteDoc(ref);
                });
                const client = getClient();
                const ref = doc(client, path);
                await assertFails(getDoc(ref));
                await assertFails(getDocs(collection(client, '_signupAllow')));
                await assertFails(setDoc(ref, { active: false }));
                await assertFails(updateDoc(ref, { active: false }));
                await assertFails(deleteDoc(ref));
            });
        }
    }
});

describe('A1 client error counters are server-only', () => {
    for (const path of ['_clientErrorLimits/seeded-a1-counter', '_clientErrorBudget/global']) {
        test(`a signed-in client cannot read or write ${path}`, async () => {
            assert.equal(process.env.GCLOUD_PROJECT, 'demo-purple-planning');
            assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):\d+$/);
            const ref = doc(alice, path);
            await testEnv.withSecurityRulesDisabled(async context => {
                await setDoc(doc(context.firestore(), path), { day: '2035-06-15', count: 1 });
            });
            await assertFails(getDoc(ref));
            await assertFails(setDoc(ref, { day: '2035-06-15', count: 0 }));
            await assertFails(deleteDoc(ref));
        });
    }
});
