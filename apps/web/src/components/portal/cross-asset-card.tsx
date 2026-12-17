"use client";

import {
  type ApiClient,
  type CrossAssetInput,
  type CrossAssetOutput,
  createApiClient,
} from "@darkfactory/api";
import { Button } from "@darkfactory/ui";
import { RotateCcw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import { isOperatorAccessDenied } from "./agent-ops-client.tsx";

// Cross-asset readouts card (crossAsset.get) on the markets page: six @figuringoutmoney signals
// (#7 #9 #10 #11 #12 #13) computed from stored daily series, each with its research grade and the
// newest date of its inputs. Read only: nothing here creates or routes an order.

export interface CrossAssetGateway {
  readonly get: () => Promise<CrossAssetOutput>;
}

export const createBrowserCrossAssetGateway = (): CrossAssetGateway => {
  let client: ApiClient | undefined;
  return Object.freeze({
    get: () => {
      client ??= createApiClient({ baseUrl: window.location.origin });
      return client.crossAsset.get({});
    },
  });
};

export const CROSS_ASSET_REFRESH_MS = 300_000;

type State =
  | Readonly<{ type: "loading" }>
  | Readonly<{ type: "forbidden" }>
  | Readonly<{ type: "error"; message: string }>
  | Readonly<{ type: "ready"; data: CrossAssetOutput; refreshError?: string }>;

const errorMessage = (error: unknown): string => {
  const message =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "message")
      : undefined;
  return typeof message === "string" && message.trim() !== ""
    ? message.trim()
    : "Request failed.";
};

// A null value appears only where the readout says why (an unavailable readout shows its reason
// instead of these texts), so each helper takes the named state to show for null.
const NOT_COMPUTED = "not computed";
const fixed = (value: number | null, missing = NOT_COMPUTED): string =>
  value === null ? missing : value.toFixed(2);
const signedPct = (value: number | null, missing = NOT_COMPUTED): string =>
  value === null ? missing : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
const yesNo = (value: boolean | null): string =>
  value === null ? NOT_COMPUTED : value ? "yes" : "no";

/** The oldest newest-date of a readout's inputs ("data to"). */
const dataTo = (inputs: readonly CrossAssetInput[]): string => {
  const dates = inputs
    .map((input) => input.lastDate)
    .filter((date): date is string => date !== null)
    .sort();
  return dates[0] ?? "no data";
};

type Readout = Readonly<{
  grade: string;
  inputs: CrossAssetInput[];
  reason: string | null;
  stale: boolean;
  status: "ok" | "insufficient_data";
}>;

const Row = ({
  id,
  readout,
  title,
  value,
  detail,
}: Readonly<{
  id: string;
  readout: Readout;
  title: string;
  value: ReactNode;
  detail: ReactNode;
}>) => (
  <li
    className="space-y-1 border-b py-3 last:border-b-0"
    data-cross-asset-row={id}
    data-cross-asset-status={readout.status}
  >
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="font-medium text-sm">{title}</h3>
      <span className="font-semibold tabular-nums">
        {readout.status === "ok" ? value : NOT_COMPUTED}
      </span>
    </div>
    <p className="wrap-anywhere text-sm">
      {readout.status === "ok" ? detail : readout.reason}
    </p>
    <p className="text-muted-foreground text-xs">
      Data to {dataTo(readout.inputs)}
      {readout.stale ? " · stale" : ""} · research grade: {readout.grade}
    </p>
  </li>
);

const Readouts = ({ data }: Readonly<{ data: CrossAssetOutput }>) => {
  const { btcGold, hgxPeak, kwebDxy, spxDbc, spxHgx, usoScan } = data;
  const lowest = usoScan.rows
    .filter((row) => row.correlation !== null)
    .slice(0, 3)
    .map((row) => `${row.id} ${fixed(row.correlation)}`)
    .join(", ");
  return (
    <ul>
      <Row
        detail={
          <>
            Week of {btcGold.week}:{" "}
            {btcGold.side === "above" ? "above 0" : "below 0"}
            {btcGold.cross === null ? "" : `, crossed ${btcGold.cross}`}
            {btcGold.lastDownCross === null
              ? ""
              : `. Down-cross week of ${btcGold.lastDownCross.week}, BTC low ${fixed(
                  btcGold.lastDownCross.btcLow
                )}: ${btcGold.lastDownCross.lowBroken ? "broken" : "not broken"}`}
          </>
        }
        id="btc-gold"
        readout={btcGold}
        title="#7 BTC / gold ROC(4)"
        value={signedPct(btcGold.roc4)}
      />
      <Row
        detail={
          (spxHgx.weeksBelowZero ?? 0) > 0
            ? `Week of ${spxHgx.week}: below 0 for ${spxHgx.weeksBelowZero} weeks`
            : `Week of ${spxHgx.week}: at or above 0`
        }
        id="spx-hgx"
        readout={spxHgx}
        title="#9 SPX / HGX 10-week correlation"
        value={fixed(spxHgx.correlation)}
      />
      <Row
        detail={`HGX peak ${hgxPeak.peakDate}: HGX ${signedPct(
          hgxPeak.hgxChangePct
        )}, SPX ${signedPct(hgxPeak.spxChangePct)}`}
        id="hgx-peak"
        readout={hgxPeak}
        title="#10 HGX peak divergence"
        value={`${hgxPeak.tradingDaysSincePeak ?? 0} trading days`}
      />
      <Row
        detail={`${usoScan.date}: lowest ${lowest === "" ? "none: no ETF has 20 shared dates" : lowest}`}
        id="uso-scan"
        readout={usoScan}
        title="#11 USO 20-day correlation scan"
        value={`${usoScan.flaggedCount ?? 0} of ${usoScan.rows.length} at -0.75 or lower`}
      />
      <Row
        detail={`${kwebDxy.date}: setup: ${yesNo(kwebDxy.setup)} (KWEB new low ${yesNo(
          kwebDxy.kwebNewLow
        )}, KWEB reversal ${yesNo(kwebDxy.kwebBullishReversal)}, DXY down ${yesNo(
          kwebDxy.dxyDown
        )}, DXY near 20-day high ${yesNo(kwebDxy.dxyStretched)}); 60-day correlation ${fixed(
          kwebDxy.correlation60,
          "not computed (zero variance)"
        )}; DXY 20-day ${signedPct(kwebDxy.dxyChange20Pct)}`}
        id="kweb-dxy"
        readout={kwebDxy}
        title="#12 KWEB / DXY 20-day correlation"
        value={fixed(kwebDxy.correlation20, "not computed (zero variance)")}
      />
      <Row
        detail={`Week of ${spxDbc.week}: ${
          spxDbc.side === "above" ? "above" : "below"
        } the line; 52-week change ${signedPct(
          spxDbc.change52wPct,
          "not computed (no week 52 weeks earlier)"
        )}`}
        id="spx-dbc"
        readout={spxDbc}
        title="#13 SPX / DBC vs 2012-2021 line"
        value={signedPct(spxDbc.distancePct)}
      />
    </ul>
  );
};

const Shell = ({ children }: Readonly<{ children: ReactNode }>) => (
  <section
    aria-labelledby="cross-asset-title"
    className="space-y-3 rounded-lg border bg-card p-4 shadow-sm"
  >
    <h2 className="font-heading font-semibold text-lg" id="cross-asset-title">
      Cross-asset readouts
    </h2>
    {children}
  </section>
);

export const CrossAssetCard = ({
  gateway: supplied,
}: Readonly<{ gateway?: CrossAssetGateway }>) => {
  const [gateway] = useState(
    () => supplied ?? createBrowserCrossAssetGateway()
  );
  const [state, setState] = useState<State>({ type: "loading" });
  const load = useCallback(async () => {
    try {
      const data = await gateway.get();
      return setState({ data, type: "ready" });
    } catch (error) {
      return setState((previous) => {
        if (isOperatorAccessDenied(error)) return { type: "forbidden" };
        const message = errorMessage(error);
        return previous.type === "ready"
          ? { data: previous.data, refreshError: message, type: "ready" }
          : { message, type: "error" };
      });
    }
  }, [gateway]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), CROSS_ASSET_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  if (state.type === "loading")
    return (
      <Shell>
        <p
          aria-busy="true"
          className="text-muted-foreground text-sm"
          role="status"
        >
          Loading cross-asset readouts…
        </p>
      </Shell>
    );
  if (state.type === "forbidden")
    return (
      <Shell>
        <p className="text-muted-foreground text-sm" role="status">
          Operator access required.
        </p>
      </Shell>
    );
  if (state.type === "error")
    return (
      <Shell>
        <p className="text-sm" role="alert">
          Cross-asset readouts did not load: {state.message}
        </p>
        <Button onClick={() => void load()} variant="outline">
          <RotateCcw aria-hidden="true" className="size-4" />
          Retry now
        </Button>
      </Shell>
    );
  return (
    <Shell>
      {state.refreshError === undefined ? null : (
        <p className="text-destructive text-sm" role="alert">
          Refresh failed; showing the last loaded data. {state.refreshError}
        </p>
      )}
      <Readouts data={state.data} />
      <p className="text-muted-foreground text-xs">
        {state.data.researchOnlyNote} Computed for {state.data.asOf} from stored
        daily closes (Yahoo); weeks run Monday to Sunday.
      </p>
    </Shell>
  );
};
