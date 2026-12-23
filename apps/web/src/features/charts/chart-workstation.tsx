"use client";

import type { SignedTrade } from "@darkfactory/api";
import {
  ArrowRightToLine,
  Calendar,
  Camera,
  Download,
  Lock,
  Redo2,
  Ruler,
  Undo2,
  Unlock,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TerminalSelect } from "../../components/portal/terminal-controls.tsx";
import { saveCsvFile } from "../../lib/download-csv.ts";
import { isTypingTarget } from "../../lib/editable-target.ts";
import {
  applyDrawingCommand,
  type ChartCommand,
  clearPendingScript,
  isQuantDrawing,
  type PendingScript,
  publishChartContext,
  readPendingScript,
  sendChartCommand,
  subscribeChartCommands,
} from "./chart-bus.ts";
import { findBarForDate } from "./chart-navigation.ts";
import { CHART_BUTTON as BUTTON } from "./chart-ui.ts";
import {
  DateJumpBar,
  DrawToolsMenu,
  MeasureReadoutBar,
} from "./chart-workstation-tools.tsx";
import {
  createDrawingHistory,
  type DrawingHistory,
  pushDrawingHistory,
  redoDrawingHistory,
  undoDrawingHistory,
} from "./drawing-history.ts";
import {
  computeChartFootprint,
  footprintObjectLabel,
} from "./footprint-overlay.ts";
import { gammaLevelsObjectLabel } from "./gamma-levels-overlay.ts";
import { linearRegressionChannel } from "./indicator-math.ts";
import { validScriptLayer } from "./kline-adapter.ts";
import { dataWindowRows, displayValues } from "./market-bars.ts";
import { computeMeasurement, type MeasureSummary } from "./measure-ruler.ts";
import {
  computeOrderflowProfiles,
  orderflowProfilesObjectLabels,
} from "./orderflow-profiles-overlay.ts";
import { CandleCanvas } from "./renderer-host.tsx";
import { ScriptPanel, type ScriptRequest } from "./script-panel.tsx";
import type { ScriptRunner } from "./script-runner.ts";
import {
  computeStructureStudies,
  structureStudiesDataWindowRows,
  structureStudiesObjectLabels,
} from "./structure-studies-overlay.ts";
import type {
  CandleRenderer,
  CandleRendererFactory,
  ChartMarker,
  ChartStudies,
  CrosshairDetail,
  DisplayCandle,
  ExpectedMoveCone,
  GammaLevelsOverlay,
  OrderflowProfilesOverlay,
  OrderflowProfilesSelection,
  ScriptLayer,
  SeriesPane,
  StructureStudiesOverlay,
  StructureStudiesSelection,
  VolumeBubblesOverlay,
} from "./types.ts";
import { useVolumeBubbles } from "./use-volume-bubbles.ts";
import { VERTEX_STUDIES } from "./vertex-studies.ts";
import { studiesForVolume, VOLUME_NOTES, volumeCoverage } from "./volume.ts";
import {
  FootprintStatusBar,
  orderflowDataWindowRows,
  VolumeBubblesBar,
  VolumeBubbleTooltip,
} from "./volume-bubbles-bar.tsx";
import {
  computeVolumeBubbles,
  findHoveredBubble,
  volumeBubblesObjectLabel,
} from "./volume-bubbles-overlay.ts";
import {
  CHART_TYPES,
  type ChartType,
  csvFileName,
  DRAWING_TOOLS,
  type Drawing,
  type DrawingPoint,
  type DrawingTool,
  describeDrawing,
  drawingsStorageKey,
  formatCandlesCsv,
  parseDrawings,
  screenshotFileName,
  upsertDrawing,
} from "./workstation.ts";

export type ChartWorkstationProps = Readonly<{
  candles: readonly DisplayCandle[];
  symbol: string;
  label: string;
  pricePrecision: number;
  studies: ChartStudies;
  markers: readonly ChartMarker[];
  // Optional forward ±1σ expected move cone overlay; null clears it.
  expectedMove?: ExpectedMoveCone | null;
  // Optional horizontal dealer gamma levels overlay; null clears it.
  gammaLevels?: GammaLevelsOverlay | null;
  // Optional stacked Volume / Delta / TPO profile overlay selection.
  orderflowProfiles?: OrderflowProfilesSelection;
  // Optional 6 quants.md chart structure overlays (MTF, SMC, Sweeps, Wyckoff, Harmonic/Fib, Osc Div).
  structureStudies?: StructureStudiesSelection;
  // Optional real IBKR signed prints + bar duration for tick-level Footprint / Volume Bubbles.
  signedTrades?: readonly SignedTrade[] | undefined;
  barSeconds?: number | undefined;
  tickSize?: number | null | undefined;
  onLoadTicks?: (() => void) | undefined;
  ticksLoading?: boolean | undefined;
  ticksError?: string | null | undefined;
  // One histogram pane under the candles; missing or null means none.
  seriesPane?: SeriesPane | null;
  factory: CandleRendererFactory;
  captions: Readonly<{ ready: string; loading: string; error: string }>;
  // Injected for tests; defaults to window.localStorage.
  storage?: ScriptStorage | null;
  now?: () => Date;
  // Injected for tests: script execution (defaults to a module Web Worker), script storage
  // and the chart command event target (both default to the browser's).
  scriptRunner?: ScriptRunner;
  scriptStorage?: ScriptStorage | null;
  commandTarget?: CommandTarget | null;
}>;

type ScriptStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type CommandTarget = Pick<
  EventTarget,
  "addEventListener" | "removeEventListener" | "dispatchEvent"
>;
const PENDING_SOURCE_MAX = 16_000;
const NO_LAYERS: readonly ScriptLayer[] = Object.freeze([]);

// The script carried by the command itself, for when storage refused the pending copy.
const commandScript = (
  command: Extract<ChartCommand, { type: "script" }>
): PendingScript | null =>
  typeof command.source === "string" &&
  typeof command.title === "string" &&
  command.source.length > 0 &&
  command.source.length <= PENDING_SOURCE_MAX
    ? { source: command.source, title: command.title.slice(0, 80) }
    : null;
const browserStorage = (): ScriptStorage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

type ScreenshotResult =
  | Readonly<{ saved: true; url: string }>
  | Readonly<{ saved: false; message: string }>;

/**
 * Image of the chart, or the definite reason there is none. The workstation does not hold the
 * host phase, so a null renderer covers loading and failed: the text points to the caption
 * under the chart, which names the phase. No time: the message answers a click made just now.
 */
export const takeScreenshot = (
  renderer: Pick<CandleRenderer, "snapshot"> | null
): ScreenshotResult => {
  if (renderer === null) {
    return {
      message:
        "Screenshot not saved: the chart is not drawn (see the caption under the chart) · try again when bars are drawn",
      saved: false,
    };
  }
  if (renderer.snapshot === undefined) {
    return {
      message: "Screenshot not saved: this chart renderer has no image export",
      saved: false,
    };
  }
  const url = renderer.snapshot();
  return url === ""
    ? {
        message:
          "Screenshot not saved: the renderer returned an empty image · try again when bars are drawn",
        saved: false,
      }
    : { saved: true, url };
};

export const ChartWorkstation = ({
  candles,
  symbol,
  label,
  pricePrecision,
  studies: requestedStudies,
  markers,
  expectedMove,
  gammaLevels,
  orderflowProfiles,
  structureStudies,
  signedTrades,
  barSeconds,
  tickSize,
  onLoadTicks,
  ticksLoading,
  ticksError,
  seriesPane,
  factory,
  captions,
  storage = browserStorage(),
  now = () => new Date(),
  scriptRunner,
  scriptStorage = browserStorage(),
  commandTarget,
}: ChartWorkstationProps) => {
  const key = drawingsStorageKey(symbol);
  const [chartType, setChartType] = useState<ChartType>("candles");
  const lastNonFootprintType = useRef<ChartType>("candles");
  const [volumeBubblesConfig, setVolumeBubblesConfig] = useVolumeBubbles(
    symbol,
    storage
  );
  const [crosshairDetail, setCrosshairDetail] =
    useState<CrosshairDetail | null>(null);
  const selectChartType = useCallback((next: ChartType) => {
    if (next !== "footprint") lastNonFootprintType.current = next;
    setChartType(next);
  }, []);
  const toggleFootprintMode = useCallback(() => {
    setChartType((current) =>
      current === "footprint" ? lastNonFootprintType.current : "footprint"
    );
  }, []);
  const [drawingHistory, setDrawingHistory] = useState<DrawingHistory>(() =>
    createDrawingHistory(parseDrawings(storage?.getItem(key) ?? null))
  );
  const historyRef = useRef(drawingHistory);
  historyRef.current = drawingHistory;
  const drawings = drawingHistory.present;
  const [drawingsLocked, setDrawingsLocked] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [measurement, setMeasurement] = useState<MeasureSummary | null>(null);
  const [dateJumpOpen, setDateJumpOpen] = useState(false);
  const [dateJumpInput, setDateJumpInput] = useState("");
  const dateJumpTriggerRef = useRef<HTMLButtonElement>(null);
  const [renderer, setRenderer] = useState<CandleRenderer | null>(null);
  const [hover, setHoverState] = useState<Readonly<{
    timestamp: number;
    values: readonly DisplayCandle[];
    key: string;
  }> | null>(null);
  const [noteText, setNoteText] = useState("");
  const [status, setStatus] = useState("");
  const values = useMemo(
    () => displayValues(candles, chartType),
    [candles, chartType]
  );
  // No volume (forex, non-USD stocks): keep the volume pane and volume studies off.
  const coverage = volumeCoverage(candles);
  const studies = useMemo(
    () => studiesForVolume(requestedStudies, coverage),
    [coverage, requestedStudies]
  );
  const series = useRef({ key, values });
  series.current = { key, values };
  const setHover = useCallback((timestamp: number | null) => {
    setHoverState(timestamp === null ? null : { ...series.current, timestamp });
  }, []);
  const keyRef = useRef(key);
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    const loaded = createDrawingHistory(
      parseDrawings(storage?.getItem(key) ?? null)
    );
    historyRef.current = loaded;
    setDrawingHistory(loaded);
    return;
  }, [key, storage]);
  const save = useCallback(
    (next: readonly Drawing[]): boolean => {
      try {
        storage?.setItem(key, JSON.stringify(next));
        return true;
      } catch {
        setStatus("Drawings could not be saved in this browser.");
        return false;
      }
    },
    [key, storage]
  );
  const onChange = useCallback(
    (drawing: Drawing) => {
      const current = historyRef.current;
      const next = upsertDrawing(current.present, drawing);
      const updated = pushDrawingHistory(current, next);
      if (updated === current) return;
      historyRef.current = updated;
      setDrawingHistory(updated);
      save(updated.present);
    },
    [save]
  );
  const applyHistoryStep = useCallback(
    (direction: "undo" | "redo") => {
      const next =
        direction === "undo"
          ? undoDrawingHistory(historyRef.current)
          : redoDrawingHistory(historyRef.current);
      historyRef.current = next;
      setDrawingHistory(next);
      if (save(next.present))
        setStatus(
          direction === "undo"
            ? "Undid last drawing change."
            : "Redid drawing change."
        );
    },
    [save]
  );
  const clearMeasure = useCallback(() => {
    renderer?.clearMeasure?.();
    setMeasuring(false);
    setMeasurement(null);
  }, [renderer]);
  const firstCandleTs = candles[0]?.timestamp;
  const lastCandleTs = candles.at(-1)?.timestamp;
  // Reset any active transient measurement and crosshair tooltip when symbol, type, or bars change.
  useEffect(() => {
    renderer?.clearMeasure?.();
    setMeasuring(false);
    setMeasurement(null);
    setCrosshairDetail(null);
  }, [renderer, key, chartType, candles.length, firstCandleTs, lastCandleTs]);
  useEffect(() => {
    renderer?.setChartType?.(chartType);
    return;
  }, [renderer, chartType]);
  useEffect(() => {
    if (drawingsLocked)
      renderer?.setDrawings?.(drawings, onChange, { locked: true });
    else renderer?.setDrawings?.(drawings, onChange);
    return;
  }, [renderer, drawings, onChange, drawingsLocked]);
  // Workstation shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo, Alt+G Go to date, Escape clears measure.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (measuring || measurement !== null)) {
        event.preventDefault();
        clearMeasure();
        setStatus("Measurement cleared.");
        return;
      }
      if (isTypingTarget(event.target)) return;
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.code === "KeyG"
      ) {
        if (renderer?.scrollToTimestamp === undefined || candles.length === 0)
          return;
        event.preventDefault();
        setDateJumpOpen((current) => !current);
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const lower = event.key.toLowerCase();
      const canUndo = !drawingsLocked && historyRef.current.past.length > 0;
      const canRedo = !drawingsLocked && historyRef.current.future.length > 0;
      if (lower === "z" && !event.shiftKey) {
        if (!canUndo) return;
        event.preventDefault();
        applyHistoryStep("undo");
      } else if (
        (lower === "z" && event.shiftKey) ||
        (lower === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey)
      ) {
        if (!canRedo) return;
        event.preventDefault();
        applyHistoryStep("redo");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    applyHistoryStep,
    candles.length,
    clearMeasure,
    drawingsLocked,
    measurement,
    measuring,
    renderer,
  ]);
  useEffect(() => {
    renderer?.onCrosshair?.(setHover);
    return;
  }, [renderer]);
  useEffect(() => {
    if (renderer?.onCrosshairDetail === undefined) return;
    return renderer.onCrosshairDetail(setCrosshairDetail);
  }, [renderer]);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  const [scriptRequest, setScriptRequest] = useState<ScriptRequest | null>(
    null
  );
  const [panelLayers, setScriptLayers] =
    useState<readonly ScriptLayer[]>(NO_LAYERS);
  // A layer the chart cannot draw is left out on its own; the other scripts still update.
  const scriptLayers = useMemo(
    () => panelLayers.filter(validScriptLayer),
    [panelLayers]
  );
  const dropped = panelLayers
    .filter((layer) => !scriptLayers.includes(layer))
    .map((layer) => layer.title)
    .join(", ");
  useEffect(() => {
    if (dropped !== "")
      setStatus(`Script output could not be drawn on the chart: ${dropped}.`);
    return;
  }, [dropped]);
  useEffect(() => {
    try {
      renderer?.setScriptPlots?.(scriptLayers);
    } catch {
      setStatus("Script output could not be drawn on the chart.");
    }
    return;
  }, [renderer, scriptLayers]);
  // Applied again after a renderer rebuild (a theme change), as the script layers are.
  useEffect(() => {
    try {
      renderer?.setSeriesPane?.(seriesPane ?? null);
    } catch {
      setStatus("A data pane could not be drawn on the chart.");
    }
    return;
  }, [renderer, seriesPane]);
  useEffect(() => {
    try {
      renderer?.setExpectedMove?.(expectedMove ?? null);
    } catch {
      setStatus("Expected move cone could not be drawn on the chart.");
    }
    return;
  }, [renderer, expectedMove]);
  useEffect(() => {
    try {
      renderer?.setGammaLevels?.(gammaLevels ?? null);
    } catch {
      setStatus("Gamma levels could not be drawn on the chart.");
    }
    return;
  }, [renderer, gammaLevels]);
  const orderflowProfileModel = useMemo(
    () =>
      orderflowProfiles === undefined
        ? null
        : computeOrderflowProfiles(values, orderflowProfiles),
    [orderflowProfiles, values]
  );
  const orderflowOverlay = useMemo(
    (): OrderflowProfilesOverlay | null =>
      orderflowProfileModel === null || orderflowProfiles === undefined
        ? null
        : { model: orderflowProfileModel, selection: orderflowProfiles },
    [orderflowProfileModel, orderflowProfiles]
  );
  useEffect(() => {
    try {
      renderer?.setOrderflowProfiles?.(orderflowOverlay);
    } catch {
      setStatus("Orderflow profile overlays could not be drawn on the chart.");
    }
    return;
  }, [renderer, orderflowOverlay]);
  // Footprint & Volume Bubbles always use raw `candles` (never Heikin Ashi `values`).
  const footprintModel = useMemo(
    () =>
      chartType === "footprint"
        ? computeChartFootprint(candles, {
            barSeconds,
            signedTrades,
            suppressSessionGuides: orderflowProfiles?.volumeProfile === true,
            tickSize,
          })
        : null,
    [
      barSeconds,
      candles,
      chartType,
      orderflowProfiles?.volumeProfile,
      signedTrades,
      tickSize,
    ]
  );
  useEffect(() => {
    try {
      renderer?.setFootprint?.(footprintModel);
    } catch {
      setStatus("Footprint overlay could not be drawn on the chart.");
    }
    return;
  }, [renderer, footprintModel]);
  const volumeBubblesModel = useMemo(
    () =>
      computeVolumeBubbles(candles, volumeBubblesConfig, {
        barSeconds,
        signedTrades,
        tickSize,
      }),
    [barSeconds, candles, signedTrades, tickSize, volumeBubblesConfig]
  );
  const hoveredBubble = useMemo(() => {
    if (
      crosshairDetail === null ||
      volumeBubblesModel === null ||
      renderer?.projectPoint === undefined
    )
      return null;
    return findHoveredBubble(
      volumeBubblesModel,
      crosshairDetail.x,
      crosshairDetail.y,
      crosshairDetail.paneWidth,
      renderer.projectPoint
    );
  }, [crosshairDetail, renderer, volumeBubblesModel]);
  const volumeBubblesOverlay = useMemo(
    (): VolumeBubblesOverlay | null =>
      volumeBubblesModel === null
        ? null
        : {
            activeBubbleId: hoveredBubble?.id ?? null,
            model: volumeBubblesModel,
            opacity: volumeBubblesConfig.opacity,
            stackBadge: footprintModel !== null,
          },
    [
      footprintModel,
      hoveredBubble?.id,
      volumeBubblesConfig.opacity,
      volumeBubblesModel,
    ]
  );
  useEffect(() => {
    try {
      renderer?.setVolumeBubbles?.(volumeBubblesOverlay);
    } catch {
      setStatus("Volume bubbles overlay could not be drawn on the chart.");
    }
    return;
  }, [renderer, volumeBubblesOverlay]);
  // Structure studies always use raw `candles` (never Heikin Ashi `values`).
  const structureModel = useMemo(
    () =>
      structureStudies === undefined
        ? null
        : computeStructureStudies(candles, structureStudies),
    [candles, structureStudies]
  );
  const structureBadgeRow =
    Number(footprintModel !== null) + Number(volumeBubblesModel !== null);
  const structureOverlay = useMemo(
    (): StructureStudiesOverlay | null =>
      structureModel === null || structureStudies === undefined
        ? null
        : {
            badgeRow: structureBadgeRow,
            model: structureModel,
            selection: structureStudies,
          },
    [structureBadgeRow, structureModel, structureStudies]
  );
  useEffect(() => {
    try {
      renderer?.setStructureStudies?.(structureOverlay);
    } catch {
      setStatus("Structure study overlays could not be drawn on the chart.");
    }
    return;
  }, [renderer, structureOverlay]);
  // A script from the Quant assistant: the stored copy first, then the command's own.
  const requests = useRef(0);
  const takePendingScript = useCallback(
    (fallback: PendingScript | null) => {
      const pending = readPendingScript(scriptStorage) ?? fallback;
      clearPendingScript(scriptStorage);
      if (pending === null) return;
      requests.current += 1;
      setScriptRequest({ ...pending, nonce: requests.current });
      setScriptsOpen(true);
    },
    [scriptStorage]
  );
  useEffect(() => {
    takePendingScript(null);
    return;
  }, [takePendingScript]);
  useEffect(() => {
    const listener = (command: ChartCommand) => {
      if (command.type === "script") {
        takePendingScript(commandScript(command));
        return;
      }
      // The sender stored the result when it could; applying the command to what this
      // chart shows gives the same drawings, and keeps them when storage refused the write.
      if (
        (command.type !== "drawings" && command.type !== "clear_quant") ||
        typeof command.symbol !== "string" ||
        drawingsStorageKey(command.symbol) !== key
      )
        return;
      const next = createDrawingHistory(
        applyDrawingCommand(historyRef.current.present, command)
      );
      historyRef.current = next;
      setDrawingHistory(next);
    };
    return commandTarget === undefined
      ? subscribeChartCommands(listener)
      : subscribeChartCommands(listener, commandTarget);
  }, [commandTarget, key, takePendingScript]);
  const clearQuantDrawings = () => {
    const command = { symbol, type: "clear_quant" } as const;
    const stored =
      commandTarget === undefined
        ? sendChartCommand(command, storage)
        : sendChartCommand(command, storage, commandTarget);
    const next = createDrawingHistory(
      applyDrawingCommand(historyRef.current.present, command)
    );
    historyRef.current = next;
    setDrawingHistory(next);
    setStatus(
      stored
        ? "Removed Quant's drawings."
        : "Removed Quant's drawings for this visit only: this browser refused to store the change."
    );
  };
  // What the chart shows, for the Quant assistant's page context.
  useEffect(() => {
    const last = candles.at(-1);
    publishChartContext({
      bars: candles.length,
      firstTimestamp: candles[0]?.timestamp ?? null,
      label,
      lastClose: last?.close ?? null,
      lastTimestamp: last?.timestamp ?? null,
      symbol,
    });
    return;
  }, [candles, label, symbol]);
  useEffect(() => () => publishChartContext(null), []);
  // A hover belongs to one bar series: a new symbol or new bars start at the latest bar.
  const hoverTimestamp =
    hover !== null && hover.values === values && hover.key === key
      ? hover.timestamp
      : null;
  // The latest bar when nothing is hovered or the hovered time is not in this series.
  const hovered =
    hoverTimestamp === null
      ? -1
      : values.findIndex((bar) => bar.timestamp === hoverTimestamp);
  const index = hovered < 0 ? values.length - 1 : hovered;
  const hasLinReg = studies.extra?.includes("linreg") === true;
  const linRegRSquared = useMemo(
    () =>
      hasLinReg
        ? linearRegressionChannel(
            values.map((bar) => bar.close),
            100,
            2
          ).rSquared
        : null,
    [hasLinReg, values]
  );
  const baseRows = dataWindowRows(
    values[index],
    index > 0 ? values[index - 1]?.close : undefined,
    pricePrecision
  );
  const activeR2 =
    linRegRSquared !== null && index >= 0
      ? (linRegRSquared[index] ?? null)
      : null;
  const orderflowRows = useMemo(
    () =>
      orderflowDataWindowRows(
        footprintModel,
        index,
        hoveredBubble,
        volumeBubblesModel,
        pricePrecision
      ),
    [footprintModel, hoveredBubble, index, pricePrecision, volumeBubblesModel]
  );
  const rows = [
    ...baseRows,
    ...(linRegRSquared === null
      ? []
      : [
          {
            label: "LinReg R²",
            value: activeR2 === null ? "Need 100+ bars" : activeR2.toFixed(3),
          },
        ]),
    ...orderflowRows,
    ...(structureStudies === undefined
      ? []
      : structureStudiesDataWindowRows(structureModel, structureStudies)),
  ];
  const startDrawing = (tool: DrawingTool) => {
    if (renderer?.startDrawing === undefined) return;
    if (measuring || measurement !== null) clearMeasure();
    renderer.startDrawing(
      tool,
      tool === "text" ? noteText || "Note" : "",
      onChange
    );
    setStatus(
      `Click on the chart to place the ${DRAWING_TOOLS.find((entry) => entry.id === tool)?.label.toLowerCase()}.`
    );
  };
  const toggleMeasure = () => {
    if (measuring) {
      clearMeasure();
      setStatus("Measurement cleared.");
      return;
    }
    setMeasuring(true);
    setMeasurement(null);
    setStatus("");
    renderer?.startMeasure?.((start: DrawingPoint, end: DrawingPoint) => {
      setMeasuring(false);
      setMeasurement(computeMeasurement(series.current.values, start, end));
    });
  };
  const toggleLock = () => {
    const next = !drawingsLocked;
    setDrawingsLocked(next);
    setStatus(
      next
        ? "Drawings locked — unlock to add, drag, remove, undo, or redo drawings."
        : "Drawings unlocked."
    );
  };
  const remove = (id: string) => {
    const current = historyRef.current;
    const next = current.present.filter((drawing) => drawing.id !== id);
    const updated = pushDrawingHistory(current, next);
    historyRef.current = updated;
    setDrawingHistory(updated);
    save(updated.present);
  };
  const screenshot = () => {
    const result = takeScreenshot(renderer);
    if (!result.saved) {
      setStatus(result.message);
      return;
    }
    const link = document.createElement("a");
    link.href = result.url;
    link.download = screenshotFileName(label, now());
    link.click();
    setStatus("Screenshot saved as PNG.");
  };
  const exportCsv = () => {
    const result = saveCsvFile({
      csv: formatCandlesCsv(candles),
      filename: csvFileName(label, now()),
    });
    setStatus(
      result.saved ? `Exported ${candles.length} bars as CSV.` : result.message
    );
  };
  const jumpToDate = () => {
    const result = findBarForDate(candles, dateJumpInput);
    if (!result.ok) {
      setStatus(result.message);
      return;
    }
    renderer?.scrollToTimestamp?.(result.timestamp);
    setStatus(result.message);
    setDateJumpOpen(false);
    dateJumpTriggerRef.current?.focus();
  };
  const jumpToLatest = () => {
    renderer?.scrollToLatest?.();
    setStatus("Jumped to latest bar.");
  };
  return (
    <div className="space-y-2" data-chart-workstation="">
      <div
        aria-label="Chart tools"
        className="flex flex-wrap items-center gap-1.5 px-3 sm:px-4"
        role="toolbar"
      >
        <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <span>Chart type</span>
          <TerminalSelect
            ariaLabel="Chart type"
            className="min-w-28"
            onChange={(value) => selectChartType(value as ChartType)}
            options={CHART_TYPES.map((type) => ({
              label: type.label,
              value: type.id,
            }))}
            size="compact"
            triggerDataAttrs={{ "data-chart-type": "" }}
            value={chartType}
          />
        </div>
        <button
          aria-pressed={chartType === "footprint"}
          className={BUTTON}
          data-chart-footprint-toggle=""
          onClick={toggleFootprintMode}
          type="button"
        >
          <span>Footprint</span>
        </button>
        <button
          aria-pressed={volumeBubblesConfig.enabled}
          className={BUTTON}
          data-chart-bubbles-toggle=""
          onClick={() =>
            setVolumeBubblesConfig({
              ...volumeBubblesConfig,
              enabled: !volumeBubblesConfig.enabled,
            })
          }
          type="button"
        >
          <span
            aria-hidden="true"
            className="inline-flex items-center -space-x-1"
          >
            <span className="size-2.5 rounded-full bg-[var(--vx-viz-bull)]" />
            <span className="size-2.5 rounded-full bg-[var(--vx-viz-bear)] opacity-85" />
          </span>
          <span>Volume bubbles</span>
        </button>
        <DrawToolsMenu
          disabled={renderer === null || drawingsLocked}
          noteText={noteText}
          onNoteText={setNoteText}
          onSelect={startDrawing}
        />
        <button
          aria-label="Undo drawing"
          className={BUTTON}
          data-drawing-undo=""
          disabled={drawingsLocked || drawingHistory.past.length === 0}
          onClick={() => applyHistoryStep("undo")}
          type="button"
        >
          <Undo2 aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Undo</span>
        </button>
        <button
          aria-label="Redo drawing"
          className={BUTTON}
          data-drawing-redo=""
          disabled={drawingsLocked || drawingHistory.future.length === 0}
          onClick={() => applyHistoryStep("redo")}
          type="button"
        >
          <Redo2 aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Redo</span>
        </button>
        <button
          aria-pressed={drawingsLocked}
          className={BUTTON}
          data-drawings-lock=""
          disabled={renderer === null}
          onClick={toggleLock}
          type="button"
        >
          {drawingsLocked ? (
            <Lock aria-hidden="true" className="size-3.5 shrink-0" />
          ) : (
            <Unlock aria-hidden="true" className="size-3.5 shrink-0" />
          )}
          <span>{drawingsLocked ? "Unlock drawings" : "Lock drawings"}</span>
        </button>
        <button
          aria-pressed={measuring}
          className={BUTTON}
          data-chart-measure=""
          disabled={renderer?.startMeasure === undefined}
          onClick={toggleMeasure}
          type="button"
        >
          <Ruler aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Measure</span>
        </button>
        <button
          aria-expanded={dateJumpOpen}
          className={BUTTON}
          data-chart-goto-date=""
          disabled={
            renderer?.scrollToTimestamp === undefined || candles.length === 0
          }
          onClick={() => setDateJumpOpen((current) => !current)}
          ref={dateJumpTriggerRef}
          type="button"
        >
          <Calendar aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Go to date</span>
        </button>
        <button
          className={BUTTON}
          data-chart-latest=""
          disabled={
            renderer?.scrollToLatest === undefined || candles.length === 0
          }
          onClick={jumpToLatest}
          type="button"
        >
          <ArrowRightToLine aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Latest</span>
        </button>
        <button
          className={BUTTON}
          data-chart-csv=""
          disabled={candles.length === 0}
          onClick={exportCsv}
          type="button"
        >
          <Download aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Export CSV</span>
        </button>
        <button
          className={BUTTON}
          data-chart-screenshot=""
          disabled={renderer === null}
          onClick={screenshot}
          type="button"
        >
          <Camera aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Screenshot (PNG)</span>
        </button>
        {drawings.some(isQuantDrawing) ? (
          <button
            className={BUTTON}
            data-clear-quant=""
            disabled={drawingsLocked}
            onClick={clearQuantDrawings}
            type="button"
          >
            Clear Quant's drawings
          </button>
        ) : null}
      </div>
      {dateJumpOpen ? (
        <DateJumpBar
          onChange={setDateJumpInput}
          onClose={() => {
            setDateJumpOpen(false);
            dateJumpTriggerRef.current?.focus();
          }}
          onJump={jumpToDate}
          value={dateJumpInput}
        />
      ) : null}
      <VolumeBubblesBar
        config={volumeBubblesConfig}
        hasVolume={coverage !== "none"}
        model={volumeBubblesModel}
        onChange={setVolumeBubblesConfig}
        onLoadTicks={onLoadTicks}
        ticksError={ticksError}
        ticksLoading={ticksLoading}
      />
      {chartType === "footprint" && !volumeBubblesConfig.enabled ? (
        <FootprintStatusBar
          hasVolume={coverage !== "none"}
          model={footprintModel}
          onLoadTicks={onLoadTicks}
          pricePrecision={pricePrecision}
          ticksError={ticksError}
          ticksLoading={ticksLoading}
        />
      ) : null}
      <MeasureReadoutBar
        measuring={measuring}
        onClear={() => {
          clearMeasure();
          setStatus("Measurement cleared.");
        }}
        pricePrecision={pricePrecision}
        status={status}
        summary={measurement}
      />
      <div className="space-y-3" data-chart-layout="full-bleed">
        {/* KLineCharts sends no crosshair event on leave: reset the data window & tooltip here. */}
        <div
          className="relative w-full min-w-0"
          onPointerLeave={(event) => {
            // A touch lifts with pointerleave while KLineCharts keeps the tapped bar.
            if (event.pointerType !== "touch") {
              setHover(null);
              setCrosshairDetail(null);
            }
          }}
        >
          <CandleCanvas
            captions={captions}
            extraPanes={
              scriptLayers.filter((layer) => !layer.overlay).length +
              (seriesPane ? 1 : 0)
            }
            factory={factory}
            fullBleed
            label={label}
            markers={markers}
            onRenderer={setRenderer}
            pricePrecision={pricePrecision}
            studies={studies}
            values={values}
            volumePrecision={0}
          />
          <VolumeBubbleTooltip
            bubble={hoveredBubble}
            detail={crosshairDetail}
            pricePrecision={pricePrecision}
          />
        </div>
        <aside className="grid gap-4 px-3 pb-3 text-sm sm:px-4 md:grid-cols-2">
          <section aria-labelledby="vx-data-window" data-data-window="">
            <h3 className="font-semibold" id="vx-data-window">
              Data window
            </h3>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {rows.map((row) => (
                <div className="contents" key={row.label}>
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd className="text-right font-mono tabular-nums">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
            {coverage === "all" ? null : (
              <p
                className="mt-2 text-muted-foreground text-xs"
                data-no-volume={coverage}
              >
                {VOLUME_NOTES[coverage]}
              </p>
            )}
          </section>
          <section aria-labelledby="vx-object-tree" data-object-tree="">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold" id="vx-object-tree">
                Object tree
              </h3>
              {drawingsLocked ? (
                <span
                  className="rounded border border-border px-1.5 py-0.5 text-muted-foreground text-xs"
                  data-object-tree-locked=""
                >
                  Locked
                </span>
              ) : null}
            </div>
            <ul className="mt-2 space-y-1">
              <li>
                {CHART_TYPES.find((type) => type.id === chartType)?.label}
              </li>
              {[
                studies.volume ? "Volume" : null,
                ...studies.sma.map((period) => `SMA ${period}`),
                ...studies.ema.map((period) => `EMA ${period}`),
                ...(studies.extra ?? []).map((id) =>
                  // AlphaTrend needs volume on every bar for MFI; else it uses RSI.
                  coverage === "all"
                    ? VERTEX_STUDIES[id].label
                    : VERTEX_STUDIES[id].label.replace("(MFI)", "(RSI)")
                ),
                ...(studies.panes ?? []),
                markers.length > 0 ? `Trade markers (${markers.length})` : null,
                expectedMove ? `Expected move (${expectedMove.expiry})` : null,
                gammaLevels ? gammaLevelsObjectLabel(gammaLevels) : null,
                ...(orderflowProfiles === undefined
                  ? []
                  : orderflowProfilesObjectLabels(
                      orderflowProfileModel,
                      orderflowProfiles,
                      pricePrecision
                    )),
                footprintModel === null
                  ? null
                  : footprintObjectLabel(footprintModel, pricePrecision),
                volumeBubblesModel === null
                  ? null
                  : volumeBubblesObjectLabel(volumeBubblesModel),
                ...(structureStudies === undefined
                  ? []
                  : structureStudiesObjectLabels(
                      structureModel,
                      structureStudies
                    )),
              ]
                .filter((entry): entry is string => entry !== null)
                .map((entry) => (
                  <li className="text-muted-foreground" key={entry}>
                    {entry}
                  </li>
                ))}
              {scriptLayers.map((layer) => (
                <li
                  className="text-muted-foreground"
                  data-script-layer={layer.id}
                  key={layer.id}
                >
                  Script: {layer.title}
                </li>
              ))}
              {drawings.map((drawing) => {
                const quant = isQuantDrawing(drawing);
                const description = describeDrawing(drawing, pricePrecision);
                return (
                  <li
                    className="flex items-center justify-between gap-2"
                    data-drawing-id={drawing.id}
                    key={drawing.id}
                  >
                    <span className="min-w-0 truncate">
                      {quant ? (
                        <span
                          className="mr-1 rounded border border-border px-1 text-xs"
                          data-quant-badge=""
                          title="Drawn by the Quant assistant"
                        >
                          Quant
                        </span>
                      ) : null}
                      {description}
                    </span>
                    <button
                      aria-label={`Remove ${quant ? "Quant " : ""}${description}`}
                      className={BUTTON}
                      disabled={drawingsLocked}
                      onClick={() => remove(drawing.id)}
                      type="button"
                    >
                      Remove
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </aside>
      </div>
      <ScriptPanel
        candles={candles}
        onLayers={setScriptLayers}
        onOpenChange={setScriptsOpen}
        open={scriptsOpen}
        request={scriptRequest}
        storage={scriptStorage}
        symbol={symbol}
        {...(scriptRunner === undefined ? {} : { runner: scriptRunner })}
      />
    </div>
  );
};
