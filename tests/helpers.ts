import type { NextApiHandler, NextApiRequest, NextApiResponse } from 'next';
import type { AccountConfig, AccountType, SavingsAccount, Transaction, TransactionType } from '@/models/savings';

let nextId = 0;

/** A ledger line on the fictional share "ACME"; the total defaults to quantity × price ± costs. */
export function tx(
    date: string,
    type: TransactionType,
    quantity: number,
    unitPrice: number,
    extra: Partial<Transaction> = {}
): Transaction {
    const fees = extra.fees ?? 0;
    const ttf = extra.ttf ?? 0;
    const gross = quantity * unitPrice;
    return {
        id: `t${nextId++}`,
        date,
        type,
        assetName: 'Acme',
        isin: 'FR0000000001',
        ticker: 'ACME',
        quantity,
        unitPrice,
        fees,
        ttf,
        totalAmount: type === 'Sell' ? gross - fees : gross + fees + ttf,
        ...extra,
    };
}

/** Deposit, withdrawal, dividend or fee of a flat amount. */
export function cash(date: string, type: TransactionType, totalAmount: number): Transaction {
    const assetless = type === 'Deposit' || type === 'Withdrawal';
    return tx(date, type, 0, 0, { totalAmount, ...(assetless ? { ticker: '', isin: '', assetName: '' } : {}) });
}

export function account(type: AccountType, config?: AccountConfig, id = type.toLowerCase()): SavingsAccount {
    return { id, name: `Test ${id}`, type, currency: 'EUR', ...(config ? { config } : {}) };
}

export function near(actual: number | null | undefined, expected: number, tolerance = 1e-6): void {
    if (typeof actual !== 'number' || !(Math.abs(actual - expected) <= tolerance)) {
        throw new Error(`expected ${expected} ± ${tolerance}, got ${actual}`);
    }
}

/** Residual of a rate: what the flows are worth at `end` once capitalised at `rate`. Zero for a true XIRR. */
export function futureValue(flows: [day: string, amount: number][], end: string, rate: number): number {
    return flows.reduce((sum, [day, amount]) => {
        const days = (Date.parse(end) - Date.parse(day)) / 86_400_000;
        return sum + amount * Math.pow(1 + rate, days / 365);
    }, 0);
}

/** Call an API route without a server. */
export async function call(
    handler: NextApiHandler,
    method: string,
    query: Record<string, string>,
    body?: unknown
): Promise<{ status: number; body: any }> {
    const result = { status: 200, body: undefined as any };
    const res = {
        status(code: number) { result.status = code; return res; },
        json(payload: unknown) { result.body = payload; return res; },
        setHeader() { return res; },
    };
    await handler(
        { method, query, body, headers: {} } as unknown as NextApiRequest,
        res as unknown as NextApiResponse
    );
    return result;
}
