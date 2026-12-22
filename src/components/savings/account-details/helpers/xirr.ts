import { solveXirr } from '@/lib/xirr';
import { Transaction, AnnualAccountValue } from '@/models/savings';

interface AnnualXirrPoint {
  year: number;
  value: number;
}

interface BuildAnnualXirrParams {
  transactions: Transaction[];
  annualValues: AnnualAccountValue[];
  currentValue?: number;
}

export function buildAnnualXirr({
  transactions,
  annualValues,
  currentValue
}: BuildAnnualXirrParams): AnnualXirrPoint[] {
  // Trades only: cash deposited before the first purchase must not start the series a year early.
  const trades = transactions.filter(t => t.type === 'Buy' || t.type === 'Sell');
  if (trades.length === 0) return [];

  const parsedTransactions = trades
    .map(t => ({ ...t, dateObj: new Date(`${t.date}T00:00:00`) }))
    .sort((a, b) => a.dateObj.getTime() - b.dateObj.getTime());

  const firstYear = parsedTransactions[0].dateObj.getFullYear();
  const currentYear = new Date().getFullYear();
  const annualValueMap = annualValues.reduce<Record<number, number>>((acc, entry) => {
    acc[entry.year] = entry.endValue;
    return acc;
  }, {});

  const results: AnnualXirrPoint[] = [];

  for (let year = firstYear; year <= currentYear; year += 1) {
    // The live value wins for the current year: a value recorded in it is only a past checkpoint.
    const endValue = (year === currentYear ? currentValue : undefined) ?? annualValueMap[year];
    if (endValue === undefined) continue;

    const startDate = new Date(year, 0, 1);
    const endDate = year === currentYear
      ? new Date(new Date().setHours(0, 0, 0, 0))
      : new Date(year, 11, 31);
    const startValue = year === firstYear ? 0 : annualValueMap[year - 1];
    if (startValue === undefined) continue;

    const cashflows = parsedTransactions
      .filter(t => t.dateObj >= startDate && t.dateObj <= endDate)
      .map(t => ({
        amount: t.type === 'Buy' ? -t.totalAmount : t.totalAmount,
        when: t.dateObj
      }));

    if (startValue) cashflows.unshift({ amount: -startValue, when: startDate });
    cashflows.push({ amount: endValue, when: endDate });

    const value = solveXirr(cashflows);
    if (value !== null) results.push({ year, value });
  }

  return results;
}
