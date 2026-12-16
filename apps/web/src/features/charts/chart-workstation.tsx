"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TerminalSelect } from "../../components/portal/terminal-controls.tsx";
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
import { CHART_BUTTON as BUTTON, CHART_FIELD } from "./chart-ui.ts";
import { gammaLevelsObjectLabel } from "./gamma-levels-overlay.ts";
import { validScriptLayer } from "./kline-adapter.ts";
import { dataWindowRows, displayValues } from "./market-bars.ts";
import {
  computeOrderflowProfiles,
  orderflowProfilesObjectLabels,
} from "./orderflow-profiles-overlay.ts";
import { CandleCanvas } from "./renderer-host.tsx";
import { ScriptPanel, type ScriptRequest } from "./script-panel.tsx";
import type { ScriptRunner } from "./script-runner.ts";
import type {
  CandleRenderer,
  CandleRendererFactory,
  ChartMarker,
  ChartStudies,
  DisplayCandle,
  ExpectedMoveCone,
  GammaLevelsOverlay,
  OrderflowProfilesOverlay,
  OrderflowProfilesSelection,
  ScriptLayer,
  SeriesPane,
} from "./types.ts";
import { VERTEX_STUDIES } from "./vertex-studies.ts";
import { studiesForVolume, VOLUME_NOTES, volumeCoverage } from "./volume.ts";
import {
  CHART_TYPES,
  type ChartType,
  DRAWING_TOOLS,
  type Drawing,
  type DrawingTool,
  describeDrawing,
  drawingsStorageKey,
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
  const [drawings, setDrawings] = useState<readonly Drawing[]>(() =>
    parseDrawings(storage?.getItem(key) ?? null)
  );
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
    setDrawings(parseDrawings(storage?.getItem(key) ?? null));
    return;
  }, [key, storage]);
  const save = useCallback(
    (next: readonly Drawing[]) => {
      try {
        storage?.setItem(key, JSON.stringify(next));
      } catch {
        setStatus("Drawings could not be saved in this browser.");
      }
      return next;
    },
    [key, storage]
  );
  const onChange = useCallback(
    (drawing: Drawing) =>
      setDrawings((current) => save(upsertDrawing(current, drawing))),
    [save]
  );
  useEffect(() => {
    renderer?.setChartType?.(chartType);
    return;
  }, [renderer, chartType]);
  useEffect(() => {
    renderer?.setDrawings?.(drawings, onChange);
    return;
  }, [renderer, drawings, onChange]);
  useEffect(() => {
    renderer?.onCrosshair?.(setHover);
    return;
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
      setDrawings((current) => applyDrawingCommand(current, command));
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
    setDrawings((current) => applyDrawingCommand(current, command));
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
  const rows = dataWindowRows(
    values[index],
    index > 0 ? values[index - 1]?.close : undefined,
    pricePrecision
  );
  const startDrawing = (tool: DrawingTool) => {
    if (renderer?.startDrawing === undefined) return;
    renderer.startDrawing(
      tool,
      tool === "text" ? noteText || "Note" : "",
      onChange
    );
    setStatus(
      `Click on the chart to place the ${DRAWING_TOOLS.find((entry) => entry.id === tool)?.label.toLowerCase()}.`
    );
  };
  const remove = (id: string) =>
    setDrawings((current) =>
      save(current.filter((drawing) => drawing.id !== id))
    );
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
  return (
    <div className="space-y-2" data-chart-workstation="">
      <div
        aria-label="Chart tools"
        className="flex flex-wrap items-center gap-1.5 px-3 sm:px-4"
        role="toolbar"
      >
        <div className="flex h-7 items-center gap-1.5 text-muted-foreground text-xs">
          <span>Chart type</span>
          <TerminalSelect
            ariaLabel="Chart type"
            className="min-w-28"
            onChange={(value) => setChartType(value as ChartType)}
            options={CHART_TYPES.map((type) => ({
              label: type.label,
              value: type.id,
            }))}
            size="compact"
            triggerDataAttrs={{ "data-chart-type": "" }}
            value={chartType}
          />
        </div>
        {DRAWING_TOOLS.map((tool) => (
          <button
            className={BUTTON}
            data-drawing-tool={tool.id}
            disabled={renderer === null}
            key={tool.id}
            onClick={() => startDrawing(tool.id)}
            type="button"
          >
            {tool.label}
          </button>
        ))}
        <label className="flex h-7 items-center gap-1.5 text-muted-foreground text-xs">
          Note text
          <input
            className={`${CHART_FIELD} w-28`}
            maxLength={80}
            onChange={(event) => setNoteText(event.target.value)}
            value={noteText}
          />
        </label>
        <button
          className={BUTTON}
          data-chart-screenshot=""
          disabled={renderer === null}
          onClick={screenshot}
          type="button"
        >
          Screenshot (PNG)
        </button>
        {drawings.some(isQuantDrawing) ? (
          <button
            className={BUTTON}
            data-clear-quant=""
            onClick={clearQuantDrawings}
            type="button"
          >
            Clear Quant's drawings
          </button>
        ) : null}
      </div>
      <p
        aria-live="polite"
        className={
          status === ""
            ? "sr-only"
            : "px-3 text-muted-foreground text-xs sm:px-4"
        }
      >
        {status}
      </p>
      <div className="space-y-3" data-chart-layout="full-bleed">
        {/* KLineCharts sends no crosshair event on leave: reset the data window here (mouse and pen). */}
        <div
          className="w-full min-w-0"
          onPointerLeave={(event) => {
            // A touch lifts with pointerleave while KLineCharts keeps the tapped bar.
            if (event.pointerType !== "touch") setHover(null);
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
            <h3 className="font-semibold" id="vx-object-tree">
              Object tree
            </h3>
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
