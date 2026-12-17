import { createHash } from 'node:crypto';

export interface Doc {
  path: string;
  data: Record<string, unknown>;
  updateMillis: number;
}

export interface OrphanInput {
  folderUids: string[];
  authUids: string[];
  authLookup: Record<string, string>;
  docs: Doc[];
  uploadNames: string[];
  bucketName: string;
  expectedBucket: string;
  softDeleteSeconds: number | null;
  nowMillis: number;
}

export type OrphanResult =
  | { ok: true; lines: string[]; hash: string }
  | { ok: false; line: string };

const THIRTY_DAYS_MS = 30 * 86_400_000;
const SECONDS_PER_DAY = 86_400;
const MAX_WALK_DEPTH = 50;
const UPLOAD_PREFIX = 'user-uploads/';

const FINANCE_COLLECTIONS = new Set<string>([
  'accounts',
  'debts',
  'bnpl_plans',
  'transactions',
  'budgets',
  'incomeSources',
  'subscriptions',
  'goals',
  'loanAllocations',
  'monthlyClosures',
  'snapshots',
  '_paymentState',
]);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasMatchingString(
  root: unknown,
  targets: ReadonlySet<string>,
  exclude: string | null,
): boolean {
  if (targets.size === 0) {
    return false;
  }

  const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  const seen = new Set<object>();
  let head = 0;

  while (head < queue.length) {
    const current = queue[head++];
    const value = current.value;
    const depth = current.depth;

    if (typeof value === 'string') {
      if (value !== exclude && targets.has(value)) {
        return true;
      }
      continue;
    }

    if (depth >= MAX_WALK_DEPTH || typeof value !== 'object' || value === null) {
      continue;
    }

    if (Array.isArray(value)) {
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      const nextDepth = depth + 1;
      for (let i = 0; i < value.length; i++) {
        let item: unknown;
        try {
          item = value[i];
        } catch {
          continue;
        }
        queue.push({ value: item, depth: nextDepth });
      }
      continue;
    }

    if (isPlainObject(value)) {
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      const nextDepth = depth + 1;
      let keys: string[];
      try {
        keys = Object.keys(value);
      } catch {
        continue;
      }
      for (let i = 0; i < keys.length; i++) {
        let prop: unknown;
        try {
          prop = value[keys[i]];
        } catch {
          continue;
        }
        queue.push({ value: prop, depth: nextDepth });
      }
    }
  }

  return false;
}

interface ParsedDoc {
  uid: string;
  collection: string;
  data: unknown;
  updateMillis: number;
}

export function orphanFacts(input: OrphanInput): OrphanResult {
  const folderUids = Array.isArray(input?.folderUids) ? input.folderUids : [];
  const authUids = Array.isArray(input?.authUids) ? input.authUids : [];
  const rawDocs = Array.isArray(input?.docs) ? input.docs : [];
  const uploadNames = Array.isArray(input?.uploadNames) ? input.uploadNames : [];
  const authLookup =
    input?.authLookup !== null && typeof input?.authLookup === 'object'
      ? input.authLookup
      : null;

  const parsedDocs: ParsedDoc[] = [];
  const folders = new Set<string>();

  for (let i = 0; i < folderUids.length; i++) {
    const uid = folderUids[i];
    if (typeof uid === 'string') {
      folders.add(uid);
    }
  }

  for (let i = 0; i < rawDocs.length; i++) {
    const d = rawDocs[i];
    if (!d || typeof d.path !== 'string' || !d.path.startsWith('users/')) {
      continue;
    }
    const segments = d.path.split('/');
    if (segments.length < 2 || segments.length % 2 !== 0) {
      continue;
    }
    const uid = segments[1];
    if (!uid) {
      continue;
    }
    const updateMillis =
      typeof d.updateMillis === 'number' && Number.isFinite(d.updateMillis)
        ? d.updateMillis
        : 0;
    const collection = segments[segments.length - 2];

    folders.add(uid);
    parsedDocs.push({
      uid,
      collection,
      data: d.data,
      updateMillis,
    });
  }

  const keptSet = new Set<string>();
  const leftoverSet = new Set<string>();

  for (const uid of folders) {
    const hasEntry =
      authLookup !== null && Object.prototype.hasOwnProperty.call(authLookup, uid);
    const status = hasEntry ? authLookup[uid] : undefined;
    if (status === 'found') {
      keptSet.add(uid);
    } else if (status === 'not-found') {
      leftoverSet.add(uid);
    } else {
      return { ok: false, line: 'Orphans stopped: an Auth lookup failed' };
    }
  }

  if (input?.bucketName !== input?.expectedBucket) {
    return { ok: false, line: 'Orphans stopped: the bucket name is wrong' };
  }

  if (keptSet.size === 0) {
    return { ok: false, line: 'Orphans stopped: no folder has a sign-in account' };
  }

  const authSet = new Set<string>();
  for (let i = 0; i < authUids.length; i++) {
    const uid = authUids[i];
    if (typeof uid === 'string') {
      authSet.add(uid);
    }
  }

  const docCountByUid = new Map<string, number>();
  const newestByUid = new Map<string, number>();

  let leftoverDocs = 0;
  let leftoverFinanceDocs = 0;
  let linksLeftoverToLive = 0;
  let linksLiveToLeftover = 0;

  for (let i = 0; i < parsedDocs.length; i++) {
    const d = parsedDocs[i];
    const prevCount = docCountByUid.get(d.uid) ?? 0;
    docCountByUid.set(d.uid, prevCount + 1);

    const prevNewest = newestByUid.get(d.uid);
    if (prevNewest === undefined || d.updateMillis > prevNewest) {
      newestByUid.set(d.uid, d.updateMillis);
    }

    if (leftoverSet.has(d.uid)) {
      leftoverDocs++;
      if (FINANCE_COLLECTIONS.has(d.collection)) {
        leftoverFinanceDocs++;
      }
      if (hasMatchingString(d.data, authSet, d.uid)) {
        linksLeftoverToLive++;
      }
    } else if (keptSet.has(d.uid)) {
      if (hasMatchingString(d.data, leftoverSet, null)) {
        linksLiveToLeftover++;
      }
    }
  }

  const nowMillis =
    typeof input?.nowMillis === 'number' && Number.isFinite(input.nowMillis)
      ? input.nowMillis
      : 0;
  const recentCutoff = nowMillis - THIRTY_DAYS_MS;

  let leftoversRecent = 0;
  const keptUids = Array.from(keptSet).sort(compareStrings);
  const leftoverUidsSorted = Array.from(leftoverSet).sort(compareStrings);
  const leftovers: Array<[string, number, number]> = [];

  for (let i = 0; i < leftoverUidsSorted.length; i++) {
    const uid = leftoverUidsSorted[i];
    const count = docCountByUid.get(uid) ?? 0;
    const newest = count > 0 ? (newestByUid.get(uid) ?? 0) : 0;
    if (newest >= recentCutoff) {
      leftoversRecent++;
    }
    leftovers.push([uid, count, newest]);
  }

  const leftoverUploadUids = new Set<string>();
  let uploadFiles = 0;

  for (let i = 0; i < uploadNames.length; i++) {
    const name = uploadNames[i];
    if (typeof name !== 'string' || !name.startsWith(UPLOAD_PREFIX)) {
      continue;
    }
    const afterPrefix = name.slice(UPLOAD_PREFIX.length);
    const slashIdx = afterPrefix.indexOf('/');
    if (slashIdx <= 0) {
      continue;
    }
    const uid = afterPrefix.slice(0, slashIdx);
    const rest = afterPrefix.slice(slashIdx + 1);
    if (rest.length === 0) {
      continue;
    }
    if (!authSet.has(uid)) {
      leftoverUploadUids.add(uid);
      uploadFiles++;
    }
  }

  const softDeleteSeconds = input?.softDeleteSeconds;
  const softDeleteDays =
    typeof softDeleteSeconds === 'number' &&
    Number.isFinite(softDeleteSeconds) &&
    softDeleteSeconds >= 0
      ? Math.floor(softDeleteSeconds / SECONDS_PER_DAY)
      : 0;

  const F = folders.size;
  const K = keptSet.size;
  const L = leftoverSet.size;
  const A = authSet.size;
  const D = leftoverDocs;
  const FD = leftoverFinanceDocs;
  const W = leftoversRecent;
  const X = linksLeftoverToLive;
  const Y = linksLiveToLeftover;
  const U = leftoverUploadUids.size;
  const N = uploadFiles;
  const S = softDeleteDays;

  const hashPayload = JSON.stringify({
    authAccounts: A,
    folders: F,
    keptUids,
    leftovers,
  });
  const H = createHash('sha256').update(hashPayload).digest('hex');

  const lines: string[] = [
    `Orphans: folders ${F}, with a sign-in account ${K}, leftovers ${L}, sign-in accounts ${A}`,
    `Orphans: leftover documents ${D}, leftover finance documents ${FD}, leftovers written in the last 30 days ${W}`,
    `Orphans: links leftover->live ${X}, links live->leftover ${Y}`,
    `Orphans: leftover upload folders ${U}, upload files ${N}, upload soft-delete days ${S}`,
    `Orphans: candidate hash ${H}`,
  ];

  return { ok: true, lines, hash: H };
}
