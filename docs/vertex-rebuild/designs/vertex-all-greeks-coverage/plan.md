# All option Greeks in Vertex Research

Card: vertex-all-greeks-coverage. Date: 2026-12-14. Status: implemented in this PR.

## Goal

Owner request (owner Discord message (private), 2026-12-14): "Get all of the Greeks possible for the entirety of all trading and make sure that they are integrated throughout Vertex Research." The source Instagram reel (Dg8nXZ_NCsn) lists delta, gamma, theta and vega, then the second-order Greeks vanna, vomma and charm, and the third-order Greeks speed, zomma, color and ultima. Lambda (Λ) was already added in PRs #545 and #604.

Out of scope: order, execution, arming, risk and sizing paths, and deploys. The Greeks are display and research values only. They do not authorize a trade.

## Final Greek list

All values use generalized Black-Scholes-Merton with a continuous dividend yield q, computed from the contract's chosen IV. Sources: Haug, *The Complete Guide to Option Pricing Formulas* (2nd ed., ch. 2.3), and [Greeks (finance), Wikipedia](https://en.wikipedia.org/wiki/Greeks_(finance)).

|Order|Greek|Unit in Vertex|Before this PR|After this PR|
|---|---|---|---|---|
|1|Delta (Δ)|per $1 of the underlying|chain, heatmap (DEX), Academy|unchanged|
|1|Vega (ν, kappa)|per 1 volatility point|chain, heatmap (VEX), Academy|unchanged|
|1|Theta (Θ)|per calendar day|chain, Academy|unchanged|
|1|Rho (ρ)|per 1 rate point|chain|unchanged|
|1|Lambda (Λ, omega)|% option move per 1% underlying move|chain, heatmap, Academy|unchanged|
|1|Epsilon (ε, psi)|per 1 dividend-yield point|missing|chain, oRPC, Academy|
|2|Gamma (Γ)|per $1 of the underlying|chain, heatmap (GEX), Academy|unchanged|
|2|Vanna|delta per 1 volatility point|heatmap aggregate only (VEX)|per contract: chain, oRPC, Academy|
|2|Charm|delta per day as time passes|heatmap aggregate only|per contract: chain, oRPC, Academy|
|2|Vomma (volga)|vega per 1 volatility point|missing|chain, oRPC, Academy|
|2|Veta|vega per day as time passes|missing|chain, oRPC, Academy|
|2|Vera|rho per 1 volatility point|missing|chain, oRPC, Academy|
|2|Dual gamma|dual delta per $1 of strike|missing|chain, oRPC, Academy|
|3|Speed|gamma per $1 of the underlying|missing|chain, oRPC, Academy|
|3|Zomma|gamma per 1 volatility point|missing|chain, oRPC, Academy|
|3|Color|gamma per day as time passes|missing|chain, oRPC, Academy|
|3|Ultima|vomma per 1 volatility point|missing|chain, oRPC, Academy|
|1|Dual delta|price per $1 of strike|missing|chain, oRPC, Academy|

## Design

- `packages/api/src/options/options-chain-greeks.ts`: new pure function `blackScholesHigherOrder` returns the 12 new Greeks; `blackScholes` now returns them as `higherOrder` and returns null when any value is not finite. One domain check, one place for the formulas.
- `OptionGreeksSchema` (oRPC `optionsChain.*`, OpenAPI regenerated) gains the 12 fields. They are always present when the contract has Greeks (same IV and spot condition as before).
- `options-chain-merge.ts` and the lab fake gateway spread `model.higherOrder` into each contract's Greeks. A provider delta still wins over the model delta; the higher-order Greeks are always model values from the chosen IV.
- Options chain table: a "Core Greeks / Higher-order Greeks" switch. The higher-order set keeps bid, ask and IV and shows the 12 new columns with three significant digits (values span many orders of magnitude).
- Academy: 12 new formula entries (`packages/academy/src/greek-formulas.ts`) with MathML and plain text. The MCP and research tools that read `optionsChain` output get the new fields without change.

## Tests

- `options-chain-higher-order-greeks.test.ts`: each Greek against central finite differences of an independent BSM implementation (exact-to-double normal CDF), 1e-6 relative, calls and puts, four cases; call/put identities; domain and overflow nulls.
- Chain table tests: formatting and the column switch.
- Academy test "names every formula once and renders each one" covers the new formulas.

## Not done (follow-up candidates)

- Heatmap exposure maps for the new Greeks (for example vomma or speed exposure). The heatmap keeps GEX, VEX, charm, DEX, Lambda and volume-GEX.
- Narrated Academy lessons for the new Greeks (lessons need narration and media).
