import { AccountSummary } from '@/models/savings';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PeriodReturn {
  /** Rate as a fraction (0.1 = 10%): annualized XIRR, or cumulative return when `annualized` is false. Null when not computable. */
  rate: number | null;
  /** False when the period is shorter than a year: annualizing it would extrapolate a few months. */
  annualized: boolean;
  /** dd/mm/yyyy start of the period, when known. */
  since?: string;
}

function formatDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

/**
 * The money-weighted return to show for an account. Under one year of history the annualized
 * XIRR is de-annualized back to the cumulative return over the actual period (same cashflows,
 * same rate, just not extrapolated to a full year) — GIPS forbids annualizing periods < 1 year.
 */
export function getPeriodReturn(summary: AccountSummary, now: Date = new Date()): PeriodReturn {
  if (!summary.xirrStartDate) {
    return { rate: summary.xirr, annualized: true };
  }

  const since = formatDate(summary.xirrStartDate);
  const start = new Date(`${summary.xirrStartDate}T00:00:00`);
  const days = Math.max(0, (now.getTime() - start.getTime()) / DAY_MS);

  if (days >= 365) {
    return { rate: summary.xirr, annualized: true, since };
  }

  if (summary.xirr === null) return { rate: null, annualized: false, since };

  return { rate: Math.pow(1 + summary.xirr, days / 365) - 1, annualized: false, since };
}

/** "+4.20%", or "—" when the return is not computable. */
export function formatReturn(rate: number | null, formatPercent: (val: number) => string): string {
  return rate === null ? '—' : `${rate >= 0 ? '+' : ''}${formatPercent(rate * 100)}`;
}

/** "XIRR (annualized, since 06/06/2025)" or "Return (since 11/02/2026)". */
export function periodReturnLabel({ annualized, since }: PeriodReturn): string {
  const qualifiers = [annualized ? 'annualized' : null, since ? `since ${since}` : null].filter(Boolean);
  const name = annualized ? 'XIRR' : 'Return';
  return qualifiers.length > 0 ? `${name} (${qualifiers.join(', ')})` : name;
}
