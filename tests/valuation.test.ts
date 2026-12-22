import { freeze, resetData } from './setup';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    getAccountSummary, getAccountValuation, getNetWorth, getNetWorthWithCurrentPrices, MissingPricesError,
    saveBalanceRecords, saveDepositRecords, saveSavingsAccount, saveTransactions,
} from '@/lib/savings';
import { priceProvider } from '@/lib/finance';
import type { BalanceRecord, SavingsAccount } from '@/models/savings';
import { account, cash, near, tx } from './helpers';

beforeEach(() => { resetData(); freeze('2026-07-02'); }); // 182 jours après le 1er janvier

const valuate = (acc: SavingsAccount, balances: BalanceRecord[]) => {
    saveSavingsAccount(acc);
    saveBalanceRecords(acc.id, balances);
    return getAccountValuation(acc);
};
const livret = account('LivretA', { type: 'LivretA', current_rate: 0.02 });
const pel = (opening_date: string) => account('PEL', { type: 'PEL', opening_date, gross_rate: 0.02 });
const vie = (extra = {}) => account('AssuranceVie', {
    type: 'AssuranceVie', opening_date: '2025-10-19', monthly_contribution: 100, last_annual_yield: 0.03, ...extra,
});

test('Livret A : intérêts courus depuis le 1er janvier, sans impôt', async () => {
    // 10 000 × 2 % × 182/365 = 99,73
    const v = await valuate(livret, [{ date: '2026-03-10', balance: 10000 }]);
    assert.equal(v.currentValue, 10099.73);
    assert.equal(v.totalGainLoss, 99.73);
    assert.equal(v.gainLossPercentage, 1);
    assert.equal(v.lastUpdated, '2026-03-10');
    assert.equal(v.isEstimated, true);
});

test('Livret A : ressaisir le même solde ne remet pas les intérêts à zéro', async () => {
    const v = await valuate(livret, [{ date: '2026-03-10', balance: 10000 }, { date: '2026-07-01', balance: 10000 }]);
    assert.equal(v.currentValue, 10099.73);
});

test('Livret A : le 1er janvier, aucun intérêt et pas d’estimation', async () => {
    freeze('2026-01-01');
    const v = await valuate(livret, [{ date: '2026-01-01', balance: 10000 }]);
    assert.equal(v.currentValue, 10000);
    assert.equal(v.isEstimated, false);
});

test('Livret A : solde de l’an passé, les intérêts courent depuis janvier de l’an passé', async () => {
    // 365 + 182 jours : 10 000 × 2 % × 547/365 = 299,73
    const v = await valuate(livret, [{ date: '2025-06-01', balance: 10000 }]);
    assert.equal(v.currentValue, 10299.73);
});

test('PEL ouvert avant 2018 et de moins de 12 ans : 17,2 % de prélèvements', async () => {
    // 10 000 × 2 % × 0,828 × 182/365 = 82,57
    assert.equal((await valuate(pel('2016-03-15'), [{ date: '2026-02-01', balance: 10000 }])).currentValue, 10082.57);
});

test('PEL de plus de 12 ans, ou ouvert depuis 2018 : 30 %', async () => {
    // 10 000 × 2 % × 0,70 × 182/365 = 69,81
    for (const opening of ['2013-03-15', '2018-01-01', '2020-05-01']) {
        assert.equal((await valuate(pel(opening), [{ date: '2026-02-01', balance: 10000 }])).currentValue, 10069.81, opening);
    }
});

test('assurance-vie : rendement au prorata et primes mensuelles depuis le relevé', async () => {
    // relevé du 31 mars, 93 jours : 1000 × 3 % × 93/365 = 7,64 ; primes créditées en avril, mai, juin, juillet : 400
    // versé : 500 + 100 × 9 mois révolus depuis octobre = 1400
    const v = await valuate(vie({ initial_deposit: 500 }), [{ date: '2026-03-31', balance: 1000 }]);
    assert.equal(v.totalContributed, 1400);
    assert.equal(v.currentValue, 1407.64);
    assert.equal(v.totalGainLoss, 7.64);
});

test('assurance-vie sans versement initial : la prime en tient lieu', async () => {
    const v = await valuate(vie(), [{ date: '2026-07-02', balance: 1000 }]);
    assert.equal(v.totalContributed, 1000);
    assert.equal(v.currentValue, 1000);
    assert.equal(v.isEstimated, false);
});

test('compte courant : dernier solde par date, quel que soit l’ordre de saisie', async () => {
    const v = await valuate(account('CompteCourant'), [
        { date: '2026-05-01', balance: 300 }, { date: '2026-06-01', balance: 200 }, { date: '2026-01-01', balance: 900 },
    ]);
    assert.equal(v.currentValue, 200);
    assert.equal(v.totalGainLoss, 0);
});

test('aucun solde saisi : lastUpdated vide, seul signe que 0 veut dire « inconnu »', async () => {
    for (const acc of [livret, pel('2016-01-01'), vie(), account('CompteCourant')]) {
        const v = await valuate(acc, []);
        assert.equal(v.currentValue, 0);
        assert.equal(v.lastUpdated, '');
    }
});

test('intéressement : somme des versements et des valeurs', async () => {
    const acc = account('Interessement', { type: 'Interessement', lock_years: 5 });
    const deposit = (id: string, amount: number, value: number, value_date: string) => ({
        id, deposit_date: '2025-05-01', deposit_amount: amount, strategy: '', lock_end_date: '2030-05-01', current_value: value, value_date,
    });
    saveDepositRecords(acc.id, [deposit('a', 1000, 1200, '2026-02-01'), deposit('b', 500, 450, '2026-06-01')]);
    const v = await getAccountValuation(acc);
    assert.equal(v.currentValue, 1650);
    assert.equal(v.totalGainLoss, 150);
    near(v.gainLossPercentage, 10);
    assert.equal(v.lastUpdated, '2026-06-01');
});

test('PEA : titres et espèces ; les espèces ne diluent pas le pourcentage', async () => {
    const acc = account('PEA');
    saveSavingsAccount(acc);
    saveTransactions(acc.id, [cash('2025-01-01', 'Deposit', 1500), tx('2025-01-10', 'Buy', 10, 100)]);
    const v = await getAccountValuation(acc, { ACME: 120 });
    assert.equal(v.currentValue, 1700);
    assert.equal(v.totalContributed, 1500);
    assert.equal(v.totalGainLoss, 200);
    near(v.gainLossPercentage, 20);
});

test('PEA : versements non saisis, les espèces négatives ne réduisent pas le patrimoine', async () => {
    const acc = account('PEA');
    saveSavingsAccount(acc);
    saveTransactions(acc.id, [tx('2025-01-10', 'Buy', 10, 100)]);
    assert.equal((await getAccountValuation(acc, { ACME: 120 })).currentValue, 1200);
    assert.equal(getAccountSummary(acc.id, { ACME: 120 })?.cash?.balance, -1000);
});

test('patrimoine : somme des comptes ; vide sans compte', async () => {
    assert.deepEqual(await getNetWorth(), { total: 0, accounts: [] });
    await valuate(livret, [{ date: '2026-03-10', balance: 10000 }]);
    await valuate(account('CompteCourant'), [{ date: '2026-06-01', balance: 200.1 }]);
    assert.equal((await getNetWorth()).total, 10299.83);
});

test('cours manquant ou nul : erreur, jamais un total partiel', async t => {
    const acc = account('PEA');
    saveSavingsAccount(acc);
    saveTransactions(acc.id, [tx('2025-01-10', 'Buy', 10, 100)]);
    const provider = t.mock.method(priceProvider, 'getCurrentPrice', async () => 0);
    await assert.rejects(getNetWorthWithCurrentPrices(), MissingPricesError);
    provider.mock.mockImplementation(async () => { throw new Error('panne'); });
    await assert.rejects(getNetWorthWithCurrentPrices(), MissingPricesError);
    provider.mock.mockImplementation(async () => 110);
    assert.equal((await getNetWorthWithCurrentPrices()).total, 1100);
});

test('titre vendu puis radié : le patrimoine reste calculable', async t => {
    const acc = account('PEA');
    saveSavingsAccount(acc);
    saveTransactions(acc.id, [
        cash('2025-01-01', 'Deposit', 1000), tx('2025-01-10', 'Buy', 10, 100), tx('2025-02-10', 'Sell', 10, 110),
    ]);
    t.mock.method(priceProvider, 'getCurrentPrice', async () => { throw new Error('radié'); });
    assert.equal((await getNetWorthWithCurrentPrices()).total, 1100);
});

test('un versement sur le Livret A n’est pas un gain', { todo: 'règle à décider' }, async () => {
    const v = await valuate(livret, [{ date: '2025-01-05', balance: 1000 }, { date: '2026-01-05', balance: 6000 }]);
    assert.ok(v.totalGainLoss < 200, `gain affiché : ${v.totalGainLoss}`);
});

test('solde du 31 décembre, intérêts déjà crédités : l’année n’est pas comptée deux fois', async () => {
    for (const acc of [livret, pel('2013-03-15')]) {
        for (const day of ['2025-12-31', '2026-01-01']) { // le jour même, puis le lendemain
            freeze(day);
            const v = await valuate(acc, [{ date: '2025-12-31', balance: 10200 }]);
            assert.equal(v.currentValue, 10200, `${acc.type} le ${day}`);
            assert.equal(v.isEstimated, false);
        }
    }
    // Les intérêts repartent du 1er janvier : 10 200 × 2 % × 182/365 = 101,72
    freeze('2026-07-02');
    assert.equal((await valuate(livret, [{ date: '2025-12-31', balance: 10200 }])).currentValue, 10301.72);
});

test('solde du 30 décembre : les intérêts de l’année restent à ajouter', async () => {
    // 1er janvier 2025 → 1er janvier 2026 : 365 jours, 10 000 × 2 % = 200
    freeze('2026-01-01');
    assert.equal((await valuate(livret, [{ date: '2025-12-30', balance: 10000 }])).currentValue, 10200);
});

test('une plus-value réalisée reste dans le gain du PEA', { todo: 'règle à décider' }, async () => {
    const acc = account('PEA');
    saveSavingsAccount(acc);
    saveTransactions(acc.id, [
        cash('2025-01-01', 'Deposit', 1000), tx('2025-01-10', 'Buy', 10, 100), tx('2026-01-10', 'Sell', 10, 150),
    ]);
    assert.equal((await getAccountValuation(acc, {})).totalGainLoss, 500);
});
