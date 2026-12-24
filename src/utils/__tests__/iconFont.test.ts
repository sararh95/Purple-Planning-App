import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

// BL-089: index.html asks Google only for the icons the app draws. An icon that
// is not in that list shows as its raw name ("payments"), so every name the
// source can draw, or could have saved, must be in icon_names.

/** Choices of the savings fund form that was removed in August 2026; saved funds may still hold them. */
const SAVED_BY_OLD_VERSIONS = [
    'card_giftcard', 'celebration', 'directions_car', 'flight', 'home_repair_service', 'medical_services', 'pets', 'school'
];

/** Icons drawn from a value. Each value is filled from an `icon` literal in the source or from the old form. */
const DRAWN_FROM_A_VALUE = [
    'acc.icon', 'budgetType.icon', 'fund.icon', 'icon', 'iconName', 'item.icon', 's.icon', 'source.icon', 'suggestion.visuals?.icon'
];

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof (value as Node | null)?.type === 'string';

const names = new Set<string>();
const fromValue = new Set<string>();

/** Every result a value can have: both sides of a choice. The conditions themselves are not icons. */
function results(node: Node): Node[] {
    if (node.type === 'JSXExpressionContainer') return results(node.expression as Node);
    if (node.type === 'ConditionalExpression') return [node.consequent, node.alternate].flatMap(part => results(part as Node));
    if (node.type === 'LogicalExpression') return [node.left, node.right].flatMap(part => results(part as Node));
    return [node];
}

/** What an icon element shows. */
function drawn(child: Node, source: string): void {
    for (const node of results(child)) {
        const text = source.slice(node.start, node.end);
        if (node.type === 'Literal') names.add(String(node.value));
        else if (node.type === 'JSXText') { if (text.trim()) names.add(text.trim()); }
        else if (node.type !== 'JSXEmptyExpression') fromValue.add(text);
    }
}

/** What an `icon` value is given. Pop-up messages also have an `icon`, but theirs is an emoji. */
function given(value: unknown): void {
    for (const node of isNode(value) ? results(value) : []) {
        if (node.type === 'Literal' && /^[a-z][a-z0-9_]*$/.test(String(node.value))) names.add(String(node.value));
    }
}

function visit(node: Node, source: string): void {
    const named = (key: string, name = 'icon') => isNode(node[key]) && (node[key] as Node).name === name;
    if (node.type === 'JSXElement') {
        const attributes = (node.openingElement as Node).attributes as Node[];
        const className = attributes.find(attribute => (attribute.name as Node | undefined)?.name === 'className');
        // Not `[&_.material-symbols-outlined]:…`, which styles the icons inside an element.
        if (className && /[\s"'`]material-symbols-/.test(source.slice(className.start, className.end))) (node.children as Node[]).forEach(child => drawn(child, source));
    }
    // icon: 'x', icon: a ? 'x' : 'y', icon="x", icon = 'x', const ICON_OPTIONS = ['x', ...]
    if (node.type === 'Property' && named('key')) given(node.value);
    if (node.type === 'JSXAttribute' && named('name')) given(node.value);
    if (node.type === 'VariableDeclarator' && named('id')) given(node.init);
    if (['AssignmentExpression', 'AssignmentPattern'].includes(node.type) && named('left')) given(node.right);
    if (node.type === 'VariableDeclarator' && named('id', 'ICON_OPTIONS')) ((node.init as Node).elements as Node[]).forEach(given);
    Object.values(node).flat().filter(isNode).forEach(child => visit(child, source));
}

for (const path of readdirSync('src', { recursive: true, encoding: 'utf8' })) {
    // QuickStatsGrid's `icon` picks a drawn (Lucide) picture, not a font icon.
    if (!/\.tsx?$/.test(path) || /__tests__|QuickStatsGrid/.test(path)) continue;
    const source = readFileSync(join('src', path), 'utf8');
    const { program, errors } = parseSync(path, source);
    if (errors.length) throw new Error(`Cannot read ${path}`);
    visit(program as unknown as Node, source);
}

const links = [...readFileSync('index.html', 'utf8').matchAll(/href="([^"]*Material\+Symbols[^"]*)"/g)]
    .map(match => new URL(match[1].replaceAll('&amp;', '&')));
const listed = (links[0]?.searchParams.get('icon_names') ?? '').split(',').filter(Boolean);

describe('icon font link', () => {
    it('is one link that never swaps in the raw icon names (BL-033)', () => {
        expect(links).toHaveLength(1);
        expect(links[0].searchParams.get('display')).toBe('block');
    });

    it('asks only for named icons, in order and without repeats (Google refuses a repeat)', () => {
        expect(listed.length).toBeGreaterThan(0);
        expect(listed).toEqual([...new Set(listed)].sort());
    });

    it('has every icon the app can draw, and no other', () => {
        expect(listed).toEqual([...new Set([...names, ...SAVED_BY_OLD_VERSIONS])].sort());
    });

    it('knows every place that draws an icon from a value', () => {
        expect([...fromValue].sort()).toEqual(DRAWN_FROM_A_VALUE);
    });
});
