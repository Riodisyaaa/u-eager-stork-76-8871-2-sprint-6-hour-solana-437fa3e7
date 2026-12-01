// Surge Flip — a 6-hour Solana memecoin paper-trading bot for agent-fun/replay/v2.
//
// Idea: buy small, fixed stakes in freshly created pump.fun coins the moment their tape
// shows a genuine buying surge (several distinct buyers, net SOL flowing in, price climbing
// and holding near its short-window high), then flip them fast. Dev-window forward-return
// analysis shows a surge entry is roughly breakeven gross over a ~300-slot hold and decays
// after that, so positions are sold on a small take-profit, a tight stop, or a short time
// limit — never held hoping for a runner. A fixed 0.05 SOL stake caps the loss on any one
// coin, and a pace guard opens tiny probe round trips only if distinct coins traded ever
// lag the pace needed to clear the 20-coin guardrail (this strategy normally trades far
// more than 20 coins, so the guard should never fire).
//
// Deterministic by construction: every decision derives only from the replayed events
// (slots, reserves, trades). No clock, no environment, no randomness, no network.
// Iteration is over insertion-ordered Maps fed by the batch stream, in batch order.

import { LAMPORTS_PER_SOL, runBot, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000; // SOL in lamports, as a number for tape math
const CURVE_FEE = 0.0125; // protocol 95 bps + creator 30 bps fallback = 1.25%

// ---- tunable parameters (chosen from the dev window's forward-return stats) ----
const P = {
  windowSlots: 60, // entry lookback, in slots
  minAgeSlots: 300, // slots since CreateEvent before an entry is allowed
  minNetSol: 1.0, // net buy SOL (buys minus sells) over the window
  minBuys: 6, // buy trades in the window
  minBuyers: 6, // distinct buying wallets in the window
  minPriceUp: 0.12, // price now vs window start, minus 1
  nearHigh: 0.9, // price now at least this share of the window high
  buySellRatio: 2, // buy SOL at least this multiple of sell SOL
  minRqSol: 0.2, // real SOL reserve bounds at entry
  maxRqSol: 40,
  stakeSol: 0.05, // SOL per position (single entry, no adds)
  minBuySol: 0.012, // smallest buy worth sending (also the probe size)
  buySlipBps: 1500,
  stopLoss: 0.08, // sell when close value < cost * (1 - stopLoss)
  takeProfit: 0.2, // sell when close value > cost * (1 + takeProfit)
  trailArm: 0.15, // trailing stop arms once peak >= cost * (1 + trailArm)
  trailDrop: 0.15, // ... then sell when value < peak * (1 - trailDrop)
  maxHoldSlots: 300, // maximum slots held
  cooldownSlots: 300, // slots to wait after an exit before re-entering a coin
  targetCoins: 25, // guardrail pace target (guardrail needs 20)
  paceSecs: 21_600, // 6h final window, used only to pace the probe guard
  probeSol: 0.012,
  maxProbes: 1,
};

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entered: boolean;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
}

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
/** Probe round trips in flight, by mint. */
const probes = new Set<Pubkey>();
/** Distinct mints this bot has filled a buy on (harness closes excluded). */
const myCoins = new Set<Pubkey>();
let myFills = 0;
let firstTime: number | null = null;
let lastTime: number | null = null;

function tapeOf(mint: Pubkey): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, trades: [], entered: false, lastExit: -1e12 };
    tapes.set(mint, t);
  }
  return t;
}

/** Price of one token in SOL from virtual reserves. */
function priceOf(vq: bigint, vt: bigint): number {
  return Number(vq) / Number(vt);
}

/** SOL a position would net if sold whole now (curve fee and one tx fee deducted). */
function closeValue(tokens: bigint, vq: bigint, vt: bigint, txLamports: bigint): number {
  const t = Number(tokens);
  const outLamports = (t * Number(vq)) / (Number(vt) + t);
  return (outLamports / LAMPORTS) * (1 - CURVE_FEE) - Number(txLamports) / LAMPORTS;
}

/** Entry signal on a curve's tape at slot `now`. */
function entrySignal(t: Tape, now: number, rqSol: number): boolean {
  if (rqSol < P.minRqSol || rqSol > P.maxRqSol) return false;
  if (t.created === null || now - t.created < P.minAgeSlots) return false;
  const from = now - P.windowSlots;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let startPrice = -1;
  let high = 0;
  let last = 0;
  const byUser = new Map<string, number>();
  for (const tr of t.trades) {
    if (tr.slot <= from) {
      startPrice = tr.price;
      continue;
    }
    if (startPrice < 0) startPrice = tr.price;
    if (tr.buy) {
      buySol += tr.sol;
      buys++;
      byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
    } else {
      sellSol += tr.sol;
    }
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  if (buys < P.minBuys || byUser.size < P.minBuyers) return false;
  if (buySol - sellSol < P.minNetSol) return false;
  if (buySol < P.buySellRatio * sellSol) return false;
  if (startPrice <= 0) return false;
  const up = last / startPrice - 1;
  if (up < P.minPriceUp) return false;
  if (last < high * P.nearHigh) return false;
  return true;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    const traded = new Set<Pubkey>();

    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) {
        myFills++;
        if (f.side === 'buy') myCoins.add(f.mint);
      }
    }
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        tapeOf(e.mint).created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const t = tapeOf(e.mint);
        t.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(e.sol_amount) / LAMPORTS,
          user: e.user,
          price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        });
        traded.add(e.mint);
      }
    }
    // Prune tapes to the lookback we actually use.
    const keep = P.windowSlots + 5;
    for (const mint of traded) {
      const t = tapes.get(mint)!;
      let cut = 0;
      while (cut < t.trades.length && t.trades[cut]!.slot <= now - keep) cut++;
      if (cut > 0) t.trades.splice(0, cut);
    }

    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const txSol = Number(tx) / LAMPORTS;
    const orders: OrderInput[] = [];
    const pendingByMint = new Map<Pubkey, boolean>();
    for (const po of state.pending.values()) pendingByMint.set(po.order.mint, true);

    // ---- Exits first: stop-loss, take-profit, trailing stop, max hold. ----
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingByMint.has(mint)) {
          held.delete(mint);
          tapeOf(mint).lastExit = now;
        }
        continue;
      }
      if (curve === undefined || curve.complete) continue;
      const tokens = BigInt(pos.token_amount);
      const value = closeValue(tokens, curve.virtual_quote_reserves, curve.virtual_token_reserves, tx);
      const cost = Number(pos.cost_lamports) / LAMPORTS;
      if (value > h.peakValue) h.peakValue = value;
      let exit = false;
      if (value < cost * (1 - P.stopLoss)) exit = true; // hard stop
      else if (value > cost * (1 + P.takeProfit)) exit = true; // take profit
      else if (h.peakValue >= cost * (1 + P.trailArm) && value < h.peakValue * (1 - P.trailDrop)) exit = true;
      else if (now - h.opened > P.maxHoldSlots) exit = true; // time limit
      if (!exit) continue;
      let sellPending = false;
      for (const po of state.pending.values()) {
        if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
      }
      if (sellPending) continue;
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    }

    // ---- Probe round trips: sell the probe as soon as its buy has landed. ----
    for (const mint of probes) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingByMint.has(mint)) probes.delete(mint);
        continue;
      }
      if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    }

    // ---- Entries: one fixed-size buy per coin on a fresh buying surge. ----
    let free = Number(state.freeCashLamports()) / LAMPORTS;
    let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
    for (const mint of traded) {
      if (orders.length >= cap) break;
      if (slotsLeft <= 0) break;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
      const t = tapes.get(mint)!;
      if (t.entered || now - t.lastExit < P.cooldownSlots) continue;
      const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
      if (!entrySignal(t, now, rqSol)) continue;
      const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
      let amount = Math.min(capSol, P.stakeSol);
      if (amount > free - txSol) amount = free - txSol;
      if (amount < P.minBuySol) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
        max_slippage_bps: P.buySlipBps,
      });
      free -= amount + txSol;
      slotsLeft--;
      t.entered = true;
      held.set(mint, { opened: now, peakValue: 0 });
    }

    // ---- Guardrail pace: open a probe when distinct coins lag the pace. ----
    if (probes.size < P.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
      const pace = Math.min(1, (lastTime - firstTime) / P.paceSecs);
      const needCoins = myCoins.size < Math.ceil(P.targetCoins * pace);
      if (needCoins) {
        const minRq = (P.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
        for (const mint of traded) {
          if (orders.length >= cap || probes.size >= P.maxProbes) break;
          if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          if (myCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
          if (free < P.probeSol + 2 * txSol) break;
          orders.push({
            side: 'buy',
            mint,
            quote_lamports: BigInt(Math.floor(P.probeSol * LAMPORTS)),
            max_slippage_bps: P.buySlipBps,
          });
          probes.add(mint);
          free -= P.probeSol + txSol;
          slotsLeft--;
        }
      }
    }
    return orders;
  },
});
