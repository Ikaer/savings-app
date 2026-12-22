import xirr from 'xirr';

export interface Cashflow {
    amount: number; // negative = paid in, positive = received (or the terminal value)
    when: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Below this, 1 + rate has too few significant digits left to be de-annualized. */
const MIN_GROWTH = 1e-12;

/**
 * Annualized money-weighted rate of a set of cashflows, or **null when it cannot be computed**
 * (no outflow, or everything on the same day). Never 0 for "unknown": 0 is a real, flat return.
 *
 * The `xirr` package runs Newton's method, which diverges on ordinary short-period losses (−10% over
 * a month, say), so a bracketed bisection takes over when it gives up.
 */
export function solveXirr(cashflows: Cashflow[]): number | null {
    const days = cashflows.map(c => Math.floor(c.when.getTime() / DAY_MS));
    const end = Math.max(...days);
    if (cashflows.length < 2 || Math.min(...days) === end) return null;
    if (!cashflows.some(c => c.amount < 0)) return null;
    if (!cashflows.some(c => c.amount > 0)) return -1; // nothing ever came back: total loss

    let rate: number | null;
    try {
        rate = xirr(cashflows) as number;
    } catch {
        rate = bisect(cashflows.map((c, i) => ({ amount: c.amount, years: (end - days[i]) / 365 })));
    }

    return rate !== null && Number.isFinite(rate) && 1 + rate >= MIN_GROWTH ? rate : null;
}

/** Root closest to a flat return, searched on g = ln(1 + rate) so that −100% is never crossed. */
function bisect(flows: { amount: number; years: number }[]): number | null {
    const longest = Math.max(...flows.map(f => f.years));
    // Scaled by exp(−g·longest) for g > 0, which leaves the sign unchanged and avoids overflow.
    const value = (g: number) =>
        flows.reduce((sum, f) => sum + f.amount * Math.exp(g * (f.years - (g > 0 ? longest : 0))), 0);

    let near = 0;
    for (let far = 0.01; far < 700; far *= 1.3) {
        for (const sign of [-1, 1]) {
            let a = near * sign;
            let b = far * sign;
            const valueA = value(a);
            if (valueA * value(b) > 0) continue;
            for (let i = 0; i < 200; i += 1) {
                const middle = (a + b) / 2;
                if (valueA * value(middle) > 0) a = middle;
                else b = middle;
            }
            return Math.expm1((a + b) / 2);
        }
        near = far;
    }
    return null;
}
