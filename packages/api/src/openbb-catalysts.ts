import type {
  OpenbbCompanyFundamentalRow,
  OpenbbCorporateActionRow,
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
  OPENBB_SEC_FORENSIC_SECTIONS,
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
    // Not after a single capital letter: "Lisa D. Cook", "U.S. economy".
    .split(/(?<=[.!?])(?<!\b[A-Z]\.)\s+|\n+/u)
    .map((segment) => segment.replace(/\s+/gu, " ").trim())
    .filter((segment) => segment.length >= 12);

const diffSentences = (
  currentText: string,
  previousText: string
): Readonly<{
  added: string[];
  addedCount: number;
  removed: string[];
  removedCount: number;
  unchangedCount: number;
}> => {
  const curr = new Set(splitSentences(currentText));
  const prev = new Set(splitSentences(previousText));
  const added = [...curr].filter((sentence) => !prev.has(sentence));
  const removed = [...prev].filter((sentence) => !curr.has(sentence));
  return {
    added: added.slice(0, MAX_DIFF_SENTENCES),
    addedCount: added.length,
    removed: removed.slice(0, MAX_DIFF_SENTENCES),
    removedCount: removed.length,
    unchangedCount: curr.size - added.length,
  };
};

const EMPTY_DIFF: ReturnType<typeof diffSentences> = {
  added: [],
  addedCount: 0,
  removed: [],
  removedCount: 0,
  unchangedCount: 0,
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

// ── Share counts across stock splits ───────────────────────────────────────

/** Ratios of common splits; a share count that moves by one of them without a stored split is unknown. */
const SPLIT_RATIOS = [1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 40, 50];
const SPLIT_TOLERANCE = 0.03;
const YEAR_MIN_DAYS = 330;
const YEAR_MAX_DAYS = 400;

/** Shares after for each share before, over the splits with an ex-date in (fromIso, toIso]. */
const splitFactor = (
  splits: readonly OpenbbCorporateActionRow[],
  fromIso: string,
  toIso: string
): number =>
  splits.reduce(
    (factor, row) =>
      row.splitNumerator !== null &&
      row.splitDenominator !== null &&
      row.splitDenominator > 0 &&
      row.exDate > fromIso &&
      row.exDate <= toIso
        ? (factor * row.splitNumerator) / row.splitDenominator
        : factor,
    1
  );

const looksLikeSplit = (ratio: number): boolean =>
  SPLIT_RATIOS.some(
    (split) =>
      Math.abs(ratio / split - 1) <= SPLIT_TOLERANCE ||
      Math.abs(ratio * split - 1) <= SPLIT_TOLERANCE
  );

/** FINRA settles short interest twice a month. */
const SETTLEMENT_GAP_DAYS = 15;

const shiftIsoDays = (iso: string, days: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

type SharePoint = Readonly<{
  filedOn: string;
  periodEnd: string;
  value: number;
}>;

/**
 * Growth of the share count over about one year in percent, adjusted for stored splits. A filing states
 * the count in the shares of its filing day (a split between the period end and the filing is already
 * in it), and the count stays as first filed. Null without a count 330 to 400
 * days before the newest one, or when the change looks like a split that is not stored.
 */
const shareGrowthYoYPct = (
  points: readonly SharePoint[],
  splits: readonly OpenbbCorporateActionRow[]
): number | null => {
  const sorted = [...points].sort((a, b) =>
    b.periodEnd.localeCompare(a.periodEnd)
  );
  const newest = sorted[0];
  if (newest === undefined) return null;
  const distance = (point: SharePoint): number =>
    daysBetweenIso(point.periodEnd, newest.periodEnd);
  const prior = sorted
    .filter(
      (point) =>
        point.value > 0 &&
        distance(point) >= YEAR_MIN_DAYS &&
        distance(point) <= YEAR_MAX_DAYS
    )
    .sort((a, b) => Math.abs(distance(a) - 365) - Math.abs(distance(b) - 365))
    .at(0);
  if (prior === undefined) return null;
  const ratio =
    newest.value /
    (prior.value * splitFactor(splits, prior.filedOn, newest.filedOn));
  return looksLikeSplit(ratio) ? null : round2((ratio - 1) * 100);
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
        ? EMPTY_DIFF
        : diffSentences(current.bodyText, previous.bodyText);

    const hawkishHitsDelta =
      previous === undefined ? 0 : currentHawk - prevHawk;
    const dovishHitsDelta = previous === undefined ? 0 : currentDove - prevDove;
    const toneScoreDelta = hawkishHitsDelta - dovishHitsDelta;
    let toneShift: "hawkish" | "dovish" | "neutral" | null = null;
    if (previous !== undefined) {
      if (toneScoreDelta > 0) toneShift = "hawkish";
      else if (toneScoreDelta < 0) toneShift = "dovish";
      else toneShift = "neutral";
    }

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
      addedCount: diff.addedCount,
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
      removedCount: diff.removedCount,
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

  const unknownDates = [options.meetingDate, options.compareMeetingDate].filter(
    (day) => day !== undefined && !availableMeetings.includes(day)
  );
  let note =
    "Derived deterministically from public federalreserve.gov FOMC statements and SEP HTML tables (research only).";
  if (sortedStatements.length === 0 && dotPlotRows.length === 0) {
    note =
      "No FOMC statements or SEP dot-plot tables ingested yet; run fed-fomc-text.";
  } else if (unknownDates.length > 0) {
    note = `No stored FOMC statement for ${unknownDates.join(" and ")}; availableMeetings lists the stored dates.`;
  }

  return {
    availableMeetings,
    dotPlotShift,
    note,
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
  fundamentals: readonly OpenbbCompanyFundamentalRow[],
  splits: readonly OpenbbCorporateActionRow[]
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

  const shareDilutionYoYPct = shareGrowthYoYPct(
    pool.filter((row) => row.metric === "shares_outstanding"),
    splits
  );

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
  fundamentals: readonly OpenbbCompanyFundamentalRow[],
  splits: readonly OpenbbCorporateActionRow[] = []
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
  // Only the same form compares: a 10-Q repeats just the changed risk factors of a 10-K.
  const previous =
    orderedFilings.find(
      (item) =>
        item.accessionNumber !== current?.accessionNumber &&
        item.formType === current?.formType
    ) ?? null;
  const missingSections =
    current === null
      ? []
      : OPENBB_SEC_FORENSIC_SECTIONS.filter(
          (key) => !current.rows.some((row) => row.sectionKey === key)
        );

  const quant = computeForensicQuantChecks(fundamentals, splits);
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
          : EMPTY_DIFF;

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
        addedCount: sentenceDiff.addedCount,
        addedSentences: sentenceDiff.added,
        contentChanged,
        currentWordCount: currRow.wordCount,
        previousWordCount: prevRow?.wordCount ?? null,
        redFlagDeltas,
        removedCount: sentenceDiff.removedCount,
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
  if (current === null) {
    severity = "insufficient_data";
  } else if (forensicRiskScore >= 60) {
    severity = "high";
  } else if (forensicRiskScore >= 35) {
    severity = "elevated";
  } else if (forensicRiskScore >= 15) {
    severity = "moderate";
  } else {
    // An unread section can hide a flag, so a low score proves nothing then.
    severity = missingSections.length > 0 ? "insufficient_data" : "low";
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
    missingSections,
    note:
      current === null
        ? `No 10-K/10-Q forensic sections stored for ${symbol}; run sec-forensic-filings --symbols ${symbol}.`
        : `Deterministic forensic diff across SEC EDGAR 10-K/10-Q sections and XBRL fundamentals (research only).${missingSections.length > 0 ? ` Not read in this filing: ${missingSections.join(", ")}.` : ""}`,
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
  splits?: readonly OpenbbCorporateActionRow[];
}>;

/** One signal alone (for example short volume or cash runway) is no basis for a 0-100 score. */
const MIN_SIGNALS = 2;
const SAME_DEAL_DAYS = 7;
const AMENDMENT_DAYS = 180;

/** Offerings in the filings: a preliminary and a final supplement, or an S-3 and its S-3/A, are one. */
const countDistinctOfferings = (
  rows: readonly OpenbbSecEquityCatalystRow[]
): number => {
  const lastFiled = new Map<string, string>();
  let count = 0;
  for (const row of [...rows].sort((a, b) =>
    a.filedOn.localeCompare(b.filedOn)
  )) {
    const last = lastFiled.get(row.catalystKind);
    const window = row.formType.endsWith("/A")
      ? AMENDMENT_DAYS
      : SAME_DEAL_DAYS;
    if (last === undefined || daysBetweenIso(last, row.filedOn) > window) {
      count += 1;
    }
    lastFiled.set(row.catalystKind, row.filedOn);
  }
  return count;
};

/**
 * True when the stored rows show that the collector read the stock's own SEC filing list, which has its
 * S-3 and 424B5 filings. It reads that list only for tracked stocks. The market-wide IPO scan stores
 * 424B4 prospectuses of any company, so a 424B4 alone proves nothing about other offerings. The rows do
 * not say when the list was last read: a stock that is no longer tracked keeps its rows.
 */
const filingListWasRead = (
  rows: readonly OpenbbSecEquityCatalystRow[]
): boolean => rows.some((row) => row.formType !== "424B4");

export const computeShortSqueezeDilution = ({
  asOfDate,
  catalysts,
  ftd,
  fundamentals,
  shortInterest,
  shortVolume,
  splits = [],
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
  const latestSharePoint = sharesSeries[0];
  // The filed count in the shares of another day, before or after the filing.
  const sharesOn = (day: string): number | null =>
    latestSharePoint === undefined || latestSharePoint.value <= 0
      ? null
      : (latestSharePoint.value *
          splitFactor(splits, latestSharePoint.filedOn, day)) /
        splitFactor(splits, day, latestSharePoint.filedOn);

  // ── Squeeze signals (max 100 pts across 4 components) ──
  let squeezeEarned = 0;
  let squeezeMax = 0;
  let squeezeSignals = 0;

  // 1. FINRA Short Interest & Days to Cover (max 55 pts: 30 DTC + 25 SI% of shares)
  const siSorted = [...shortInterest].sort((a, b) =>
    b.settlementDate.localeCompare(a.settlementDate)
  );
  const latestSi = siSorted[0] ?? null;
  const priorSi = siSorted[1] ?? null;

  const daysToCover = latestSi?.daysToCover ?? null;
  const latestShortPosition = latestSi?.shortInterest ?? null;
  // Across a split only our own earlier row has a known basis; FINRA's previous figure does not.
  const splitSincePrior =
    latestSi === null
      ? 1
      : splitFactor(
          splits,
          priorSi?.settlementDate ??
            shiftIsoDays(latestSi.settlementDate, -SETTLEMENT_GAP_DAYS),
          latestSi.settlementDate
        );
  const priorPosition = priorSi?.shortInterest ?? null;
  const prevShortPosition =
    splitSincePrior === 1
      ? (latestSi?.previousShortInterest ?? priorPosition)
      : priorPosition === null
        ? null
        : priorPosition * splitSincePrior;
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
    squeezeSignals += 1;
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

  const sharesAtSettlement =
    latestSi === null ? null : sharesOn(latestSi.settlementDate);
  const shortInterestPctShares =
    latestShortPosition !== null && sharesAtSettlement !== null
      ? round2((latestShortPosition / sharesAtSettlement) * 100)
      : null;

  if (shortInterestPctShares === null) {
    missingSignals.push("finra_si_pct_shares");
  } else {
    availableSignals.push("finra_si_pct_shares");
    squeezeMax += 25;
    squeezeSignals += 1;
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
    squeezeSignals += 1;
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
  let recentFtdPeakValueUsd: number | null = null;
  if (recentFtd.length > 0) {
    availableSignals.push("sec_ftd");
    squeezeMax += 25;
    squeezeSignals += 1;
    // SEC quantities are outstanding balances, so the days do not add up.
    recentFtdMaxQty = Math.max(...recentFtd.map((row) => row.quantity));
    recentFtdPeakValueUsd = round2(
      Math.max(...recentFtd.map((row) => row.quantity * (row.price ?? 0)))
    );
    const ftdPcts = recentFtd.flatMap((row) => {
      const shares = sharesOn(row.settlementDate);
      return shares === null ? [] : [(row.quantity / shares) * 100];
    });
    const ftdPctShares = ftdPcts.length === 0 ? null : Math.max(...ftdPcts);
    const ftdPts =
      ftdPctShares === null
        ? Math.min(25, Math.round((recentFtdMaxQty / 500_000) * 25))
        : Math.min(25, Math.round((ftdPctShares / 0.5) * 25));
    squeezeEarned += ftdPts;
    factors.push({
      code: "sec:ftd_pressure",
      detail: `Peak 45d SEC FTD is ${recentFtdMaxQty.toLocaleString("en-US")} shares (peak value $${recentFtdPeakValueUsd.toLocaleString("en-US")}).`,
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
  let supportingSignals = 0;

  // 4. Active SEC S-3 / ATM / secondary / resale filings in last 365 days (max 40 pts)
  const recentOfferings = catalysts.filter(
    (row) =>
      row.catalystKind !== "ipo_lockup_expiry" &&
      daysBetweenIso(row.filedOn, asOfDate) <= 365
  );
  const offeringCount = countDistinctOfferings(recentOfferings);
  // A stored offering counts wherever it came from; "none" needs a filing list that was read.
  const listWasRead = filingListWasRead(catalysts);
  const offeringsKnown = offeringCount > 0 || listWasRead;
  const hasAtm = recentOfferings.some(
    (row) => row.catalystKind === "atm_offering"
  );
  if (offeringsKnown) {
    availableSignals.push("sec_equity_catalysts");
    dilutionMax += 40;
    const shelfPts =
      offeringCount === 0
        ? 0
        : Math.min(40, (hasAtm ? 25 : 15) + (offeringCount - 1) * 10);
    dilutionEarned += shelfPts;
    factors.push({
      code: "sec:shelf_atm_overhang",
      detail:
        offeringCount === 0
          ? "No stored S-3/ATM/secondary filings in past 365 days."
          : `${offeringCount} active shelf/ATM/secondary offering(s) in past 365 days${hasAtm ? " (includes active ATM)" : ""}.`,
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

  // The 20 points count with every stored SEC filing: no lockup is 0 of 20, not a missing signal.
  if (catalysts.length > 0) dilutionMax += 20;
  if (upcomingLockupDays !== null) {
    supportingSignals += 1;
    // With known offerings, "sec_equity_catalysts" already stands for the stored filings.
    if (!offeringsKnown) availableSignals.push("sec_ipo_lockup");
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
  const shareCountYoYGrowthPct = shareGrowthYoYPct(sharesSeries, splits);
  if (shareCountYoYGrowthPct === null) {
    missingSignals.push("sec_xbrl_share_growth");
  } else {
    availableSignals.push("sec_xbrl_share_growth");
    dilutionMax += 20;
    supportingSignals += 1;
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

  // 7. Cash burn runway from SEC XBRL cash & operating cash flow (max 20 pts)
  const cashRow = latestMetric("cash_and_equivalents");
  const ocfRow = latestMetric("operating_cash_flow");
  let impliedCashRunwayMonths: number | null = null;
  if (cashRow !== undefined && ocfRow !== undefined) {
    availableSignals.push("sec_xbrl_cash_runway");
    dilutionMax += 20;
    supportingSignals += 1;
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
    squeezeSignals >= MIN_SIGNALS
      ? Math.round((squeezeEarned / squeezeMax) * 100)
      : null;
  // Offering filings are direct evidence; a lockup, share growth or cash runway alone is not.
  const dilutionScore =
    offeringsKnown || supportingSignals >= MIN_SIGNALS
      ? Math.round((dilutionEarned / dilutionMax) * 100)
      : null;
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
      activeShelfOrAtmCount: offeringsKnown ? offeringCount : null,
      avgShortVolumeRatio20d,
      avgShortVolumeRatio5d,
      daysToCover,
      impliedCashRunwayMonths,
      latestShortPosition,
      recentFtdMaxQty,
      recentFtdPeakValueUsd,
      shareCountYoYGrowthPct,
      shortInterestChangePct,
      shortInterestPctShares,
      upcomingLockupDays,
    },
    missingSignals,
    noSharesNote: OPENBB_NO_SHARES_RESEARCH_NOTE,
    ...(listWasRead
      ? {}
      : {
          note: `No stored S-3 or 424B5 offering filings for ${symbol}: the SEC collector does not read the filing list of this stock, or found no share offering in it. ${offeringCount === 0 ? "Offerings are not scored." : "The offering count is a minimum."}`,
        }),
    quadrant,
    researchOnly: true,
    squeezeBand,
    squeezeScore,
    symbol,
  };
};
