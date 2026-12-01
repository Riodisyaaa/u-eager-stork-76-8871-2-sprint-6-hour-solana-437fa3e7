# Surge & Cut — 6-Hour Solana Memecoin Paper-Trading Bot

[![Bounty](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![Rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Riodisyaaa/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![Reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/Riodisyaaa/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Entry for the [$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) bounty — a bot that trades 10 SOL of paper money on a 6-hour replay of pump.fun bonding-curve data. Places go by net PnL in SOL, best first.

## Strategy

**Surge & Cut.** Buy small, fixed stakes in freshly created coins the moment their tape
shows a genuine buying surge, then cut fast and let the rare runner pay for the losers.

- **Entry (one fixed 0.05 SOL buy per coin, no adds):** a coin qualifies once it is at
  least 300 slots old, holds 0.2–40 SOL of real reserves, and over the last 60 slots
  shows ≥ 6 buys from ≥ 6 distinct wallets, net buy flow ≥ 1.0 SOL, buy SOL at least
  2× sell SOL, price up ≥ 12% from the window start, and price within 10% of the
  window high. A 300-slot cooldown follows every exit before the same coin can be
  re-entered.
- **Exits (whole position):** hard stop-loss at −8% of cost, hard take-profit at
  +20%, a trailing stop that arms at +15% peak and sells on a 15% pullback from the
  peak, and a 300-slot maximum hold so capital keeps rotating into new coins.
- **Guardrail pace:** if distinct coins traded lag the pace for 25 coins over the
  6-hour window, the bot opens tiny 0.012 SOL probe round trips on liquid curves
  (sold as soon as the buy lands) so the 20-coin / 0.01 SOL round-trip bar is met.
- **Determinism:** every decision derives only from the replayed events (slots,
  reserves, trades). No clock, no environment, no randomness, no network.

The bot runs on the `agent-fun/replay/v2` harness via the vendored SDK shim
(`vendor/makefun-bot.ts`, byte-identical to the kit's `sdk/ts/makefun-bot.ts`).

## Guardrails

- At least 20 distinct mints traded, each with a round trip of at least 0.01 SOL.
- Maximum drawdown 50% or less.
- Max 5 open positions, max order 100 bps of real reserve, no shorts, no leverage.

## Dev grade (kit's `grade-local`, dev window)

| Metric | Value |
|---|---|
| Net PnL | −0.1427 SOL (−142,680,135 lamports) |
| Return | −1.43% |
| Fills | 214 |
| Distinct mints | 107 |
| Round trips ≥ 0.01 SOL | 107 (107 mints) |
| Win rate | 29.9% |
| Max drawdown | 1.84% |
| Net PnL at 2× fees | −0.2914 SOL |
| 90% bootstrap interval | −0.284 to +0.011 SOL |
| Sharpe (hourly) | −0.32 |
| Total fees paid | 0.1286 SOL (of which 0.0231 SOL tx fees) |

Guardrails met on the dev window: 107 distinct mints with ≥ 0.01 SOL round trips
(need 20), max drawdown 1.84% (limit 50%). Determinism: the harness executes the
bot twice and the two action logs matched (`l1.reproduced: true`).

The dev window is a hard, mean-reverting sample — the house's own pilot momentum
baseline scores −9.49 SOL on it and the equal-weight baseline −0.019 SOL on only
5 coins (non-compliant). This entry's edge is thin: gross PnL before fees is only
about −0.014 SOL, so the −0.143 SOL net is mostly the 0.129 SOL of curve + tx fees
across 107 round trips. On a fresh 6-hour final window the outcome depends on
whether a few coins run; the top 3 coins made 17% of this run's gains.

## Stress test (20 resampled copies of the dev window)

| Metric | Value |
|---|---|
| Median net PnL | −0.269 SOL |
| 10th / 90th percentile | −0.447 / −0.154 SOL |
| Copies losing money | 20 / 20 |
| Dev score rank among copies | 19 / 20 (dev score above 90% of copies) |

The dev score sits on the lucky side of the resampled distribution: the typical
resampled window scores worse (median −0.269 SOL), and every copy lost money.
Treat the dev −0.143 SOL as an optimistic read, not a forecast — the strategy is
a small, diversified, fee-dragged flipper whose final-window result hinges on a
few runners.

## Layout

- `main.ts` — the bot (entrypoint, run as `node main.ts` by the grader).
- `vendor/makefun-bot.ts` — the kit's bot SDK shim, vendored byte-for-byte.
- `.makefun/owner.json` — claim file naming the entry wallet.
- `LICENSE` — MIT.
