import {
  buildFlowLiveDom,
  type FlowLiveDom,
  type LiveDomIcebergLevel,
} from "@darkfactory/api";
import { nextDomBackoffMs } from "@darkfactory/state/live-dom-stream";
import { describe, expect, it } from "vitest";
import {
  buildLiveDomDisplayRows,
  buildLiveDomIcebergSummary,
  buildLiveDomKpis,
  buildLiveDomStatusBanner,
  captureBookSizes,
  domPriceDecimals,
  domSymbolOf,
  formatDomPrice,
  formatIcebergRowBadge,
  formatSignedContracts,
  frameCenterTick,
  inspectLiveDomRow,
  LIVE_DOM_CADENCE_OPTIONS,
  LIVE_DOM_WINDOW_OPTIONS,
  liveDomTitle,
  shouldResetDomClientState,
  sliceDomRows,
} from "./live-dom-view-model.ts";

const makeFrame = (
  over: Partial<Parameters<typeof buildFlowLiveDom>[0]> = {}
): FlowLiveDom =>
  buildFlowLiveDom({
    asks: [
      [6012.5, 52],
      [6012.75, 86],
    ],
    bids: [
      [6012.25, 68],
      [6012.0, 264],
    ],
    capturedAt: "2026-11-24T14:30:00.000Z",
    contract: "ESZ6",
    depthFeed: {
      error: null,
      lastAt: "2026-11-24T14:30:00.000Z",
      state: "live",
    },
    depthUpdates: 120,
    lastTrade: {
      price: 6012.5,
      side: "buy",
      size: 6,
      t: "2026-11-24T14:29:59.000Z",
    },
    minTick: 0.25,
    seq: 150,
    since: null,
    source: "live_stream",
    symbol: "ES",
    tapeFeed: {
      error: null,
      lastAt: "2026-11-24T14:29:59.000Z",
      state: "live",
    },
    tapeSeq: 30,
    volumeByPrice: [
      [6012.5, 240, 60, 0, 18],
      [6012.25, 40, 150, 0, 14],
      [6012.0, 310, 290, 0, 42],
    ],
    volumeSource: "streamed_tape",
    volumeTotals: null,
    windowSeconds: 900,
    ...over,
  });

const OFI = { state: "known", value: -25 } as const;

describe("live-dom-view-model", () => {
  it("maps symbols, titles, decimals, signed contracts, options, and exponential backoff", () => {
    expect(domSymbolOf("SPY")).toBe("ES");
    expect(domSymbolOf("ES")).toBe("ES");
    expect(domSymbolOf("QQQ")).toBe("NQ");
    expect(domSymbolOf("NQ")).toBe("NQ");

    expect(liveDomTitle("ES")).toBe("Live DOM ladder (ES)");
    expect(liveDomTitle("SPY")).toContain("S&P 500");

    expect(domPriceDecimals(1)).toBe(2);
    expect(domPriceDecimals(0.25)).toBe(2);
    expect(domPriceDecimals(0.125)).toBe(3);
    expect(formatDomPrice(6012.5, 2)).toBe("6012.50");

    expect(formatSignedContracts(18)).toBe("+18");
    expect(formatSignedContracts(-12)).toBe("-12");
    expect(formatSignedContracts(0)).toBe("0");

    expect(LIVE_DOM_WINDOW_OPTIONS.map((o) => o.label)).toEqual([
      "5m",
      "15m",
      "30m",
      "60m",
    ]);
    expect(LIVE_DOM_CADENCE_OPTIONS.map((o) => o.label)).toEqual([
      "500 ms",
      "1 s",
      "2 s",
    ]);

    expect(nextDomBackoffMs(0)).toBe(1000);
    expect(nextDomBackoffMs(1)).toBe(2000);
    expect(nextDomBackoffMs(3)).toBe(8000);
    expect(nextDomBackoffMs(6)).toBe(15_000);
  });

  it("captures book sizes, detects client reset conditions, and slices around center tick", () => {
    const f1 = makeFrame();
    const f2 = makeFrame({
      asks: [
        [6012.5, 40],
        [6012.75, 100],
      ],
      bids: [
        [6012.25, 86],
        [6012.0, 264],
      ],
    });
    expect(shouldResetDomClientState(null, f1)).toBe(true);
    expect(shouldResetDomClientState(f1, f2)).toBe(false);
    expect(shouldResetDomClientState(f1, makeFrame({ symbol: "NQ" }))).toBe(
      true
    );
    expect(shouldResetDomClientState(f1, makeFrame({ contract: "ESH7" }))).toBe(
      true
    );
    expect(
      shouldResetDomClientState(f1, makeFrame({ source: "recorded_fallback" }))
    ).toBe(true);

    const sizes = captureBookSizes(f1.rows);
    expect(sizes.size).toBe(4);
    const gapFrame = makeFrame({
      asks: [[6013.0, 10]],
      bids: [[6012.0, 10]],
      volumeByPrice: [],
    });
    expect(captureBookSizes(gapFrame.rows).size).toBe(2);
    const initialDisplay = buildLiveDomDisplayRows(f1, null, null);
    expect(initialDisplay[0]?.bidDelta).toBe(0);
    expect(initialDisplay[0]?.askDelta).toBe(0);
    const withNewTick = makeFrame({
      asks: [
        [6012.5, 40],
        [6012.75, 100],
        [6013.0, 15],
      ],
      bids: [
        [6012.25, 86],
        [6012.0, 264],
      ],
    });
    const display = buildLiveDomDisplayRows(withNewTick, sizes, null);
    const bestAsk = display.find((d) => d.row.isBestAsk);
    const bestBid = display.find((d) => d.row.isBestBid);
    expect(bestAsk?.askDelta).toBe(-12);
    expect(bestAsk?.askDeltaText).toBe("-12");
    expect(bestAsk?.ariaLabel).toContain("3x buy imbalance");
    expect(bestBid?.bidDelta).toBe(18);
    expect(bestBid?.bidDeltaText).toBe("+18");
    expect(bestBid?.ariaLabel).toContain("3x sell imbalance");
    // Unsigned volume stays separate from sell bar (never painted red)
    const unsignedFrame = makeFrame({
      volumeByPrice: [[6012.5, 25, 25, 50, 10]],
    });
    const unsignedRow = buildLiveDomDisplayRows(unsignedFrame, null, null).find(
      (d) => d.row.price === 6012.5
    );
    expect(unsignedRow?.volBuyBarPct).toBe(25);
    expect(unsignedRow?.volSellBarPct).toBe(25);
    expect(unsignedRow?.volUnsignedBarPct).toBe(50);

    // Inspection text covers tagged and plain rows
    expect(inspectLiveDomRow(bestAsk!)).toContain(
      "Best Ask · Last Trade · 3x Buy Imbalance"
    );
    expect(inspectLiveDomRow(bestBid!)).toContain(
      "Best Bid · 3x Sell Imbalance"
    );
    const plain = display.find(
      (d) =>
        !(
          d.row.isBestAsk ||
          d.row.isBestBid ||
          d.row.isLastTrade ||
          d.row.isPoc
        )
    );
    expect(inspectLiveDomRow(plain!)).toContain("Vol 0 contracts");
    const pocRow = display.find((d) => d.row.isPoc);
    expect(inspectLiveDomRow(pocRow!)).toContain("POC");

    // Slicing on wide ladders clamps at top and bottom cleanly
    const wide = makeFrame({
      asks: [[6020.0, 10]],
      bids: [[6000.0, 10]],
      volumeByPrice: [],
    });
    expect(sliceDomRows(wide.rows, frameCenterTick(wide), 10)).toHaveLength(10);
    expect(sliceDomRows(wide.rows, 24_000, 10)).toHaveLength(10); // bottom clamp
    expect(sliceDomRows(wide.rows, 24_080, 10)).toHaveLength(10); // top clamp
    expect(sliceDomRows(wide.rows, null, 10)).toHaveLength(wide.rows.length);

    // Center tick fallbacks (lastTrade, POC, empty)
    const tradeOnly = makeFrame({ asks: [], bids: [], volumeByPrice: [] });
    expect(frameCenterTick(tradeOnly)).toBe(Math.round(6012.5 / 0.25));
    const pocOnly = makeFrame({
      asks: [],
      bids: [],
      lastTrade: null,
      volumeByPrice: [[6012.0, 10, 5, 0, 2]],
    });
    expect(frameCenterTick(pocOnly)).toBe(Math.round(6012.0 / 0.25));
    const empty = makeFrame({
      asks: [],
      bids: [],
      lastTrade: null,
      volumeByPrice: [],
    });
    expect(frameCenterTick(empty)).toBeNull();
    expect(buildLiveDomDisplayRows(empty, null, null)).toEqual([]);
  });

  it("shows no net volume when the CVD card shows none either", () => {
    const detail = (over: Partial<FlowLiveDom>) =>
      buildLiveDomKpis({ ...makeFrame(), volumeLimit: "none", ...over })[3]
        ?.detail ?? "";
    expect(detail({})).toMatch(/^Net [+-]\d+ · POC [\d.]+$/);
    expect(detail({ volumeLimit: "prices" })).toMatch(
      /^No net value · POC [\d.]+ · Limit of 200 traded prices reached: total can be incomplete$/
    );
    expect(detail({ volumeLimit: "prints" })).toContain(
      "Limit of 50,000 trades reached"
    );
    expect(detail({ volumeLimit: "feed_start" })).toContain(
      "Trade feed may have started inside this window"
    );
    expect(
      detail({ tapeFeed: { error: null, lastAt: null, state: "down" } })
    ).toMatch(/^No net value · .* · Trade feed is not live$/);
    expect(
      detail(makeFrame({ volumeByPrice: [[6012.25, 0, 0, 40, 4]] }))
    ).toMatch(/^No net value · .* · No trade has a known side$/);
    // Recorded large trades keep their number; the banner names them.
    const recorded = {
      source: "recorded_fallback" as const,
      tapeFeed: { error: null, lastAt: null, state: "recorded" as const },
    };
    expect(detail({ ...recorded, volumeSource: "large_trades_only" })).toMatch(
      /^Net [+-]\d+/
    );
    // Live trades next to a recorded book follow the rule of a live frame.
    expect(
      detail({
        ...recorded,
        tapeFeed: { error: null, lastAt: null, state: "live" },
        volumeLimit: "prices",
        volumeSource: "streamed_tape",
      })
    ).toMatch(/^No net value · .* · Limit of 200 traded prices reached/);
    expect(
      detail({
        ...makeFrame({ volumeByPrice: [], volumeSource: "none" }),
        volumeLimit: "feed_start",
      })
    ).toBe(
      "0 prints in active window · Trade feed may have started inside this window"
    );
  });

  it("names the start of the trade feed next to the volume", () => {
    const detail = (over: Partial<FlowLiveDom>) =>
      buildLiveDomKpis({
        ...makeFrame(),
        tapeCoveredSince: "2026-11-24T13:53:58.000Z",
        volumeLimit: "none",
        ...over,
      })[3]?.detail;
    expect(detail({})).toBe(
      "Net +90 · POC 6012.00 · Trade feed complete since 08:53:58 ET"
    );
    // Another New York day than the frame: the date comes first.
    expect(detail({ tapeCoveredSince: "2026-11-24T04:59:59.000Z" })).toContain(
      "complete since 2026-11-23 23:59:59 ET"
    );
    expect(detail({ volumeLimit: "feed_start" })).toBe(
      "No net value · POC 6012.00 · Trade feed complete only since 08:53:58 ET, inside this window"
    );
    // Without a live feed the start says nothing about now.
    expect(
      detail({ tapeFeed: { error: null, lastAt: null, state: "down" } })
    ).toBe("No net value · POC 6012.00 · Trade feed is not live");
  });

  it("calls the volume since-reset only while the reset is inside the window", () => {
    const captured = Date.parse(makeFrame().capturedAt) / 1000;
    const label = (since: number | null) =>
      buildLiveDomKpis(makeFrame({ since }))[3]?.label;
    expect(label(null)).toBe("Window volume");
    expect(label(captured - 900)).toBe("Since-reset volume");
    expect(label(captured - 901)).toBe("Window volume");
    const lastPrint = (since: number) =>
      buildLiveDomKpis(makeFrame({ lastTrade: null, since }))[1]?.detail;
    expect(lastPrint(captured - 900)).toBe("No trades since reset");
    expect(lastPrint(captured - 901)).toBe("No trades in 15m window");
  });

  it("builds KPI cards for normal, multi-tick, locked, crossed, one-sided, and empty books", () => {
    const normalKpis = buildLiveDomKpis(makeFrame());
    expect(normalKpis[0]?.detail).toContain("1 tick");
    expect(normalKpis[3]?.label).toBe("Window volume");

    const wideSpread = buildLiveDomKpis(
      makeFrame({
        asks: [[6013.0, 10]],
        bids: [[6012.25, 10]],
        since: Date.parse(makeFrame().capturedAt) / 1000 - 60,
      })
    );
    expect(wideSpread[0]?.detail).toContain("3 ticks");
    expect(wideSpread[3]?.label).toBe("Since-reset volume");

    const locked = buildLiveDomKpis(
      makeFrame({
        asks: [[6012.25, 10]],
        bids: [[6012.25, 10]],
        volumeByPrice: [],
      })
    );
    expect(locked[0]?.value).toBe("Locked 6012.25");

    const crossed = buildLiveDomKpis(
      makeFrame({
        asks: [[6012.0, 10]],
        bids: [[6012.5, 10]],
        volumeByPrice: [],
      })
    );
    expect(crossed[0]?.detail).toContain("Crossed");

    const bidOnly = buildLiveDomKpis(
      makeFrame({
        asks: [],
        bids: [[6012.25, 10]],
        lastTrade: null,
        volumeByPrice: [],
      })
    );
    expect(bidOnly[0]?.value).toBe("Bid 6012.25");
    expect(bidOnly[1]?.detail).toContain("15m window");

    const askOnly = buildLiveDomKpis(
      makeFrame({
        asks: [[6012.5, 10]],
        bids: [],
        lastTrade: null,
        since: Date.parse(makeFrame().capturedAt) / 1000 - 60,
        volumeByPrice: [],
        source: "recorded_fallback",
        volumeSource: "large_trades_only",
      })
    );
    expect(askOnly[0]?.value).toBe("Ask 6012.50");
    expect(askOnly[1]?.detail).toBe("No trades since reset");
    expect(askOnly[3]?.detail).toBe("Large trades only in fallback window");

    const empty = buildLiveDomKpis(
      makeFrame({
        asks: [],
        bids: [],
        lastTrade: null,
        volumeByPrice: [],
        volumeSource: "none",
      })
    );
    expect(empty[0]?.value).toBe("No resting quotes");
    expect(empty[2]?.value).toBe("No resting depth");
    expect(empty[3]?.detail).toBe("0 prints in active window");
  });

  it("builds definite status-language banners for every connection phase and source", () => {
    const fLive = makeFrame();
    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fLive,
        pausedAtMs: Date.parse("2026-11-24T14:30:05.000Z"),
        phase: "paused",
        retryInMs: null,
        symbol: "ES",
      }).badge
    ).toBe("Paused");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: null,
        pausedAtMs: null,
        phase: "paused",
        retryInMs: null,
        symbol: "ES",
      }).detail
    ).toContain("paused by operator");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fLive,
        pausedAtMs: null,
        phase: "hidden",
        retryInMs: null,
        symbol: "ES",
      }).badge
    ).toBe("Tab hidden");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: "session expired",
        frame: fLive,
        pausedAtMs: null,
        phase: "auth_error",
        retryInMs: null,
        symbol: "ES",
      }).badge
    ).toBe("Sign-in required");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: null,
        pausedAtMs: null,
        phase: "auth_error",
        retryInMs: null,
        symbol: "ES",
      }).detail
    ).toContain("operator sign-in required");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fLive,
        pausedAtMs: null,
        phase: "interrupted",
        retryInMs: 5000,
        symbol: "ES",
      }).badge
    ).toBe("Reconnecting");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: null,
        pausedAtMs: null,
        phase: "interrupted",
        retryInMs: null,
        symbol: "ES",
      }).detail
    ).toContain("retrying in 5 s");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: Date.parse("2026-11-24T14:30:05.000Z"),
        errorMessage: "network offline",
        frame: fLive,
        pausedAtMs: null,
        phase: "error",
        retryInMs: 4000,
        symbol: "ES",
      }).detail
    ).toContain("retrying in 4 s");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: null,
        pausedAtMs: null,
        phase: "error",
        retryInMs: null,
        symbol: "ES",
      }).detail
    ).toContain("transport connection dropped");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: null,
        pausedAtMs: null,
        phase: "connecting",
        retryInMs: null,
        symbol: "ES",
      }).badge
    ).toBe("Connecting");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 1000,
        errorAtMs: null,
        errorMessage: null,
        frame: fLive,
        pausedAtMs: null,
        phase: "reconnecting",
        retryInMs: null,
        symbol: "ES",
      }).detail
    ).toContain("renewing stream lease");

    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fLive,
        pausedAtMs: null,
        phase: "streaming",
        retryInMs: null,
        symbol: "ES",
      }).tone
    ).toBe("success");

    // After a pause or a hidden tab the old frame stays until the first new one arrives.
    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fLive,
        pausedAtMs: null,
        phase: "connecting",
        retryInMs: null,
        symbol: "ES",
      })
    ).toEqual({
      badge: "Connecting",
      detail:
        "Connecting to ESZ6 live DOM stream · holding snapshot from 09:30:00 ET",
      tone: "neutral",
    });

    const fRecorded = makeFrame({
      depthFeed: {
        error: "History /dom not deployed (HTTP 404)",
        lastAt: "2026-11-24T14:29:55.000Z",
        state: "recorded",
      },
      source: "recorded_fallback",
      volumeSource: "large_trades_only",
    });
    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fRecorded,
        pausedAtMs: null,
        phase: "streaming",
        retryInMs: null,
        symbol: "ES",
      }).detail
    ).toContain("large trades only");

    const fRecordedNoErr = makeFrame({
      depthFeed: { error: null, lastAt: null, state: "starting" },
      source: "recorded_fallback",
      volumeSource: "streamed_tape",
    });
    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fRecordedNoErr,
        pausedAtMs: null,
        phase: "streaming",
        retryInMs: null,
        symbol: "ES",
      }).detail
    ).toContain("starting");

    const fEmpty = makeFrame({
      asks: [],
      bids: [],
      depthFeed: { error: null, lastAt: null, state: "never" },
      source: "empty",
      volumeByPrice: [],
      volumeSource: "none",
    });
    expect(
      buildLiveDomStatusBanner({
        cadenceMs: 500,
        errorAtMs: null,
        errorMessage: null,
        frame: fEmpty,
        pausedAtMs: null,
        phase: "streaming",
        retryInMs: null,
        symbol: "NQ",
      }).badge
    ).toBe("No depth yet");
  });

  it("formats iceberg row badges, summary strips, ARIA labels, and inspection readouts", () => {
    const makeLevel = (
      over: Partial<LiveDomIcebergLevel> = {}
    ): LiveDomIcebergLevel => ({
      detectionMethod: "l2_tape_inferred",
      displayedSize: 10,
      estimatedRemaining: 120,
      exhaustionProb: 0.18,
      filledVolume: 90,
      firstSeenAt: "2026-11-24T14:29:00.000Z",
      flowSampled: true,
      lambdaRate: 4.5,
      lastSeenAt: "2026-11-24T14:30:00.000Z",
      medianDisplayedSize: 10,
      ofi: -25,
      price: 6012.25,
      refillCount: 6,
      refillRate: 0.6,
      side: "bid",
      status: "active",
      survivalModel: "lognormal_prior",
      tickIndex: 24_049,
      tradedToDisplayedRatio: 9,
      zone: "intact",
      ...over,
    });
    const bidIntact = makeLevel();
    const askExhausted = makeLevel({
      displayedSize: 0,
      estimatedRemaining: 0,
      exhaustionProb: 1,
      flowSampled: false,
      price: 6012.5,
      side: "ask",
      status: "exhausted",
      tickIndex: 24_050,
      zone: "exhausted",
    });
    expect(formatIcebergRowBadge(bidIntact).shortLabel).toBe("ICE 18% INTACT");
    expect(formatIcebergRowBadge(askExhausted).shortLabel).toBe("ICE RAN OUT");

    expect(buildLiveDomIcebergSummary(null, 0.25, OFI)).toEqual([]);
    const summary = buildLiveDomIcebergSummary(
      {
        byTick: new Map([
          [24_049, bidIntact],
          [24_050, askExhausted],
        ]),
        flowSampled: true,
        levels: [bidIntact, askExhausted],
        ofi10s: -25,
        ofiWindow: { coveredSeconds: 10, unknownSteps: 0 },
      },
      0.25,
      OFI
    );
    expect(summary).toHaveLength(2);
    expect(summary[0]?.sideLabel).toBe("Bid");
    expect(summary[0]?.telemetry).toContain("λ 4.5/s");
    expect(summary[1]?.sideLabel).toBe("Ask");
    expect(summary[1]?.telemetry).toBe("window volume · baseline prior");
    // The strip shows the OFI of the card: no number when the card has none.
    expect(summary[0]?.telemetry).toContain("OFI -25");
    expect(
      buildLiveDomIcebergSummary(
        {
          byTick: new Map(),
          flowSampled: true,
          levels: [bidIntact],
          ofi10s: -25,
          ofiWindow: { coveredSeconds: 10, unknownSteps: 0 },
        },
        0.25,
        { reason: "book_stale", state: "no_value" }
      )[0]?.telemetry
    ).toContain("OFI not measured");

    const frame = makeFrame();
    const rows = buildLiveDomDisplayRows(
      frame,
      null,
      null,
      undefined,
      new Map([
        [24_049, bidIntact],
        [24_050, askExhausted],
      ])
    );
    const bidRow = rows.find((r) => r.row.tickIndex === 24_049)!;
    const askRow = rows.find((r) => r.row.tickIndex === 24_050)!;
    expect(bidRow.ariaLabel).toContain("Iceberg (L2+tape inferred");
    expect(inspectLiveDomRow(bidRow)).toContain("Bid filled 90");
    expect(inspectLiveDomRow(askRow)).toContain("Ask filled 90");
  });
});
