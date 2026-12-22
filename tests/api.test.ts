import { freeze, resetData } from './setup';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import transactionsRoute from '@/pages/api/savings/transactions/[accountId]';
import balancesRoute from '@/pages/api/savings/balances/[accountId]';
import depositsRoute from '@/pages/api/savings/deposits/[accountId]';
import annualRoute from '@/pages/api/savings/annual/[accountId]';
import summaryRoute from '@/pages/api/savings/summary/[accountId]';
import { calculateCashBalance, getAnnualAccountValues, getBalanceRecords, getDepositRecords, getTransactions, saveSavingsAccount } from '@/lib/savings';
import { account, call, cash, tx } from './helpers';

const livret = account('LivretA', { type: 'LivretA', current_rate: 0.02 });
const inter = account('Interessement', { type: 'Interessement', lock_years: 5 });

beforeEach(() => {
    resetData();
    freeze('2026-07-02');
    [account('PEA'), livret, inter].forEach(saveSavingsAccount);
});

const post = (body: unknown) => call(transactionsRoute, 'POST', { accountId: 'pea' }, body);

test('transactions valides : achat, versement, solde d’ouverture négatif', async () => {
    assert.equal((await post(tx('2025-01-10', 'Buy', 10, 100))).status, 201);
    assert.equal((await post(cash('2025-01-01', 'Deposit', 1500))).status, 201);
    assert.equal((await post(cash('2025-01-01', 'Deposit', -20))).status, 201);
    assert.equal(calculateCashBalance('pea').balance, 480);
});

test('transactions invalides : refusées, rien n’est écrit', async () => {
    const buy = tx('2025-01-10', 'Buy', 10, 100);
    for (const [label, body] of Object.entries({
        'corps vide': undefined,
        'montant en texte': { ...buy, totalAmount: '1000' },
        'montant absent': { ...buy, totalAmount: undefined },
        'montant null (NaN en JSON)': { ...buy, totalAmount: null },
        'quantité nulle': { ...buy, quantity: 0 },
        'date au format français': { ...buy, date: '10/01/2025' },
        'date impossible': { ...buy, date: '2025-02-30' },
        'type inconnu': { ...buy, type: 'Achat' },
        'achat sans ticker': { ...buy, ticker: '' },
    })) {
        assert.equal((await post(body)).status, 400, label);
    }
    assert.deepEqual(getTransactions('pea'), []);
});

test('la même transaction envoyée deux fois n’est comptée qu’une fois', async () => {
    const buy = tx('2025-01-10', 'Buy', 10, 100);
    assert.equal((await post(buy)).status, 201);
    assert.equal((await post(buy)).status, 409);
    assert.equal(getTransactions('pea').length, 1);
});

test('modification et suppression', async () => {
    const buy = tx('2025-01-10', 'Buy', 10, 100);
    await post(buy);
    assert.equal((await call(transactionsRoute, 'PUT', { accountId: 'pea' }, { ...buy, quantity: 5, totalAmount: 500 })).status, 200);
    assert.equal((await call(transactionsRoute, 'PUT', { accountId: 'pea' }, { ...buy, totalAmount: '5' })).status, 400);
    assert.equal(getTransactions('pea')[0].quantity, 5);
    assert.equal((await call(transactionsRoute, 'DELETE', { accountId: 'pea', id: buy.id })).status, 200);
    assert.equal((await call(transactionsRoute, 'DELETE', { accountId: 'pea', id: buy.id })).status, 404);
});

test('soldes : un solde vide ou illisible est refusé, 0 est accepté', async () => {
    const save = (body: unknown) => call(balancesRoute, 'POST', { accountId: livret.id }, body);
    for (const body of [
        { date: '2026-01-01', balance: 'abc' }, { date: '2026-01-01', balance: '' },
        { date: '2026-01-01', balance: null }, { date: '01/01/2026', balance: 100 },
    ]) assert.equal((await save(body)).status, 400, JSON.stringify(body));
    assert.equal((await save({ date: '2026-01-01', balance: 0 })).status, 201);
    assert.equal((await save({ date: '2026-01-01', balance: 100 })).status, 201);
    assert.deepEqual(getBalanceRecords(livret.id), [{ date: '2026-01-01', balance: 100 }]);
});

test('intéressement : une valeur vide n’est pas une perte de 100 %', async () => {
    const save = (extra: object) => call(depositsRoute, 'POST', { accountId: inter.id },
        { id: 'a', deposit_date: '2025-05-01', deposit_amount: 1000, ...extra });
    assert.equal((await save({ current_value: '' })).status, 400);
    assert.equal((await save({ deposit_amount: 'x' })).status, 400);
    assert.equal((await save({})).status, 201);
    assert.equal(getDepositRecords(inter.id)[0].current_value, 1000);
});

test('valeur annuelle : nombre exigé', async () => {
    const save = (body: unknown) => call(annualRoute, 'PUT', { accountId: 'pea' }, body);
    assert.equal((await save({ year: 2025, endValue: null })).status, 400);
    assert.equal((await save({ year: 2025, endValue: '1000' })).status, 400);
    assert.equal((await save({ year: 2025, endValue: 1000 })).status, 200);
    assert.equal(getAnnualAccountValues('pea')[0].endValue, 1000);
});

test('résumé hors PEA : XIRR null, pas 0', async () => {
    const res = await call(summaryRoute, 'GET', { accountId: livret.id });
    assert.equal(res.status, 200);
    assert.equal(res.body.summary.xirr, null);
});
