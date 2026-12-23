import type {
  OpenbbCompanyFundamentalRow,
  OpenbbFomcDotPlotRow,
  OpenbbFomcStatementRow,
  OpenbbFtdRow,
  OpenbbSecEquityCatalystRow,
  OpenbbSecForensicSectionRow,
  OpenbbShortInterestRow,
  OpenbbShortVolumeRow,
} from "@darkfactory/db/server";
import {
  OPENBB_NO_SHARES_RESEARCH_NOTE,
  type OpenbbFomcDiffOutput,
  type OpenbbIpoLockupCalendarOutput,
  type OpenbbSecForensicDiffOutput,
  type OpenbbShortSqueezeDilutionOutput,
} from "./contracts/openbb-catalysts.ts";

// Pure deterministic analyzers for free primary-source research catalysts:
//   1. FOMC statement diff & SEP dot-plot shift (#68)
//   2. SEC 10-K / 10-Q forensic red-flag diff (#63)
//   3. IPO lockup & secondary/ATM catalyst calendar (#71)
//   4. Short-squeeze & dilution overhang scorer (#70)
// Research context only; nothing here opens share positions or places orders.

const MAX_DIFF_SENTENCES = 25;

const HAWKISH_TERMS: readonly RegExp[] = [
  /\belevated inflation\b/giu,
  /\binflation remains (?:somewhat )?elevated\b/giu,
  /\bupside (?:inflation )?risks?\b/giu,
  /\bheightened vigilance\b/giu,
  /\btighten(?:ing|ed)?\b/giu,
  /\brestrictive\b/giu,
  /\bstalled\b/giu,
  /\bfurther (?:policy )?firming\b/giu,
  /\bhigher for longer\b/giu,
];

const DOVISH_TERMS: readonly RegExp[] = [
  /\bdisinflation\b/giu,
  /\bprogress toward\b/giu,
  /\beased\b/giu,
  /\bcooling\b/giu,
  /\bmoderated\b/giu,
  /\bdownside risks? to (?:the )?(?:employment|labor)\b/giu,
  /\broughly in balance\b/giu,
  /\baccommodative\b/giu,
  /\blower the target range\b/giu,
];

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

const splitSentences = (text: string): string[] =>
  text
    .replace(/\r\n/gu, "\n")
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((segment) => segment.replace(/\s+/gu, " ").trim())
    .filter((segment) => segment.length >= 12);

const diffSentences = (
  currentText: string,
  previousText: string
): Readonly<{
  added: string[];
  removed: string[];
  unchangedCount: number;
}> => {
  const curr = splitSentences(currentText);
  const prev = splitSentences(previousText);
  const currSet = new Set(curr);
  const prevSet = new Set(prev);

  const added: string[] = [];
  let unchangedCount = 0;
  for (const sentence of curr) {
    if (prevSet.has(sentence)) {
      unchangedCount += 1;
    } else if (added.length < MAX_DIFF_SENTENCES) {
      added.push(sentence);
    }
  }
  const removed: string[] = [];
  for (const sentence of prev) {
    if (!currSet.has(sentence) && removed.length < MAX_DIFF_SENTENCES) {
      removed.push(sentence);
    }
  }
  return { added, removed, unchangedCount };
};

const countPatterns = (text: string, patterns: readonly RegExp[]): number => {
  let total = 0;
  for (const pattern of patterns) {
    const matches = text.match(pattern);
    if (matches !== null) total += matches.length;
  }
  return total;
};

const daysBetweenIso = (fromIso: string, toIso: string): number => {
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((toMs - fromMs) / 86_400_000);
};

// ── 1. FOMC Statement Diff & SEP Dot-Plot Shift ────────────────────────────

export const computeFomcDiff = (
  statements: readonly OpenbbFomcStatementRow[],
  dotPlotRows: readonly OpenbbFomcDotPlotRow[],
  options: Readonly<{
    meetingDate?: string | undefined;
    compareMeetingDate?: string | undefined;
  }> = {}
): OpenbbFomcDiffOutput => {
  const sortedStatements = [...statements].sort((a, b) =>
    b.meetingDate.localeCompare(a.meetingDate)
  );
  const availableMeetings = sortedStatements.map((row) => row.meetingDate);

  const currentIdx =
    options.meetingDate === undefined
      ? 0
      : sortedStatements.findIndex(
          (row) => row.meetingDate === options.meetingDate
        );
  const current = currentIdx >= 0 ? sortedStatements[currentIdx] : undefined;

  let previous: OpenbbFomcStatementRow | undefined;
  if (current !== undefined) {
    previous =
      options.compareMeetingDate === undefined
        ? sortedStatements[currentIdx + 1]
        : sortedStatements.find(
            (row) => row.meetingDate === options.compareMeetingDate
          );
  }

  let statementDiff: OpenbbFomcDiffOutput["statementDiff"] = null;
  if (current !== undefined) {
    const currentHawk = countPatterns(current.bodyText, HAWKISH_TERMS);
    const currentDove = countPatterns(current.bodyText, DOVISH_TERMS);
    const prevHawk =
      previous === undefined
        ? 0
        : countPatterns(previous.bodyText, HAWKISH_TERMS);
    const prevDove =
      previous === undefined
        ? 0
        : countPatterns(previous.bodyText, DOVISH_TERMS);

    const diff =
      previous === undefined
        ? { added: [], removed: [], unchangedCount: 0 }
        : diffSentences(current.bodyText, previous.bodyText);

    const hawkishHitsDelta =
      previous === undefined ? 0 : currentHawk - prevHawk;
    const dovishHitsDelta = previous === undefined ? 0 : currentDove - prevDove;
    const toneScoreDelta = hawkishHitsDelta - dovishHitsDelta;
    const toneShift =
      toneScoreDelta > 0
        ? "hawkish"
        : toneScoreDelta < 0
          ? "dovish"
          : "neutral";

    const targetRateCurrent =
      current.targetRateLow !== null && current.targetRateHigh !== null
        ? { high: current.targetRateHigh, low: current.targetRateLow }
        : null;
    const targetRatePrevious =
      previous !== undefined &&
      previous.targetRateLow !== null &&
      previous.targetRateHigh !== null
        ? { high: previous.targetRateHigh, low: previous.targetRateLow }
        : null;

    const targetRateChangeBps =
      targetRateCurrent !== null && targetRatePrevious !== null
        ? round2(
            ((targetRateCurrent.low + targetRateCurrent.high) / 2 -
              (targetRatePrevious.low + targetRatePrevious.high) / 2) *
              100
          )
        : null;

    statementDiff = {
      addedSentences: diff.added,
      currentMeetingDate: current.meetingDate,
      currentSourceUrl: current.sourceUrl,
      currentTitle: current.title,
      currentWordCount: current.wordCount,
      dovishHitsDelta,
      hawkishHitsDelta,
      previousMeetingDate: previous?.meetingDate ?? null,
      previousSourceUrl: previous?.sourceUrl ?? null,
      previousTitle: previous?.title ?? null,
      previousWordCount: previous?.wordCount ?? null,
      removedSentences: diff.removed,
      targetRateChangeBps,
      targetRateCurrent,
      targetRatePrevious,
      toneScoreDelta,
      toneShift,
      unchangedCount: diff.unchangedCount,
      wordCountDelta:
        previous === undefined ? null : current.wordCount - previous.wordCount,
    };
  }

  // Group SEP dot-plot rows by meetingDate descending
  const sepByDate = new Map<string, OpenbbFomcDotPlotRow[]>();
  for (const row of dotPlotRows) {
    const list = sepByDate.get(row.meetingDate) ?? [];
    list.push(row);
    sepByDate.set(row.meetingDate, list);
  }
  const sepDates = [...sepByDate.keys()].sort((a, b) => b.localeCompare(a));

  let dotPlotShift: OpenbbFomcDiffOutput["dotPlotShift"] = null;
  const currSepDate =
    options.meetingDate === undefined
      ? (sepDates[0] ?? null)
      : (sepDates.find((day) => day <= (options.meetingDate as string)) ??
        null);
  if (currSepDate !== null) {
    const prevSepDate =
      options.compareMeetingDate === undefined
        ? (sepDates.find((day) => day < currSepDate) ?? null)
        : (sepDates.find(
            (day) =>
              day <= (options.compareMeetingDate as string) && day < currSepDate
          ) ?? null);
    const currRows = sepByDate.get(currSepDate) as OpenbbFomcDotPlotRow[];
    const prevRows =
      prevSepDate === null
        ? []
        : (sepByDate.get(prevSepDate) as OpenbbFomcDotPlotRow[]);
    const prevMap = new Map<string, OpenbbFomcDotPlotRow>();
    for (const row of prevRows) {
      prevMap.set(`${row.variable}|${row.horizon}`, row);
    }

    const shifts = currRows
      .map((row) => {
        const prior = prevMap.get(`${row.variable}|${row.horizon}`);
        const deltaBps =
          prior === undefined
            ? null
            : round2((row.median - prior.median) * 100);
        return {
          currentMedian: row.median,
          currentRangeHigh: row.rangeHigh,
          currentRangeLow: row.rangeLow,
          deltaBps,
          horizon: row.horizon,
          previousMedian: prior?.median ?? null,
          variable: row.variable,
        };
      })
      .sort(
        (a, b) =>
          a.variable.localeCompare(b.variable) ||
          a.horizon.localeCompare(b.horizon)
      );

    const fedFundsDeltas = shifts
      .filter(
        (item) => item.variable === "fed_funds_rate" && item.deltaBps !== null
      )
      .map((item) => item.deltaBps as number);
    const avgFedFundsShiftBps =
      fedFundsDeltas.length > 0
        ? round2(
            fedFundsDeltas.reduce((sum, val) => sum + val, 0) /
              fedFundsDeltas.length
          )
        : null;

    let stance:
      | "hawkish_shift"
      | "dovish_shift"
      | "unchanged"
      | "insufficient_data";
    if (avgFedFundsShiftBps === null) {
      stance = "insufficient_data";
    } else if (avgFedFundsShiftBps >= 5) {
      stance = "hawkish_shift";
    } else if (avgFedFundsShiftBps <= -5) {
      stance = "dovish_shift";
    } else {
      stance = "unchanged";
    }

    dotPlotShift = {
      avgFedFundsShiftBps,
      currentMeetingDate: currSepDate,
      currentSourceUrl: (currRows[0] as OpenbbFomcDotPlotRow).sourceUrl,
      previousMeetingDate: prevSepDate,
      previousSourceUrl: prevRows[0]?.sourceUrl ?? null,
      shifts,
      stance,
    };
  }

  return {
    availableMeetings,
    dotPlotShift,
    note:
      statementDiff === null && dotPlotShift === null
        ? "No FOMC statements or SEP dot-plot tables ingested yet; run fed-fomc-text."
        : "Derived deterministically from public federalreserve.gov FOMC statements and SEP HTML tables (research only).",
    researchOnly: true,
    statementDiff,
  };
};

// ── 2. SEC 10-K / 10-Q Forensic Red-Flag Diff ──────────────────────────────

const RED_FLAG_FIELDS = [
  {
    category: "going_concern",
    field: "goingConcernHits",
    label: "Going concern / substantial doubt",
    weight: 30,
  },
  {
    category: "material_weakness",
    field: "materialWeaknessHits",
    label: "Material weakness in internal controls",
    weight: 22,
  },
  {
    category: "restatement",
    field: "restatementHits",
    label: "Financial restatement / non-reliance",
    weight: 25,
  },
  {
    category: "auditor_change",
    field: "auditorChangeHits",
    label: "Auditor dismissal or resignation",
    weight: 18,
  },
  {
    category: "sec_inquiry",
    field: "secInquiryHits",
    label: "SEC/DOJ subpoena or enforcement inquiry",
    weight: 20,
  },
  {
    category: "liquidity_stress",
    field: "liquidityStressHits",
    label: "Covenant breach / default / forbearance",
    weight: 18,
  },
  {
    category: "related_party",
    field: "relatedPartyHits",
    label: "Related-party / VIE disclosure",
    weight: 8,
  },
  {
    category: "off_balance_sheet",
    field: "offBalanceSheetHits",
    label: "Off-balance-sheet / unconsolidated entity",
    weight: 8,
  },
] as const;

const computeForensicQuantChecks = (
  fundamentals: readonly OpenbbCompanyFundamentalRow[]
): OpenbbSecForensicDiffOutput["quantitativeChecks"] => {
  // Prefer annual 10-K rows when available, else newest period rows.
  const annual = fundamentals.filter((row) => row.formType === "10-K");
  const pool = annual.length > 0 ? annual : fundamentals;
  const byPeriod = new Map<string, Map<string, number>>();
  for (const row of pool) {
    const bucket = byPeriod.get(row.periodEnd) ?? new Map<string, number>();
    bucket.set(row.metric, row.value);
    byPeriod.set(row.periodEnd, bucket);
  }
  const periods = [...byPeriod.keys()].sort((a, b) => b.localeCompare(a));
  const latestPeriod = periods[0] ?? null;
  const latest = latestPeriod === null ? undefined : byPeriod.get(latestPeriod);

  const netIncome = latest?.get("net_income") ?? null;
  const operatingCashFlow = latest?.get("operating_cash_flow") ?? null;
  const totalAssets = latest?.get("total_assets") ?? null;
  const cash = latest?.get("cash_and_equivalents") ?? null;
  const debt = latest?.get("long_term_debt") ?? null;

  const accrualsRatio =
    netIncome !== null &&
    operatingCashFlow !== null &&
    totalAssets !== null &&
    totalAssets > 0
      ? round4((netIncome - operatingCashFlow) / totalAssets)
      : null;
  const accrualsFlag = accrualsRatio !== null && accrualsRatio >= 0.05;

  const cashToDebtRatio =
    cash !== null && debt !== null && debt > 0 ? round4(cash / debt) : null;

  let shareDilutionYoYPct: number | null = null;
  const latestShares = latest?.get("shares_outstanding");
  if (latestShares !== undefined && latestPeriod !== null) {
    const priorPeriod = periods.find(
      (period) =>
        period !== latestPeriod && daysBetweenIso(period, latestPeriod) >= 270
    );
    const priorShares =
      priorPeriod === undefined
        ? undefined
        : byPeriod.get(priorPeriod)?.get("shares_outstanding");
    if (priorShares !== undefined && priorShares > 0) {
      shareDilutionYoYPct = round2(
        ((latestShares - priorShares) / priorShares) * 100
      );
    }
  }

  return {
    accrualsFlag,
    accrualsRatio,
    cashToDebtRatio,
    netIncome,
    operatingCashFlow,
    periodEnd: latestPeriod,
    shareDilutionYoYPct,
    totalAssets,
  };
};

export const computeSecForensicDiff = (
  symbol: string,
  formTypeFilter: "10-K" | "10-Q" | null,
  sections: readonly OpenbbSecForensicSectionRow[],
  fundamentals: readonly OpenbbCompanyFundamentalRow[]
): OpenbbSecForensicDiffOutput => {
  const byAccession = new Map<string, OpenbbSecForensicSectionRow[]>();
  for (const row of sections) {
    const list = byAccession.get(row.accessionNumber) ?? [];
    list.push(row);
    byAccession.set(row.accessionNumber, list);
  }

  const orderedFilings = [...byAccession.entries()]
    .map(([accessionNumber, rows]) => {
      const sample = rows[0] as OpenbbSecForensicSectionRow;
      return {
        accessionNumber,
        filedOn: sample.filedOn,
        formType: sample.formType,
        reportDate: sample.reportDate,
        rows,
        sourceUrl: sample.sourceUrl,
      };
    })
    .sort(
      (a, b) =>
        b.filedOn.localeCompare(a.filedOn) ||
        b.accessionNumber.localeCompare(a.accessionNumber)
    );

  const current = orderedFilings[0] ?? null;
  const previous =
    current === null
      ? null
      : (orderedFilings.find(
          (item) =>
            item.accessionNumber !== current.accessionNumber &&
            item.formType === current.formType
        ) ??
        orderedFilings[1] ??
        null);

  const quant = computeForensicQuantChecks(fundamentals);
  const redFlags: OpenbbSecForensicDiffOutput["redFlags"] = [];
  const sectionDiffs: OpenbbSecForensicDiffOutput["sectionDiffs"] = [];
  let rawRisk = 0;

  if (current !== null) {
    const prevByKey = new Map<string, OpenbbSecForensicSectionRow>();
    if (previous !== null) {
      for (const row of previous.rows) prevByKey.set(row.sectionKey, row);
    }

    const sortedCurrent = [...current.rows].sort((a, b) =>
      a.sectionKey.localeCompare(b.sectionKey)
    );

    for (const currRow of sortedCurrent) {
      const prevRow = prevByKey.get(currRow.sectionKey);
      const contentChanged =
        prevRow === undefined
          ? false
          : currRow.sectionSha256 !== prevRow.sectionSha256;
      const wordCountDelta =
        prevRow === undefined ? null : currRow.wordCount - prevRow.wordCount;
      const wordGrowthPct =
        prevRow !== undefined &&
        prevRow.wordCount > 0 &&
        wordCountDelta !== null
          ? round2((wordCountDelta / prevRow.wordCount) * 100)
          : null;

      const sentenceDiff =
        prevRow !== undefined && contentChanged
          ? diffSentences(currRow.excerpt, prevRow.excerpt)
          : { added: [], removed: [] };

      const redFlagDeltas: OpenbbSecForensicDiffOutput["sectionDiffs"][number]["redFlagDeltas"] =
        [];
      for (const spec of RED_FLAG_FIELDS) {
        const currHits = currRow[spec.field];
        const prevHits = prevRow === undefined ? 0 : prevRow[spec.field];
        const delta = currHits - prevHits;
        if (currHits > 0 || prevHits > 0) {
          redFlagDeltas.push({
            category: spec.category,
            currentHits: currHits,
            delta,
            previousHits: prevHits,
          });
        }
        if (currHits > 0) {
          const isNew = prevRow !== undefined && prevHits === 0;
          rawRisk += isNew ? spec.weight : Math.round(spec.weight * 0.65);
          const hitText = `${currHits} hit${currHits === 1 ? "" : "s"}`;
          let detail: string;
          if (isNew) {
            detail = `NEW ${spec.label} disclosure in ${currRow.sectionKey} (${hitText}).`;
          } else if (prevRow === undefined) {
            detail = `${spec.label} present in ${currRow.sectionKey} (${hitText}, no prior section to compare).`;
          } else {
            const deltaText = delta >= 0 ? `+${delta}` : String(delta);
            detail = `${spec.label} present in ${currRow.sectionKey} (${hitText}, delta ${deltaText}).`;
          }
          redFlags.push({
            code: `${currRow.sectionKey}:${spec.category}`,
            detail,
            severity: spec.weight >= 18 ? "high" : "warning",
          });
        }
      }

      if (
        currRow.sectionKey === "risk_factors" &&
        wordGrowthPct !== null &&
        wordGrowthPct >= 15
      ) {
        rawRisk += 10;
        redFlags.push({
          code: "risk_factors:expansion",
          detail: `Item 1A Risk Factors expanded by +${wordGrowthPct}% (${wordCountDelta} words).`,
          severity: "warning",
        });
      }

      sectionDiffs.push({
        addedSentences: sentenceDiff.added,
        contentChanged,
        currentWordCount: currRow.wordCount,
        previousWordCount: prevRow?.wordCount ?? null,
        redFlagDeltas,
        removedSentences: sentenceDiff.removed,
        sectionKey: currRow.sectionKey,
        wordCountDelta,
        wordGrowthPct,
      });
    }
  }

  if (quant.accrualsFlag && quant.accrualsRatio !== null) {
    rawRisk += 15;
    redFlags.push({
      code: "xbrl:high_accruals",
      detail: `High positive Sloan accruals ratio (${quant.accrualsRatio}; net income exceeds operating cash flow by >= 5% of total assets).`,
      severity: "warning",
    });
  }
  if (quant.shareDilutionYoYPct !== null && quant.shareDilutionYoYPct >= 10) {
    rawRisk += 10;
    redFlags.push({
      code: "xbrl:share_dilution",
      detail: `Shares outstanding grew +${quant.shareDilutionYoYPct}% YoY in SEC XBRL filings.`,
      severity: "warning",
    });
  }

  const forensicRiskScore = Math.min(100, Math.max(0, Math.round(rawRisk)));
  let severity: OpenbbSecForensicDiffOutput["severity"];
  if (current === null && rawRisk === 0) {
    severity = "insufficient_data";
  } else if (forensicRiskScore >= 60) {
    severity = "high";
  } else if (forensicRiskScore >= 35) {
    severity = "elevated";
  } else if (forensicRiskScore >= 15) {
    severity = "moderate";
  } else {
    severity = "low";
  }

  return {
    currentFiling:
      current === null
        ? null
        : {
            accessionNumber: current.accessionNumber,
            filedOn: current.filedOn,
            formType: current.formType,
            reportDate: current.reportDate,
            sourceUrl: current.sourceUrl,
          },
    forensicRiskScore,
    formTypeFilter,
    note:
      current === null
        ? `No 10-K/10-Q forensic sections stored for ${symbol}; run sec-forensic-filings --symbols ${symbol}.`
        : "Deterministic forensic diff across SEC EDGAR 10-K/10-Q sections and XBRL fundamentals (research only).",
    previousFiling:
      previous === null
        ? null
        : {
            accessionNumber: previous.accessionNumber,
            filedOn: previous.filedOn,
            formType: previous.formType,
            reportDate: previous.reportDate,
            sourceUrl: previous.sourceUrl,
          },
    quantitativeChecks: quant,
    redFlags,
    researchOnly: true,
    sectionDiffs,
    severity,
    symbol,
  };
};

// ── 3. IPO Lockup & Secondary Offering Calendar ────────────────────────────

const classifyUrgency = (
  daysUntilEvent: number | null
): OpenbbIpoLockupCalendarOutput["items"][number]["urgency"] => {
  if (daysUntilEvent === null) return "undated";
  if (daysUntilEvent < 0) return "passed";
  if (daysUntilEvent <= 7) return "imminent_7d";
  if (daysUntilEvent <= 30) return "upcoming_30d";
  if (daysUntilEvent <= 90) return "upcoming_90d";
  return "beyond_90d";
};

export const buildIpoLockupCalendar = (
  rows: readonly OpenbbSecEquityCatalystRow[],
  asOfDate: string
): OpenbbIpoLockupCalendarOutput => {
  const countsByKind: OpenbbIpoLockupCalendarOutput["countsByKind"] = {
    atm_offering: 0,
    ipo_lockup_expiry: 0,
    resale_registration: 0,
    secondary_offering: 0,
    shelf_registration: 0,
  };

  const items = rows.map((row) => {
    countsByKind[row.catalystKind] += 1;
    const daysUntilEvent =
      row.eventDate === null ? null : daysBetweenIso(asOfDate, row.eventDate);
    return {
      accessionNumber: row.accessionNumber,
      catalystKind: row.catalystKind,
      cik: row.cik,
      companyName: row.companyName,
      daysUntilEvent,
      eventDate: row.eventDate,
      filedOn: row.filedOn,
      formType: row.formType,
      lockupBasis: row.lockupBasis,
      lockupDays: row.lockupDays,
      offeringAmountUsd: row.offeringAmountUsd,
      sharesOffered: row.sharesOffered,
      sourceUrl: row.sourceUrl,
      summary: row.summary,
      symbol: row.symbol,
      urgency: classifyUrgency(daysUntilEvent),
    };
  });

  return {
    asOfDate,
    countsByKind,
    items,
    note:
      items.length === 0
        ? "No SEC EDGAR lockup or offering catalysts match the filter; run sec-equity-catalysts."
        : "Public SEC EDGAR S-1/424B4/S-3/424B5 filings only; explicit vs assumed-180d lockups labeled (research only).",
    researchOnly: true,
  };
};

// ── 4. Short-Squeeze & Dilution Overhang Scorer ────────────────────────────

const scoreBand = (
  score: number | null
): "low" | "moderate" | "elevated" | "high" | "insufficient_data" => {
  if (score === null) return "insufficient_data";
  if (score >= 70) return "high";
  if (score >= 45) return "elevated";
  if (score >= 20) return "moderate";
  return "low";
};

export type ShortSqueezeDilutionInput = Readonly<{
  symbol: string;
  asOfDate: string;
  shortInterest: readonly OpenbbShortInterestRow[];
  shortVolume: readonly OpenbbShortVolumeRow[];
  ftd: readonly OpenbbFtdRow[];
  fundamentals: readonly OpenbbCompanyFundamentalRow[];
  catalysts: readonly OpenbbSecEquityCatalystRow[];
}>;

export const computeShortSqueezeDilution = ({
  asOfDate,
  catalysts,
  ftd,
  fundamentals,
  shortInterest,
  shortVolume,
  symbol,
}: ShortSqueezeDilutionInput): OpenbbShortSqueezeDilutionOutput => {
  const factors: OpenbbShortSqueezeDilutionOutput["factors"] = [];
  const availableSignals: string[] = [];
  const missingSignals: string[] = [];

  // Pull latest & prior annual/quarterly XBRL fundamentals for share count & cash burn
  const byMetric = new Map<string, OpenbbCompanyFundamentalRow[]>();
  for (const row of fundamentals) {
    const list = byMetric.get(row.metric) ?? [];
    list.push(row);
    byMetric.set(row.metric, list);
  }
  for (const list of byMetric.values()) {
    list.sort((a, b) => b.periodEnd.localeCompare(a.periodEnd));
  }
  const latestMetric = (
    name: string
  ): OpenbbCompanyFundamentalRow | undefined => byMetric.get(name)?.[0];

  const sharesSeries = byMetric.get("shares_outstanding") ?? [];
  const latestShares = sharesSeries[0]?.value ?? null;

  // ── Squeeze signals (max 100 pts across 4 components) ──
  let squeezeEarned = 0;
  let squeezeMax = 0;

  // 1. FINRA Short Interest & Days to Cover (max 55 pts: 30 DTC + 25 SI% of shares)
  const siSorted = [...shortInterest].sort((a, b) =>
    b.settlementDate.localeCompare(a.settlementDate)
  );
  const latestSi = siSorted[0] ?? null;
  const priorSi = siSorted[1] ?? null;

  const daysToCover = latestSi?.daysToCover ?? null;
  const latestShortPosition = latestSi?.shortInterest ?? null;
  const prevShortPosition =
    latestSi?.previousShortInterest ?? priorSi?.shortInterest ?? null;
  const shortInterestChangePct =
    latestShortPosition !== null &&
    prevShortPosition !== null &&
    prevShortPosition > 0
      ? round2(
          ((latestShortPosition - prevShortPosition) / prevShortPosition) * 100
        )
      : null;

  if (daysToCover === null) {
    missingSignals.push("finra_days_to_cover");
  } else {
    availableSignals.push("finra_days_to_cover");
    squeezeMax += 30;
    const dtcPts = Math.min(30, Math.round((daysToCover / 10) * 30));
    squeezeEarned += dtcPts;
    factors.push({
      code: "finra:days_to_cover",
      detail: `Days to cover is ${round2(daysToCover)}d (settlement ${latestSi?.settlementDate}).`,
      dimension: "squeeze",
      maxPoints: 30,
      points: dtcPts,
      source: "finra",
    });
  }

  const shortInterestPctShares =
    latestShortPosition !== null && latestShares !== null && latestShares > 0
      ? round2((latestShortPosition / latestShares) * 100)
      : null;

  if (shortInterestPctShares === null) {
    missingSignals.push("finra_si_pct_shares");
  } else {
    availableSignals.push("finra_si_pct_shares");
    squeezeMax += 25;
    const siPts = Math.min(25, Math.round((shortInterestPctShares / 25) * 25));
    squeezeEarned += siPts;
    factors.push({
      code: "finra:si_pct_shares",
      detail: `Short interest is ${shortInterestPctShares}% of XBRL shares outstanding${shortInterestChangePct === null ? "" : ` (${shortInterestChangePct >= 0 ? "+" : ""}${shortInterestChangePct}% vs prior settlement)`}.`,
      dimension: "squeeze",
      maxPoints: 25,
      points: siPts,
      source: "finra",
    });
  }

  // 2. FINRA Reg SHO daily short volume ratio (max 20 pts)
  const svSorted = [...shortVolume]
    .filter((row) => row.totalVolume > 0)
    .sort((a, b) => b.date.localeCompare(a.date));
  const avgRatio = (slice: readonly OpenbbShortVolumeRow[]): number | null => {
    if (slice.length === 0) return null;
    const sum = slice.reduce(
      (acc, row) => acc + row.shortVolume / row.totalVolume,
      0
    );
    return round4(sum / slice.length);
  };
  const avgShortVolumeRatio5d = avgRatio(svSorted.slice(0, 5));
  const avgShortVolumeRatio20d = avgRatio(svSorted.slice(0, 20));

  if (avgShortVolumeRatio5d === null) {
    missingSignals.push("finra_regsho_short_volume");
  } else {
    availableSignals.push("finra_regsho_short_volume");
    squeezeMax += 20;
    // Short volume ratio <= 35% -> 0 pts, >= 65% -> 20 pts
    const ratioPts = Math.min(
      20,
      Math.max(0, Math.round(((avgShortVolumeRatio5d - 0.35) / 0.3) * 20))
    );
    squeezeEarned += ratioPts;
    factors.push({
      code: "finra:short_volume_ratio",
      detail: `5d avg Reg SHO short-volume ratio is ${round2(avgShortVolumeRatio5d * 100)}% (20d: ${round2((avgShortVolumeRatio20d as number) * 100)}%).`,
      dimension: "squeeze",
      maxPoints: 20,
      points: ratioPts,
      source: "finra",
    });
  }

  // 3. SEC Fails-to-Deliver pressure (max 25 pts)
  const recentFtd = ftd.filter(
    (row) => daysBetweenIso(row.settlementDate, asOfDate) <= 45
  );
  let recentFtdMaxQty: number | null = null;
  let recentFtdTotalValueUsd: number | null = null;
  if (recentFtd.length > 0) {
    availableSignals.push("sec_ftd");
    squeezeMax += 25;
    recentFtdMaxQty = Math.max(...recentFtd.map((row) => row.quantity));
    recentFtdTotalValueUsd = round2(
      recentFtd.reduce((sum, row) => sum + row.quantity * (row.price ?? 0), 0)
    );
    const ftdPctShares =
      latestShares !== null && latestShares > 0
        ? (recentFtdMaxQty / latestShares) * 100
        : null;
    const ftdPts =
      ftdPctShares === null
        ? Math.min(25, Math.round((recentFtdMaxQty / 500_000) * 25))
        : Math.min(25, Math.round((ftdPctShares / 0.5) * 25));
    squeezeEarned += ftdPts;
    factors.push({
      code: "sec:ftd_pressure",
      detail: `Peak 45d SEC FTD is ${recentFtdMaxQty.toLocaleString("en-US")} shares ($${recentFtdTotalValueUsd.toLocaleString("en-US")} cumulative).`,
      dimension: "squeeze",
      maxPoints: 25,
      points: ftdPts,
      source: "sec_edgar",
    });
  } else {
    missingSignals.push("sec_ftd");
  }

  // ── Dilution signals (max 100 pts across 4 components) ──
  let dilutionEarned = 0;
  let dilutionMax = 0;

  // 4. Active SEC S-3 / ATM / secondary / resale filings in last 365 days (max 40 pts)
  const recentOfferings = catalysts.filter(
    (row) =>
      row.catalystKind !== "ipo_lockup_expiry" &&
      daysBetweenIso(row.filedOn, asOfDate) <= 365
  );
  const activeShelfOrAtmCount = recentOfferings.length;
  const hasAtm = recentOfferings.some(
    (row) => row.catalystKind === "atm_offering"
  );
  if (catalysts.length > 0) {
    availableSignals.push("sec_equity_catalysts");
    dilutionMax += 40;
    const shelfPts =
      activeShelfOrAtmCount === 0
        ? 0
        : Math.min(40, (hasAtm ? 25 : 15) + (activeShelfOrAtmCount - 1) * 10);
    dilutionEarned += shelfPts;
    factors.push({
      code: "sec:shelf_atm_overhang",
      detail:
        activeShelfOrAtmCount === 0
          ? "No active S-3/ATM/secondary filings in past 365 days."
          : `${activeShelfOrAtmCount} active shelf/ATM/secondary filing(s) in past 365 days${hasAtm ? " (includes active ATM)" : ""}.`,
      dimension: "dilution",
      maxPoints: 40,
      points: shelfPts,
      source: "sec_edgar",
    });
  } else {
    missingSignals.push("sec_equity_catalysts");
  }

  // 5. Upcoming IPO lockup expiry within 90 days (max 20 pts)
  const upcomingLockups = catalysts
    .filter(
      (row) =>
        row.catalystKind === "ipo_lockup_expiry" && row.eventDate !== null
    )
    .map((row) => daysBetweenIso(asOfDate, row.eventDate as string))
    .filter((days) => days >= 0)
    .sort((a, b) => a - b);
  const upcomingLockupDays = upcomingLockups[0] ?? null;

  if (upcomingLockupDays !== null) {
    dilutionMax += 20;
    const lockupPts =
      upcomingLockupDays <= 30 ? 20 : upcomingLockupDays <= 90 ? 12 : 4;
    dilutionEarned += lockupPts;
    factors.push({
      code: "sec:upcoming_lockup",
      detail: `IPO lockup expires in ${upcomingLockupDays} day(s).`,
      dimension: "dilution",
      maxPoints: 20,
      points: lockupPts,
      source: "sec_edgar",
    });
  }

  // 6. YoY Share Count Growth from SEC XBRL (max 20 pts)
  let shareCountYoYGrowthPct: number | null = null;
  if (sharesSeries.length >= 2) {
    const newest = sharesSeries[0] as OpenbbCompanyFundamentalRow;
    const prior = sharesSeries.find(
      (row) => daysBetweenIso(row.periodEnd, newest.periodEnd) >= 270
    );
    if (prior !== undefined && prior.value > 0) {
      shareCountYoYGrowthPct = round2(
        ((newest.value - prior.value) / prior.value) * 100
      );
      availableSignals.push("sec_xbrl_share_growth");
      dilutionMax += 20;
      const growthPts =
        shareCountYoYGrowthPct <= 2
          ? 0
          : Math.min(20, Math.round((shareCountYoYGrowthPct / 25) * 20));
      dilutionEarned += growthPts;
      factors.push({
        code: "sec:share_count_growth",
        detail: `XBRL shares outstanding changed ${shareCountYoYGrowthPct >= 0 ? "+" : ""}${shareCountYoYGrowthPct}% YoY.`,
        dimension: "dilution",
        maxPoints: 20,
        points: growthPts,
        source: "sec_edgar",
      });
    }
  }
  if (shareCountYoYGrowthPct === null) {
    missingSignals.push("sec_xbrl_share_growth");
  }

  // 7. Cash burn runway from SEC XBRL cash & operating cash flow (max 20 pts)
  const cashRow = latestMetric("cash_and_equivalents");
  const ocfRow = latestMetric("operating_cash_flow");
  let impliedCashRunwayMonths: number | null = null;
  if (cashRow !== undefined && ocfRow !== undefined) {
    availableSignals.push("sec_xbrl_cash_runway");
    dilutionMax += 20;
    const annualOcf =
      ocfRow.formType === "10-Q" ? ocfRow.value * 4 : ocfRow.value;
    let burnPts = 0;
    if (annualOcf < 0) {
      const monthlyBurn = Math.abs(annualOcf) / 12;
      impliedCashRunwayMonths = round2(
        Math.max(0, cashRow.value / monthlyBurn)
      );
      burnPts =
        impliedCashRunwayMonths <= 6
          ? 20
          : impliedCashRunwayMonths <= 12
            ? 14
            : impliedCashRunwayMonths <= 24
              ? 6
              : 0;
    }
    dilutionEarned += burnPts;
    factors.push({
      code: "sec:cash_runway",
      detail:
        impliedCashRunwayMonths === null
          ? "Positive operating cash flow in latest SEC XBRL filing (no cash-burn overhang)."
          : `Negative operating cash flow implies ~${impliedCashRunwayMonths} months of cash runway.`,
      dimension: "dilution",
      maxPoints: 20,
      points: burnPts,
      source: "sec_edgar",
    });
  } else {
    missingSignals.push("sec_xbrl_cash_runway");
  }

  const squeezeScore =
    squeezeMax > 0 ? Math.round((squeezeEarned / squeezeMax) * 100) : null;
  const dilutionScore =
    dilutionMax > 0 ? Math.round((dilutionEarned / dilutionMax) * 100) : null;
  const squeezeBand = scoreBand(squeezeScore);
  const dilutionBand = scoreBand(dilutionScore);

  let quadrant: OpenbbShortSqueezeDilutionOutput["quadrant"];
  if (squeezeScore !== null && dilutionScore !== null) {
    if (squeezeScore >= 45 && dilutionScore >= 45) {
      quadrant = "squeeze_capped_by_dilution";
    } else if (squeezeScore >= 45) {
      quadrant = "squeeze_with_low_dilution";
    } else if (dilutionScore >= 45) {
      quadrant = "dilution_overhang";
    } else {
      quadrant = "quiet";
    }
  } else if (dilutionScore !== null && dilutionScore >= 45) {
    quadrant = "dilution_overhang";
  } else {
    quadrant = "insufficient_data";
  }

  const confidence: OpenbbShortSqueezeDilutionOutput["confidence"] =
    availableSignals.length >= 5
      ? "high"
      : availableSignals.length >= 2
        ? "partial"
        : "insufficient";

  return {
    asOfDate,
    availableSignals,
    confidence,
    dilutionBand,
    dilutionScore,
    factors,
    metrics: {
      activeShelfOrAtmCount,
      avgShortVolumeRatio20d,
      avgShortVolumeRatio5d,
      daysToCover,
      impliedCashRunwayMonths,
      latestShortPosition,
      recentFtdMaxQty,
      recentFtdTotalValueUsd,
      shareCountYoYGrowthPct,
      shortInterestChangePct,
      shortInterestPctShares,
      upcomingLockupDays,
    },
    missingSignals,
    noSharesNote: OPENBB_NO_SHARES_RESEARCH_NOTE,
    quadrant,
    researchOnly: true,
    squeezeBand,
    squeezeScore,
    symbol,
  };
};
