const NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export function typedAccountStep(form: { name: string; balance: string }): { action: 'none' | 'add' | 'refuse'; message: string } {
  const name = form != null && typeof form.name === 'string' ? form.name.trim() : '';
  const balance = form != null && typeof form.balance === 'string' ? form.balance.trim() : '';

  if (name.length === 0 && balance.length === 0) {
    return { action: 'none', message: '' };
  }

  if (name.length === 0) {
    return { action: 'refuse', message: 'Add a name for this account, or clear the boxes.' };
  }

  if (balance.length === 0) {
    return { action: 'refuse', message: `Add a balance for ${name}, or clear the boxes.` };
  }

  if (!NUMBER_PATTERN.test(balance) || !Number.isFinite(Number(balance))) {
    return { action: 'refuse', message: 'Enter the balance as a number, or clear the boxes.' };
  }

  return { action: 'add', message: '' };
}
