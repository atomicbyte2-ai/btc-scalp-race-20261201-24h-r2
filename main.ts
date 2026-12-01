// BTC 24h race bot: dip slot + grind-trend slot, 500 USDC each, plus a
// 100 USDC probe late in the window so the >= 1 trade guardrail is met
// even on a flat day. Long only, one asset (CBBTC vs USDC).
//
// A full-size round trip costs ~26 bps in fee + slippage + impact, so
// every trade must catch a move bigger than that; staying flat beats
// bleeding fees on noise.
//
// Dip slot: buy when the 60-bar return is <= -150 bp (a real dip, not
// noise); take profit at +180 bp from the fill price, stop at -150 bp,
// then sit out 240 bars after a stop.
// Trend slot: buy when the 60-bar return is >= +120 bp (a slow grind
// up) AND the 240-bar return is >= 0 bp — the longer window must not
// be falling, so a dead-cat bounce inside a waterfall is not bought
// (that filter is what keeps the losing 2026-11-15 bounce trade out);
// exit when the 60-bar return falls back to <= -60 bp, or on a
// 120 bp trailing stop from the peak close since entry.
// Probe: if nothing has filled by bar 1200, buy 100 USDC and sell it
// on the next bar.
//
// Deterministic: no clock, no randomness, no network, no files. All
// decisions come from the bars the harness sends.

import { runBars } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const DIP_SIZE = 500_000_000n; // 500 USDC, micro-USDC
const TREND_SIZE = 500_000_000n;
const PROBE_SIZE = 100_000_000n;
const MIN_NOTIONAL = 1_000_000n; // 1 USDC
const MAX_SLIP = 1000; // bps; 1-minute BTC moves over 10% are not a thing
const DIP_ENTER_BP = -150;
const DIP_TP_BP = 180;
const DIP_STOP_BP = -150;
const DIP_COOLDOWN_BARS = 240;
const TREND_ENTER_BP = 120;
const TREND_REGIME_BP = 0; // 240-bar return floor for a trend entry
const TREND_EXIT_R60_BP = -60;
const TREND_TRAIL_BP = -120;
const PROBE_BAR = 1200;

interface Slot {
  qty: bigint;
  entry: bigint; // fill price
  peak: bigint; // peak close since entry (trend slot)
}

let closes: bigint[] = [];
let dip: Slot | null = null;
let trend: Slot | null = null;
let probe: Slot | null = null;
let cooldownUntil = -1;
let filledTrades = 0;
let orderN = 0;
// Sells sent last bar, awaiting their fill report: if a sell is rejected
// (max slippage) the slot must come back, not vanish.
const pendingSell = new Map<string, { slot: 'dip' | 'trend' | 'probe'; data: Slot }>();

function retBp(k: number, win: number): number | null {
  if (k < win) return null;
  const a = closes[k - win]!;
  const b = closes[k]!;
  return Number(((b - a) * 10000n) / a);
}

await runBars({
  onBatch(state, batch) {
    // Reconcile last bar's fills first: buys create slots, sells clear
    // them, rejected sells restore them.
    for (const f of batch.fills) {
      if (f.status === 'filled') {
        filledTrades++;
        const qty = BigInt(f.qty);
        const price = BigInt(f.price);
        if (f.side === 'buy') {
          if (f.client_id.startsWith('dip')) dip = { qty, entry: price, peak: price };
          else if (f.client_id.startsWith('trend')) trend = { qty, entry: price, peak: price };
          else if (f.client_id.startsWith('probe')) probe = { qty, entry: price, peak: price };
        } else {
          pendingSell.delete(f.client_id);
        }
      } else if (f.status === 'rejected' && f.side === 'sell') {
        const p = pendingSell.get(f.client_id);
        if (p) {
          if (p.slot === 'dip') dip = p.data;
          else if (p.slot === 'trend') trend = p.data;
          else probe = p.data;
          pendingSell.delete(f.client_id);
        }
      }
    }

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined || state.warmingUp) return [];
    closes.push(BigInt(bar.c));
    const k = closes.length - 1;
    const close = BigInt(bar.c);
    const orders: { side: 'buy' | 'sell'; symbol: string; notional_quote_units?: bigint; qty?: bigint; max_slippage_bps: number; client_id?: string }[] = [];
    const r60 = retBp(k, 60);
    if (r60 === null) return orders;

    const buySize = (want: bigint): bigint => {
      let n = want;
      if (n > state.cash) n = state.cash;
      const room = state.weightRoom(SYMBOL);
      if (n > room) n = room;
      return n;
    };
    const sellSlot = (slot: 'dip' | 'trend' | 'probe', data: Slot) => {
      const id = `${slot}x${++orderN}`;
      pendingSell.set(id, { slot, data });
      orders.push({ side: 'sell', symbol: SYMBOL, qty: data.qty, max_slippage_bps: MAX_SLIP, client_id: id });
    };

    // --- exits ---
    if (dip !== null) {
      if (close * 10000n >= dip.entry * BigInt(10000 + DIP_TP_BP)) {
        sellSlot('dip', dip);
        dip = null;
      } else if (close * 10000n <= dip.entry * BigInt(10000 + DIP_STOP_BP)) {
        sellSlot('dip', dip);
        dip = null;
        cooldownUntil = k + DIP_COOLDOWN_BARS;
      }
    }
    if (trend !== null) {
      if (close > trend.peak) trend.peak = close;
      if (r60 <= TREND_EXIT_R60_BP || close * 10000n <= trend.peak * BigInt(10000 + TREND_TRAIL_BP)) {
        sellSlot('trend', trend);
        trend = null;
      }
    }
    if (probe !== null) {
      sellSlot('probe', probe);
      probe = null;
    }

    // --- entries ---
    if (dip === null && k >= cooldownUntil && r60 <= DIP_ENTER_BP) {
      const n = buySize(DIP_SIZE);
      if (n >= MIN_NOTIONAL) orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: n, max_slippage_bps: MAX_SLIP, client_id: `dip${++orderN}` });
    }
    if (trend === null && r60 >= TREND_ENTER_BP) {
      const r240 = retBp(k, 240);
      // Before bar 240 there is no 240-bar history to judge the regime
      // by, so the filter cannot block the entry yet.
      if (r240 === null || r240 >= TREND_REGIME_BP) {
        const n = buySize(TREND_SIZE);
        if (n >= MIN_NOTIONAL) orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: n, max_slippage_bps: MAX_SLIP, client_id: `trend${++orderN}` });
      }
    }
    // --- probe: guarantees >= 1 trade if nothing filled by bar 1200 ---
    if (dip === null && trend === null && probe === null && filledTrades === 0 && k >= PROBE_BAR) {
      const n = buySize(PROBE_SIZE);
      if (n >= MIN_NOTIONAL) orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: n, max_slippage_bps: MAX_SLIP, client_id: `probe${++orderN}` });
    }
    return orders;
  },
});
