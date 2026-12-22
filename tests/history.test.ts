import { dataFile, freeze, resetData } from './setup';
import fs from 'fs';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    addTransaction, getHistoricalAccountRecords, getHistoricalAssetRecords, getHistoricalWealthRecords, getTransactions,
    saveBalanceRecords, saveSavingsAccount, saveTransactions,
    storeHistoricalAccountsValues, storeHistoricalAssetsValues, storeHistoricalWealthValues,
} from '@/lib/savings';
import { priceProvider } from '@/lib/finance';
import { mapHistoryChartData } from '@/components/savings/account-details/helpers/mappers';
import { buildGainLossForecast } from '@/components/savings/account-details/helpers/forecast';
import { account, cash, near, tx } from './helpers';

const pea = account('PEA');
const gone = { ticker: 'GONE', isin: 'FR0000000002', assetName: 'Gone' };

beforeEach(() => { resetData(); freeze('2026-07-02'); saveSavingsAccount(pea); });

test('photo du jour : actif, compte et patrimoine', async t => {
    t.mock.method(priceProvider, 'getCurrentPrice', async () => 120);
    saveTransactions(pea.id, [cash('2025-07-02', 'Deposit', 1050), tx('2025-07-02', 'Buy', 10, 100)]);
    await storeHistoricalAssetsValues();
    await storeHistoricalAccountsValues();
    await storeHistoricalWealthValues();

    const [asset] = getHistoricalAssetRecords('FR0000000001');
    assert.deepEqual([asset.quantity, asset.averagePurchasePrice, asset.currentPrice, asset.unrealizedGainLoss], [10, 100, 120, 200]);
    const [record] = getHistoricalAccountRecords(pea.name, pea.id);
    assert.deepEqual([record.totalInvested, record.currentValue, record.totalGainLoss], [1000, 1200, 200]);
    near(record.xirr, 0.2);
    assert.equal(record.currentYearXirr, null); // pas de valeur de fin 2025
    assert.equal(getHistoricalWealthRecords()[0].total, 1250);
});

test('un titre vendu n’est plus photographié à un cours de 0', async t => {
    t.mock.method(priceProvider, 'getCurrentPrice', async () => 120);
    saveTransactions(pea.id, [tx('2025-01-10', 'Buy', 10, 100, gone), tx('2025-02-10', 'Sell', 10, 110, gone)]);
    await storeHistoricalAssetsValues();
    assert.deepEqual(getHistoricalAssetRecords(gone.isin), []);
});

test('un dividende sur un titre vendu et sans cours ne bloque pas les photos', async t => {
    t.mock.method(priceProvider, 'getCurrentPrice', async (ticker: string) => {
        if (ticker === 'GONE') throw new Error('radié');
        return 120;
    });
    saveTransactions(pea.id, [
        tx('2025-01-10', 'Buy', 10, 100),
        tx('2025-01-10', 'Buy', 1, 100, gone), tx('2025-02-10', 'Sell', 1, 110, gone),
        { ...cash('2025-03-10', 'Dividend', 3), ...gone },
    ]);
    assert.equal((await storeHistoricalAssetsValues()).assetCount, 1);
    assert.equal((await storeHistoricalAccountsValues()).accountCount, 1);
});

test('cours manquant : aucune photo écrite', async t => {
    t.mock.method(priceProvider, 'getCurrentPrice', async () => { throw new Error('panne'); });
    saveTransactions(pea.id, [tx('2025-01-10', 'Buy', 10, 100)]);
    await assert.rejects(storeHistoricalAssetsValues());
    await assert.rejects(storeHistoricalAccountsValues());
    await assert.rejects(storeHistoricalWealthValues());
    assert.deepEqual(getHistoricalWealthRecords(), []);
    assert.deepEqual(getHistoricalAccountRecords(pea.name, pea.id), []);
});

test('les comptes sans journal de titres ne sont pas photographiés à 0', async () => {
    const livret = account('LivretA', { type: 'LivretA', current_rate: 0.02 });
    saveSavingsAccount(livret);
    saveBalanceRecords(livret.id, [{ date: '2026-01-01', balance: 1000 }]);
    await storeHistoricalAccountsValues();
    assert.deepEqual(getHistoricalAccountRecords(livret.name, livret.id), []);
});

test('fichier illisible : erreur, et l’ajout suivant ne l’écrase pas', () => {
    saveTransactions(pea.id, [tx('2025-01-10', 'Buy', 10, 100)]);
    const file = dataFile('transactions', `${pea.id}.json`);
    fs.writeFileSync(file, '[{"id":"t1","da');
    assert.throws(() => getTransactions(pea.id));
    assert.throws(() => addTransaction(pea.id, tx('2025-02-10', 'Buy', 1, 1)));
    assert.equal(fs.readFileSync(file, 'utf8'), '[{"id":"t1","da');
});

test('historique lu du plus ancien au plus récent', () => {
    fs.mkdirSync(dataFile('historical', 'general'), { recursive: true });
    fs.writeFileSync(dataFile('historical', 'general', 'wealth.json'), JSON.stringify([
        { timestamp: '2026-02-01T00:00:00Z', total: 2, accountsCount: 1 },
        { timestamp: '2026-01-01T00:00:00Z', total: 1, accountsCount: 1 },
    ]));
    assert.deepEqual(getHistoricalWealthRecords().map(r => r.total), [1, 2]);
});

test('courbe de gain en %, sans division par zéro', () => {
    const base = { accountId: 'pea', accountName: '', xirr: null, currentYearXirr: null };
    const points = mapHistoryChartData([
        { ...base, timestamp: '2026-01-01T02:00:00Z', totalInvested: 200, currentValue: 210, totalGainLoss: 10 },
        { ...base, timestamp: '2026-01-02T02:00:00Z', totalInvested: 0, currentValue: 0, totalGainLoss: 0 },
    ]);
    assert.deepEqual(points.map(p => [p.date, p.gainLossPct]), [['2026-01-01', 5], ['2026-01-02', 0]]);
});

test('projection : une droite parfaite est prolongée telle quelle', () => {
    const history = Array.from({ length: 10 }, (_, i) => ({
        date: `2026-01-${String(i + 1).padStart(2, '0')}`,
        totalInvested: 0, currentValue: 0, totalGainLoss: 5 * i, xirr: null, currentYearXirr: null,
    }));
    const [first] = buildGainLossForecast(history, 28).points.filter(p => p.projectedGainLoss !== undefined);
    assert.equal(first.date, '2026-01-17'); // un pas de 7 jours après le 10
    near(first.projectedGainLoss, 80);
    near(first.projectedLowerBound, 80);
    assert.equal(buildGainLossForecast(history.slice(0, 7), 28).points.length, 7); // moins de 8 points : rien
});

test('deux comptes homonymes ont chacun leur historique', { todo: 'règle à décider : fichier par nom ou par id' }, async t => {
    t.mock.method(priceProvider, 'getCurrentPrice', async () => 120);
    const twin = { ...pea, id: 'pea2' };
    saveSavingsAccount(twin);
    saveTransactions(pea.id, [tx('2025-01-10', 'Buy', 10, 100)]);
    saveTransactions(twin.id, [tx('2025-01-10', 'Buy', 1, 100)]);
    await storeHistoricalAccountsValues();
    assert.equal(getHistoricalAccountRecords(pea.name, pea.id).length, 1);
});
