import { resetData } from './setup';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateAccountPositions, calculateCashBalance, calculateDividendSummary, getPricedTickers, saveTransactions } from '@/lib/savings';
import { cash, near, tx } from './helpers';

beforeEach(resetData);

const positions = (ledger: ReturnType<typeof tx>[], price = 15) => {
    saveTransactions('pea', ledger);
    return calculateAccountPositions('pea', { ACME: price });
};

test('compte vide : aucune position, aucune espèce, aucun dividende', () => {
    assert.deepEqual(calculateAccountPositions('pea', {}), []);
    assert.equal(calculateCashBalance('pea').balance, 0);
    assert.deepEqual(calculateDividendSummary('pea', {}), { total: 0, byYear: [], byAsset: [] });
});

test('coût de revient moyen, frais et TTF compris', () => {
    // 10×10 + 1 + 0,3 = 101,3 ; 5×16 + 0,7 = 80,7 ; total 182 pour 15 titres
    const [p] = positions([
        tx('2025-01-10', 'Buy', 10, 10, { fees: 1, ttf: 0.3 }),
        tx('2025-02-10', 'Buy', 5, 16, { fees: 0.7 }),
    ], 14);
    near(p.quantity, 15);
    near(p.totalInvested, 182);
    near(p.averagePurchasePrice, 182 / 15);
    near(p.currentValue, 210);
    near(p.unrealizedGainLoss, 28);
    near(p.unrealizedGainLossPercentage, 28 / 182 * 100);
});

test('vente partielle : le coût baisse au prorata, le prix moyen reste', () => {
    const [p] = positions([tx('2025-01-10', 'Buy', 10, 10), tx('2025-03-10', 'Sell', 4, 20)]);
    near(p.quantity, 6);
    near(p.totalInvested, 60);
    near(p.averagePurchasePrice, 10);
    near(p.unrealizedGainLoss, 30);
});

test('un achat antidaté saisi après une vente est rejoué à sa date', () => {
    // 10 à 10 puis 10 à 20 : 300 pour 20 ; vente de 10 : il reste 10 titres pour 150
    const [p] = positions([
        tx('2025-01-10', 'Buy', 10, 10),
        tx('2025-03-10', 'Sell', 10, 18),
        tx('2025-02-10', 'Buy', 10, 20),
    ]);
    near(p.quantity, 10);
    near(p.totalInvested, 150);
});

test('une vente saisie avant son achat ne donne pas NaN', () => {
    const [p] = positions([tx('2025-03-10', 'Sell', 5, 12), tx('2025-01-10', 'Buy', 10, 10)]);
    near(p.quantity, 5);
    near(p.totalInvested, 50);
});

test('vente totale de fractions : pas de position fantôme', () => {
    assert.deepEqual(positions([
        tx('2025-01-10', 'Buy', 0.1, 10),
        tx('2025-01-11', 'Buy', 0.2, 10),
        tx('2025-02-10', 'Sell', 0.3, 12),
    ]), []);
});

test('rachat après vente totale : le coût repart de zéro', () => {
    const [p] = positions([
        tx('2025-01-10', 'Buy', 10, 10),
        tx('2025-02-10', 'Sell', 10, 12),
        tx('2025-03-10', 'Buy', 2, 30),
    ]);
    near(p.quantity, 2);
    near(p.totalInvested, 60);
    near(p.averagePurchasePrice, 30);
});

test('rejeu arrêté à une date, bornes comprises', () => {
    saveTransactions('pea', [tx('2025-01-10', 'Buy', 10, 10), tx('2025-02-10', 'Buy', 10, 20)]);
    near(calculateAccountPositions('pea', { ACME: 1 }, '2025-02-09')[0].totalInvested, 100);
    near(calculateAccountPositions('pea', { ACME: 1 }, '2025-02-10')[0].totalInvested, 300);
});

test('un cours n’est demandé que pour les titres encore détenus', () => {
    saveTransactions('pea', [
        tx('2025-01-10', 'Buy', 10, 10),
        tx('2025-01-10', 'Buy', 5, 10, { ticker: 'GONE', isin: 'FR0000000002' }),
        tx('2025-02-10', 'Sell', 5, 11, { ticker: 'GONE', isin: 'FR0000000002' }),
        cash('2025-03-10', 'Deposit', 50),
    ]);
    assert.deepEqual(getPricedTickers('pea'), ['ACME']);
});

test('espèces : versements, retraits, dividendes, achats, ventes et frais', () => {
    saveTransactions('pea', [
        cash('2025-01-01', 'Deposit', 1000),
        tx('2025-01-10', 'Buy', 10, 50, { fees: 2, ttf: 1 }), // −503
        tx('2025-02-10', 'Sell', 4, 60, { fees: 3 }),         // +237
        cash('2025-03-10', 'Dividend', 12),
        cash('2025-03-11', 'Fee', 5),
        cash('2025-03-12', 'Withdrawal', 100),
    ]);
    const c = calculateCashBalance('pea');
    near(c.fromDeposits, 900);
    near(c.fromDividends, 12);
    near(c.fromTrades, -271); // −503 + 237 − 5
    near(c.balance, 641);
});

test('dividendes par année et par titre, rendement sur coût', () => {
    saveTransactions('pea', [
        tx('2025-01-10', 'Buy', 10, 20),
        cash('2025-12-31', 'Dividend', 4),
        cash('2026-01-01', 'Dividend', 6),
    ]);
    const d = calculateDividendSummary('pea', { ACME: 25 });
    assert.equal(d.total, 10);
    assert.deepEqual(d.byYear, [{ year: 2025, amount: 4 }, { year: 2026, amount: 6 }]);
    near(d.byAsset[0].yieldOnCost, 0.05);
});

test('survente : la quantité ne devient pas négative', { todo: 'règle à décider : refuser la saisie ou signaler' }, () => {
    const held = positions([tx('2025-01-10', 'Buy', 10, 10), tx('2025-02-10', 'Sell', 15, 12)]);
    assert.ok(held.every(p => p.quantity >= 0));
});
