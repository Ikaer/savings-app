#!/usr/bin/env node
/**
 * Backfills an account's value history (historical/accounts/<name>.json) for the days before the
 * cron started snapshotting it, by replaying the transaction ledger against Yahoo daily closes.
 *
 *   npx tsx scripts/backfill-account-history.ts --account=pea-main            # dry run
 *   npx tsx scripts/backfill-account-history.ts --account=pea-main --write    # backs up, then writes
 *
 * Target another data dir (e.g. the NAS share) by setting DATA_PATH — it wins over .env.local.
 *
 * Only Buy/Sell-ledger accounts (PEA) can be reconstructed this way. Only dates strictly before
 * the first existing snapshot are filled, so it never touches cron records and is idempotent.
 * Fail-closed: if any held ticker has no close on or before a day, the whole run aborts.
 */
import '../mcp/bootstrap'; // loads .env.local and pushes app logging to stderr — must stay first

import fs from 'fs';
import path from 'path';
import { priceProvider } from '../src/lib/finance';
import { writeJsonFile } from '../src/lib/data';
import {
    calculateAccountPositions,
    calculateCurrentYearXIRR,
    calculateXIRR,
    getHistoricalAccountRecords,
    getSavingsAccount,
    getTransactions,
    HistoricalAccountRecord,
} from '../src/lib/savings';

const out = (line = '') => process.stdout.write(`${line}\n`);
const DAY_MS = 24 * 60 * 60 * 1000;

function readFlag(name: string): string | undefined {
    const prefix = `--${name}=`;
    return process.argv.find(a => a.startsWith(prefix))?.slice(prefix.length);
}

function addDays(isoDate: string, days: number): string {
    return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Same sanitization as getAccountHistoricalFilePath in lib/savings.ts. */
function historyFilePath(dataPath: string, accountName: string, accountId: string): string {
    const base = (accountName || accountId).trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '') || 'unknown';
    return path.join(dataPath, 'historical', 'accounts', `${base}.json`);
}

/** Close of the latest session on or before `day`, or undefined. `closes` is sorted by date. */
function closeOnOrBefore(closes: { date: string; price: number }[], day: string): number | undefined {
    let price: number | undefined;
    for (const c of closes) {
        if (c.date > day) break;
        price = c.price;
    }
    return price;
}

async function main() {
    const accountId = readFlag('account');
    const write = process.argv.includes('--write');
    const dataPath = process.env.DATA_PATH || '/app/data';
    if (!accountId) throw new Error('Missing --account=<id>');

    const account = getSavingsAccount(accountId);
    if (!account) throw new Error(`Account ${accountId} not found in ${dataPath}`);
    if (account.type !== 'PEA') throw new Error(`Account ${accountId} is ${account.type}; only PEA ledgers can be replayed`);

    const trades = getTransactions(accountId).filter(t => t.type === 'Buy' || t.type === 'Sell');
    if (trades.length === 0) throw new Error('No Buy/Sell transactions to replay');
    const firstTradeDate = trades.map(t => t.date).sort()[0];
    const tickers = Array.from(new Set(trades.map(t => t.ticker)));

    const existing = getHistoricalAccountRecords(account.name, account.id);
    const firstSnapshotDate = existing[0]?.timestamp.slice(0, 10);
    // Cron snapshots run at ~02:00 UTC and carry the previous session's close, so the first
    // snapshot's own UTC date is excluded: stop the day before it.
    const lastDay = firstSnapshotDate ? addDays(firstSnapshotDate, -1) : new Date().toISOString().slice(0, 10);

    out(`Data path:      ${dataPath}`);
    out(`Account:        ${account.name} (${account.id})`);
    out(`First trade:    ${firstTradeDate}`);
    out(`First snapshot: ${firstSnapshotDate ?? '(none)'}`);
    if (lastDay < firstTradeDate) {
        out('\nNothing to backfill: history already starts at the first trade.');
        return;
    }
    out(`Backfill range: ${firstTradeDate} → ${lastDay}`);

    // Historical closes per ticker, with a week of lead-in so the first day has a prior close.
    const closesByTicker: Record<string, { date: string; price: number }[]> = {};
    for (const ticker of tickers) {
        const history = await priceProvider.getHistory(
            ticker,
            new Date(`${addDays(firstTradeDate, -7)}T00:00:00Z`),
            new Date(`${addDays(lastDay, 1)}T00:00:00Z`)
        );
        closesByTicker[ticker] = history
            .filter(h => typeof h.price === 'number' && Number.isFinite(h.price) && h.price > 0)
            .sort((a, b) => a.date.localeCompare(b.date));
        out(`  ${ticker.padEnd(14)} ${closesByTicker[ticker].length} closes`);
    }

    // A trading day is any day at least one ticker has a close; holidays fall out naturally.
    const tradingDays = Array.from(new Set(Object.values(closesByTicker).flat().map(c => c.date)))
        .filter(d => d >= firstTradeDate && d <= lastDay)
        .sort();

    const records: HistoricalAccountRecord[] = [];
    for (const day of tradingDays) {
        const heldTickers = Array.from(new Set(trades.filter(t => t.date <= day).map(t => t.ticker)));
        const prices: Record<string, number> = {};
        for (const ticker of heldTickers) {
            const price = closeOnOrBefore(closesByTicker[ticker], day);
            if (price === undefined) {
                throw new Error(`No close for ${ticker} on or before ${day} — aborting, nothing written`);
            }
            prices[ticker] = price;
        }

        const positions = calculateAccountPositions(accountId, prices, day);
        const totalInvested = positions.reduce((acc, p) => acc + p.totalInvested, 0);
        const currentValue = positions.reduce((acc, p) => acc + p.currentValue, 0);
        // End of the Paris session, so the value lines up with that day's close.
        const asOf = new Date(`${day}T16:00:00.000Z`);

        records.push({
            timestamp: asOf.toISOString(),
            accountId: account.id,
            accountName: account.name,
            totalInvested,
            currentValue,
            totalGainLoss: currentValue - totalInvested,
            xirr: calculateXIRR(trades.filter(t => t.date <= day), currentValue, asOf),
            currentYearXirr: calculateCurrentYearXIRR(accountId, currentValue, asOf),
            backfilled: true,
        });
    }

    const fmt = (r: HistoricalAccountRecord) =>
        `${r.timestamp.slice(0, 10)}  invested ${r.totalInvested.toFixed(2).padStart(10)}  value ${r.currentValue.toFixed(2).padStart(10)}  xirr ${r.xirr === null ? '—' : `${(r.xirr * 100).toFixed(2)}%`}`;

    out(`\n${records.length} day(s) to add:`);
    records.slice(0, 3).forEach(r => out(`  ${fmt(r)}`));
    if (records.length > 6) out('  …');
    records.slice(-3).forEach(r => out(`  ${fmt(r)}`));
    if (existing[0]) out(`First cron snapshot, for continuity:\n  ${fmt(existing[0])}`);

    if (!write) {
        out('\nDry run — nothing written. Re-run with --write to apply.');
        return;
    }

    const filePath = historyFilePath(dataPath, account.name, account.id);
    if (fs.existsSync(filePath)) {
        const backup = `${filePath}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        fs.copyFileSync(filePath, backup);
        out(`\nBackup: ${backup}`);
    }
    const merged = [...records, ...existing].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    if (!writeJsonFile(filePath, merged)) throw new Error(`Failed to write ${filePath}`);
    out(`Wrote ${merged.length} record(s) (${records.length} backfilled) to ${filePath}`);
}

main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exit(1);
});
