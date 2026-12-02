# 05 — Position Sizing, Risk of Ruin & Regime Edges

Position sizing determines whether a valid statistical edge compounds or blows up. In Vertex Research, all sizing guidance operates strictly inside Vertex's standing hard risk gates.

## 1. Vertex Standing Hard Risk Gates (Non-Negotiable)

These rules override any backtest optimizer or Kelly output across every Vertex engine:

1. **Options-only, defined risk always**: every new position must be an option structure with a strictly defined maximum loss (long options, debit spreads, defined-width credit spreads). No new shares (long or short) and no naked short options.
   - *Sole CSP exception*: cash-secured puts are allowed only on low-priced names where full max loss (`strike * 100 - credit`) is `<= 2%` of account NLV.
2. **Hard 2% max-loss gate**: never enter a new position whose maximum possible loss exceeds `2%` of account NLV.
3. **Premium cap per name**: `<= 6%` NLV for LEAPS (`>= 365` DTE at entry) and `<= 2%` NLV for shorter-dated options, inclusive of open premium in that name.
4. **Options exit rule**: profitable options may run to expiry (closing by `15:45 ET` on expiry day; never exercise); losing options close 3 trading days before expiry.

## 2. Kelly Criterion & Risk of Ruin

- **Kelly formula (binary / R-multiple form)**: `f* = W - (1 - W) / R`, where `W` is win rate and `R` is average win divided by average loss.
- **Fractional Kelly in practice**: full Kelly maximizes theoretical log-growth only when `W` and `R` are known with zero estimation error. Because live edges are uncertain and drawdowns are nonlinear (a `50%` loss requires `+100%` to recover), use `0.25x` to `0.50x` Kelly at most, capped by Vertex's hard `2%` max-loss gate.
- **Ruin sensitivity**: an illustrative `55%` win-rate edge risking `10%` per trade still carries a `~13%` risk of ruin; cutting risk to `2%` drives ruin probability near zero.
- **Fixed-size audit**: always inspect yearly P&L at fixed dollar risk before enabling compounding, because compounding can mask a decaying edge.
- **MAE stop calibration**: measure the Maximum Adverse Excursion (MAE) of winning trades before tightening stops; stops placed inside normal noise convert winning setups into losses.

## 3. Win Rate, Expectancy & Alpha vs. Beta

- **Win rate is not edge**: a `70%` win-rate strategy with `+$15` gross expectancy can drop to `+$4.50` after costs, whereas a `40%` win-rate strategy with `+$70` gross expectancy stays near `+$58`. Exits often drive expectancy more than entries.
- **Alpha vs. Beta**: always benchmark against buy-and-hold adjusted for beta (`alpha = R_strategy - beta * R_market`). Making `+15%` with `beta = 2.0` in a `+10%` market is `-5%` alpha.

## 4. Regime Edges & Structural Drivers

- **Prefer forced-flow mechanisms**: durable edges usually arise from structural participants forced to trade at set times or constraints (rebalancing, option expiry/hedging, session-close flows) rather than arbitrary indicator patterns.
- **Expect alpha decay**: published anomalies degrade after discovery (for example, post-publication decay in seasonal calendar effects).
- **Split by regime and session**: decompose every backtest across market regimes (trending, ranging, high volatility, low volatility) and time-of-day / cash vs. overnight sessions. Most strategies earn their edge in one or two regimes and bleed in the rest. Keep a regime filter only if it improves out-of-sample risk-adjusted performance.
- **Indicator discipline**: treat VWAP as an execution benchmark rather than a standalone signal, and treat band tags (Bollinger / linear regression 2-sigma bands) as context rather than automatic entries.

## 5. Trailing-Drawdown / Prop-Firm Evaluation Math

Although Vertex trades its own governed accounts rather than retail prop challenges, the trailing-drawdown survival math is useful for evaluating tight drawdown budgets:

- `Losses_to_breach = Drawdown_limit / Risk_per_trade`
- `Trades_to_target = Profit_target / Expectancy_per_trade`
- Intraday trailing drawdowns severely reduce survival odds compared to end-of-day drawdowns on the exact same trade sequence; lowering per-trade risk increases pass probability when normal losing streaks otherwise breach the cap.
