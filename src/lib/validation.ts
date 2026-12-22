import { CASH_ONLY_TRANSACTION_TYPES, Transaction, TransactionType } from '@/models/savings';

const TRANSACTION_TYPES: TransactionType[] = ['Buy', 'Sell', 'Dividend', 'Fee', 'Deposit', 'Withdrawal'];

/** A real calendar day written YYYY-MM-DD: dates are compared and sorted as strings everywhere. */
export function isIsoDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Number, or numeric text, as a finite number. Undefined otherwise — an empty string is not 0. */
export function toAmount(value: unknown): number | undefined {
    if (typeof value === 'string' && value.trim() === '') return undefined;
    if (typeof value !== 'string' && typeof value !== 'number') return undefined;
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : undefined;
}

/**
 * Why a transaction cannot be recorded, or null when it can. Positions, cash and XIRR are replayed
 * from the ledger, so one text or missing amount corrupts every figure downstream. Amounts may be
 * negative: an opening balance can be a downward correction.
 */
export function transactionError(transaction: Partial<Transaction> | undefined): string | null {
    if (!transaction?.id) return 'Missing transaction id';
    const { type, date, ticker, quantity } = transaction;
    if (!type || !TRANSACTION_TYPES.includes(type)) return 'Unknown transaction type';
    if (!isIsoDate(date)) return 'Invalid date, expected YYYY-MM-DD';
    // Cash-only transactions (Deposit/Withdrawal) move cash without an asset, so they carry no ticker.
    if (!CASH_ONLY_TRANSACTION_TYPES.includes(type) && !ticker) return 'Missing ticker';
    for (const field of ['quantity', 'unitPrice', 'fees', 'ttf', 'totalAmount'] as const) {
        if (!Number.isFinite(transaction[field])) return `Invalid ${field}, expected a number`;
    }
    if ((type === 'Buy' || type === 'Sell') && !(Number(quantity) > 0)) return 'Quantity must be positive';
    return null;
}
