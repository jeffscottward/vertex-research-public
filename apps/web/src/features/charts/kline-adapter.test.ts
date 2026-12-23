import { afterEach, describe, expect, it, vi } from "vitest";
import type { CandleRendererOptions, DisplayCandle } from "./types.ts";

const mocks = vi.hoisted(() => ({
  ActionType: { OnCrosshairChange: "onCrosshairChange" },
  CandleType: {
    Area: "area",
    CandleSolid: "candle_solid",
    CandleUpStroke: "candle_up_stroke",
    Ohlc: "ohlc",
  },
  dispose: vi.fn(),
  init: vi.fn(),
  LineType: { Dashed: "dashed", Solid: "solid" },
  registerIndicator: vi.fn(),
  registerOverlay: vi.fn(),
  version: vi.fn(() => "9.8.12"),
}));
vi.mock("klinecharts", () => mocks);

import {
  barSpacing,
  EXPECTED_MOVE_GROUP_ID,
  EXPECTED_MOVE_OVERLAY,
} from "./expected-move-overlay.ts";
import {
  computeChartFootprint,
  FOOTPRINT_GROUP_ID,
  FOOTPRINT_OVERLAY,
} from "./footprint-overlay.ts";
import {
  GAMMA_LEVELS_GROUP_ID,
  GAMMA_LEVELS_OVERLAY,
} from "./gamma-levels-overlay.ts";
import {
  createKLineRenderer,
  DRAWING_GROUP_ID,
  drawingFromOverlay,
  MARKER_GROUP_ID,
  MEASURE_GROUP_ID,
  overlayPoint,
  RECTANGLE_OVERLAY,
  rectangleFigures,
  STYLED_MARKER_OVERLAY,
  styledMarkerFigures,
  timestampAtIndex,
  VOLUME_PANE_ID,
  validDisplayCandles,
} from "./kline-adapter.ts";
import {
  computeOrderflowProfiles,
  DEFAULT_ORDERFLOW_PROFILES,
  ORDERFLOW_PROFILES_GROUP_ID,
  ORDERFLOW_PROFILES_OVERLAY,
} from "./orderflow-profiles-overlay.ts";
import {
  computeStructureStudies,
  DEFAULT_STRUCTURE_STUDIES,
  STRUCTURE_STUDIES_GROUP_ID,
  STRUCTURE_STUDIES_OVERLAY,
} from "./structure-studies-overlay.ts";
import type { ExpectedMoveCone, OrderflowProfilesOverlay } from "./types.ts";
import { VERTEX_STUDY_IDS, type VertexStudyId } from "./vertex-studies.ts";
import {
  computeVolumeBubbles,
  VOLUME_BUBBLES_GROUP_ID,
  VOLUME_BUBBLES_OVERLAY,
} from "./volume-bubbles-overlay.ts";

const bar: DisplayCandle = {
  close: 10.5,
  high: 11,
  id: "fixture-bar",
  low: 9,
  open: 10,
  timestamp: 1000,
  volume: 20,
};
const options = (signal: AbortSignal): CandleRendererOptions => ({
  palette: {
    accent: "#feda00",
    background: "#ffffff",
    falling: "#666666",
    foreground: "#222222",
    grid: "#ddddd6",
    rising: "#222222",
  },
  pricePrecision: 2,
  signal,
  volumePrecision: 0,
});
const stubBrowser = () => {
  vi.stubGlobal("window", {});
  return vi.stubGlobal("document", {});
};
const chart = () => ({
  applyNewData: vi.fn(),
  clearData: vi.fn(),
  getDom: vi.fn(() => null),
  resize: vi.fn(),
  setPriceVolumePrecision: vi.fn(),
  updateData: vi.fn(),
});
const studyChart = () => ({
  ...chart(),
  createIndicator: vi.fn(() => "pane"),
  createOverlay: vi.fn(() => []),
  getBarSpace: vi.fn(() => 8),
  getConvertPictureUrl: vi.fn(() => "data:image/png;base64,AA"),
  getOffsetRightDistance: vi.fn(() => 50),
  removeIndicator: vi.fn(),
  removeOverlay: vi.fn(),
  setOffsetRightDistance: vi.fn(),
  setStyles: vi.fn(),
  subscribeAction: vi.fn(),
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  return mocks.version.mockReturnValue("9.8.12");
});

describe("pinned KLine browser adapter (authored, not executed)", () => {
  it("does not initialize on the server or after cancelled mount", async () => {
    vi.stubGlobal("window", undefined);
    const controller = new AbortController();
    await expect(
      createKLineRenderer({} as HTMLElement, options(controller.signal))
    ).rejects.toThrow("browser");
    stubBrowser();
    controller.abort();
    await expect(
      createKLineRenderer({} as HTMLElement, options(controller.signal))
    ).rejects.toThrow("cancelled");
    return expect(mocks.init).not.toHaveBeenCalled();
  });
  it("pins the runtime version instead of silently accepting an incompatible upgrade", async () => {
    stubBrowser();
    mocks.version.mockReturnValue("10.0.0");
    await expect(
      createKLineRenderer(
        {} as HTMLElement,
        options(new AbortController().signal)
      )
    ).rejects.toThrow("version");
    return expect(mocks.init).not.toHaveBeenCalled();
  });
  it("replaces snapshots, updates only a same-time tail/new last bar, resizes and disposes exactly once", async () => {
    stubBrowser();
    const instance = chart();
    mocks.init.mockReturnValue(instance);
    const controller = new AbortController();
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(controller.signal)
    );
    renderer.replace([bar]);
    expect(instance.applyNewData).toHaveBeenCalledWith(
      [
        {
          close: 10.5,
          high: 11,
          low: 9,
          open: 10,
          timestamp: 1000,
          volume: 20,
        },
      ],
      false
    );
    renderer.replace([bar]);
    expect(instance.applyNewData).toHaveBeenCalledTimes(1);
    renderer.replace([{ ...bar, close: 10.75 }]);
    expect(instance.updateData).toHaveBeenCalledTimes(1);
    renderer.replace([
      { ...bar, close: 10.75 },
      { ...bar, id: "next", timestamp: 2000 },
    ]);
    expect(instance.updateData).toHaveBeenCalledTimes(2);
    renderer.replace([{ ...bar, id: "evicted-window", timestamp: 3000 }]);
    expect(instance.applyNewData).toHaveBeenCalledTimes(2);
    renderer.replace([{ ...bar, id: "another-window", timestamp: 4000 }]);
    expect(instance.applyNewData).toHaveBeenCalledTimes(3);
    renderer.resize();
    expect(instance.resize).toHaveBeenCalledTimes(1);
    controller.abort();
    renderer.dispose();
    renderer.replace([bar]);
    return expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
  it("passes a bar with no volume to the chart without a volume field", async () => {
    stubBrowser();
    const instance = chart();
    mocks.init.mockReturnValue(instance);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const init = mocks.init.mock.calls[0]?.[1] as {
      styles: { candle: { tooltip: { defaultValue: string } } };
    };
    // The chart's own tooltip says "No volume" like the data window, not "n/a".
    expect(init.styles.candle.tooltip.defaultValue).toBe("No volume");
    const { volume: _, ...noVolume } = bar;
    expect(validDisplayCandles([noVolume])).toBe(true);
    renderer.replace([noVolume]);
    expect(instance.applyNewData).toHaveBeenCalledWith(
      [{ close: 10.5, high: 11, low: 9, open: 10, timestamp: 1000 }],
      false
    );
    renderer.replace([{ ...noVolume, close: 10.75 }]);
    return expect(instance.updateData).toHaveBeenCalledWith({
      close: 10.75,
      high: 11,
      low: 9,
      open: 10,
      timestamp: 1000,
    });
  });
  it("rejects NaN, oversized prices and nonincreasing coordinates", () => {
    expect(validDisplayCandles([{ ...bar, high: Number.NaN }])).toBe(false);
    expect(validDisplayCandles([{ ...bar, high: 1_000_000_000_001 }])).toBe(
      false
    );
    expect(validDisplayCandles([bar, bar])).toBe(false);
    return expect(validDisplayCandles([bar])).toBe(true);
  });
  it("toggles built-in VOL, MA and EMA studies without recreating unchanged ones", async () => {
    stubBrowser();
    const instance = studyChart();
    mocks.init.mockReturnValue(instance);
    const controller = new AbortController();
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(controller.signal)
    );
    renderer.setStudies!({ ema: [20], sma: [20, 50], volume: true });
    expect(instance.createIndicator).toHaveBeenCalledWith(
      { calcParams: [], name: "VOL", shortName: "Volume" },
      false,
      { height: 96, id: VOLUME_PANE_ID }
    );
    expect(instance.createIndicator).toHaveBeenCalledWith(
      { calcParams: [20, 50], name: "MA" },
      true,
      { id: "candle_pane" }
    );
    expect(instance.createIndicator).toHaveBeenCalledWith(
      { calcParams: [20], name: "EMA" },
      true,
      { id: "candle_pane" }
    );
    renderer.setStudies!({ ema: [20], sma: [20, 50], volume: true });
    expect(instance.createIndicator).toHaveBeenCalledTimes(3);
    renderer.setStudies!({ ema: [20], sma: [], volume: false });
    expect(instance.removeIndicator).toHaveBeenCalledWith(
      VOLUME_PANE_ID,
      "VOL"
    );
    expect(instance.removeIndicator).toHaveBeenCalledWith("candle_pane", "MA");
    expect(instance.removeIndicator).toHaveBeenCalledTimes(2);
    expect(instance.createIndicator).toHaveBeenCalledTimes(3);
    renderer.setStudies!({ ema: [], sma: [50], volume: false });
    expect(instance.removeIndicator).toHaveBeenCalledWith("candle_pane", "EMA");
    expect(instance.createIndicator).toHaveBeenLastCalledWith(
      { calcParams: [50], name: "MA" },
      true,
      { id: "candle_pane" }
    );
    expect(() =>
      renderer.setStudies!({ ema: [], sma: [0], volume: false })
    ).toThrow(RangeError);
    expect(() =>
      renderer.setStudies!({ ema: [], sma: [1.5], volume: false })
    ).toThrow(RangeError);
    expect(() =>
      renderer.setStudies!({
        ema: [],
        sma: [5, 10, 20, 50, 100],
        volume: false,
      })
    ).toThrow(RangeError);
    renderer.dispose();
    renderer.setStudies!({ ema: [], sma: [], volume: true });
    return expect(instance.createIndicator).toHaveBeenCalledTimes(4);
  });
  it("registers Vertex studies and toggles them on the candle pane or their own pane", async () => {
    stubBrowser();
    const instance = studyChart();
    mocks.init.mockReturnValue(instance);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const names = mocks.registerIndicator.mock.calls.map(
      ([template]) => (template as { name: string }).name
    );
    expect(names).toEqual(
      VERTEX_STUDY_IDS.map((id) => `VX_${id.toUpperCase()}`)
    );
    expect(mocks.registerIndicator).toHaveBeenCalledWith(
      expect.objectContaining({ name: "VX_BOLL", precision: 2 })
    );
    renderer.setStudies!({
      ema: [],
      extra: ["boll", "macd"],
      sma: [],
      volume: false,
    });
    expect(instance.createIndicator).toHaveBeenCalledWith(
      { name: "VX_BOLL", shortName: "BB" },
      true,
      { id: "candle_pane" }
    );
    expect(instance.createIndicator).toHaveBeenCalledWith(
      { name: "VX_MACD", shortName: "MACD" },
      false,
      { height: 96, id: "vx_macd_pane" }
    );
    renderer.setStudies!({
      ema: [],
      extra: ["boll", "macd"],
      sma: [],
      volume: false,
    });
    expect(instance.createIndicator).toHaveBeenCalledTimes(2);
    renderer.setStudies!({ ema: [], sma: [], volume: false });
    expect(instance.removeIndicator).toHaveBeenCalledWith(
      "candle_pane",
      "VX_BOLL"
    );
    expect(instance.removeIndicator).toHaveBeenCalledWith(
      "vx_macd_pane",
      "VX_MACD"
    );
    renderer.setStudies!({
      ema: [],
      extra: ["vwap"],
      sma: [],
      volume: false,
    });
    expect(instance.createIndicator).toHaveBeenLastCalledWith(
      {
        name: "VX_VWAP",
        shortName: "VWAP",
        styles: {
          lines: [
            {
              color: "#feda00",
              dashedValue: [2, 2],
              size: 2,
              smooth: false,
              style: "solid",
            },
            {
              color: "#222222",
              dashedValue: [6, 4],
              size: 1,
              smooth: false,
              style: "dashed",
            },
            {
              color: "#222222",
              dashedValue: [6, 4],
              size: 1,
              smooth: false,
              style: "dashed",
            },
            {
              color: "#666666",
              dashedValue: [2, 3],
              size: 1,
              smooth: false,
              style: "dashed",
            },
            {
              color: "#666666",
              dashedValue: [2, 3],
              size: 1,
              smooth: false,
              style: "dashed",
            },
          ],
        },
      },
      true,
      { id: "candle_pane" }
    );
    renderer.setStudies!({ ema: [], sma: [], volume: false });
    expect(instance.removeIndicator).toHaveBeenLastCalledWith(
      "candle_pane",
      "VX_VWAP"
    );
    expect(() =>
      renderer.setStudies!({
        ema: [],
        extra: ["ichimoku" as VertexStudyId],
        sma: [],
        volume: false,
      })
    ).toThrow("Unknown Vertex study");
    return expect(instance.createIndicator).toHaveBeenCalledTimes(3);
  });
  it("adds RSI, KDJ, OBV and WR built-ins in their own panes and formats big numbers", async () => {
    stubBrowser();
    const instance = studyChart();
    mocks.init.mockReturnValue(instance);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const init = mocks.init.mock.calls[0]?.[1] as {
      customApi: { formatBigNumber: (value: number) => string };
    };
    expect(init.customApi.formatBigNumber(2_500_000)).toBe("2.5M");
    renderer.setStudies!({
      ema: [],
      panes: ["RSI", "WR"],
      sma: [],
      volume: false,
    });
    expect(instance.createIndicator).toHaveBeenCalledWith(
      { name: "RSI" },
      false,
      { height: 96, id: "vx_rsi_builtin_pane" }
    );
    renderer.setStudies!({ ema: [], panes: ["WR"], sma: [], volume: false });
    expect(instance.createIndicator).toHaveBeenCalledTimes(2);
    expect(instance.removeIndicator).toHaveBeenCalledWith(
      "vx_rsi_builtin_pane",
      "RSI"
    );
    expect(() =>
      renderer.setStudies!({
        ema: [],
        panes: ["CCI" as "RSI"],
        sma: [],
        volume: false,
      })
    ).toThrow("Unknown built-in study");
  });
  it("draws markers as locked simpleAnnotation overlays in one group and clears them", async () => {
    stubBrowser();
    const instance = studyChart();
    mocks.init.mockReturnValue(instance);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    renderer.setMarkers!([
      { id: "m1", text: "Long", timestamp: 1000, value: 10.5 },
      { id: "m2", text: "Exit", timestamp: 2000, value: 11 },
    ]);
    expect(instance.removeOverlay).toHaveBeenCalledWith({
      groupId: MARKER_GROUP_ID,
    });
    expect(instance.createOverlay).toHaveBeenCalledWith([
      {
        extendData: "Long",
        groupId: MARKER_GROUP_ID,
        lock: true,
        name: "simpleAnnotation",
        points: [{ timestamp: 1000, value: 10.5 }],
      },
      {
        extendData: "Exit",
        groupId: MARKER_GROUP_ID,
        lock: true,
        name: "simpleAnnotation",
        points: [{ timestamp: 2000, value: 11 }],
      },
    ]);
    renderer.setMarkers!([
      { id: "m1", text: "Long", timestamp: 1000, value: 10.5 },
      { id: "m2", text: "Exit", timestamp: 2000, value: 11 },
    ]);
    expect(instance.createOverlay).toHaveBeenCalledTimes(1);
    renderer.setMarkers!([]);
    expect(instance.removeOverlay).toHaveBeenCalledTimes(2);
    expect(instance.createOverlay).toHaveBeenCalledTimes(1);
    expect(() =>
      renderer.setMarkers!([
        { id: "bad", text: "x", timestamp: Number.NaN, value: 1 },
      ])
    ).toThrow(TypeError);
    return expect(() =>
      renderer.setMarkers!([
        { id: "long", text: "x".repeat(41), timestamp: 1, value: 1 },
      ])
    ).toThrow(TypeError);
  });
  it("registers a rectangle overlay whose figure is a closed polygon", async () => {
    stubBrowser();
    mocks.init.mockReturnValue(studyChart());
    await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const template = (
      mocks.registerOverlay.mock.calls as unknown as unknown[][]
    )[0]?.[0] as {
      name: string;
      createPointFigures: (params: {
        coordinates: { x: number; y: number }[];
      }) => unknown[];
    };
    expect(template.name).toBe(RECTANGLE_OVERLAY);
    expect(
      template.createPointFigures({ coordinates: [{ x: 0, y: 0 }] })
    ).toEqual([]);
    expect(
      template.createPointFigures({
        coordinates: [
          { x: 0, y: 0 },
          { x: 4, y: 3 },
        ],
      })
    ).toEqual(
      rectangleFigures([
        { x: 0, y: 0 },
        { x: 4, y: 3 },
      ])
    );
    return expect(
      rectangleFigures([
        { x: 0, y: 0 },
        { x: 4, y: 3 },
      ])[0]?.attrs.coordinates
    ).toEqual([
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 3 },
      { x: 0, y: 3 },
    ]);
  });
  it("maps overlays back to drawings and rejects unknown ones", () => {
    expect(
      drawingFromOverlay({
        extendData: undefined,
        id: "o1",
        name: "horizontalStraightLine",
        points: [{ timestamp: 1000, value: 10 }],
      })
    ).toEqual({
      id: "o1",
      points: [{ timestamp: 1000, value: 10 }],
      text: "",
      tool: "level",
    });
    expect(
      drawingFromOverlay({
        extendData: "note",
        id: "o2",
        name: "simpleAnnotation",
        points: [{ timestamp: 1000, value: 10 }],
      })?.text
    ).toBe("note");
    expect(
      drawingFromOverlay({
        extendData: null,
        id: "o3",
        name: "brush",
        points: [],
      })
    ).toBeUndefined();
    // Past the last bar KLineCharts gives only a dataIndex: extend the bar spacing.
    expect(
      drawingFromOverlay(
        {
          extendData: "",
          id: "o4",
          name: "segment",
          points: [
            { dataIndex: 1, value: 10 },
            { dataIndex: 4, value: 12 },
          ],
        },
        [1000, 2000, 3000]
      )?.points
    ).toEqual([
      { timestamp: 2000, value: 10 },
      { timestamp: 5000, value: 12 },
    ]);
    return expect(
      drawingFromOverlay({
        extendData: "",
        id: "o5",
        name: "horizontalStraightLine",
        points: [{ dataIndex: 3, value: 10 }],
      })
    ).toBeUndefined();
  });
  it("places saved points after the last bar by data index and keeps them there", async () => {
    expect(overlayPoint({ timestamp: 2000, value: 1 }, [1000, 2000])).toEqual({
      timestamp: 2000,
      value: 1,
    });
    expect(overlayPoint({ timestamp: 5000, value: 1 }, [1000, 2000])).toEqual({
      dataIndex: 4,
      value: 1,
    });
    expect(overlayPoint({ timestamp: 5000, value: 1 }, [])).toEqual({
      timestamp: 5000,
      value: 1,
    });
    stubBrowser();
    const instance = studyChart();
    mocks.init.mockReturnValue(instance);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const bars = [1000, 2000, 3000].map((timestamp, index) => ({
      ...bar,
      id: `b${index}`,
      timestamp,
    }));
    renderer.replace(bars);
    const onChange = vi.fn();
    const future = {
      id: "f1",
      points: [
        { timestamp: 2000, value: 10 },
        { timestamp: 6000, value: 12 },
      ],
      text: "",
      tool: "trend" as const,
    };
    renderer.setDrawings!([future], onChange);
    type Created = {
      points: unknown[];
      onPressedMoveEnd: (event: unknown) => boolean;
    }[];
    const createdAt = (call: number) =>
      (instance.createOverlay.mock.calls as unknown as unknown[][])[
        call
      ]?.[0] as Created;
    expect(createdAt(0)[0]?.points).toEqual([
      { timestamp: 2000, value: 10 },
      { dataIndex: 5, value: 12 },
    ]);
    // A new last bar moves the data index so the point keeps its time.
    renderer.replace([...bars, { ...bar, id: "b3", timestamp: 4000 }]);
    expect(createdAt(1)[0]?.points).toEqual([
      { timestamp: 2000, value: 10 },
      { dataIndex: 5, value: 12 },
    ]);
    // A same-time tail update does not place the drawings again.
    renderer.replace([
      ...bars,
      { ...bar, close: 10.6, high: 11, id: "b3", timestamp: 4000 },
    ]);
    expect(instance.createOverlay).toHaveBeenCalledTimes(2);
    // Older history prepended with the same last bar shifts every data index.
    renderer.replace([
      { ...bar, id: "b-1", timestamp: 0 },
      ...bars,
      { ...bar, id: "b3", timestamp: 4000 },
    ]);
    expect(createdAt(2)[0]?.points).toEqual([
      { timestamp: 2000, value: 10 },
      { dataIndex: 6, value: 12 },
    ]);
    // A shorter series ending earlier places points between the two last bars again.
    renderer.replace(bars.slice(0, 2));
    expect(createdAt(3)[0]?.points).toEqual([
      { timestamp: 2000, value: 10 },
      { dataIndex: 5, value: 12 },
    ]);
    // A saved drawing dragged into an unstorable state goes back to its stored place.
    createdAt(1)[0]?.onPressedMoveEnd({
      overlay: { extendData: "", id: "f1", name: "segment", points: [] },
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(instance.createOverlay).toHaveBeenCalledTimes(5);
    expect(instance.removeOverlay).not.toHaveBeenCalledWith({ id: "f1" });
  });
  it("estimates bar spacing from the median recent gap, not a weekend gap", () => {
    const day = 86_400_000;
    // Monday to Friday, then the next Monday: the last gap is three days.
    const week = [0, 1, 2, 3, 4, 7].map((offset) => offset * day);
    expect(barSpacing(week)).toBe(day);
    expect(timestampAtIndex(week, 6)).toBe(8 * day);
    expect(overlayPoint({ timestamp: 9 * day, value: 1 }, week)).toEqual({
      dataIndex: 7,
      value: 1,
    });
    // Only the last 20 gaps count: older hourly bars do not change daily spacing.
    const mixed = [
      ...Array.from({ length: 30 }, (_, index) => index * 3_600_000),
      ...Array.from({ length: 21 }, (_, index) => (index + 2) * day),
    ];
    expect(barSpacing(mixed)).toBe(day);
    expect(barSpacing([1000])).toBe(day);
    expect(barSpacing([])).toBe(day);
    expect(barSpacing([1000, 3000, 4000])).toBe(1000);
  });
  it("maps a data index to a bar time, extending past the last bar", () => {
    expect(timestampAtIndex([1000, 2000], 1)).toBe(2000);
    expect(timestampAtIndex([1000, 2000], 3)).toBe(4000);
    expect(timestampAtIndex([1000], 2)).toBe(1000 + 2 * 86_400_000);
    expect(timestampAtIndex([], 0)).toBeUndefined();
    expect(timestampAtIndex([1000], -1)).toBeUndefined();
    expect(timestampAtIndex([1000], 1.5)).toBeUndefined();
  });
  it("sets chart types, drawings, crosshair listener and snapshots", async () => {
    stubBrowser();
    const instance = studyChart();
    mocks.init.mockReturnValue(instance);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    renderer.setChartType!("ohlc");
    expect(instance.setStyles).toHaveBeenCalledWith({
      candle: { type: "ohlc" },
    });
    const onChange = vi.fn();
    const drawing = {
      id: "d1",
      points: [
        { timestamp: 1000, value: 10 },
        { timestamp: 2000, value: 11 },
      ],
      text: "",
      tool: "trend" as const,
    };
    renderer.setDrawings!([drawing], onChange);
    expect(instance.removeOverlay).toHaveBeenCalledWith({
      groupId: DRAWING_GROUP_ID,
    });
    const created = (
      instance.createOverlay.mock.calls as unknown as unknown[][]
    )[0]?.[0] as {
      name: string;
      onDrawEnd: (event: unknown) => boolean;
      onPressedMoveEnd: (event: unknown) => boolean;
    }[];
    expect(created[0]?.name).toBe("segment");
    expect(
      created[0]?.onPressedMoveEnd({
        overlay: {
          extendData: "",
          id: "d1",
          name: "segment",
          points: drawing.points,
        },
      })
    ).toBe(false);
    expect(onChange).toHaveBeenCalledWith(drawing);
    created[0]?.onDrawEnd({
      overlay: { extendData: "", id: "x", name: "brush", points: [] },
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    // A drawing that cannot be stored is removed, not left on the chart unsaved.
    expect(instance.removeOverlay).toHaveBeenCalledWith({ id: "x" });
    renderer.replace([
      { ...bar, id: "b1", timestamp: 1000 },
      { ...bar, id: "b2", timestamp: 2000 },
    ]);
    created[0]?.onPressedMoveEnd({
      overlay: {
        extendData: "",
        id: "d1",
        name: "segment",
        points: [
          { timestamp: 1000, value: 10 },
          { dataIndex: 3, value: 11 },
        ],
      },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      ...drawing,
      points: [
        { timestamp: 1000, value: 10 },
        { timestamp: 4000, value: 11 },
      ],
    });
    // The first bars place the saved drawings again (their points may follow the last bar).
    expect(instance.createOverlay).toHaveBeenCalledTimes(2);
    renderer.setDrawings!([], onChange);
    expect(instance.createOverlay).toHaveBeenCalledTimes(2);
    expect(() =>
      renderer.setDrawings!([{ ...drawing, id: "" }], onChange)
    ).toThrow("Invalid");
    renderer.startDrawing!("text", "hello", onChange);
    expect(instance.createOverlay).toHaveBeenLastCalledWith(
      expect.objectContaining({
        extendData: "hello",
        groupId: DRAWING_GROUP_ID,
        name: "simpleAnnotation",
      })
    );
    const listener = vi.fn();
    renderer.onCrosshair!(listener);
    const callback = (
      instance.subscribeAction.mock.calls as unknown as unknown[][]
    )[0]?.[1] as (data?: unknown) => void;
    callback({ kLineData: { timestamp: 2000 } });
    callback(undefined);
    expect(listener.mock.calls).toEqual([[2000], [null]]);
    expect(renderer.snapshot!()).toBe("data:image/png;base64,AA");
    expect(instance.getConvertPictureUrl).toHaveBeenCalledWith(
      true,
      "png",
      "#ffffff"
    );
    renderer.dispose();
    renderer.setChartType!("area");
    renderer.setDrawings!([drawing], onChange);
    renderer.startDrawing!("trend", "", onChange);
    renderer.onCrosshair!(listener);
    expect(renderer.snapshot!()).toBe("");
    expect(instance.setStyles).toHaveBeenCalledTimes(1);
    return expect(instance.subscribeAction).toHaveBeenCalledTimes(1);
  });
  it("renders styled arrow and diamond markers with palette colors and stack offsets", async () => {
    stubBrowser();
    const instance = studyChart();
    mocks.init.mockReturnValue(instance);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const template = (
      mocks.registerOverlay.mock.calls as unknown as unknown[][]
    )[1]?.[0] as {
      name: string;
      createPointFigures: (params: {
        coordinates: { x: number; y: number }[];
        overlay: { extendData: unknown };
      }) => unknown[];
    };
    expect(template.name).toBe(STYLED_MARKER_OVERLAY);
    expect(
      template.createPointFigures({
        coordinates: [],
        overlay: { extendData: null },
      })
    ).toEqual([]);
    expect(styledMarkerFigures([{ x: 10, y: 20 }], null)).toEqual([]);

    renderer.setMarkers!([
      {
        id: "si-buy",
        position: "below",
        shape: "arrow",
        stackOrder: 0,
        text: "SI",
        timestamp: 1000,
        tone: "bullish",
        value: 9,
      },
      {
        id: "abs-sell",
        position: "below",
        shape: "diamond",
        stackOrder: 1,
        text: "ABS",
        timestamp: 1000,
        tone: "bullish",
        value: 9,
      },
      {
        id: "si-sell",
        text: "SI",
        timestamp: 2000,
        tone: "bearish",
        value: 11,
      },
      {
        id: "neutral",
        text: "N",
        timestamp: 3000,
        tone: "neutral",
        value: 10,
      },
    ]);
    const created = (
      instance.createOverlay.mock.calls as unknown as unknown[][]
    ).at(-1)?.[0] as {
      name: string;
      extendData: unknown;
    }[];
    expect(created.map((item) => item.name)).toEqual([
      STYLED_MARKER_OVERLAY,
      STYLED_MARKER_OVERLAY,
      STYLED_MARKER_OVERLAY,
      STYLED_MARKER_OVERLAY,
    ]);
    const arrowFigs = template.createPointFigures({
      coordinates: [{ x: 10, y: 20 }],
      overlay: { extendData: created[0]?.extendData },
    });
    const diamondFigs = template.createPointFigures({
      coordinates: [{ x: 10, y: 20 }],
      overlay: { extendData: created[1]?.extendData },
    });
    const bearishFigs = template.createPointFigures({
      coordinates: [{ x: 10, y: 20 }],
      overlay: { extendData: created[2]?.extendData },
    });
    expect(arrowFigs).toHaveLength(2);
    expect(diamondFigs).toHaveLength(2);
    expect(bearishFigs).toHaveLength(2);
    const slot0LabelY = (arrowFigs[1] as { attrs: { y: number } }).attrs.y;
    expect(arrowFigs[1]).toMatchObject({
      styles: { family: expect.stringContaining("Public Sans") },
    });
    const slot1TopY = (
      diamondFigs[0] as { attrs: { coordinates: { y: number }[] } }
    ).attrs.coordinates[0]!.y;
    // Slot 0 label (height ~17px) must not collide with slot 1 glyph anchor.
    expect(slot1TopY - slot0LabelY).toBeGreaterThanOrEqual(20);
    expect(() =>
      renderer.setMarkers!([
        {
          id: "bad-stack",
          stackOrder: 99,
          text: "SI",
          timestamp: 1000,
          tone: "bullish",
          value: 9,
        },
      ])
    ).toThrow(TypeError);
  });

  it("renders, updates, and clears expected move cones with right-offset lifecycle", async () => {
    stubBrowser();
    const fake = studyChart();
    mocks.init.mockReturnValue(fake);
    const controller = new AbortController();
    const mountEl = { clientWidth: 1000 };
    const renderer = await createKLineRenderer(
      mountEl as HTMLElement,
      options(controller.signal)
    );
    const day = 86_400_000;
    const t0 = Date.parse("2026-11-02T16:00:00.000Z");
    const t1 = t0 + day;
    const expiryMs = Date.parse("2026-11-12T21:00:00.000Z");
    const cone: ExpectedMoveCone = {
      basis: "atm_straddle_mid",
      dte: 9,
      expectedMove: 2.5,
      expectedMovePct: 0.25,
      expiry: "2026-11-12",
      expiryCloseMs: expiryMs,
      lowerBand: 8,
      spot: 10.5,
      straddleLower: 8.5,
      straddlePrice: 2,
      straddleUpper: 12.5,
      upperBand: 13,
    };
    renderer.replace([
      { ...bar, id: "b0", timestamp: t0 },
      { ...bar, id: "b1", timestamp: t1 },
    ]);
    renderer.setExpectedMove!(cone);
    expect(fake.setOffsetRightDistance).toHaveBeenLastCalledWith(
      expect.any(Number)
    );
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: EXPECTED_MOVE_GROUP_ID,
        lock: true,
        name: EXPECTED_MOVE_OVERLAY,
      })
    );
    const templateCall = mocks.registerOverlay.mock.calls.find(
      (call) => (call[0] as { name?: string })?.name === EXPECTED_MOVE_OVERLAY
    );
    const template = templateCall?.[0] as {
      createPointFigures: (args: {
        bounding: { width: number; height: number };
        coordinates: { x: number; y: number }[];
        overlay: { extendData: unknown };
      }) => unknown[];
    };
    const overlayCalls = fake.createOverlay.mock.calls as unknown[][];
    const createdOverlay = overlayCalls.at(-1)?.[0] as {
      extendData: unknown;
    };
    expect(
      template.createPointFigures({
        bounding: { height: 300, width: 400 },
        coordinates: [
          { x: 200, y: 150 },
          { x: 300, y: 80 },
          { x: 300, y: 220 },
          { x: 300, y: 100 },
          { x: 300, y: 200 },
        ],
        overlay: { extendData: createdOverlay.extendData },
      })
    ).toHaveLength(12);

    // Identical cone value is a no-op (no redundant redraw/offset snap)
    fake.createOverlay.mockClear();
    renderer.setExpectedMove!({ ...cone });
    expect(fake.createOverlay).not.toHaveBeenCalled();

    // Adding a bar re-applies the cone
    fake.createOverlay.mockClear();
    renderer.replace([
      { ...bar, id: "b0", timestamp: t0 },
      { ...bar, id: "b1", timestamp: t1 },
      { ...bar, id: "b2", timestamp: t1 + day },
    ]);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ name: EXPECTED_MOVE_OVERLAY })
    );

    // Replacing bars with a different spacing (same count and last timestamp) re-applies the cone
    fake.createOverlay.mockClear();
    const hour = 3_600_000;
    const lastTs = t1 + day;
    renderer.replace([
      { ...bar, id: "h0", timestamp: lastTs - 2 * hour },
      { ...bar, id: "h1", timestamp: lastTs - hour },
      { ...bar, id: "h2", timestamp: lastTs },
    ]);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ name: EXPECTED_MOVE_OVERLAY })
    );
    // Zoomed-in barSpace scales offset above 260 px on wide containers and caps at 260 when width is 0
    fake.getBarSpace.mockReturnValue(14);
    fake.setOffsetRightDistance.mockClear();
    renderer.setExpectedMove!({ ...cone, dte: 10 });
    expect(fake.setOffsetRightDistance).toHaveBeenLastCalledWith(420);
    mountEl.clientWidth = 0;
    renderer.setExpectedMove!({ ...cone, dte: 11 });
    expect(fake.setOffsetRightDistance).toHaveBeenLastCalledWith(260);
    fake.getBarSpace.mockReturnValue(8);

    // Clearing bars clears the cone and restores right offset
    renderer.replace([]);
    expect(fake.removeOverlay).toHaveBeenCalledWith({
      groupId: EXPECTED_MOVE_GROUP_ID,
    });
    expect(fake.setOffsetRightDistance).toHaveBeenLastCalledWith(50);

    // Null clears and invalid cone throws TypeError; disposed is a no-op
    renderer.setExpectedMove!(null);
    expect(() => renderer.setExpectedMove!({ ...cone, spot: -1 })).toThrow(
      TypeError
    );
    renderer.dispose();
    renderer.setExpectedMove!(cone);
  });

  it("renders, updates, re-applies, and clears gamma levels overlay", async () => {
    stubBrowser();
    const fake = studyChart();
    mocks.init.mockReturnValue(fake);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const levels = {
      asOf: "2026-11-25T15:30:00Z",
      basis: 0,
      callWall: 615,
      flip: 602.5,
      kingNode: 615,
      maxPain: 600,
      putWall: 590,
      regime: "positive" as const,
      source: "optionsAnalytics" as const,
      spot: 605,
      symbol: "SPY",
      underlyingTicker: "SPY",
    };
    // Before bars arrive, setGammaLevels stores the levels without drawing yet.
    renderer.setGammaLevels!(levels);
    expect(fake.createOverlay).not.toHaveBeenCalled();

    // Once bars arrive, the stored gamma levels draw automatically.
    const day = 86_400_000;
    const t0 = Date.parse("2026-11-10T00:00:00.000Z");
    renderer.replace([
      { ...bar, id: "b0", timestamp: t0 },
      { ...bar, id: "b1", timestamp: t0 + day },
    ]);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: GAMMA_LEVELS_GROUP_ID,
        lock: true,
        name: GAMMA_LEVELS_OVERLAY,
      })
    );
    const templateCall = mocks.registerOverlay.mock.calls.find((call) => {
      const first: unknown = call[0];
      return (
        typeof first === "object" &&
        first !== null &&
        "name" in first &&
        first.name === GAMMA_LEVELS_OVERLAY
      );
    });
    const template = templateCall?.[0] as {
      totalStep: number;
      createPointFigures: (args: {
        bounding: { width: number; height: number };
        coordinates: { x: number; y: number }[];
        overlay: { extendData: unknown };
      }) => unknown[];
    };
    expect(template.totalStep).toBe(2);
    const created = (fake.createOverlay.mock.calls as unknown[][]).at(
      -1
    )?.[0] as { extendData: unknown };
    expect(
      template.createPointFigures({
        bounding: { height: 300, width: 500 },
        coordinates: [
          { x: 100, y: 50 },
          { x: 100, y: 120 },
          { x: 100, y: 180 },
          { x: 100, y: 240 },
        ],
        overlay: { extendData: created.extendData },
      }).length
    ).toBeGreaterThanOrEqual(8);

    // Identical levels value is a no-op.
    fake.createOverlay.mockClear();
    renderer.setGammaLevels!({ ...levels });
    expect(fake.createOverlay).not.toHaveBeenCalled();

    // Clearing bars clears the gamma levels overlay.
    renderer.replace([]);
    expect(fake.removeOverlay).toHaveBeenCalledWith({
      groupId: GAMMA_LEVELS_GROUP_ID,
    });

    // Null clears; invalid throws TypeError; disposed is a no-op.
    renderer.setGammaLevels!(null);
    expect(() => renderer.setGammaLevels!({ ...levels, flip: -5 })).toThrow(
      TypeError
    );
    renderer.dispose();
    renderer.setGammaLevels!(levels);
  });

  it("renders, updates, re-applies, and clears orderflow profiles overlay", async () => {
    stubBrowser();
    const fake = studyChart();
    mocks.init.mockReturnValue(fake);
    const renderer = await createKLineRenderer(
      {} as HTMLElement,
      options(new AbortController().signal)
    );
    const day = 86_400_000;
    const t0 = Date.parse("2026-11-10T00:00:00.000Z");
    const bars: DisplayCandle[] = [
      {
        ...bar,
        close: 102,
        high: 104,
        id: "b0",
        low: 98,
        open: 100,
        timestamp: t0,
        volume: 1000,
      },
      {
        ...bar,
        close: 105,
        high: 107,
        id: "b1",
        low: 101,
        open: 102,
        timestamp: t0 + day,
        volume: 1500,
      },
      {
        ...bar,
        close: 103,
        high: 108,
        id: "b2",
        low: 102,
        open: 105,
        timestamp: t0 + 2 * day,
        volume: 1200,
      },
    ];
    const model = computeOrderflowProfiles(bars, DEFAULT_ORDERFLOW_PROFILES);
    expect(model).not.toBeNull();
    const overlay: OrderflowProfilesOverlay = {
      model: model!,
      selection: DEFAULT_ORDERFLOW_PROFILES,
    };

    // Before bars arrive, setOrderflowProfiles stores the overlay without drawing yet.
    renderer.setOrderflowProfiles!(overlay);
    expect(fake.createOverlay).not.toHaveBeenCalled();

    // Once bars arrive, the stored orderflow profiles overlay draws automatically.
    renderer.replace(bars);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: ORDERFLOW_PROFILES_GROUP_ID,
        lock: true,
        name: ORDERFLOW_PROFILES_OVERLAY,
      })
    );
    const templateCall = mocks.registerOverlay.mock.calls.find((call) => {
      const first: unknown = call[0];
      return (
        typeof first === "object" &&
        first !== null &&
        "name" in first &&
        first.name === ORDERFLOW_PROFILES_OVERLAY
      );
    });
    const template = templateCall?.[0] as {
      totalStep: number;
      createPointFigures: (args: {
        bounding: { width: number; height: number };
        coordinates: { x: number; y: number }[];
        overlay: { extendData: unknown };
      }) => unknown[];
    };
    expect(template.totalStep).toBe(2);
    const created = (fake.createOverlay.mock.calls as unknown[][]).at(
      -1
    )?.[0] as { extendData: unknown };
    expect(
      template.createPointFigures({
        bounding: { height: 400, width: 900 },
        coordinates: overlay.model.bins.map((_, index) => ({
          x: 100,
          y: 360 - index * 12,
        })),
        overlay: { extendData: created.extendData },
      }).length
    ).toBeGreaterThan(5);

    // Identical overlay value is a no-op.
    fake.createOverlay.mockClear();
    renderer.setOrderflowProfiles!({ ...overlay });
    expect(fake.createOverlay).not.toHaveBeenCalled();

    // Clearing bars removes the overlay.
    renderer.replace([]);
    expect(fake.removeOverlay).toHaveBeenCalledWith({
      groupId: ORDERFLOW_PROFILES_GROUP_ID,
    });

    // Null clears; invalid throws TypeError; disposed is a no-op.
    renderer.setOrderflowProfiles!(null);
    expect(() =>
      renderer.setOrderflowProfiles!({
        ...overlay,
        model: { ...overlay.model, bins: [] },
      })
    ).toThrow(TypeError);
    renderer.dispose();
    renderer.setOrderflowProfiles!(overlay);
  });
  it("uses compact legend styles and pane gaps on narrow containers and updates them on resize", async () => {
    stubBrowser();
    const fake = {
      ...studyChart(),
      overrideIndicator: vi.fn(),
      setPaneOptions: vi.fn(),
    };
    mocks.init.mockReturnValue(fake);
    const element = { clientWidth: 309 } as HTMLElement;
    const renderer = await createKLineRenderer(
      element,
      options(new AbortController().signal)
    );
    const init = mocks.init.mock.calls[0]?.[1] as {
      styles: {
        candle: {
          tooltip: { custom: { title: string }[]; text: { size: number } };
        };
        crosshair: {
          horizontal: { text: { family: string } };
          vertical: { text: { family: string } };
        };
        indicator: { tooltip: { showParams: boolean; text: { size: number } } };
      };
    };
    expect(init.styles.candle.tooltip.text.size).toBe(10);
    expect(init.styles.crosshair.horizontal.text.family).toContain(
      "Public Sans"
    );
    expect(init.styles.crosshair.vertical.text.family).toContain("Public Sans");
    expect(
      init.styles.candle.tooltip.custom.map((entry) => entry.title)
    ).toEqual(["O ", "H ", "L ", "C ", "V "]);
    expect(init.styles.indicator.tooltip.showParams).toBe(false);
    expect(fake.setPaneOptions).toHaveBeenCalledWith({
      gap: { bottom: 0.08, top: 0.229 },
      id: "candle_pane",
    });

    // Add candle overlays (MA, EMA, BOLL, overlay script) and sub-panes (VOL, MACD, RSI, script, series).
    fake.setPaneOptions.mockClear();
    renderer.setStudies!({
      ema: [20],
      extra: ["boll", "macd"],
      panes: ["RSI"],
      sma: [20, 50],
      volume: true,
    });
    renderer.setScriptPlots!([
      {
        id: "script-overlay",
        overlay: true,
        plots: [
          { color: "#2962ff", id: "p", kind: "line", title: "p", values: [10] },
        ],
        signals: [],
        title: "Overlay",
      },
      {
        id: "script-pane",
        overlay: false,
        plots: [
          { color: "#2962ff", id: "q", kind: "line", title: "q", values: [1] },
        ],
        signals: [],
        title: "Osc",
      },
    ]);
    renderer.setSeriesPane!({
      points: [{ timestamp: 1000, value: 5 }],
      precision: 0,
      title: "OI change",
    });
    const subIds = (fake.setPaneOptions.mock.calls as [{ id: string }][]).map(
      ([arg]) => arg.id
    );
    expect(subIds).toContain("candle_pane");
    expect(subIds).toContain(VOLUME_PANE_ID);
    expect(subIds).toContain("vx_macd_pane");
    expect(subIds).toContain("vx_rsi_builtin_pane");
    expect(subIds).toContain("vx_script_1_pane");
    expect(subIds).toContain("vx_series_pane");

    // Same width mode does not restyle on resize.
    fake.setStyles.mockClear();
    renderer.resize();
    expect(fake.setStyles).not.toHaveBeenCalled();

    // Widening past the compact breakpoint restores full labels and wide pane gaps.
    Object.defineProperty(element, "clientWidth", {
      configurable: true,
      value: 800,
    });
    fake.setPaneOptions.mockClear();
    renderer.resize();
    expect(fake.setStyles).toHaveBeenCalledWith(
      expect.objectContaining({
        candle: expect.objectContaining({
          tooltip: expect.objectContaining({
            text: expect.objectContaining({ size: 12 }),
          }),
        }),
        indicator: expect.objectContaining({
          tooltip: expect.objectContaining({ showParams: true }),
        }),
      })
    );
    expect(fake.setPaneOptions).toHaveBeenCalledWith({
      gap: { bottom: 0.08, top: 0.36 },
      id: "vx_macd_pane",
    });

    // Shrinking back below the compact breakpoint (800 -> 309) restores compact styles and gaps.
    Object.defineProperty(element, "clientWidth", {
      configurable: true,
      value: 309,
    });
    fake.setStyles.mockClear();
    fake.setPaneOptions.mockClear();
    renderer.resize();
    expect(fake.setStyles).toHaveBeenCalledWith(
      expect.objectContaining({
        candle: expect.objectContaining({
          tooltip: expect.objectContaining({
            text: expect.objectContaining({ size: 10 }),
          }),
        }),
        indicator: expect.objectContaining({
          tooltip: expect.objectContaining({ showParams: false }),
        }),
      })
    );
    expect(fake.setPaneOptions).toHaveBeenCalledWith({
      gap: { bottom: 0.08, top: 0.56 },
      id: "vx_macd_pane",
    });

    renderer.dispose();
    fake.resize.mockClear();
    renderer.resize();
    expect(fake.resize).not.toHaveBeenCalled();
  });

  it("switches from unmeasured initial mount (0 px) to compact mode on first narrow resize", async () => {
    stubBrowser();
    const fake = {
      ...studyChart(),
      overrideIndicator: vi.fn(),
      setPaneOptions: vi.fn(),
    };
    mocks.init.mockReturnValue(fake);
    const element = { clientWidth: 0 } as HTMLElement;
    const renderer = await createKLineRenderer(
      element,
      options(new AbortController().signal)
    );
    const init = mocks.init.mock.calls[0]?.[1] as {
      styles: { candle: { tooltip: { text: { size: number } } } };
    };
    expect(init.styles.candle.tooltip.text.size).toBe(12);

    Object.defineProperty(element, "clientWidth", {
      configurable: true,
      value: 309,
    });
    fake.setStyles.mockClear();
    renderer.resize();
    expect(fake.setStyles).toHaveBeenCalledWith(
      expect.objectContaining({
        candle: expect.objectContaining({
          tooltip: expect.objectContaining({
            text: expect.objectContaining({ size: 10 }),
          }),
        }),
      })
    );
    renderer.dispose();
  });

  it("supports ray/vertical/channel overlays, locked drawings across redraws, measure ruler, and date navigation", async () => {
    stubBrowser();
    const fake = {
      ...studyChart(),
      createOverlay: vi.fn(),
      removeOverlay: vi.fn(),
      scrollToRealTime: vi.fn(),
      scrollToTimestamp: vi.fn(),
    };
    mocks.init.mockReturnValue(fake);
    const renderer = await createKLineRenderer(
      { clientWidth: 800 } as HTMLElement,
      options(new AbortController().signal)
    );
    const b1: DisplayCandle = { ...bar, id: "b1", timestamp: 1000 };
    const b2: DisplayCandle = { ...bar, id: "b2", timestamp: 2000 };
    renderer.replace([b1, b2]);

    const onChange = vi.fn();
    const lockedRay = {
      id: "r1",
      points: [
        { timestamp: 1000, value: 10 },
        { timestamp: 4000, value: 12 },
      ],
      text: "",
      tool: "ray" as const,
    };
    renderer.setDrawings?.([lockedRay], onChange, { locked: true });
    const created = fake.createOverlay.mock.calls.at(-1)?.[0] as {
      lock: boolean;
      name: string;
      onPressedMoveEnd: (e: unknown) => boolean;
      onRightClick: () => boolean;
    }[];
    expect(created[0]?.name).toBe("rayLine");
    expect(created[0]?.lock).toBe(true);
    expect(created[0]?.onRightClick()).toBe(true);
    // Moving a locked overlay must not emit onChange.
    expect(
      created[0]?.onPressedMoveEnd({
        overlay: {
          extendData: "",
          id: "r1",
          name: "rayLine",
          points: [
            { timestamp: 1000, value: 10 },
            { timestamp: 2000, value: 15 },
          ],
        },
      })
    ).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    // Redrawing after new bars preserves locked: true on future-anchored drawings.
    fake.createOverlay.mockClear();
    renderer.replace([b1, b2, { ...bar, id: "b3", timestamp: 3000 }]);
    const redrawn = fake.createOverlay.mock.calls.at(-1)?.[0] as {
      lock: boolean;
    }[];
    expect(redrawn[0]?.lock).toBe(true);

    // Measure ruler: creates segment in MEASURE_GROUP_ID, resolves dataIndex timestamps, and clears cleanly.
    const onMeasure = vi.fn();
    renderer.startMeasure?.(onMeasure);
    const measureSpec = fake.createOverlay.mock.calls.at(-1)?.[0] as {
      groupId: string;
      name: string;
      onDrawEnd: (e: unknown) => boolean;
      onRightClick: () => boolean;
    };
    expect(measureSpec.groupId).toBe(MEASURE_GROUP_ID);
    expect(measureSpec.name).toBe("segment");
    expect(measureSpec.onRightClick()).toBe(true);
    measureSpec.onDrawEnd({
      overlay: {
        extendData: "",
        id: "m1",
        name: "segment",
        points: [
          { timestamp: 1000, value: 10 },
          { dataIndex: 3, value: 14 },
        ],
      },
    });
    expect(onMeasure).toHaveBeenCalledWith(
      { timestamp: 1000, value: 10 },
      { timestamp: 4000, value: 14 }
    );
    // Incomplete measure points (no timestamp and no dataIndex) are ignored cleanly.
    onMeasure.mockClear();
    measureSpec.onDrawEnd({
      overlay: {
        extendData: "",
        id: "m2",
        name: "segment",
        points: [{ value: 10 }],
      },
    });
    expect(onMeasure).not.toHaveBeenCalled();
    renderer.clearMeasure?.();
    expect(fake.removeOverlay).toHaveBeenCalledWith({
      groupId: MEASURE_GROUP_ID,
    });

    // scrollToTimestamp & scrollToLatest pass animationDuration=0 and no-op after dispose.
    renderer.scrollToTimestamp?.(2000);
    renderer.scrollToLatest?.();
    expect(fake.scrollToTimestamp).toHaveBeenCalledWith(2000, 0);
    expect(fake.scrollToRealTime).toHaveBeenCalledWith(0);

    renderer.dispose();
    fake.scrollToTimestamp.mockClear();
    fake.scrollToRealTime.mockClear();
    fake.createOverlay.mockClear();
    fake.removeOverlay.mockClear();
    renderer.scrollToTimestamp?.(2000);
    renderer.scrollToLatest?.();
    renderer.startMeasure?.(onMeasure);
    renderer.clearMeasure?.();
    expect(fake.scrollToTimestamp).not.toHaveBeenCalled();
    expect(fake.scrollToRealTime).not.toHaveBeenCalled();
    expect(fake.createOverlay).not.toHaveBeenCalled();
    expect(fake.removeOverlay).not.toHaveBeenCalled();
  });

  it("renders, updates, re-applies, and clears footprint & volume bubbles overlays, zooms barSpace, and handles crosshairDetail/projectPoint", async () => {
    stubBrowser();
    let crosshairCallback: ((data: unknown) => void) | undefined;
    const fake = {
      ...studyChart(),
      convertFromPixel: vi.fn((coords: { x?: number; y?: number }[]) => [
        { value: (coords[0]?.y ?? 0) === 120 ? 101.5 : Number.NaN },
      ]),
      convertToPixel: vi.fn(
        (points: { dataIndex?: number; value?: number }[]) => [
          {
            x: (points[0]?.dataIndex ?? 0) * 40 + 50,
            y: points[0]?.value === -1 ? Number.NaN : 120,
          },
        ]
      ),
      setBarSpace: vi.fn(),
      subscribeAction: vi.fn((_action: string, cb: (data: unknown) => void) => {
        crosshairCallback = cb;
      }),
      unsubscribeAction: vi.fn(),
    };
    mocks.init.mockReturnValue(fake);
    const el = { clientHeight: 400, clientWidth: 800 } as HTMLElement;
    const renderer = await createKLineRenderer(
      el,
      options(new AbortController().signal)
    );
    const b1: DisplayCandle = {
      ...bar,
      close: 101,
      high: 102,
      id: "fp1",
      low: 100,
      open: 100,
      timestamp: 1_700_000_000_000,
      volume: 400,
    };
    const b2: DisplayCandle = {
      ...bar,
      close: 103,
      high: 104,
      id: "fp2",
      low: 101,
      open: 101,
      timestamp: 1_700_000_060_000,
      volume: 800,
    };
    renderer.replace([b1, b2]);

    // Invoke registered overlay templates directly to cover template callbacks.
    const registered = mocks.registerOverlay.mock.calls.map(
      (c) =>
        c[0] as {
          name: string;
          createPointFigures: (params: Record<string, unknown>) => unknown[];
        }
    );
    const fpTpl = registered.find((tpl) => tpl.name === FOOTPRINT_OVERLAY);
    const vbTpl = registered.find((tpl) => tpl.name === VOLUME_BUBBLES_OVERLAY);
    expect(
      fpTpl?.createPointFigures({
        bounding: { height: 0, width: 0 },
        overlay: { extendData: null },
      })
    ).toEqual([]);
    expect(
      vbTpl?.createPointFigures({
        bounding: { height: 0, width: 0 },
        overlay: { extendData: null },
      })
    ).toEqual([]);
    // Non-zero bounding records candle-pane bounds for onCrosshairDetail (Minor #4)
    expect(
      fpTpl?.createPointFigures({
        bounding: { height: 320, width: 640 },
        overlay: { extendData: null },
      })
    ).toEqual([]);
    expect(
      vbTpl?.createPointFigures({
        bounding: { height: 320, width: 640 },
        overlay: { extendData: null },
      })
    ).toEqual([]);

    // Footprint overlay lifecycle: valid, duplicate no-op, invalid throw, re-apply on replace, clear
    const fpModel = computeChartFootprint([b1, b2])!;
    renderer.setFootprint?.(fpModel);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: FOOTPRINT_GROUP_ID,
        name: FOOTPRINT_OVERLAY,
      })
    );
    expect(fake.setOffsetRightDistance).toHaveBeenCalled();
    fake.createOverlay.mockClear();
    renderer.setFootprint?.(fpModel); // duplicate no-op
    expect(fake.createOverlay).not.toHaveBeenCalled();
    expect(() => renderer.setFootprint?.({ ...fpModel, bars: [] })).toThrow(
      TypeError
    );

    // Volume bubbles overlay lifecycle: valid, duplicate no-op, invalid throw, re-apply
    const vbModel = computeVolumeBubbles([b1, b2], {
      enabled: true,
      minMultiple: 0,
      opacity: 0.75,
      side: "all",
    })!;
    const vbOverlay = {
      activeBubbleId: null,
      model: vbModel,
      opacity: 0.75 as const,
      stackBadge: true,
    };
    renderer.setVolumeBubbles?.(vbOverlay);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: VOLUME_BUBBLES_GROUP_ID,
        name: VOLUME_BUBBLES_OVERLAY,
      })
    );
    fake.createOverlay.mockClear();
    renderer.setVolumeBubbles?.(vbOverlay);
    expect(fake.createOverlay).not.toHaveBeenCalled();
    expect(() =>
      renderer.setVolumeBubbles?.({ ...vbOverlay, opacity: 0 as 0.75 })
    ).toThrow(TypeError);
    // Structure studies overlay lifecycle: template callback, valid, duplicate no-op, invalid throw, re-apply, clear
    const stTpl = registered.find(
      (tpl) => tpl.name === STRUCTURE_STUDIES_OVERLAY
    );
    expect(
      stTpl?.createPointFigures({
        bounding: { height: 0, width: 0 },
        overlay: { extendData: null },
      })
    ).toEqual([]);
    const stSel = { ...DEFAULT_STRUCTURE_STUDIES, mtfStructure: true };
    const stModel = computeStructureStudies([b1, b2], stSel);
    if (stModel === null) throw new Error("Expected structure studies model");
    const stOverlay = { badgeRow: 0, model: stModel, selection: stSel };
    renderer.setStructureStudies?.(stOverlay);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: STRUCTURE_STUDIES_GROUP_ID,
        name: STRUCTURE_STUDIES_OVERLAY,
      })
    );
    fake.createOverlay.mockClear();
    renderer.setStructureStudies?.(stOverlay);
    expect(fake.createOverlay).not.toHaveBeenCalled();
    expect(() =>
      renderer.setStructureStudies?.({
        ...stOverlay,
        selection: DEFAULT_STRUCTURE_STUDIES,
      })
    ).toThrow(TypeError);

    // Replacing bars re-applies both active overlays; empty bars clears them.
    renderer.replace([
      b1,
      b2,
      { ...b2, id: "fp3", timestamp: 1_700_000_120_000 },
    ]);
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ name: FOOTPRINT_OVERLAY })
    );
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ name: VOLUME_BUBBLES_OVERLAY })
    );
    expect(fake.createOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ name: STRUCTURE_STUDIES_OVERLAY })
    );
    renderer.replace([]);
    expect(fake.removeOverlay).toHaveBeenCalledWith({
      groupId: FOOTPRINT_GROUP_ID,
    });
    expect(fake.removeOverlay).toHaveBeenCalledWith({
      groupId: VOLUME_BUBBLES_GROUP_ID,
    });
    expect(fake.removeOverlay).toHaveBeenCalledWith({
      groupId: STRUCTURE_STUDIES_GROUP_ID,
    });

    // Entering and leaving footprint mode dims/restores candle bar colors and zooms/restores barSpace
    renderer.setChartType?.("footprint");
    expect(fake.setBarSpace).toHaveBeenCalledWith(48);
    expect(fake.setStyles).toHaveBeenLastCalledWith(
      expect.objectContaining({
        candle: expect.objectContaining({
          bar: expect.any(Object),
          type: "ohlc",
        }),
      })
    );
    renderer.setChartType?.("candles");
    expect(fake.setBarSpace).toHaveBeenLastCalledWith(8);
    // Already zoomed >= 48 does not shrink barSpace; repeating candles does not restore again
    fake.getBarSpace.mockReturnValueOnce(49);
    fake.setBarSpace.mockClear();
    renderer.setChartType?.("footprint");
    expect(fake.setBarSpace).not.toHaveBeenCalled();
    renderer.setChartType?.("candles");
    renderer.setChartType?.("candles");

    // onCrosshairDetail: candle pane vs sub-pane, finite vs NaN price, unsubscribe
    const detailListener = vi.fn();
    const unsub = renderer.onCrosshairDetail!(detailListener);
    crosshairCallback?.({
      dataIndex: 1,
      kLineData: { timestamp: b2.timestamp },
      paneId: "candle_pane",
      x: 90,
      y: 120,
    });
    expect(detailListener).toHaveBeenLastCalledWith({
      dataIndex: 1,
      paneHeight: 320,
      paneWidth: 640,
      price: 101.5,
      timestamp: b2.timestamp,
      x: 90,
      y: 120,
    });
    // Non-array return from convertFromPixel & missing dataIndex
    fake.convertFromPixel.mockReturnValueOnce({ value: 102.25 } as unknown as {
      value: number;
    }[]);
    crosshairCallback?.({
      kLineData: { timestamp: b2.timestamp },
      paneId: "candle_pane",
      x: 90,
      y: 200,
    });
    expect(detailListener).toHaveBeenLastCalledWith(
      expect.objectContaining({ dataIndex: -1, price: 102.25 })
    );
    // Non-finite price from convertFromPixel emits price: null
    crosshairCallback?.({
      dataIndex: 1,
      kLineData: { timestamp: b2.timestamp },
      paneId: "candle_pane",
      x: 90,
      y: 200,
    });
    expect(detailListener).toHaveBeenLastCalledWith(
      expect.objectContaining({ price: null })
    );
    // Missing convertFromPixel safely falls back to price: null
    const savedConvertFromPixel = fake.convertFromPixel;
    (fake as Record<string, unknown>)["convertFromPixel"] = undefined;
    crosshairCallback?.({
      dataIndex: 1,
      kLineData: { timestamp: b2.timestamp },
      paneId: "candle_pane",
      x: 90,
      y: 120,
    });
    expect(detailListener).toHaveBeenLastCalledWith(
      expect.objectContaining({ price: null })
    );
    fake.convertFromPixel = savedConvertFromPixel;
    // Sub-pane emits null
    crosshairCallback?.({
      dataIndex: 1,
      kLineData: { timestamp: b2.timestamp },
      paneId: "vx_volume_pane",
      x: 90,
      y: 40,
    });
    expect(detailListener).toHaveBeenLastCalledWith(null);
    unsub();
    expect(fake.unsubscribeAction).toHaveBeenCalled();

    // projectPoint: array return, non-array return, invalid coordinate, disposed guard
    expect(renderer.projectPoint?.(1, 102)).toEqual({ x: 90, y: 120 });
    fake.convertToPixel.mockReturnValueOnce({ x: 40, y: 80 } as unknown as {
      x: number;
      y: number;
    }[]);
    expect(renderer.projectPoint?.(0, 101)).toEqual({ x: 40, y: 80 });
    expect(renderer.projectPoint?.(0, -1)).toBeNull();

    // Clear and dispose guards
    renderer.setFootprint?.(null);
    renderer.setVolumeBubbles?.(null);
    renderer.setStructureStudies?.(null);
    renderer.dispose();
    unsub(); // calling cleanup after dispose is a safe no-op
    expect(renderer.projectPoint?.(0, 101)).toBeNull();
    const noopUnsub = renderer.onCrosshairDetail!(detailListener);
    expect(noopUnsub()).toBeUndefined();
    renderer.setFootprint?.(fpModel);
    renderer.setVolumeBubbles?.(vbOverlay);
    renderer.setStructureStudies?.(stOverlay);
  });
});
