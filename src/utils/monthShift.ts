export function shiftMonth(date: Date, delta: number): Date {
  if (Number.isNaN(date.getTime())) {
    return new Date(NaN);
  }

  const wholeMonths = Number.isFinite(delta) ? Math.trunc(delta) : 0;
  if (wholeMonths === 0) {
    return new Date(date.getTime());
  }

  const totalMonths = date.getFullYear() * 12 + date.getMonth() + wholeMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths - targetYear * 12;

  const probe = new Date(2000, 0, 1, 12, 0, 0, 0);
  probe.setFullYear(targetYear, targetMonth + 1, 0);
  const daysInTargetMonth = probe.getDate();
  const targetDay = Math.min(date.getDate(), daysInTargetMonth);

  const result = new Date(2000, 0, 1, 0, 0, 0, 0);
  result.setFullYear(targetYear, targetMonth, targetDay);
  result.setHours(
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
  return result;
}
