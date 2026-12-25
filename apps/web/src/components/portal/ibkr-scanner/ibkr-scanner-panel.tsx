"use client";

import {
  IBKR_SCANNER_PRESET_INFO,
  IBKR_SCANNER_PRESETS,
  type IbkrScannerItem,
  type IbkrScannerOutput,
  type IbkrScannerPreset,
  type PickListImportInput,
  type PickListOutput,
  scannerPickList,
  scannerThemes,
  withScanSectors,
} from "@darkfactory/api";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatusBadge,
  type StatusBadgeProps,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import { Radar, Save } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { formatScreenTime } from "../../../features/research-screen/view-model.ts";
import { describeApiFailure } from "../api-failure.ts";
import { describePickListFailure } from "../pick-lists/pick-lists-client.ts";
import { SegmentedPills } from "../portal-controls.tsx";
import {
  createBrowserIbkrScannerGateway,
  type IbkrScannerGateway,
} from "./ibkr-scanner-client.ts";

/** The stored research-screen result of one symbol. */
export type IbkrScannerReport = Readonly<{
  label: string;
  score: string;
  tone: StatusBadgeProps["status"];
}>;

export interface IbkrScannerPanelProps {
  readonly gateway?: IbkrScannerGateway;
  readonly onSaved?: (list: PickListOutput) => void;
  /** Research-screen rows by symbol; when given, the table shows the row of each name. */
  readonly reports?: ReadonlyMap<string, IbkrScannerReport>;
  /** Stores the scan as a pick list (pickLists.import); without it there is no save control. */
  readonly save?: (input: PickListImportInput) => Promise<PickListOutput>;
}

type ScanResult = Readonly<{
  items: readonly IbkrScannerItem[];
  scan: IbkrScannerOutput;
  /** Why the stored sectors were not read; null when they were, or while they load. */
  sectorError: string | null;
  sectorsLoading: boolean;
}>;

type ScanState =
  | Readonly<{ type: "idle" }>
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; result: ScanResult }>;

type SaveState =
  | Readonly<{ type: "idle" }>
  | Readonly<{ type: "saving" }>
  | Readonly<{ type: "done"; message: string }>
  | Readonly<{ type: "error"; message: string }>;

const failureText = (error: unknown): string => {
  const failure = describeApiFailure(error);
  return failure.kind === "forbidden"
    ? "Operator access required."
    : `${failure.code}: ${failure.message}`;
};

const countOfNames = (count: number): string =>
  `${count} ${count === 1 ? "name" : "names"}`;

/** What a cell shows for a sector or industry that neither IBKR nor the stored scan gave. */
const missingText = (
  { sectorError, sectorsLoading }: ScanResult,
  field: "industry" | "sector"
): string => {
  if (sectorsLoading) return `Reading ${field}`;
  return sectorError === null
    ? `No stored ${field}`
    : `Stored ${field} not read`;
};

const Themes = ({ result }: Readonly<{ result: ScanResult }>) => (
  <ul aria-label="Themes" className="flex flex-wrap gap-2">
    {scannerThemes(result.items).map(({ sector, symbols }) => (
      <li
        className="max-w-full rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-sm"
        key={sector ?? ""}
      >
        <span className={sector === null ? "text-muted-foreground" : ""}>
          {sector ?? missingText(result, "sector")}
        </span>{" "}
        <span className="font-mono tabular-nums">{symbols.length}</span>
        <span className="block font-mono text-muted-foreground text-xs">
          {symbols.join(" ")}
        </span>
      </li>
    ))}
  </ul>
);

const ReportCell = ({
  report,
}: Readonly<{ report: IbkrScannerReport | undefined }>) => (
  <TableCell>
    {report === undefined ? (
      <span className="text-muted-foreground">No report</span>
    ) : (
      <span className="inline-flex items-center gap-2">
        <StatusBadge status={report.tone}>{report.label}</StatusBadge>
        <span className="tabular-nums">Score {report.score}</span>
      </span>
    )}
  </TableCell>
);

const ScanTable = ({
  reports,
  result,
}: Readonly<{
  reports: IbkrScannerPanelProps["reports"];
  result: ScanResult;
}>) => (
  <Table>
    <TableCaption className="sr-only">
      {`IBKR scan: ${IBKR_SCANNER_PRESET_INFO[result.scan.preset].label}`}
    </TableCaption>
    <TableHeader>
      <TableRow>
        <TableHead className="text-right" scope="col">
          Rank
        </TableHead>
        <TableHead scope="col">Symbol</TableHead>
        {reports === undefined ? null : (
          <TableHead scope="col">Research screen</TableHead>
        )}
        <TableHead scope="col">Sector</TableHead>
        <TableHead scope="col">Industry</TableHead>
        <TableHead scope="col">Exchange</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {result.items.map((item) => (
        <TableRow key={item.symbol}>
          <TableCell className="text-right tabular-nums">{item.rank}</TableCell>
          <TableHead
            className="h-auto whitespace-normal font-medium font-mono"
            scope="row"
          >
            {item.symbol}
          </TableHead>
          {reports === undefined ? null : (
            <ReportCell report={reports.get(item.symbol)} />
          )}
          <TableCell>{item.sector ?? missingText(result, "sector")}</TableCell>
          <TableCell>
            {item.industry ?? missingText(result, "industry")}
          </TableCell>
          <TableCell>{item.exchange ?? "Not sent by IBKR"}</TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

const ScanFacts = ({ result }: Readonly<{ result: ScanResult }>) => {
  const { scan, sectorError, sectorsLoading } = result;
  const { label } = IBKR_SCANNER_PRESET_INFO[scan.preset];
  return (
    <p className="text-muted-foreground text-xs" role="status">
      {label}: {countOfNames(scan.items.length)} at{" "}
      {formatScreenTime(new Date(scan.asOf))}. Price above{" "}
      {scan.filters.minPrice} USD, volume above{" "}
      {scan.filters.minVolume.toLocaleString("en-US")}.
      {sectorsLoading ? " Reading stored sectors." : ""}
      {sectorError === null
        ? ""
        : ` Stored sectors were not read (${sectorError}).`}
    </p>
  );
};

/** One scan: its cause when it did not run, else its facts, themes and names. */
const ScanResultView = ({
  reports,
  result,
  saveControl,
}: Readonly<{
  reports: IbkrScannerPanelProps["reports"];
  result: ScanResult;
  saveControl: ReactNode;
}>) => {
  if (result.scan.error !== null)
    return (
      <p className="text-destructive text-sm" role="alert">
        The scan did not run: {result.scan.error}
      </p>
    );
  if (result.items.length === 0)
    return (
      <>
        <ScanFacts result={result} />
        <p className="text-muted-foreground text-sm">
          IBKR ranked no name for this scan.
        </p>
      </>
    );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ScanFacts result={result} />
        {saveControl}
      </div>
      <Themes result={result} />
      <ScanTable reports={reports} result={result} />
    </>
  );
};

/**
 * Finds names with an IBKR market scan: one factor preset, the names it ranks, their sectors
 * (themes), and on demand a dated pick list. Nothing runs before the click, and nothing here is a
 * signal or an order.
 */
export const IbkrScannerPanel = ({
  gateway: supplied,
  onSaved,
  reports,
  save,
}: IbkrScannerPanelProps) => {
  const [gateway] = useState(
    () => supplied ?? createBrowserIbkrScannerGateway()
  );
  const [preset, setPreset] = useState<IbkrScannerPreset>(
    IBKR_SCANNER_PRESETS[0]
  );
  const [state, setState] = useState<ScanState>({ type: "idle" });
  const [saved, setSaved] = useState<SaveState>({ type: "idle" });
  const info = IBKR_SCANNER_PRESET_INFO[preset];
  // One scan at a time: the button is disabled while it loads. Only the sector read of an older
  // scan can end after a newer one started.
  const latest = useRef(0);

  const readSectors = async (scan: IbkrScannerOutput) => {
    latest.current += 1;
    const request = latest.current;
    const show = (
      items: readonly IbkrScannerItem[],
      sectorError: string | null,
      sectorsLoading: boolean
    ) => {
      if (request === latest.current)
        setState({
          result: { items, scan, sectorError, sectorsLoading },
          type: "ready",
        });
    };
    if (scan.items.length === 0) return show(scan.items, null, false);
    show(scan.items, null, true);
    try {
      const { items } = await gateway.sectors(
        scan.items.map((item) => item.symbol)
      );
      return show(withScanSectors(scan.items, items), null, false);
    } catch (error) {
      return show(scan.items, failureText(error), false);
    }
  };

  const run = async () => {
    latest.current += 1;
    setState({ type: "loading" });
    setSaved({ type: "idle" });
    try {
      return await readSectors(await gateway.scan(preset));
    } catch (error) {
      return setState({ message: failureText(error), type: "error" });
    }
  };

  const result = state.type === "ready" ? state.result : null;
  const list =
    result === null || result.sectorsLoading
      ? null
      : scannerPickList(result.scan, result.items);
  const input = list?.input ?? null;

  const saveList = async (
    store: NonNullable<IbkrScannerPanelProps["save"]>,
    snapshot: PickListImportInput,
    skipped: readonly string[]
  ) => {
    setSaved({ type: "saving" });
    try {
      const stored = await store(snapshot);
      setSaved({
        message: `Saved ${countOfNames(stored.latest.members.length)} to "${stored.name}" as of ${stored.latest.asOf}.${skipped.length === 0 ? "" : ` Not saved, the symbol is too long for a pick list: ${skipped.join(", ")}.`}`,
        type: "done",
      });
      return onSaved?.(stored);
    } catch (error) {
      return setSaved({
        message: describePickListFailure(error),
        type: "error",
      });
    }
  };

  return (
    <Card aria-label="IBKR scanner" role="region">
      <CardHeader>
        <CardTitle headingLevel={2}>IBKR scanner</CardTitle>
        <CardDescription>
          The US names IBKR ranks highest for one factor. For discovery only: a
          rank is not a signal.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SegmentedPills
          ariaLabel="Scan factor"
          onChange={setPreset}
          options={IBKR_SCANNER_PRESETS.map((id) => ({
            label: IBKR_SCANNER_PRESET_INFO[id].label,
            value: id,
          }))}
          value={preset}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            <span className="font-medium">{info.factor}.</span>{" "}
            {info.description}
          </p>
          <Button
            disabled={saved.type === "saving"}
            loading={state.type === "loading"}
            loadingLabel="Scanning"
            onClick={() => void run()}
            type="button"
          >
            <Radar aria-hidden="true" className="size-4" />
            Run scan
          </Button>
        </div>
        {state.type === "error" ? (
          <p className="text-destructive text-sm" role="alert">
            The scan was not read. {state.message}
          </p>
        ) : null}
        {saved.type === "error" ? (
          <p className="text-destructive text-sm" role="alert">
            {saved.message}
          </p>
        ) : null}
        {saved.type === "done" ? (
          <p className="text-sm" role="status">
            {saved.message}
          </p>
        ) : null}
        {result === null ? null : (
          <ScanResultView
            reports={reports}
            result={result}
            saveControl={
              save === undefined ? null : (
                <Button
                  disabled={input === null}
                  loading={saved.type === "saving"}
                  loadingLabel="Saving"
                  onClick={
                    list === null || input === null
                      ? undefined
                      : () => void saveList(save, input, list.skipped)
                  }
                  type="button"
                  variant="secondary"
                >
                  <Save aria-hidden="true" className="size-4" />
                  Save as pick list
                </Button>
              )
            }
          />
        )}
      </CardContent>
    </Card>
  );
};
