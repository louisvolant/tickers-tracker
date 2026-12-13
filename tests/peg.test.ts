import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  computePeg,
  formatPeg,
  isMetricMode,
  pickForwardGrowthFromPercent,
  pickForwardGrowthPercent,
} from '../src/lib/peg';
import { sortTickers } from '../src/lib/tickerSorting';
import type { UserTicker } from '../src/lib/types';

describe('PEG calculations', () => {
  test('divides forward P/E by expected growth (in percent)', () => {
    assert.equal(computePeg(24, 30), 0.8);
    assert.equal(computePeg(24, 8), 3);
    assert.equal(computePeg(15, 25), 0.6);
  });

  test('reports missing PEG rather than a fake bargain for unusable inputs', () => {
    assert.equal(computePeg(null, 20), null);
    assert.equal(computePeg(24, null), null);
    assert.equal(computePeg(0, 20), null);
    assert.equal(computePeg(-10, 20), null);
    // Negative growth would yield a negative PEG that looks "cheap".
    assert.equal(computePeg(24, -5), null);
    assert.equal(computePeg(Number.NaN, 20), null);
  });

  test('falls back to Yahoo pegRatio when consensus growth is unavailable', () => {
    assert.equal(computePeg(24, null, 1.35), 1.35);
    assert.equal(computePeg(null, null, 1.35), 1.35);
    assert.equal(computePeg(24, null, -2), null);
    assert.equal(computePeg(24, null, 0), null);
    // Explicit negative growth must never be rescued by Yahoo's ratio.
    assert.equal(computePeg(24, -5, 1.35), null);
    assert.equal(computePeg(24, 0, 1.35), null);
  });

  test('formats with two decimals and a — placeholder', () => {
    assert.equal(formatPeg(0.8), '0.80x');
    assert.equal(formatPeg(1.234), '1.23x');
    assert.equal(formatPeg(null), '—');
    assert.equal(formatPeg(-1), '—');
  });

  test('only accepts the two known metric modes', () => {
    assert.equal(isMetricMode('pe'), true);
    assert.equal(isMetricMode('peg'), true);
    assert.equal(isMetricMode('PE'), false);
    assert.equal(isMetricMode(null), false);
  });
});

describe('Forward growth selection', () => {
  test('prefers FY+1 growth, then FY0, then any positive period', () => {
    assert.equal(
      pickForwardGrowthPercent([
        { period: '0y', growth: 0.1 },
        { period: '+1y', growth: 0.25 },
      ]),
      25
    );
    assert.equal(pickForwardGrowthPercent([{ period: '0y', growth: 0.12 }]), 12);
    assert.equal(pickForwardGrowthPercent([{ period: '+1q', growth: 0.08 }]), 8);
  });

  test('ignores missing and negative growth', () => {
    assert.equal(pickForwardGrowthPercent([]), null);
    assert.equal(pickForwardGrowthPercent(null), null);
    assert.equal(pickForwardGrowthPercent([{ period: '+1y', growth: -0.2 }]), null);
    assert.equal(pickForwardGrowthPercent([{ period: '+1y', growth: null }]), null);
  });

  test('handles both growth units without double conversion (details-page regression)', () => {
    // Raw quoteSummary growth is a fraction.
    const raw = pickForwardGrowthPercent([{ period: '+1y', growth: 0.25 }]);
    // ForwardConsensusData.estimates already stores a percentage.
    const percent = pickForwardGrowthFromPercent([{ period: '+1y', growth: 25 }]);

    assert.equal(raw, 25);
    assert.equal(percent, 25);
    assert.equal(computePeg(24, raw), 0.96);
    assert.equal(computePeg(24, percent), 0.96);
  });
});

describe('PEG sorting', () => {
  const ticker = (symbol: string) => ({ symbol, id: symbol }) as UserTicker;
  const pegs = { A: 0.9, B: 2.5, C: null };

  test('sorts by PEG with missing values last in both directions', () => {
    const rows = [ticker('C'), ticker('B'), ticker('A')];
    assert.deepEqual(
      sortTickers(rows, 'peg', 'desc', null, pegs).map((t) => t.symbol),
      ['B', 'A', 'C']
    );
    assert.deepEqual(
      sortTickers(rows, 'peg', 'asc', null, pegs).map((t) => t.symbol),
      ['A', 'B', 'C']
    );
  });
});
