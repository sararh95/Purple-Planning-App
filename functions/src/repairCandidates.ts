export interface Doc {
  path: string;
  data: Record<string, unknown>;
  createMillis: number;
}

export interface ShapesInput {
  folderUids: string[];
  authUids: string[];
  lifecycle: Record<string, Record<string, unknown>>;
  docs: Doc[];
}

export interface Row {
  id: string;
  accounts: number;
  leftovers: number;
}

const TIME_A = Date.UTC(2026, 7, 19, 0, 0, 0);
const TIME_A2 = Date.UTC(2026, 7, 20, 0, 0, 0);
const TIME_B0 = Date.UTC(2026, 8, 2, 0, 0, 0);
const TIME_B = Date.UTC(2026, 8, 3, 0, 0, 0);
const TIME_C = Date.UTC(2026, 9, 30, 4, 3, 28);

const ROW_IDS: readonly string[] = [
  'R1a',
  'R1a2',
  'R1b',
  'R1b2',
  'R2',
  'R2b',
  'R3a',
  'R3e',
  'R3b',
  'R3c-debt',
  'R3c-account',
  'R3c-plan',
  'R3d',
];

interface TransactionEntry {
  id: string;
  data: Record<string, unknown> | null;
  createMillis: number;
}

interface DebtEntry {
  id: string;
  data: Record<string, unknown> | null;
}

interface PlanDocEntry {
  debtId: string;
  planId: string;
  data: Record<string, unknown> | null;
}

interface FolderData {
  transactions: TransactionEntry[];
  accountIds: Set<string>;
  debts: DebtEntry[];
  debtIds: Set<string>;
  planDocs: PlanDocEntry[];
  planDocIdsByDebt: Map<string, Set<string>>;
  debtIdsWithBnplPlanSubdocs: Set<string>;
  embeddedPlanIdsByDebt: Map<string, Set<string>>;
  baselineReceiptEffectsByTxId: Map<string, Record<string, unknown>>;
  negBaselineEffectPaths: Set<string>;
  repaymentCentsByDebtPlan: Map<string, Map<string, number>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function cents(x: unknown): number {
  return isFiniteNumber(x) ? Math.round(x * 100) : 0;
}

function repayment(row: Record<string, unknown>): number {
  if (row.type !== 'expense') {
    return 0;
  }
  if (isFiniteNumber(row.principalAmount)) {
    return row.principalAmount;
  }
  if (isFiniteNumber(row.amount)) {
    return row.amount;
  }
  return 0;
}

function isDebitEffect(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value < 0;
}

function hasNegativeEffect(effects: Record<string, unknown>, docPath: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(effects, docPath)) {
    return false;
  }
  return isDebitEffect(effects[docPath]);
}

function createFolderData(): FolderData {
  return {
    transactions: [],
    accountIds: new Set<string>(),
    debts: [],
    debtIds: new Set<string>(),
    planDocs: [],
    planDocIdsByDebt: new Map<string, Set<string>>(),
    debtIdsWithBnplPlanSubdocs: new Set<string>(),
    embeddedPlanIdsByDebt: new Map<string, Set<string>>(),
    baselineReceiptEffectsByTxId: new Map<string, Record<string, unknown>>(),
    negBaselineEffectPaths: new Set<string>(),
    repaymentCentsByDebtPlan: new Map<string, Map<string, number>>(),
  };
}

function getOrCreateFolder(folders: Map<string, FolderData>, uid: string): FolderData {
  let folder = folders.get(uid);
  if (!folder) {
    folder = createFolderData();
    folders.set(uid, folder);
  }
  return folder;
}

function addNestedSet(map: Map<string, Set<string>>, outerKey: string, innerValue: string): void {
  let set = map.get(outerKey);
  if (!set) {
    set = new Set<string>();
    map.set(outerKey, set);
  }
  set.add(innerValue);
}

function addRepaymentCents(
  map: Map<string, Map<string, number>>,
  debtId: string,
  planId: string,
  amountCents: number,
): void {
  let byPlan = map.get(debtId);
  if (!byPlan) {
    byPlan = new Map<string, number>();
    map.set(debtId, byPlan);
  }
  byPlan.set(planId, (byPlan.get(planId) ?? 0) + amountCents);
}

export function countRepairCandidates(input: ShapesInput): Row[] {
  const rowsById = new Map<string, Row>();
  const rows: Row[] = [];
  for (const id of ROW_IDS) {
    const row: Row = { id, accounts: 0, leftovers: 0 };
    rowsById.set(id, row);
    rows.push(row);
  }

  if (!isRecord(input)) {
    return rows;
  }

  const authUids = new Set<string>();
  if (Array.isArray(input.authUids)) {
    for (const uid of input.authUids) {
      if (isNonEmptyString(uid)) {
        authUids.add(uid);
      }
    }
  }

  const folders = new Map<string, FolderData>();
  const docs = Array.isArray(input.docs) ? input.docs : [];

  for (const doc of docs) {
    if (!isRecord(doc) || typeof doc.path !== 'string') {
      continue;
    }
    const rawPath = doc.path;
    if (!rawPath.startsWith('users/')) {
      continue;
    }
    const segments = rawPath.split('/');
    if (segments.length % 2 !== 0 || segments.length < 4) {
      continue;
    }
    const uid = segments[1];
    if (!isNonEmptyString(uid)) {
      continue;
    }

    const data = isRecord(doc.data) ? doc.data : null;
    const createMillis = isFiniteNumber(doc.createMillis) ? doc.createMillis : Number.NaN;

    if (segments.length === 4) {
      const collection = segments[2];
      const docId = segments[3];
      if (!isNonEmptyString(docId)) {
        continue;
      }

      if (collection === 'transactions') {
        const folder = getOrCreateFolder(folders, uid);
        folder.transactions.push({ id: docId, data, createMillis });
        if (data && isNonEmptyString(data.linkedDebtId) && isNonEmptyString(data.linkedPlanId)) {
          addRepaymentCents(
            folder.repaymentCentsByDebtPlan,
            data.linkedDebtId,
            data.linkedPlanId,
            cents(repayment(data)),
          );
        }
      } else if (collection === 'accounts') {
        const folder = getOrCreateFolder(folders, uid);
        folder.accountIds.add(docId);
      } else if (collection === 'debts') {
        const folder = getOrCreateFolder(folders, uid);
        folder.debts.push({ id: docId, data });
        folder.debtIds.add(docId);
        if (data && Array.isArray(data.bnplPlans)) {
          for (const item of data.bnplPlans) {
            if (isRecord(item) && isNonEmptyString(item.id)) {
              addNestedSet(folder.embeddedPlanIdsByDebt, docId, item.id);
            }
          }
        }
      } else if (collection === '_paymentState' && docId.startsWith('tx_') && docId.length > 3) {
        if (data && isRecord(data.baseline) && data.baseline.source === 'payment-baseline' && isRecord(data.effects)) {
          const folder = getOrCreateFolder(folders, uid);
          const txId = docId.slice(3);
          folder.baselineReceiptEffectsByTxId.set(txId, data.effects);
          for (const key of Object.keys(data.effects)) {
            const val = data.effects[key];
            if (isDebitEffect(val)) {
              folder.negBaselineEffectPaths.add(key);
            }
          }
        }
      }
    } else if (segments.length >= 6 && segments[2] === 'debts' && segments[4] === 'bnpl_plans') {
      const debtId = segments[3];
      if (!isNonEmptyString(debtId)) {
        continue;
      }
      const folder = getOrCreateFolder(folders, uid);
      folder.debtIdsWithBnplPlanSubdocs.add(debtId);
      if (segments.length === 6) {
        const planId = segments[5];
        if (!isNonEmptyString(planId)) {
          continue;
        }
        folder.planDocs.push({ debtId, planId, data });
        addNestedSet(folder.planDocIdsByDebt, debtId, planId);
      }
    }
  }

  const bump = (rowId: string, isAccount: boolean): void => {
    const row = rowsById.get(rowId);
    if (!row) {
      return;
    }
    if (isAccount) {
      row.accounts += 1;
    } else {
      row.leftovers += 1;
    }
  };

  for (const [uid, folder] of folders.entries()) {
    const isAccount = authUids.has(uid);

    // Identify existing BNPL debts in this folder.
    const bnplDebtIds = new Set<string>();
    for (const debt of folder.debts) {
      const hasTypeBnpl = debt.data !== null && debt.data.type === 'bnpl';
      const hasPlanDoc = folder.debtIdsWithBnplPlanSubdocs.has(debt.id);
      const hasNonEmptyArray =
        debt.data !== null && Array.isArray(debt.data.bnplPlans) && debt.data.bnplPlans.length > 0;
      if (hasTypeBnpl || hasPlanDoc || hasNonEmptyArray) {
        bnplDebtIds.add(debt.id);
      }
    }

    // R1b, R1b2, and R3e (debts and their embedded bnplPlans items).
    for (const debt of folder.debts) {
      if (debt.data === null) {
        continue;
      }

      if (debt.data.balance === 0) {
        const debtPath = `users/${uid}/debts/${debt.id}`;
        if (folder.negBaselineEffectPaths.has(debtPath)) {
          bump(debt.data.type === 'credit_card' ? 'R1b' : 'R1b2', isAccount);
        }
      }

      if (Array.isArray(debt.data.bnplPlans)) {
        for (const item of debt.data.bnplPlans) {
          if (!isRecord(item) || item.status !== 'active') {
            continue;
          }
          const paidCents = isNonEmptyString(item.id)
            ? (folder.repaymentCentsByDebtPlan.get(debt.id)?.get(item.id) ?? 0)
            : 0;
          const expectedCents = cents(item.totalAmount) - paidCents;
          const actualCents = cents(item.remainingBalance);
          if (actualCents !== expectedCents) {
            bump('R3e', isAccount);
          }
        }
      }
    }

    // R3a, R3b, and R3d (plan docs).
    for (const plan of folder.planDocs) {
      if (!folder.debtIds.has(plan.debtId)) {
        bump('R3d', isAccount);
      }

      if (plan.data === null || !isNonEmptyString(plan.data.userId) || plan.data.userId !== uid) {
        bump('R3b', isAccount);
      }

      if (plan.data !== null && plan.data.status === 'active') {
        const paidCents = folder.repaymentCentsByDebtPlan.get(plan.debtId)?.get(plan.planId) ?? 0;
        const expectedCents = cents(plan.data.totalAmount) - paidCents;
        const actualCents = cents(plan.data.remainingBalance);
        if (actualCents !== expectedCents) {
          bump('R3a', isAccount);
        }
      }
    }

    // R1a, R1a2, R2, R2b, R3c-debt, R3c-account, R3c-plan (transactions).
    for (const tx of folder.transactions) {
      if (tx.data === null) {
        continue;
      }

      const sourceAccountId = tx.data.sourceAccountId;
      const hasSourceAccount = isNonEmptyString(sourceAccountId);
      const linkedDebtId = tx.data.linkedDebtId;
      const hasLinkedDebt = isNonEmptyString(linkedDebtId);
      const sourceDebtId = tx.data.sourceDebtId;
      const hasSourceDebt = isNonEmptyString(sourceDebtId);
      const linkedPlanId = tx.data.linkedPlanId;
      const hasLinkedPlan = isNonEmptyString(linkedPlanId);

      // R1a / R1a2
      if (hasSourceAccount && isFiniteNumber(tx.createMillis)) {
        const isR1a = tx.createMillis < TIME_A;
        const isR1a2 = !isR1a && tx.createMillis >= TIME_A && tx.createMillis < TIME_A2;
        if (isR1a || isR1a2) {
          const effects = folder.baselineReceiptEffectsByTxId.get(tx.id);
          if (effects && hasNegativeEffect(effects, `users/${uid}/accounts/${sourceAccountId}`)) {
            bump(isR1a ? 'R1a' : 'R1a2', isAccount);
          }
        }
      }

      // R2 / R2b
      if (
        tx.data.type === 'expense' &&
        hasLinkedDebt &&
        bnplDebtIds.has(linkedDebtId) &&
        !hasSourceAccount &&
        isFiniteNumber(tx.createMillis)
      ) {
        if (tx.createMillis >= TIME_B && tx.createMillis < TIME_C) {
          bump('R2', isAccount);
        } else if (tx.createMillis >= TIME_B0 && tx.createMillis < TIME_B) {
          bump('R2b', isAccount);
        }
      }

      // R3c-debt
      const linkedDebtMissing = hasLinkedDebt && !folder.debtIds.has(linkedDebtId);
      const sourceDebtMissing = hasSourceDebt && !folder.debtIds.has(sourceDebtId);
      if (linkedDebtMissing || sourceDebtMissing) {
        bump('R3c-debt', isAccount);
      }

      // R3c-account
      if (hasSourceAccount && !folder.accountIds.has(sourceAccountId)) {
        bump('R3c-account', isAccount);
      }

      // R3c-plan
      if (hasLinkedPlan) {
        const planDocExists =
          hasLinkedDebt && folder.planDocIdsByDebt.get(linkedDebtId)?.has(linkedPlanId) === true;
        const embeddedPlanExists =
          hasLinkedDebt && folder.embeddedPlanIdsByDebt.get(linkedDebtId)?.has(linkedPlanId) === true;
        if (!planDocExists && !embeddedPlanExists) {
          bump('R3c-plan', isAccount);
        }
      }
    }
  }

  return rows;
}

export function formatCandidates(rows: Row[]): string[] {
  if (!Array.isArray(rows)) {
    return [];
  }
  const out: string[] = [];
  for (const row of rows) {
    if (!isRecord(row)) {
      continue;
    }
    out.push(`Shapes: ${String(row.id)}: accounts ${String(row.accounts)}, leftovers ${String(row.leftovers)}`);
  }
  return out;
}
