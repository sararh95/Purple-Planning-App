import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guards BL-O138 — the first deploy of `main` loaded nothing.
 *
 * FinanceContext subscribes to `collectionGroup('bnpl_plans')` filtered on
 * `userId` alone. Collection-group scope gets no automatic single-field index,
 * so production failed that listener with FAILED_PRECONDITION and the whole app
 * showed "Could not load your finances". The emulator never enforces indexes,
 * so neither the E2E smoke nor the cascade suite could see it.
 *
 * This test reads every collection-group query in src/ and checks that
 * firestore.indexes.json can serve it: one equality field needs a
 * COLLECTION_GROUP field override, more than one needs a composite index on
 * exactly those fields.
 */

const root = join(__dirname, '..', '..', '..');

type IndexField = { fieldPath: string };
type IndexConfig = {
    indexes: { collectionGroup: string; queryScope: string; fields: IndexField[] }[];
    fieldOverrides: { collectionGroup: string; fieldPath: string; indexes: { queryScope: string; order?: string }[] }[];
};
const config = JSON.parse(readFileSync(join(root, 'firestore.indexes.json'), 'utf8')) as IndexConfig;

const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
});

// Each `collectionGroup(db, 'x')` call and the `where('field', ...)` filters
// inside the same `query(...)`, up to its closing parenthesis.
const collectionGroupQueries = sourceFiles(join(root, 'src')).flatMap(file => {
    const text = readFileSync(file, 'utf8');
    return [...text.matchAll(/collectionGroup\(\s*db\s*,\s*'([^']+)'\s*\)([\s\S]*?)\)\s*\)/g)].map(match => ({
        file: file.slice(root.length + 1),
        group: match[1],
        fields: [...match[2].matchAll(/where\(\s*'([^']+)'/g)].map(where => where[1]),
    }));
});

const served = (group: string, fields: string[]) => {
    if (fields.length === 1) {
        return config.fieldOverrides.some(override => override.collectionGroup === group
            && override.fieldPath === fields[0]
            && override.indexes.some(index => index.queryScope === 'COLLECTION_GROUP' && index.order === 'ASCENDING'));
    }
    return config.indexes.some(index => index.collectionGroup === group
        && index.queryScope === 'COLLECTION_GROUP'
        && index.fields.length === fields.length
        && fields.every(field => index.fields.some(indexField => indexField.fieldPath === field)));
};

describe('firestore.indexes.json serves every collection-group query', () => {
    it('finds the BNPL plan queries (so the scan itself works)', () => {
        expect(collectionGroupQueries.filter(q => q.group === 'bnpl_plans').length).toBeGreaterThanOrEqual(2);
    });

    for (const q of collectionGroupQueries) {
        it(`${q.file}: ${q.group} where ${q.fields.join(', ')}`, () => {
            expect(q.fields.length).toBeGreaterThan(0);
            expect(served(q.group, q.fields)).toBe(true);
        });
    }
});
