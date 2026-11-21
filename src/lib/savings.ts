import path from 'path';
import {
    SavingsAccount,
    AccountType,
    Transaction,
    AssetPosition,
    AccountSummary,
    CashSummary,
    DividendSummary,
    DividendAssetSummary,
    AssetPriceInfo,
    TransactionType,
    AnnualAccountValue,
    BalanceRecord,
    DepositRecord,
    AccountValuation,
    NetWorthSummary,
    PELConfig,
    LivretAConfig,
    AssuranceVieConfig,
    InteressementConfig,
} from '@/models/savings';
import { readJsonFile, writeJsonFile, ensureDirectoryExists } from './data';

const DATA_PATH = process.env.DATA_PATH || '/app/data';
const ACCOUNTS_FILE = path.join(DATA_PATH, 'accounts.json');
const ANNUAL_VALUES_DIR = path.join(DATA_PATH, 'annual-values');
const BALANCES_DIR = path.join(DATA_PATH, 'balances');
const DEPOSITS_DIR = path.join(DATA_PATH, 'deposits');

// Initialize data directories
ensureDirectoryExists(DATA_PATH);
ensureDirectoryExists(ANNUAL_VALUES_DIR);
ensureDirectoryExists(BALANCES_DIR);
ensureDirectoryExists(DEPOSITS_DIR);

/**
 * Get all savings accounts
 */
export function getAllSavingsAccounts(): SavingsAccount[] {
    return readJsonFile<SavingsAccount[]>(ACCOUNTS_FILE, []);
}

/**
 * Get a specific savings account by ID
 */
export function getSavingsAccount(id: string): SavingsAccount | undefined {
    const accounts = getAllSavingsAccounts();
    return accounts.find(a => a.id === id);
}

/**
 * Save or update a savings account
 */
export function saveSavingsAccount(account: SavingsAccount): boolean {
    const accounts = getAllSavingsAccounts();
    const index = accounts.findIndex(a => a.id === account.id);

    if (account.isDefault) {
        for (const existing of accounts) {
            if (existing.id !== account.id && existing.isDefault) {
                existing.isDefault = false;
            }
        }
    }

    if (index >= 0) {
        accounts[index] = account;
    } else {
        accounts.push(account);
    }

    return writeJsonFile(ACCOUNTS_FILE, accounts);
}

/**
 * Set the default savings account (exclusive)
 */
export function setDefaultSavingsAccount(accountId: string): SavingsAccount[] | null {
    const accounts = getAllSavingsAccounts();
    const target = accounts.find(a => a.id === accountId);

    if (!target) {
        return null;
    }

    const updated = accounts.map(account => ({
        ...account,
        isDefault: account.id === accountId
    }));

    const success = writeJsonFile(ACCOUNTS_FILE, updated);
    return success ? updated : null;
}

/**
 * Get transactions for a specific account
 */
export function getTransactions(accountId: string): Transaction[] {
    const transactionsFile = path.join(DATA_PATH, 'transactions', `${accountId}.json`);
    return readJsonFile<Transaction[]>(transactionsFile, []);
}

/**
 * Save transactions for a specific account
 */
export function saveTransactions(accountId: string, transactions: Transaction[]): boolean {
    const transactionsDir = path.join(DATA_PATH, 'transactions');
    ensureDirectoryExists(transactionsDir);
    const transactionsFile = path.join(transactionsDir, `${accountId}.json`);
    return writeJsonFile(transactionsFile, transactions);
}

/**
 * Get annual account values for a specific account
 */
export function getAnnualAccountValues(accountId: string): AnnualAccountValue[] {
    const valuesFile = path.join(ANNUAL_VALUES_DIR, `${accountId}.json`);
    return readJsonFile<AnnualAccountValue[]>(valuesFile, []);
}

/**
 * Save annual account values for a specific account
 */
export function saveAnnualAccountValues(accountId: string, values: AnnualAccountValue[]): boolean {
    const valuesFile = path.join(ANNUAL_VALUES_DIR, `${accountId}.json`);
    return writeJsonFile(valuesFile, values);
}

/**
 * Add a transaction to an account
 */
export function addTransaction(accountId: string, transaction: Transaction): boolean {
    const transactions = getTransactions(accountId);
    transactions.push(transaction);
    return saveTransactions(accountId, transactions);
}

/**
 * Update an existing transaction in an account
 */
export function updateTransaction(accountId: string, transaction: Transaction): boolean {
    const transactions = getTransactions(accountId);
    const index = transactions.findIndex(t => t.id === transaction.id);
    if (index === -1) return false;
    transactions[index] = transaction;
    return saveTransactions(accountId, transactions);
}

/**
 * Delete a transaction from an account by id. Returns false if no matching id exists.
 */
export function deleteTransaction(accountId: string, transactionId: string): boolean {
    const transactions = getTransactions(accountId);
    const filtered = transactions.filter(t => t.id !== transactionId);
    if (filtered.length === transactions.length) return false;
    return saveTransactions(accountId, filtered);
}

/**
 * Calculate positions and aggregation for an account
 */
export function calculateAccountPositions(
    accountId: string,
    currentPrices: Record<string, number>,
    /** YYYY-MM-DD — replay the ledger only up to this date (inclusive). Defaults to the whole ledger. */
    asOfDate?: string
): AssetPosition[] {
    const transactions = getTransactions(accountId).filter(t => !asOfDate || t.date <= asOfDate);
    const positionsMap: Record<string, AssetPosition> = {};

    for (const t of transactions) {
        // Only Buy/Sell affect positions. Dividend/Fee/Deposit/Withdrawal are cash movements
        // (dividends are income, not a cost-basis reduction) and are handled separately.
        if (t.type !== 'Buy' && t.type !== 'Sell') continue;

        if (!positionsMap[t.ticker]) {
            positionsMap[t.ticker] = {
                ticker: t.ticker,
                isin: t.isin,
                name: t.assetName,
                quantity: 0,
                averagePurchasePrice: 0,
                totalInvested: 0,
                currentPrice: currentPrices[t.ticker] || 0,
                currentValue: 0,
                unrealizedGainLoss: 0,
                unrealizedGainLossPercentage: 0
            };
        }

        const pos = positionsMap[t.ticker];

        if (t.type === 'Buy') {
            const newQuantity = pos.quantity + t.quantity;
            const newInvested = pos.totalInvested + t.totalAmount;
            pos.averagePurchasePrice = newInvested / newQuantity; // This is a simplified weighted average
            pos.quantity = newQuantity;
            pos.totalInvested = newInvested;
        } else if (t.type === 'Sell') {
            // For sales, we reduce quantity but totalInvested is tricky. 
            // Simplified: we reduce totalInvested proportionally to the average buy price
            const saleRatio = t.quantity / pos.quantity;
            pos.totalInvested -= pos.totalInvested * saleRatio;
            pos.quantity -= t.quantity;
        }
    }

    // Final calculations
    return Object.values(positionsMap)
    .filter(pos => Object.prototype.hasOwnProperty.call(currentPrices, pos.ticker))
    .map(pos => {
        pos.currentPrice = currentPrices[pos.ticker];
        pos.currentValue = pos.quantity * pos.currentPrice;
        pos.unrealizedGainLoss = pos.currentValue - pos.totalInvested;
        pos.unrealizedGainLossPercentage = pos.totalInvested > 0
            ? (pos.unrealizedGainLoss / pos.totalInvested) * 100
            : 0;
        return pos;
    });
}

export function findMissingTickerPrices(tickers: string[], currentPrices: Record<string, number>): string[] {
    return tickers.filter(ticker => !Object.prototype.hasOwnProperty.call(currentPrices, ticker));
}

/**
 * Derive the uninvested cash balance of an account from its full transaction ledger.
 * Cash = deposits − withdrawals + dividends + (sell proceeds − buy costs − explicit fees).
 * Buy/Sell `totalAmount` already bakes in fees/ttf, so fees are not double-counted.
 */
export function calculateCashBalance(accountId: string): CashSummary {
    const transactions = getTransactions(accountId);
    let fromDeposits = 0;
    let fromDividends = 0;
    let fromTrades = 0;

    for (const t of transactions) {
        switch (t.type) {
            case 'Deposit': fromDeposits += t.totalAmount; break;
            case 'Withdrawal': fromDeposits -= t.totalAmount; break;
            case 'Dividend': fromDividends += t.totalAmount; break;
            case 'Buy': fromTrades -= t.totalAmount; break;
            case 'Sell': fromTrades += t.totalAmount; break;
            case 'Fee': fromTrades -= t.totalAmount; break;
        }
    }

    return {
        balance: fromDeposits + fromDividends + fromTrades,
        fromDeposits,
        fromDividends,
        fromTrades,
    };
}

/**
 * Aggregate dividend income for an account: total, per-year, and per-asset (with yield-on-cost).
 * Yield-on-cost uses the live cost basis from calculateAccountPositions.
 */
export function calculateDividendSummary(accountId: string, currentPrices: Record<string, number>): DividendSummary {
    const transactions = getTransactions(accountId);
    const dividends = transactions.filter(t => t.type === 'Dividend');

    const positions = calculateAccountPositions(accountId, currentPrices);
    const basisByTicker = positions.reduce<Record<string, number>>((acc, p) => {
        acc[p.ticker] = p.totalInvested;
        return acc;
    }, {});

    const byYearMap = new Map<number, number>();
    const byAssetMap = new Map<string, DividendAssetSummary>();
    let total = 0;

    for (const t of dividends) {
        total += t.totalAmount;

        const year = new Date(`${t.date}T00:00:00`).getFullYear();
        byYearMap.set(year, (byYearMap.get(year) ?? 0) + t.totalAmount);

        const key = t.ticker || t.isin || t.assetName;
        const existing = byAssetMap.get(key);
        if (existing) {
            existing.total += t.totalAmount;
        } else {
            byAssetMap.set(key, {
                ticker: t.ticker,
                isin: t.isin,
                name: t.assetName,
                total: t.totalAmount,
                costBasis: 0,
                yieldOnCost: 0,
            });
        }
    }

    const byAsset = Array.from(byAssetMap.values())
        .map(entry => {
            const costBasis = basisByTicker[entry.ticker] ?? 0;
            return {
                ...entry,
                costBasis,
                yieldOnCost: costBasis > 0 ? entry.total / costBasis : 0,
            };
        })
        .sort((a, b) => b.total - a.total);

    const byYear = Array.from(byYearMap.entries())
        .map(([year, amount]) => ({ year, amount }))
        .sort((a, b) => a.year - b.year);

    return { total, byYear, byAsset };
}

// ── Balance Records (CompteCourant, PEL, LivretA, AssuranceVie) ────────────

export function getBalanceRecords(accountId: string): BalanceRecord[] {
    const file = path.join(BALANCES_DIR, `${accountId}.json`);
    const records = readJsonFile<BalanceRecord[]>(file, []);
    return records.sort((a, b) => b.date.localeCompare(a.date)); // newest first
}

export function saveBalanceRecords(accountId: string, records: BalanceRecord[]): boolean {
    const file = path.join(BALANCES_DIR, `${accountId}.json`);
    return writeJsonFile(file, records);
}

export function addBalanceRecord(accountId: string, record: BalanceRecord): boolean {
    const records = getBalanceRecords(accountId);
    // Replace if same date exists, otherwise add
    const idx = records.findIndex(r => r.date === record.date);
    if (idx >= 0) {
        records[idx] = record;
    } else {
        records.push(record);
    }
    return saveBalanceRecords(accountId, records);
}

export function getLatestBalance(accountId: string): BalanceRecord | null {
    const records = getBalanceRecords(accountId);
    return records.length > 0 ? records[0] : null;
}

// ── Deposit Records (Intéressement) ────────────────────────────────────────────

export function getDepositRecords(accountId: string): DepositRecord[] {
    const file = path.join(DEPOSITS_DIR, `${accountId}.json`);
    return readJsonFile<DepositRecord[]>(file, []);
}

export function saveDepositRecords(accountId: string, records: DepositRecord[]): boolean {
    const file = path.join(DEPOSITS_DIR, `${accountId}.json`);
    return writeJsonFile(file, records);
}

export function addOrUpdateDeposit(accountId: string, deposit: DepositRecord): boolean {
    const records = getDepositRecords(accountId);
    const idx = records.findIndex(r => r.id === deposit.id);
    if (idx >= 0) {
        records[idx] = deposit;
    } else {
        records.push(deposit);
    }
    return saveDepositRecords(accountId, records);
}

export function deleteDeposit(accountId: string, depositId: string): boolean {
    const records = getDepositRecords(accountId);
    const filtered = records.filter(r => r.id !== depositId);
    if (filtered.length === records.length) return false;
    return saveDepositRecords(accountId, filtered);
}

import xirr from 'xirr';

/**
 * Calculate XIRR
 */
export function calculateXIRR(transactions: Transaction[], currentValue: number, asOf: Date = new Date()): number {
    if (transactions.length === 0) return 0;

    // XIRR is intentionally stock-only: only Buy/Sell are cashflows and the terminal value is the
    // stock value. Dividend/Fee/Deposit/Withdrawal are excluded so they never leak into the rate.
    const cashflows = transactions
        .filter(t => t.type === 'Buy' || t.type === 'Sell')
        .map(t => ({
            amount: t.type === 'Buy' ? -t.totalAmount : t.totalAmount, // Negative for buy, positive for sell
            when: new Date(t.date)
        }));

    // Add the terminal value (current value of the portfolio) as a positive cashflow at `asOf`
    cashflows.push({
        amount: currentValue,
        when: asOf
    });

    try {
        // xirr can throw if it doesn't converge or if there are no negative/positive cashflows
        return xirr(cashflows);
    } catch (error) {
        console.error('XIRR calculation failed:', error);
        return 0;
    }
}

/**
 * Calculate current year XIRR for an account
 */
export function calculateCurrentYearXIRR(accountId: string, currentValue: number, asOf: Date = new Date()): number {
    const transactions = getTransactions(accountId);
    if (transactions.length === 0) return 0;

    const now = new Date(asOf);
    const year = now.getFullYear();
    const startDate = new Date(year, 0, 1);
    const endDate = new Date(now.setHours(0, 0, 0, 0));

    const annualValues = getAnnualAccountValues(accountId);
    const previousYearValue = annualValues.find(v => v.year === year - 1)?.endValue;

    const firstTransactionYear = Math.min(
        ...transactions.map(t => new Date(`${t.date}T00:00:00`).getFullYear())
    );

    if (previousYearValue === undefined && firstTransactionYear !== year) {
        return 0;
    }

    const startValue = previousYearValue ?? 0;

    const cashflows = transactions
        .filter(t => t.type === 'Buy' || t.type === 'Sell')
        .map(t => ({
            amount: t.type === 'Buy' ? -t.totalAmount : t.totalAmount,
            when: new Date(`${t.date}T00:00:00`)
        }))
        .filter(t => t.when >= startDate && t.when <= endDate);

    cashflows.unshift({ amount: -startValue, when: startDate });
    cashflows.push({ amount: currentValue, when: endDate });

    try {
        return xirr(cashflows);
    } catch (error) {
        console.error('Current year XIRR calculation failed:', error);
        return 0;
    }
}

/**
 * Get account summary
 */
export function getAccountSummary(accountId: string, currentPrices: Record<string, number>): AccountSummary | undefined {
    const account = getSavingsAccount(accountId);
    if (!account) return undefined;

    const positions = calculateAccountPositions(accountId, currentPrices);
    const totalInvested = positions.reduce((acc, p) => acc + p.totalInvested, 0);
    const currentValueSum = positions.reduce((acc, p) => acc + p.currentValue, 0);
    const totalGainLoss = currentValueSum - totalInvested;

    const transactions = getTransactions(accountId);
    const xirr = calculateXIRR(transactions, currentValueSum);
    // Same Buy/Sell filter as calculateXIRR, so the date marks the start of the period it covers.
    const xirrStartDate = transactions
        .filter(t => t.type === 'Buy' || t.type === 'Sell')
        .map(t => t.date)
        .sort()[0];

    const summary: AccountSummary = {
        accountId,
        totalInvested,
        currentValue: currentValueSum,
        totalGainLoss,
        xirr,
        ...(xirrStartDate ? { xirrStartDate } : {})
    };

    // PEA carries a cash balance and dividend income alongside the stock-only figures above.
    if (account.type === 'PEA') {
        summary.cash = calculateCashBalance(accountId);
        summary.dividends = calculateDividendSummary(accountId, currentPrices);
    }

    return summary;
}

// ══════════════════════════════════════════════════════════════════════════════
// Valuation functions — one per account type, all returning AccountValuation
// ══════════════════════════════════════════════════════════════════════════════

function daysBetween(a: string, b: string): number {
    const msPerDay = 1000 * 60 * 60 * 24;
    return Math.floor((new Date(b).getTime() - new Date(a).getTime()) / msPerDay);
}

function yearsBetween(a: string, b: string): number {
    return daysBetween(a, b) / 365.25;
}

/**
 * Start of the interest accrual for an annually-credited account (PEL, Livret A): Jan 1 of the
 * snapshot's year. Interest is only credited on Dec 31, so a balance recorded mid-year never
 * includes the current year's interest — accruing from the snapshot date would wipe the interest
 * already earned every time an unchanged balance is recorded. Assumes no deposits during the year.
 */
function accrualStartDate(balanceDate: string): string {
    return `${balanceDate.slice(0, 4)}-01-01`;
}

/**
 * Valuate a PEA account using live market prices.
 * This calls the existing getAccountSummary logic.
 */
async function valuatePEA(account: SavingsAccount, currentPrices: Record<string, number>): Promise<AccountValuation> {
    const summary = getAccountSummary(account.id, currentPrices);

    // Net worth includes the PEA's uninvested cash. Cash is treated as a neutral, zero-gain
    // component: it is added to both currentValue and totalContributed so gain/loss stays equal
    // to stock performance (the detail-page Performance card and XIRR remain stock-only).
    const stockValue = summary?.currentValue ?? 0;
    const stockInvested = summary?.totalInvested ?? 0;
    const stockGainLoss = summary?.totalGainLoss ?? 0;
    // Floor at 0: a negative derived cash balance is physically impossible (you can't spend money
    // you never had) and only signals under-recorded deposits. Folding a negative balance in would
    // wrongly subtract the cost basis from net worth, collapsing currentValue toward the gain.
    const cash = Math.max(0, summary?.cash?.balance ?? 0);

    return {
        accountId: account.id,
        accountName: account.name,
        accountType: account.type,
        currentValue: stockValue + cash,
        totalContributed: stockInvested + cash,
        totalGainLoss: stockGainLoss,
        gainLossPercentage: stockInvested > 0
            ? (stockGainLoss / stockInvested) * 100
            : 0,
        lastUpdated: new Date().toISOString().split('T')[0],
        isEstimated: false,
    };
}

/**
 * Valuate a Compte Courant — just the latest balance snapshot.
 */
function valuateCompteCourant(account: SavingsAccount): AccountValuation {
    const latest = getLatestBalance(account.id);
    const value = latest?.balance ?? 0;

    return {
        accountId: account.id,
        accountName: account.name,
        accountType: account.type,
        currentValue: value,
        totalContributed: value, // No savings, contributed == current
        totalGainLoss: 0,
        gainLossPercentage: 0,
        lastUpdated: latest?.date ?? '',
        isEstimated: false,
    };
}

/**
 * Valuate Intéressement — sum of current values across all deposits.
 */
function valuateInteressement(account: SavingsAccount): AccountValuation {
    const deposits = getDepositRecords(account.id);
    const totalDeposited = deposits.reduce((s, d) => s + d.deposit_amount, 0);
    const currentValue = deposits.reduce((s, d) => s + d.current_value, 0);
    const gainLoss = currentValue - totalDeposited;
    const latestValueDate = deposits.length > 0
        ? deposits.sort((a, b) => b.value_date.localeCompare(a.value_date))[0].value_date
        : '';

    return {
        accountId: account.id,
        accountName: account.name,
        accountType: account.type,
        currentValue,
        totalContributed: totalDeposited,
        totalGainLoss: gainLoss,
        gainLossPercentage: totalDeposited > 0 ? (gainLoss / totalDeposited) * 100 : 0,
        lastUpdated: latestValueDate,
        isEstimated: false,
    };
}

/**
 * Valuate PEL — year-to-date interest on the last known balance.
 */
function valuatePEL(account: SavingsAccount): AccountValuation {
    const config = account.config as PELConfig | undefined;
    const latest = getLatestBalance(account.id);

    if (!latest || !config) {
        return {
            accountId: account.id,
            accountName: account.name,
            accountType: account.type,
            currentValue: latest?.balance ?? 0,
            totalContributed: latest?.balance ?? 0,
            totalGainLoss: 0,
            gainLossPercentage: 0,
            lastUpdated: latest?.date ?? '',
            isEstimated: false,
        };
    }

    const today = new Date().toISOString().split('T')[0];
    const fractionOfYear = daysBetween(accrualStartDate(latest.date), today) / 365;

    // Tax regime
    const openingDate = config.opening_date;
    const accountAgeYears = yearsBetween(openingDate, today);
    const openedBefore2018 = new Date(openingDate).getFullYear() < 2018;
    const taxRate = openedBefore2018 && accountAgeYears < 12 ? 0.172 : 0.30;
    const netRate = config.gross_rate * (1 - taxRate);

    // Linear interpolation for the year to date, since interest is credited annually
    const estimatedValue = latest.balance * (1 + netRate * fractionOfYear);

    // Total contributed: use oldest balance if available, otherwise current balance
    const allBalances = getBalanceRecords(account.id);
    const oldest = allBalances.length > 0
        ? allBalances[allBalances.length - 1]
        : latest;

    return {
        accountId: account.id,
        accountName: account.name,
        accountType: account.type,
        currentValue: Math.round(estimatedValue * 100) / 100,
        totalContributed: oldest.balance,
        totalGainLoss: Math.round((estimatedValue - oldest.balance) * 100) / 100,
        gainLossPercentage: oldest.balance > 0
            ? Math.round(((estimatedValue - oldest.balance) / oldest.balance) * 10000) / 100
            : 0,
        lastUpdated: latest.date,
        isEstimated: fractionOfYear > 0,
    };
}

/**
 * Valuate Livret A — tax-free year-to-date interest on the last known balance.
 */
function valuateLivretA(account: SavingsAccount): AccountValuation {
    const config = account.config as LivretAConfig | undefined;
    const latest = getLatestBalance(account.id);

    if (!latest || !config) {
        return {
            accountId: account.id,
            accountName: account.name,
            accountType: account.type,
            currentValue: latest?.balance ?? 0,
            totalContributed: latest?.balance ?? 0,
            totalGainLoss: 0,
            gainLossPercentage: 0,
            lastUpdated: latest?.date ?? '',
            isEstimated: false,
        };
    }

    const today = new Date().toISOString().split('T')[0];
    const fractionOfYear = daysBetween(accrualStartDate(latest.date), today) / 365;

    // Livret A is tax-free — rate is already net
    const estimatedValue = latest.balance * (1 + config.current_rate * fractionOfYear);

    const allBalances = getBalanceRecords(account.id);
    const oldest = allBalances.length > 0
        ? allBalances[allBalances.length - 1]
        : latest;

    return {
        accountId: account.id,
        accountName: account.name,
        accountType: account.type,
        currentValue: Math.round(estimatedValue * 100) / 100,
        totalContributed: oldest.balance,
        totalGainLoss: Math.round((estimatedValue - oldest.balance) * 100) / 100,
        gainLossPercentage: oldest.balance > 0
            ? Math.round(((estimatedValue - oldest.balance) / oldest.balance) * 10000) / 100
            : 0,
        lastUpdated: latest.date,
        isEstimated: fractionOfYear > 0,
    };
}

/**
 * Count the recurring premiums credited between the opening date and `to`, excluding the opening
 * deposit itself (that one is `initial_deposit`).
 *
 * Premiums are debited at month end, so the count is simply the number of whole calendar months
 * that have turned over since the opening month: a premium for month M is counted from the first
 * day of M+1. Anchoring on the opening day-of-month instead would jump a month mid-month — for a
 * 19 October opening it reported 34 premiums on 10 August and 35 on 24 August, though no premium
 * fell in between.
 *
 * Crediting drifts across the boundary in practice (the 31 December premium can land on 3 January),
 * so this stays a +/- one-premium estimate. Note that `isEstimated` does not cover it: that flag
 * means the value was projected past the last recorded balance, and the contributed/gain split is
 * a reconstruction on every day, including the day a balance is recorded.
 */
function countMonthlyContributions(openingDate: string, to: string): number {
    const start = new Date(`${openingDate}T00:00:00`);
    const end = new Date(`${to}T00:00:00`);
    if (end < start) return 0;

    const months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());
    return Math.max(0, months);
}

/**
 * Valuate Assurance-Vie — last balance, projected forward at the configured yield and topped up
 * with the monthly premiums paid since.
 *
 * Contributions are reconstructed from `opening_date` + `initial_deposit` + `monthly_contribution`
 * rather than read from a ledger (there is none for this type), so the contributed/gain split is an
 * estimate — but an estimate is what the account is, and treating the whole balance as contributed
 * capital reported a structurally impossible zero gain that also understated net-worth gain.
 */
function valuateAssuranceVie(account: SavingsAccount): AccountValuation {
    const config = account.config as AssuranceVieConfig | undefined;
    const latest = getLatestBalance(account.id);

    if (!latest || !config) {
        return {
            accountId: account.id,
            accountName: account.name,
            accountType: account.type,
            currentValue: latest?.balance ?? 0,
            totalContributed: latest?.balance ?? 0,
            totalGainLoss: 0,
            gainLossPercentage: 0,
            lastUpdated: latest?.date ?? '',
            isEstimated: false,
        };
    }

    const today = new Date().toISOString().split('T')[0];
    const fractionOfYear = Math.max(0, daysBetween(latest.date, today) / 365);

    const premiumsToDate = countMonthlyContributions(config.opening_date, today);
    const premiumsAtAnchor = countMonthlyContributions(config.opening_date, latest.date);
    // Premiums credited strictly after the anchor snapshot (the snapshot already contains its own).
    const contributionsSince = config.monthly_contribution * (premiumsToDate - premiumsAtAnchor);

    // Same linear interpolation as PEL/LivretA: the yield is applied to the anchor balance only,
    // not to premiums paid part-way through the window.
    const projectedBalance = latest.balance * (1 + config.last_annual_yield * fractionOfYear);
    const estimatedValue = projectedBalance + contributionsSince;

    // The "versement initial" is often larger than the recurring premium; fall back to the premium
    // so accounts configured before this field existed keep their previous numbers.
    const initialDeposit = config.initial_deposit ?? config.monthly_contribution;
    const totalContributed = initialDeposit + config.monthly_contribution * premiumsToDate;
    const gainLoss = estimatedValue - totalContributed;

    return {
        accountId: account.id,
        accountName: account.name,
        accountType: account.type,
        currentValue: Math.round(estimatedValue * 100) / 100,
        totalContributed: Math.round(totalContributed * 100) / 100,
        totalGainLoss: Math.round(gainLoss * 100) / 100,
        gainLossPercentage: totalContributed > 0
            ? Math.round((gainLoss / totalContributed) * 10000) / 100
            : 0,
        lastUpdated: latest.date,
        isEstimated: fractionOfYear > 0,
    };
}

/**
 * Get the valuation of a single account.
 * For PEA accounts, currentPrices must be provided.
 */
export async function getAccountValuation(
    account: SavingsAccount,
    currentPrices?: Record<string, number>
): Promise<AccountValuation> {
    switch (account.type) {
        case 'PEA':
            return valuatePEA(account, currentPrices ?? {});
        case 'CompteCourant':
            return valuateCompteCourant(account);
        case 'Interessement':
            return valuateInteressement(account);
        case 'PEL':
            return valuatePEL(account);
        case 'LivretA':
            return valuateLivretA(account);
        case 'AssuranceVie':
            return valuateAssuranceVie(account);
        default:
            return {
                accountId: account.id,
                accountName: account.name,
                accountType: account.type,
                currentValue: 0,
                totalContributed: 0,
                totalGainLoss: 0,
                gainLossPercentage: 0,
                lastUpdated: '',
                isEstimated: false,
            };
    }
}

/**
 * Compute net worth: sum of all account valuations.
 */
export async function getNetWorth(currentPrices?: Record<string, number>): Promise<NetWorthSummary> {
    const accounts = getAllSavingsAccounts();
    const valuations = await Promise.all(
        accounts.map(account => getAccountValuation(account, currentPrices))
    );
    const total = valuations.reduce((sum, v) => sum + v.currentValue, 0);
    return {
        total: Math.round(total * 100) / 100,
        accounts: valuations,
    };
}

export async function getNetWorthWithCurrentPrices(): Promise<NetWorthSummary> {
    const accounts = getAllSavingsAccounts();
    const allTickers = Array.from(new Set(accounts.flatMap(account => getPricedTickers(account.id))));
    const currentPrices = await fetchPricesOrThrow(allTickers);
    return getNetWorth(currentPrices);
}

/**
 * Raised instead of returning a valuation derived from an incomplete price set.
 * Carries the offending tickers so callers can report them without re-deriving the list.
 */
export class MissingPricesError extends Error {
    readonly missing: string[];
    readonly requested: string[];

    constructor(missing: string[], requested: string[]) {
        super(
            `Market prices unavailable for ${missing.length} of ${requested.length} holding(s): ` +
            `${missing.join(', ')}. Refusing to report a valuation that would understate the account.`
        );
        this.name = 'MissingPricesError';
        this.missing = missing;
        this.requested = requested;
    }
}

/**
 * Tickers an account needs a live price for. Deliberately Buy/Sell only, matching exactly what
 * `calculateAccountPositions` prices: Deposit/Withdrawal carry an empty ticker, and a Dividend or
 * Fee on a since-liquidated holding would otherwise demand a price nothing consumes — either way
 * tripping the missing-price guard over a ticker no valuation depends on.
 */
export function getPricedTickers(accountId: string): string[] {
    const transactions = getTransactions(accountId);
    return Array.from(
        new Set(
            transactions
                .filter(t => t.type === 'Buy' || t.type === 'Sell')
                .map(t => t.ticker)
                .filter(Boolean)
        )
    );
}

/**
 * Fetch live prices, failing closed if any ticker is unpriced.
 *
 * Every price-dependent figure — positions, invested amount, gain/loss, XIRR — is derived from this
 * map, and `calculateAccountPositions` drops unpriced holdings entirely. A partial fetch therefore
 * does not degrade gracefully: it reports a PEA as worth its cash balance alone, with
 * `isEstimated: false`. Callers that need prices must go through here rather than calling
 * `fetchCurrentPrices` directly, so the guard cannot be forgotten at one entry point.
 */
export async function fetchPricesOrThrow(tickers: string[]): Promise<Record<string, number>> {
    if (tickers.length === 0) return {};

    const { fetchCurrentPrices } = await import('./finance');
    const currentPrices = await fetchCurrentPrices(tickers);

    const missing = findMissingTickerPrices(tickers, currentPrices);
    if (missing.length > 0) {
        throw new MissingPricesError(missing, tickers);
    }
    return currentPrices;
}

// Historical data storage functions

const HISTORICAL_DIR = path.join(DATA_PATH, 'historical');
const HISTORICAL_ASSETS_DIR = path.join(HISTORICAL_DIR, 'assets');
const HISTORICAL_ACCOUNTS_DIR = path.join(HISTORICAL_DIR, 'accounts');
const HISTORICAL_GENERAL_DIR = path.join(HISTORICAL_DIR, 'general');
const HISTORICAL_WEALTH_FILE = path.join(HISTORICAL_GENERAL_DIR, 'wealth.json');

export interface HistoricalAssetRecord {
    timestamp: string;
    isin: string;
    ticker: string;
    name: string;
    quantity: number;
    averagePurchasePrice: number;
    totalInvested: number;
    currentPrice: number;
    currentValue: number;
    unrealizedGainLoss: number;
    unrealizedGainLossPercentage: number;
}

export interface HistoricalAccountRecord {
    timestamp: string;
    accountId: string;
    accountName: string;
    totalInvested: number;
    currentValue: number;
    totalGainLoss: number;
    xirr: number;
    currentYearXirr: number;
    /** Reconstructed after the fact from the ledger + historical closes, not snapshotted by the cron. */
    backfilled?: boolean;
}

export interface HistoricalWealthRecord {
    timestamp: string;
    total: number;
    accountsCount: number;
}

function sanitizeFileSegmentForAssets(value: string): string {
    const trimmed = value.trim();
    const safe = trimmed.replace(/[^a-zA-Z0-9_-]/g, '');
    return safe || 'unknown';
}

function sanitizeFileSegmentForAccounts(value: string): string {
    const trimmed = value.trim().toLowerCase();
    const dashed = trimmed.replace(/\s+/g, '-');
    const safe = dashed.replace(/[^a-z0-9_-]/g, '');
    return safe || 'unknown';
}

function getAssetFilePath(isin: string, ticker: string): string {
    const base = sanitizeFileSegmentForAssets(isin || ticker || 'unknown');
    return path.join(HISTORICAL_ASSETS_DIR, `${base}.json`);
}

function getAccountHistoricalFilePath(accountName: string, accountId: string): string {
    const base = sanitizeFileSegmentForAccounts(accountName || accountId || 'unknown');
    return path.join(HISTORICAL_ACCOUNTS_DIR, `${base}.json`);
}

/**
 * Store current asset values to historical records
 * Returns the number of assets stored and the timestamp
 */
export async function storeHistoricalAssetsValues(): Promise<{
    assetCount: number;
    timestamp: string;
}> {
    const accounts = getAllSavingsAccounts();
    const transactionsByAccount = accounts.map(account => ({
        accountId: account.id,
        transactions: getTransactions(account.id)
    }));

    const allTickers = Array.from(
        new Set(transactionsByAccount.flatMap(entry => entry.transactions.map(t => t.ticker).filter(Boolean)))
    );

    const { fetchCurrentPrices } = await import('./finance');
    const currentPrices = await fetchCurrentPrices(allTickers);
    const missingTickers = findMissingTickerPrices(allTickers, currentPrices);
    if (missingTickers.length > 0) {
        throw new Error(`Aborting historical asset storage: missing market prices for ${missingTickers.length} ticker(s): ${missingTickers.join(', ')}`);
    }
    
    interface AggregatedAsset {
        isin: string;
        ticker: string;
        name: string;
        quantity: number;
        totalInvested: number;
        currentValue: number;
    }
    
    const aggregated: Record<string, AggregatedAsset> = {};

    transactionsByAccount.forEach(entry => {
        const positions = calculateAccountPositions(entry.accountId, currentPrices);
        positions.forEach(pos => {
            const key = pos.isin || pos.ticker;
            if (!key) return;

            if (!aggregated[key]) {
                aggregated[key] = {
                    isin: pos.isin || key,
                    ticker: pos.ticker,
                    name: pos.name,
                    quantity: 0,
                    totalInvested: 0,
                    currentValue: 0
                };
            }

            aggregated[key].quantity += pos.quantity;
            aggregated[key].totalInvested += pos.totalInvested;
            aggregated[key].currentValue += pos.currentValue;
        });
    });

    ensureDirectoryExists(HISTORICAL_ASSETS_DIR);
    const timestamp = new Date().toISOString();
    let writtenCount = 0;

    Object.values(aggregated).forEach(asset => {
        const averagePurchasePrice = asset.quantity > 0 ? asset.totalInvested / asset.quantity : 0;
        const currentPrice = asset.quantity > 0 ? asset.currentValue / asset.quantity : 0;
        const unrealizedGainLoss = asset.currentValue - asset.totalInvested;
        const unrealizedGainLossPercentage = asset.totalInvested > 0
            ? (unrealizedGainLoss / asset.totalInvested) * 100
            : 0;

        const record: HistoricalAssetRecord = {
            timestamp,
            isin: asset.isin,
            ticker: asset.ticker,
            name: asset.name,
            quantity: asset.quantity,
            averagePurchasePrice,
            totalInvested: asset.totalInvested,
            currentPrice,
            currentValue: asset.currentValue,
            unrealizedGainLoss,
            unrealizedGainLossPercentage
        };

        const filePath = getAssetFilePath(asset.isin, asset.ticker);
        const existing = readJsonFile<HistoricalAssetRecord[]>(filePath, []);
        existing.push(record);

        if (writeJsonFile(filePath, existing)) {
            writtenCount += 1;
        }
    });

    return { assetCount: writtenCount, timestamp };
}

/**
 * Store current account values to historical records
 * Returns the number of accounts stored and the timestamp
 */
export async function storeHistoricalAccountsValues(): Promise<{
    accountCount: number;
    timestamp: string;
}> {
    const accounts = getAllSavingsAccounts();
    const allTransactions = accounts.flatMap(account => getTransactions(account.id));
    const allTickers = Array.from(new Set(allTransactions.map(t => t.ticker).filter(Boolean)));

    const { fetchCurrentPrices } = await import('./finance');
    const currentPrices = await fetchCurrentPrices(allTickers);
    const missingTickers = findMissingTickerPrices(allTickers, currentPrices);
    if (missingTickers.length > 0) {
        throw new Error(`Aborting historical account storage: missing market prices for ${missingTickers.length} ticker(s): ${missingTickers.join(', ')}`);
    }

    ensureDirectoryExists(HISTORICAL_ACCOUNTS_DIR);
    const timestamp = new Date().toISOString();
    let writtenCount = 0;

    accounts.forEach(account => {
        const summary = getAccountSummary(account.id, currentPrices);
        if (!summary) return;

        const currentYearXirr = calculateCurrentYearXIRR(account.id, summary.currentValue);

        const record: HistoricalAccountRecord = {
            timestamp,
            accountId: account.id,
            accountName: account.name,
            totalInvested: summary.totalInvested,
            currentValue: summary.currentValue,
            totalGainLoss: summary.totalGainLoss,
            xirr: summary.xirr,
            currentYearXirr
        };

        const filePath = getAccountHistoricalFilePath(account.name, account.id);
        const existing = readJsonFile<HistoricalAccountRecord[]>(filePath, []);
        existing.push(record);

        if (writeJsonFile(filePath, existing)) {
            writtenCount += 1;
        }
    });

    return { accountCount: writtenCount, timestamp };
}

/**
 * Store current net worth to historical records
 * Returns the timestamp
 */
export async function storeHistoricalWealthValues(): Promise<{
    timestamp: string;
}> {
    ensureDirectoryExists(HISTORICAL_GENERAL_DIR);
    const timestamp = new Date().toISOString();
    const netWorth = await getNetWorthWithCurrentPrices();

    const record: HistoricalWealthRecord = {
        timestamp,
        total: netWorth.total,
        accountsCount: netWorth.accounts.length
    };

    const existing = readJsonFile<HistoricalWealthRecord[]>(HISTORICAL_WEALTH_FILE, []);
    existing.push(record);
    writeJsonFile(HISTORICAL_WEALTH_FILE, existing);

    return { timestamp };
}

// Historical data read functions

function sortByTimestamp<T extends { timestamp: string }>(records: T[]): T[] {
    return records.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/** Net-worth time series, oldest first */
export function getHistoricalWealthRecords(): HistoricalWealthRecord[] {
    return sortByTimestamp(readJsonFile<HistoricalWealthRecord[]>(HISTORICAL_WEALTH_FILE, []));
}

/** Per-account value/XIRR time series, oldest first */
export function getHistoricalAccountRecords(accountName: string, accountId: string): HistoricalAccountRecord[] {
    const filePath = getAccountHistoricalFilePath(accountName, accountId);
    return sortByTimestamp(readJsonFile<HistoricalAccountRecord[]>(filePath, []));
}

/** Per-asset position/price time series, oldest first. `assetId` is an ISIN or a ticker. */
export function getHistoricalAssetRecords(assetId: string): HistoricalAssetRecord[] {
    const filePath = getAssetFilePath(assetId, assetId);
    return sortByTimestamp(readJsonFile<HistoricalAssetRecord[]>(filePath, []));
}
