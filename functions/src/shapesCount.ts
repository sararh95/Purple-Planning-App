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

const ROW_IDS = [
  'F1',
  'F2',
  'F3',
  'F4',
  'S1',
  'S1b',
  'S1c',
  'S2',
  'S2b',
  'S2c',
  'S3',
  'S4',
  'S5',
  'S5b',
  'S6',
  'S6b',
  'S7',
  'D1',
  'D2',
  'D3',
  'D4',
  'D5',
  'D6',
  'D7',
  'D8',
  'D9',
  'D-blocked',
  'D-closed',
] as const;

type RowId = (typeof ROW_IDS)[number];

interface ParsedDoc {
  path: string;
  uid: string;
  segments: string[];
  collection: string;
  id: string;
  data: Record<string, unknown>;
}

const RE_YMD = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const RE_YM = /^[0-9]{4}-[0-9]{2}$/;
const RE_YM_PREFIX = /^[0-9]{4}-[0-9]{2}/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function isTimestamp(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const obj = v as Record<string, unknown>;
  return (
    typeof obj.seconds === 'number' &&
    typeof obj.nanoseconds === 'number' &&
    typeof obj.toMillis === 'function'
  );
}

function isClosureClosed(data: Record<string, unknown>): boolean {
  if (isNonEmptyString(data.status)) {
    return data.status === 'finalized';
  }
  return data.isClosed === true;
}

function parseDoc(raw: unknown): ParsedDoc | null {
  if (!isObject(raw)) return null;
  const path = raw.path;
  if (typeof path !== 'string' || !path.startsWith('users/')) return null;

  const segments = path.split('/');
  if (segments.length < 2 || segments.length % 2 !== 0) return null;
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].length === 0) return null;
  }

  const uid = segments[1];
  const collection = segments[segments.length - 2];
  const id = segments[segments.length - 1];
  const data = isObject(raw.data) ? raw.data : {};

  return { path, uid, segments, collection, id, data };
}

export function countShapes(input: ShapesInput): Row[] {
  const counts = new Map<RowId, { accounts: number; leftovers: number }>();
  for (const id of ROW_IDS) {
    counts.set(id, { accounts: 0, leftovers: 0 });
  }

  const safeInput = isObject(input) ? (input as unknown as Record<string, unknown>) : {};
  const rawFolderUids = Array.isArray(safeInput.folderUids) ? safeInput.folderUids : [];
  const rawAuthUids = Array.isArray(safeInput.authUids) ? safeInput.authUids : [];
  const lifecycle = isObject(safeInput.lifecycle) ? safeInput.lifecycle : {};
  const rawDocs = Array.isArray(safeInput.docs) ? safeInput.docs : [];

  const authSet = new Set<string>();
  for (const uid of rawAuthUids) {
    if (isNonEmptyString(uid)) authSet.add(uid);
  }

  const add = (rowId: RowId, uid: string, delta = 1): void => {
    const entry = counts.get(rowId)!;
    if (authSet.has(uid)) {
      entry.accounts += delta;
    } else {
      entry.leftovers += delta;
    }
  };

  const folders = new Set<string>();
  for (const uid of rawFolderUids) {
    if (isNonEmptyString(uid)) folders.add(uid);
  }

  const validDocs: ParsedDoc[] = [];
  const allDocPaths = new Set<string>();
  const accountsByPath = new Map<string, Record<string, unknown>>();
  const closuresByPath = new Map<string, Record<string, unknown>>();
  const debtsWithBnplPlanDocs = new Set<string>();

  for (const raw of rawDocs) {
    const parsed = parseDoc(raw);
    if (!parsed) continue;
    validDocs.push(parsed);
    folders.add(parsed.uid);
    allDocPaths.add(parsed.path);

    if (parsed.segments.length === 4) {
      if (parsed.collection === 'accounts') {
        accountsByPath.set(parsed.path, parsed.data);
      } else if (parsed.collection === 'monthlyClosures') {
        closuresByPath.set(parsed.path, parsed.data);
      }
    } else if (
      parsed.segments.length >= 6 &&
      parsed.segments[2] === 'debts' &&
      parsed.segments[4] === 'bnpl_plans'
    ) {
      const debtPath = `users/${parsed.uid}/debts/${parsed.segments[3]}`;
      debtsWithBnplPlanDocs.add(debtPath);
    }
  }

  // F1..F4 and S6/S6b (per unique folder)
  for (const uid of folders) {
    const isAuth = authSet.has(uid);
    add('F1', uid);
    if (isAuth) {
      counts.get('F2')!.accounts += 1;
    } else {
      counts.get('F3')!.leftovers += 1;
    }

    if (Object.prototype.hasOwnProperty.call(lifecycle, uid)) {
      const lc = lifecycle[uid];
      if (isObject(lc) && lc.clearing === true) {
        add('F4', uid);
      }
    }

    if (allDocPaths.has(`users/${uid}/maintenance/accountMirrorRepair`)) {
      add('S6', uid);
    }
    if (allDocPaths.has(`users/${uid}/maintenance/loanAllocationRepair`)) {
      add('S6b', uid);
    }
  }

  // Document-level rules
  for (const doc of validDocs) {
    if (doc.segments.length !== 4) continue;
    const { uid, collection, id, data } = doc;

    if (collection === 'debts') {
      // S1 / S1b / S1c
      if (isNonEmptyString(data.linkedAccountId)) {
        add('S1', uid);
        const linkedPath = `users/${uid}/accounts/${data.linkedAccountId}`;
        const acc = accountsByPath.get(linkedPath);
        if (!acc) {
          add('S1c', uid);
        } else if (acc.type === 'credit_card') {
          add('S1b', uid);
        }
      }

      // S2 / S2b / S2c
      if (Array.isArray(data.bnplPlans)) {
        let activeCount = 0;
        for (const item of data.bnplPlans) {
          if (isObject(item) && item.status === 'active') {
            activeCount += 1;
          }
        }
        if (activeCount > 0) {
          add('S2c', uid, activeCount);
        }
        if (data.type === 'bnpl' && data.bnplPlans.length > 0) {
          add('S2', uid);
          if (debtsWithBnplPlanDocs.has(doc.path)) {
            add('S2b', uid);
          }
        }
      }

      // S5 / S5b
      if (data.type === 'student_loan' && isObject(data.studentLoanDetails)) {
        const status = data.studentLoanDetails.status;
        if (status === 'in_school') {
          add('S5', uid);
        } else if (status === 'grace') {
          add('S5b', uid);
        }
      }
    } else if (collection === 'transactions') {
      const date = data.date;

      // S3
      if (typeof date === 'string' && date.length > 10) {
        add('S3', uid);
      }

      // S7
      if (!allDocPaths.has(`users/${uid}/_paymentState/tx_${id}`)) {
        add('S7', uid);
      }

      // D1..D9 + D-closed
      if (date === undefined || date === null || date === '') {
        add('D1', uid);
      } else if (typeof date === 'string') {
        if (RE_YMD.test(date)) {
          add('D2', uid);
          const closure = closuresByPath.get(`users/${uid}/monthlyClosures/${date.slice(0, 7)}`);
          if (closure && isClosureClosed(closure)) {
            add('D-closed', uid);
          }
        } else if (RE_YM.test(date)) {
          add('D3', uid);
          const closure = closuresByPath.get(`users/${uid}/monthlyClosures/${date.slice(0, 7)}`);
          if (closure && isClosureClosed(closure)) {
            add('D-closed', uid);
          }
        } else if (RE_YM_PREFIX.test(date)) {
          add('D4', uid);
        } else if (date.includes('/')) {
          add('D5', uid);
        } else {
          add('D6', uid);
        }
      } else if (isTimestamp(date)) {
        add('D7', uid);
      } else if (typeof date === 'number') {
        add('D8', uid);
      } else {
        add('D9', uid);
      }
    } else if (collection === 'budgets') {
      // S4
      if (!isNonEmptyString(data.month)) {
        add('S4', uid);
      }
    }
  }

  // D-blocked = D4 + D5 + D6 + D7 + D8 + D9 (per side)
  const blockedIds: RowId[] = ['D4', 'D5', 'D6', 'D7', 'D8', 'D9'];
  const blocked = counts.get('D-blocked')!;
  for (const id of blockedIds) {
    const c = counts.get(id)!;
    blocked.accounts += c.accounts;
    blocked.leftovers += c.leftovers;
  }

  return ROW_IDS.map((id) => {
    const c = counts.get(id)!;
    return { id, accounts: c.accounts, leftovers: c.leftovers };
  });
}

export function formatShapes(rows: Row[]): string[] {
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    out.push(`Shapes: ${String(row.id)}: accounts ${String(row.accounts)}, leftovers ${String(row.leftovers)}`);
  }
  return out;
}
