import { freeze, resetData } from './setup';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateCurrentYearXIRR, calculateXIRR, saveAnnualAccountValues, saveTransactions } from '@/lib/savings';
import { buildAnnualXirr } from '@/components/savings/account-details/helpers/xirr';
import { buildAnnualOverviewRows } from '@/components/savings/account-details/helpers/annualOverview';
import { getPeriodReturn, periodReturnLabel } from '@/components/savings/account-details/helpers/periodReturn';
import { cash, futureValue, near, tx } from './helpers';

beforeEach(() => { resetData(); freeze('2026-07-02'); });

const at = (day: string) => new Date(`${day}T12:00:00Z`);

test('un achat, un an plus tard : +10 % exactement', () => {
    near(calculateXIRR([tx('2025-07-02', 'Buy', 10, 100)], 1100, at('2026-07-02')), 0.1);
});

test('deux ans : le taux est annualisé', () => {
    near(calculateXIRR([tx('2024-07-02', 'Buy', 10, 100)], 1210, at('2026-07-02')), 0.1);
});

test('plusieurs flux : la valeur capitalisée au taux trouvé est nulle', () => {
    const rate = calculateXIRR([
        tx('2025-01-10', 'Buy', 10, 100),
        tx('2025-06-10', 'Buy', 5, 120),
        tx('2026-01-15', 'Sell', 3, 130),
    ], 1500, at('2026-07-02'));
    assert.ok(rate !== null);
    near(futureValue([['2025-01-10', -1000], ['2025-06-10', -600], ['2026-01-15', 390], ['2026-07-02', 1500]], '2026-07-02', rate), 0, 1e-3);
});

test('espèces, dividendes et frais n’entrent pas dans le taux', () => {
    near(calculateXIRR([
        cash('2020-01-01', 'Deposit', 5000),
        tx('2025-07-02', 'Buy', 10, 100),
        cash('2026-01-02', 'Dividend', 300),
        cash('2026-01-03', 'Fee', 30),
    ], 1100, at('2026-07-02')), 0.1);
});

test('perte sur une période courte : le taux est négatif, jamais 0', () => {
    // −r sur n jours s'annualise en (1−r)^(365/n) − 1
    for (const [day, days, ratio] of [
        ['2026-06-02', 30, 0.9], ['2026-05-03', 60, 0.7], ['2026-03-04', 120, 0.5], ['2026-06-25', 7, 0.95],
    ] as const) {
        const rate = calculateXIRR([tx(day, 'Buy', 10, 100)], 1000 * ratio, at('2026-07-02'));
        near(rate, Math.pow(ratio, 365 / days) - 1, 1e-6);
    }
});

test('perte totale : −100 %', () => {
    assert.equal(calculateXIRR([tx('2025-07-02', 'Buy', 10, 100)], 0, at('2026-07-02')), -1);
});

test('taux réellement nul : 0, distinct de « non calculable »', () => {
    near(calculateXIRR([tx('2025-07-02', 'Buy', 10, 100)], 1000, at('2026-07-02')), 0);
});

test('non calculable : null, pas 0', () => {
    assert.equal(calculateXIRR([], 0), null);
    assert.equal(calculateXIRR([cash('2025-01-01', 'Deposit', 100)], 0), null);
    assert.equal(calculateXIRR([tx('2026-07-02', 'Buy', 10, 100)], 1100, at('2026-07-02')), null);
});

test('année en cours : part de la valeur de fin d’année précédente', () => {
    // 1000 au 1er janvier, 1050 au 2 juillet ; Paris ou UTC, 182 jours
    saveTransactions('pea', [tx('2025-03-01', 'Buy', 10, 90)]);
    saveAnnualAccountValues('pea', [{ year: 2025, endValue: 1000 }]);
    near(calculateCurrentYearXIRR('pea', 1050), Math.pow(1.05, 365 / 182) - 1, 1e-3);
});

test('année en cours sans valeur de départ : null', () => {
    saveTransactions('pea', [tx('2025-03-01', 'Buy', 10, 90)]);
    assert.equal(calculateCurrentYearXIRR('pea', 1050), null);
});

test('versement en décembre, premier achat en janvier : l’année d’achat est calculable', () => {
    const ledger = [cash('2025-12-15', 'Deposit', 2000), tx('2026-01-15', 'Buy', 10, 100)];
    saveTransactions('pea', ledger);
    const expected = Math.pow(1.05, 365 / 168) - 1; // 15 janvier → 2 juillet : 168 jours
    near(calculateCurrentYearXIRR('pea', 1050), expected, 1e-3);
    const annual = buildAnnualXirr({ transactions: ledger, annualValues: [], currentValue: 1050 });
    assert.deepEqual(annual.map(a => a.year), [2026]);
    near(annual[0].value, expected, 1e-3);
});

test('vue annuelle : la valeur en direct l’emporte sur une saisie faite en cours d’année', () => {
    const params = {
        transactions: [tx('2025-07-01', 'Buy', 10, 100), tx('2026-03-01', 'Buy', 10, 100)],
        annualValues: [{ year: 2025, endValue: 1000 }, { year: 2026, endValue: 1010, endDate: '2026-02-07' }],
        currentValue: 2100,
    };
    const annualXirr = buildAnnualXirr(params);
    const row = buildAnnualOverviewRows({ ...params, annualXirr }).find(r => r.year === 2026);
    assert.equal(row?.endValue, 2100);
    assert.ok(row?.xirr !== undefined);
    near(futureValue([['2026-01-01', -1000], ['2026-03-01', -1000], ['2026-07-02', 2100]], '2026-07-02', row.xirr), 0, 1);
});

test('vue annuelle : une année passée garde la valeur saisie', () => {
    const params = {
        transactions: [tx('2025-01-01', 'Buy', 10, 100)],
        annualValues: [{ year: 2025, endValue: 1100 }],
        currentValue: 1200,
    };
    const annualXirr = buildAnnualXirr(params);
    const rows = buildAnnualOverviewRows({ ...params, annualXirr });
    assert.deepEqual(rows.map(r => [r.year, r.endValue]), [[2025, 1100], [2026, 1200]]);
    near(rows[0].xirr, 0.1, 1e-3); // 364 jours
});

test('vue annuelle : compte vide, une seule ligne sans XIRR', () => {
    assert.deepEqual(buildAnnualXirr({ transactions: [], annualValues: [] }), []);
    assert.deepEqual(buildAnnualOverviewRows({ transactions: [], annualValues: [], annualXirr: [] }),
        [{ year: 2026, endValue: undefined, xirr: undefined }]);
});

const summary = (xirr: number | null, xirrStartDate?: string) =>
    ({ accountId: 'pea', totalInvested: 0, currentValue: 0, totalGainLoss: 0, xirr, xirrStartDate });

test('rendement affiché : cumulé sous un an, annualisé ensuite', () => {
    const short = getPeriodReturn(summary(Math.pow(0.9, 365 / 30) - 1, '2026-06-02'), at('2026-07-02'));
    assert.equal(short.annualized, false);
    near(short.rate, -0.1, 0.003); // l'heure du jour compte pour une fraction de jour
    const long = getPeriodReturn(summary(0.1, '2025-07-02'), at('2026-07-02'));
    assert.deepEqual(long, { rate: 0.1, annualized: true, since: '02/07/2025' });
    assert.equal(periodReturnLabel(long), 'XIRR (annualized, since 02/07/2025)');
});

test('rendement non calculable : null jusqu’à l’affichage', () => {
    assert.equal(getPeriodReturn(summary(null, '2026-07-02'), at('2026-07-02')).rate, null);
    assert.equal(getPeriodReturn(summary(null)).rate, null);
});

test('perte en un jour : jamais arrondie à −100 %', () => {
    const rate = calculateXIRR([tx('2026-07-01', 'Buy', 10, 100)], 900, at('2026-07-02'));
    assert.notEqual(rate, -1);
});

test('vue annuelle : quelques jours de janvier ne sont pas annualisés', { todo: 'règle à décider' }, () => {
    freeze('2026-01-11');
    const [row] = buildAnnualXirr({
        transactions: [tx('2025-01-01', 'Buy', 10, 100)],
        annualValues: [{ year: 2025, endValue: 1000 }],
        currentValue: 1030,
    }).filter(r => r.year === 2026);
    assert.ok(row.value < 0.05, `+3 % en dix jours affiché +${(row.value * 100).toFixed(0)} %`);
});
