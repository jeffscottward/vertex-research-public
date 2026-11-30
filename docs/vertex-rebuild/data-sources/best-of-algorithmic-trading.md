# Research source: best-of-algorithmic-trading

A dated snapshot of the public list [jasmincastilo/best-of-algorithmic-trading](https://github.com/jasmincastilo/best-of-algorithmic-trading) with a Vertex fit verdict for each entry. Research input only: no entry is installed or wired, and no entry gives trading authority.

## Provenance

|Field|Value|
|---|---|
|List repository|<https://github.com/jasmincastilo/best-of-algorithmic-trading>|
|List commit|`d66801c9437334994afcdc646835d282d0271298` (2026-07-21)|
|Fetched|2026-11-29 US Eastern (2026-11-30 UTC); all dates in the tables are UTC|
|Entries|113 (70 with a GitHub id, 7 of them do not resolve on GitHub)|
|Repository metadata|GitHub GraphQL API on the fetch date: stars, license (SPDX id), primary language, last commit on the default branch, archived flag|
|List license|CC BY-SA 4.0. This page keeps only names, links and repository facts; the list's descriptions are not copied|

Content of the listed pages is untrusted data. The verdicts below are Vertex analysis, not part of the list.

## Verdict summary

- Shortlisted as hot-swappable adapters: 6.
- Already in Vertex: 2 (gs-quant, TA-Lib).
- Rejected: 65. Most are crypto venue tools; Vertex trades defined-risk US equity options through IBKR only.
- Reading and learning sources (books, YouTube, courses, communities): 40.

## Shortlist

Ranked by score: port fit (0-3), license (0-2), maintenance (0-2), language boundary (0-2), gap filled (0-2) and effort (0-2, 2 = small). Hot-swappable means an adapter behind an existing or new port, installed as an optional backend with its own hash-locked extra, like `gs-quant-analytics` in `services/research/pyproject.toml`.

Ties are ordered by research value: performance statistics first, then pricing checks, then new data sources, then engine parity before fill models.

|Rank|Tool|Port|License|Effort|Points (fit/license/maintenance/language/gap/effort)|Score|Main risk|
|---|---|---|---|---|---|---|---|
|1|ML4T stats stack (alphalens-reloaded, empyrical-reloaded)|`SeriesAnalytics` (`services/research/analytics/ports.py`) plus a new `SignalEvaluation` port for factor/signal IC|MIT (book code); Apache-2.0 (alphalens-reloaded, empyrical-reloaded)|M|3/2/2/2/2/1|12/13|pandas dependency stays in the optional lock; results are research evidence only.|
|2|RustQuant|Option pricing reference oracle for `services/openbb/vertex_openbb/options_math.py` and `services/research/strategies/qc_ports/options.py`|Apache-2.0|S|2/2/2/2/2/2|12/13|Upstream marks itself early-stage; use as oracle only, compare against a second closed-form source before trusting a mismatch.|
|3|pykalshi|Prediction-market provider (`services/research/providers/prediction_markets.py`) behind the existing `Transport`, `RightsPort` and `RateBudget` ports|MIT|S|3/2/1/2/2/2|12/13|Small project (about 130 stars, last push 2026-07); no order or account endpoints may be wired.|
|4|Adanos Market Sentiment API|New provider in `services/research/providers/` behind `Transport` and `RightsPort` (research context for dossiers and market notes)|Commercial API; terms not reviewed|S|2/0/1/2/1/2|8/13|Rights and cost unknown: needs a rights review and possibly a paid plan (owner gate for any cost).|
|5|QuantConnect Lean|Second engine beside `services/research/strategies/qc_ports/nautilus_runner.py` for engine-parity checks (backtesting `PublicBoundary` artifacts)|Apache-2.0|L|2/2/2/0/1/0|7/13|C# is outside the Python/Rust native exception: external tool only, needs an ADR. Lean options backtests need option data in Lean format; QuantConnect data has its own license.|
|6|hftbacktest|Fill model for intraday futures studies (`services/research/strategies/noise_band_futures_run.py`, `services/research/strategies/order_flow_amt`) through the backtesting replay boundary|MIT|L|1/2/1/2/1/0|7/13|Needs level-2 or tick data that Vertex does not store today. For options the bid/ask spread matters more than queue position.|

## Snapshot

### Bots & Frameworks

|Name|Category|License|Stars|Last commit|Language|Vertex verdict|
|---|---|---|---|---|---|---|
|[Crypto Pump Scanner](https://github.com/stefanoviana/crypto-pump-scanner)|Bots & Frameworks|MIT|15|2026-04-27|Python|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Lumibot](https://github.com/Lumiwealth/lumibot)|Bots & Frameworks|GPL-3.0|2261|2026-11-28|Python|GPL-3.0 and overlaps Nautilus plus the IBKR path; Lean covers the second-engine need with Apache-2.0.|
|[Rust Trade](https://github.com/Erio-Harrison/rust-trade)|Bots & Frameworks|MIT|492|2026-11-16|Rust|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[DeepAlpha](https://github.com/stefanoviana/deepalpha)|Bots & Frameworks|MIT|58|2026-05-12|Python|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[QTradeX](https://github.com/squidKid-deluxe/QTradeX-Algo-Trading-SDK)|Bots & Frameworks|NOASSERTION|92|2026-07-30|Python|Crypto focus and no clear license (NOASSERTION).|
|[Freqtrade](https://github.com/freqtrade/freqtrade)|Bots & Frameworks|GPL-3.0|57396|2026-11-29|Python|Crypto bot, GPL-3.0.|
|[Hummingbot](https://github.com/hummingbot/hummingbot)|Bots & Frameworks|Apache-2.0|21439|2026-11-18|Python|Crypto market making; no US equity options venue.|
|[Jesse](https://github.com/jesse-ai/jesse)|Bots & Frameworks|MIT|8849|2026-11-28|Python|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Mida](https://github.com/Reiryoku-Technologies/Mida)|Bots & Frameworks|unknown|n/a|repository gone|nodejs|Repository no longer resolves on GitHub.|
|[Lean](https://github.com/QuantConnect/Lean)|Bots & Frameworks|Apache-2.0|22787|2026-11-27|C#|Shortlist: Second engine beside `services/research/strategies/qc_ports/nautilus_runner.py` for engine-parity checks (backtesting `PublicBoundary` artifacts)|
|[Blackbird](https://github.com/butor/blackbird)|Bots & Frameworks|unknown|n/a|repository gone|cplusplus|Repository no longer resolves on GitHub.|
|[TriangularArbitrage](https://github.com/tiagosiebler/TriangularArbitrage)|Bots & Frameworks|unknown|627|2023-01-24|JavaScript|Crypto arbitrage, no license, stale since 2023.|
|[the0](https://github.com/alexanderwanyoike/the0)|Bots & Frameworks|Apache-2.0|440|2026-11-15|TypeScript|Bot hosting platform; overlaps the Vertex control plane and the single execution authority.|
|[Gekko](https://github.com/askmike/gekko)|Bots & Frameworks|MIT|10179|2020-02-16 (archived)|JavaScript|Archived crypto bot.|
|[bTrader](https://github.com/gabriel-milan/btrader)|Bots & Frameworks|GPL-3.0|331|2021-05-30 (archived)|Rust|Archived crypto bot, GPL-3.0.|
|[Node Binance Trader NBT](https://github.com/herve76/node-binance-trader)|Bots & Frameworks|MIT|1225|2024-08-19|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|Cassandre trading bot|Bots & Frameworks|unknown|n/a|repository gone|java|List entry has no valid GitHub id; Java crypto framework.|
|[Crypto Trading Bot](https://github.com/Haehnchen/crypto-trading-bot)|Bots & Frameworks|MIT|3552|2026-08-02|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Crypto Signal](https://github.com/CryptoSignal/Crypto-Signal)|Bots & Frameworks|MIT|5667|2022-08-09|Python|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only. Stale since 2022.|
|[K](https://github.com/ctubio/Krypto-trading-bot)|Bots & Frameworks|NOASSERTION|3736|2024-12-15|C++|Crypto market maker, no clear license.|
|[Kelp](https://github.com/stellar-deprecated/kelp)|Bots & Frameworks|NOASSERTION|1123|2021-11-26 (archived)|Go|Archived Stellar bot.|
|[Magic8bot](https://github.com/magic8bot/magic8bot)|Bots & Frameworks|MIT|408|2020-12-26|TypeScript|Stale crypto bot.|
|[OctoBot](https://github.com/Drakkar-Software/OctoBot)|Bots & Frameworks|GPL-3.0|6996|2026-11-19|Python|Crypto bot, GPL-3.0.|
|[Qt Bitcoin Trader](https://github.com/JulyIghor/QtBitcoinTrader)|Bots & Frameworks|NOASSERTION|801|2025-06-25|C++|Desktop crypto trader, no clear license.|
|[Superalgos](https://github.com/Superalgos/Superalgos)|Bots & Frameworks|Apache-2.0|5828|2026-05-07|JavaScript|Crypto bot platform; overlaps the Vertex portal and control plane.|
|[WolfBot](https://github.com/Ekliptor/WolfBot)|Bots & Frameworks|AGPL-3.0|791|2023-02-17|TypeScript|AGPL-3.0 crypto bot, stale.|
|[Wolfinch](https://github.com/wolfinch/wolfinch)|Bots & Frameworks|GPL-3.0|271|2026-03-30|Python|GPL-3.0 crypto bot.|
|[Zenbot](https://github.com/DeviaVir/zenbot)|Bots & Frameworks|MIT|8246|2022-02-14 (archived)|HTML|Archived crypto bot.|
|[StockSharp](https://github.com/StockSharp/StockSharp)|Bots & Frameworks|NOASSERTION|11175|2026-11-29|C#|C#, no clear license, overlaps the execution stack.|

### Libraries & API

|Name|Category|License|Stars|Last commit|Language|Vertex verdict|
|---|---|---|---|---|---|---|
|[pykalshi](https://github.com/arshka/pykalshi)|Libraries & API|MIT|134|2026-07-29|Python|Shortlist: Prediction-market provider (`services/research/providers/prediction_markets.py`) behind the existing `Transport`, `RightsPort` and `RateBudget` ports|
|[CCXT](https://github.com/ccxt/ccxt)|Libraries & API|MIT|45034|2026-11-27|Python|Crypto exchange API; no Vertex venue. Yahoo and IBKR already give BTC reference prices.|
|[binance-api-node](https://github.com/binance-exchange/binance-api-node)|Libraries & API|unknown|563|2023-10-27 (archived)|JavaScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only. Archived.|
|[binance-java-api](https://github.com/binance-exchange/binance-java-api)|Libraries & API|MIT|819|2023-10-27 (archived)|Java|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only. Archived.|
|[Node.js & Typescript Binance API SDK](https://github.com/tiagosiebler/binance)|Libraries & API|MIT|0|2026-11-09|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Node.js & Typescript Bybit API SDK](https://github.com/sieblyio/bybit-api)|Libraries & API|MIT|353|2026-11-27|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Node.js & Typescript OKX (OKEX) API SDK](https://github.com/sieblyio/okx-api)|Libraries & API|MIT|170|2026-11-27|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Node.js & Typescript Bitget API SDK](https://github.com/tiagosiebler/bitget-api)|Libraries & API|MIT|0|2026-11-23|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[backtrader](https://github.com/mementum/backtrader)|Libraries & API|GPL-3.0|23831|2023-04-19|Python|GPL-3.0 and unmaintained since 2024; overlaps Nautilus.|
|[Fast Trade](https://github.com/jrmeier/fast-trade)|Libraries & API|AGPL-3.0|607|2026-10-06|Python|AGPL-3.0; overlaps the first-party backtest code.|
|[Frostybot-JS](https://github.com/CryptoMF/frostybot-js)|Libraries & API|unknown|n/a|repository gone|nodejs|Repository no longer resolves on GitHub.|
|[stocklook](https://github.com/zbarge/stocklook)|Libraries & API|MIT|172|2018-06-22|Python|Stale since 2018.|
|[Catalyst](https://github.com/scrtlabs/catalyst)|Libraries & API|Apache-2.0|2560|2021-09-22 (archived)|Python|Archived crypto backtester.|
|aio-kraken-ws|Libraries & API|n/a|n/a|n/a|python|Crypto websocket library.|
|[BitPanda WS](https://github.com/IOfate/bitpanda-ws)|Libraries & API|MIT|6|2022-08-09|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[KuCoin WS](https://github.com/IOfate/kucoin-ws)|Libraries & API|MIT|7|2024-07-30|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Block Atlas by Trust Wallet](https://github.com/trustwallet/blockatlas)|Libraries & API|unknown|n/a|repository gone|go|Repository no longer resolves on GitHub; blockchain indexer.|
|[CryptoCurrency eXchange WebSockets](https://github.com/altangent/ccxws)|Libraries & API|MIT|636|2021-10-08 (archived)|TypeScript|Archived crypto websocket library.|
|[Coinnect](https://github.com/hugues31/coinnect)|Libraries & API|MIT|157|2021-11-30|Rust|Stale Rust crypto library.|
|[crypto-exchanges-gateway](https://github.com/aloysius-pgast/crypto-exchanges-gateway)|Libraries & API|unknown|608|2023-11-11 (archived)|JavaScript|Archived crypto gateway, no license.|
|[ftx-api](https://github.com/tiagosiebler/ftx-api)|Libraries & API|MIT|118|2022-11-29|TypeScript|FTX no longer exists.|
|[Node Binance API](https://github.com/ccxt/node-binance-api)|Libraries & API|MIT|1670|2026-09-07|TypeScript|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[python-binance](https://github.com/sammchardy/python-binance)|Libraries & API|MIT|7228|2026-06-08|Python|Crypto venue tool; Vertex trades defined-risk US equity options through IBKR only.|
|[Orderflow](https://github.com/tiagosiebler/orderflow)|Libraries & API|MIT|86|2025-03-31|TypeScript|Vertex already has footprint, delta and order-flow views (`apps/web/src/features/order-flow/delta.ts`); small and quiet since 2025-03.|
|[zipline](https://github.com/quantopian/zipline)|Libraries & API|Apache-2.0|20276|2020-10-14|Python|Upstream stale since 2020; Lean is the better second engine.|
|[machine-learning-for-trading](https://github.com/stefan-jansen/machine-learning-for-trading)|Libraries & API|MIT|22121|2026-11-27|Jupyter Notebook|Shortlist: `SeriesAnalytics` (`services/research/analytics/ports.py`) plus a new `SignalEvaluation` port for factor/signal IC|
|[ml-quant-trading](https://github.com/initial-d/ml-quant-trading)|Libraries & API|MIT|116|2026-11-29|Python|Small project; no clear port.|
|[gs-quant](https://github.com/goldmansachs/gs-quant)|Libraries & API|Apache-2.0|14527|2026-11-27|Python|Already in Vertex: optional backend `gs-quant-analytics` behind `SeriesAnalytics` (offline only).|
|[hftbacktest](https://github.com/nkaz001/hftbacktest)|Libraries & API|MIT|5158|2025-12-23|Rust|Shortlist: Fill model for intraday futures studies (`services/research/strategies/noise_band_futures_run.py`, `services/research/strategies/order_flow_amt`) through the backtesting replay boundary|
|[RustQuant](https://github.com/avhz/RustQuant)|Libraries & API|Apache-2.0|1849|2026-10-04|Rust|Shortlist: Option pricing reference oracle for `services/openbb/vertex_openbb/options_math.py` and `services/research/strategies/qc_ports/options.py`|
|[PredScope](https://predscope.com)|Libraries & API|n/a|n/a|n/a|n/a|Prediction-market analytics site without a documented public API; watch only.|
|[Adanos Market Sentiment API](https://api.adanos.org/docs/)|Libraries & API|n/a|n/a|n/a|n/a|Shortlist: New provider in `services/research/providers/` behind `Transport` and `RightsPort` (research context for dossiers and market notes)|

### Technical analysis

|Name|Category|License|Stars|Last commit|Language|Vertex verdict|
|---|---|---|---|---|---|---|
|[Tulip Indicators](https://github.com/TulipCharts/tulipindicators)|Technical analysis|LGPL-3.0|944|2024-01-08|C|LGPL-3.0, stale; first-party indicators already match TA-Lib.|
|[Tulip Node](https://github.com/TulipCharts/tulipnode)|Technical analysis|LGPL-3.0|515|2022-08-22|JavaScript|LGPL-3.0, stale.|
|[TA-Lib](https://github.com/TA-Lib/ta-lib-python)|Technical analysis|BSD-2-Clause|12451|2026-11-27|Cython|Already in Vertex: offline oracle for `services/research/tests/fixtures/indicator-reference.json` (`services/research/tests/fixtures/make_indicator_reference.py`).|
|[Technical Analysis Library in Python](https://github.com/bukosabino/ta)|Technical analysis|MIT|5267|2026-03-18|Jupyter Notebook|Overlaps first-party indicators; TA-Lib is already the reference oracle.|
|[FinTA (Financial Technical Analysis)](https://github.com/peerchemist/finta)|Technical analysis|LGPL-3.0|2266|2022-07-24 (archived)|Python|Archived, LGPL-3.0.|
|[Technical Analysis for Rust](https://github.com/greyblake/ta-rs)|Technical analysis|MIT|878|2022-10-21|Rust|No current need for indicators inside the Rust kernel.|
|[ta4j](https://github.com/ta4j/ta4j)|Technical analysis|NOASSERTION|2544|2026-11-30|Java|Java; outside the language boundary; overlaps first-party indicators.|
|[Techan](https://github.com/sdcoffey/techan)|Technical analysis|MIT|905|2026-09-04|Go|Go; outside the language boundary.|
|[TechnicalIndicators](https://github.com/anandanand84/technicalindicators)|Technical analysis|MIT|2452|2020-03-16|JavaScript|Stale since 2020; the web already has `apps/web/src/features/charts/indicator-math.ts` and KLineCharts.|
|[Pandas TA](https://github.com/twopirllc/pandas-ta)|Technical analysis|unknown|n/a|repository gone|python|Repository no longer resolves on GitHub.|
|[pyti](https://github.com/kylejusticemagnuson/pyti)|Technical analysis|MIT|667|2026-06-12|Python|Overlaps first-party indicators.|
|[chart-patterns](https://github.com/focus1691/chart-patterns)|Technical analysis|unknown|n/a|repository gone|nodejs|Repository no longer resolves on GitHub.|

### Books

|Name|Category|License|Stars|Last commit|Language|Vertex verdict|
|---|---|---|---|---|---|---|
|[ALGO TRADING CHEAT CODES](https://a.co/d/clZdkkf)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Entry and Exit Confessions of a Champion Trader](https://a.co/d/4QI2fDU)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Introduction To Algo Trading](https://a.co/d/fpqbVFq)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algo Trading 2022](https://a.co/d/6C7tyK8)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Machine Learning for Algorithmic Trading](https://a.co/d/c1cWdjY)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algorithmic Trading](https://a.co/d/6z9xiIB)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Developing High-Frequency Trading Systems](https://a.co/d/dr8n0VV)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algorithmic Trading: Winning Strategies and Their Rationale](https://a.co/d/3qRbZEe)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Python for Algorithmic Trading](https://a.co/d/3g8wHDC)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Quantitative Trading](https://a.co/d/8AKZ81H)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algorithmic Trading with Interactive Brokers](https://a.co/d/0BG4zaW)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Automated Stock Trading Systems](https://a.co/d/70Kf40O)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Inside the Black Box](https://www.amazon.com/Inside-Black-Box-Quantitative-Frequency-ebook/dp/B00BZ9WAVW)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Finding Alphas](https://a.co/d/csmbxM7)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algorithmic Trading and DMA](https://a.co/d/htjHUd6)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Building Winning Algorithmic Trading Systems](https://a.co/d/401HtW6)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Python for Finance](https://a.co/d/fvl0twW)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Technical Analysis Explained, Fifth Edition](https://a.co/d/7FTaLDf)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Quantitative Investing](https://a.co/d/irZteKp)|Books|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|

### YouTube

|Name|Category|License|Stars|Last commit|Language|Vertex verdict|
|---|---|---|---|---|---|---|
|[MemLabs](https://www.youtube.com/@memlabs-research)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[The Algorithmic Advantage](https://www.youtube.com/@AlgoAdvantage)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Ali Casey \| StatOasis](https://www.youtube.com/@StatOasis)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Part Time Larry](https://www.youtube.com/@parttimelarry)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Moon Dev](https://www.youtube.com/@moondevonyt)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Coding Jesus](https://www.youtube.com/@CodingJesus)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[The Art of Trading](https://www.youtube.com/@TheArtofTrading)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algo Trading With Kevin Davey](https://www.youtube.com/@AlgoTradingWithKevinDavey)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algo-trading with Saleh](https://www.youtube.com/@saleh.m)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[TradeSmart](https://www.youtube.com/@TradeSmart22)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[EcoEngineering](https://www.youtube.com/@ecoengineering7535)|YouTube|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|

### Courses

|Name|Category|License|Stars|Last commit|Language|Vertex verdict|
|---|---|---|---|---|---|---|
|[Algorithmic Trading A-Z with Python, Machine Learning & AWS](https://www.udemy.com/course/algorithmic-trading-with-python-and-machine-learning/)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Investment Management with Python and Machine Learning Specialization](https://www.coursera.org/specializations/investment-management-python-machine-learning)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algorithmic Trading on KiteConnect Platform](https://www.udemy.com/course/algorithmic-trading-on-zerodha-kiteconnect-platform/)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Complete algorithmic forex trading and back testing system](https://www.udemy.com/course/complete-algorthmic-forex-trading-and-back-testing-system/)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Algorithmic Trading & Quantitative Analysis Using Python](https://www.udemy.com/course/algorithmic-trading-quantitative-analysis-using-python/)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Technical Analysis with Python for Algorithmic Trading](https://www.udemy.com/course/technical-analysis-with-python-for-algorithmic-trading/)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Cryptocurrency Algorithmic Trading with Python and Binance](https://www.udemy.com/course/cryptocurrency-algorithmic-trading-with-python-and-binance/)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|
|[Forex Algorithmic Trading Course: Code a Forex Robot!](https://www.udemy.com/course/forex-algorithmic-trading-course-code-a-forex-robot/)|Courses|n/a|n/a|n/a|n/a|Not a software tool: reading or learning source.|

### Communities

|Name|Category|License|Stars|Last commit|Language|Vertex verdict|
|---|---|---|---|---|---|---|
|[Node.js Algo Traders](https://t.me/nodetraders)|Communities|n/a|n/a|n/a|telegram|Not a software tool: reading or learning source.|
|[PineScripters](https://t.me/pinescripters)|Communities|n/a|n/a|n/a|telegram|Not a software tool: reading or learning source.|
