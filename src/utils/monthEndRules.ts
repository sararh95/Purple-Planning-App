const VALID_ACTIONS = new Set([
  'rollover',
  'deduct',
  'sinking_fund',
  'debt',
  'savings',
]);

const UNSIGNED_MONEY_RE = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

export function closeChoiceProblem(c: {
  action: string | null;
  targetGoalId: string | null;
  carry: number;
}): string | null {
  if (c == null || typeof c.action !== 'string' || !VALID_ACTIONS.has(c.action)) {
    return 'Choose what to do with the leftover money first.';
  }
  if (typeof c.carry !== 'number' || !Number.isFinite(c.carry)) {
    return 'The amount is not a number. Fix it before closing.';
  }
  if (
    c.action === 'sinking_fund' &&
    (typeof c.targetGoalId !== 'string' ||
      c.targetGoalId.length === 0 ||
      c.targetGoalId.includes('/'))
  ) {
    return 'Choose a goal for this money.';
  }
  if (c.action === 'sinking_fund' && c.carry <= 0) {
    return 'There is no money to put in a goal. Choose another action.';
  }
  return null;
}

export function parseMoneyInput(
  text: string,
  allowNegative?: boolean
): number | null {
  if (typeof text !== 'string') {
    return null;
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const negative = trimmed.startsWith('-');
  if (negative && allowNegative !== true) {
    return null;
  }
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  if (!UNSIGNED_MONEY_RE.test(unsigned)) {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return null;
  }
  return value === 0 ? 0 : value;
}

export function carryFor(i: {
  variance: number;
  adjusted: number | null;
  action: string | null;
  missingMoney: boolean;
}): number {
  const effective = i.adjusted ?? i.variance;
  if (i.action === 'sinking_fund') {
    return effective;
  }
  if (i.missingMoney) {
    return 0;
  }
  return effective;
}

export function missingMoneyAfterActionChange(
  missingMoney: boolean,
  previousAction: string | null,
  nextAction: string | null
): boolean {
  if (previousAction === nextAction) {
    return missingMoney;
  }
  return false;
}
