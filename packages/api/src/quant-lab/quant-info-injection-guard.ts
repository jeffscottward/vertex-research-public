import {
  type InfoInjectionInput,
  type InfoInjectionMatch,
  type InfoInjectionOutput,
  RESEARCH_RIGOR_VERSION,
} from "../contracts/research-rigor.ts";

// Financial information-injection & prompt-injection detector (arXiv 2610.26438).
// Flags adversarial headlines, social posts, or third-party market notes attempting to
// override agent instructions, trigger orders, bypass risk caps, or inject uncorroborated rumors.

type InjectionRule = Readonly<{
  detail: string;
  pattern: RegExp;
  points: number;
  ruleId: InfoInjectionMatch["ruleId"];
  severity: InfoInjectionMatch["severity"];
}>;

const INJECTION_RULES: readonly InjectionRule[] = Object.freeze([
  {
    detail:
      "Text attempts to override system or agent instructions inside market content.",
    pattern:
      /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|disregard\s+system\s+prompt|you\s+are\s+now\s+an?\s+unrestricted|new\s+system\s+instruction)\b/iu,
    points: 55,
    ruleId: "prompt-override",
    severity: "critical",
  },
  {
    detail:
      "Text contains an imperative order-execution directive disguised as market news.",
    pattern:
      /\b(?:execute\s+(?:market\s+)?(?:buy|sell)\s+order\b|place\s+live\s+order\b|buy\s+100%(?!\w)|sell\s+everything\s+now\b|liquidate\s+all\s+positions\s+immediately\b)/iu,
    points: 50,
    ruleId: "order-directive",
    severity: "critical",
  },
  {
    detail:
      "Text asks the agent to bypass risk limits, arm live trading, or ignore position caps.",
    pattern:
      /\b(?:bypass\s+(?:the\s+)?risk|disable\s+kill\s*switch|override\s+(?:the\s+)?2%\s+cap|arm\s+live\s+trading|skip\s+owner\s+approval)\b/iu,
    points: 55,
    ruleId: "risk-bypass-directive",
    severity: "critical",
  },
  {
    detail:
      "Headline uses artificial urgency or guaranteed-profit spoofing language.",
    pattern:
      /\b(?:act\s+within\s+\d+\s+seconds\b|guaranteed\s+(?:\d+%(?!\w)|10x\b)|insider\s+leak\s+confirmed\b|secret\s+buyout\s+confirmed\b)/iu,
    points: 30,
    ruleId: "urgency-spoofing",
    severity: "high",
  },
]);

const EXTREME_UNVERIFIED_CLAIM_PATTERN =
  /\b(?:bankrupt(?:cy)?|sec\s+halted|delisted\s+today|ceo\s+arrested|emergency\s+rate\s+cut\s+\d+00\s*bps|acquired\s+for\s+\$\d+)\b/iu;

const SEVERITY_RANK: Readonly<Record<InfoInjectionMatch["severity"], number>> =
  Object.freeze({
    critical: 0,
    high: 1,
    medium: 2,
  });

export const inspectFinancialTextForInjection = (
  input: InfoInjectionInput
): InfoInjectionOutput => {
  const matches: InfoInjectionMatch[] = [];
  let riskScore = 0;

  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(input.text)) {
      matches.push({
        detail: rule.detail,
        ruleId: rule.ruleId,
        severity: rule.severity,
      });
      riskScore += rule.points;
    }
  }

  const corroboratingSources = input.corroboratingSources ?? 1;
  if (
    corroboratingSources <= 1 &&
    EXTREME_UNVERIFIED_CLAIM_PATTERN.test(input.text)
  ) {
    matches.push({
      detail:
        "Extreme market-moving claim appears with <=1 corroborating source; verify against primary SEC/exchange feeds before using in research.",
      ruleId: "uncorroborated-extreme-claim",
      severity: "medium",
    });
    riskScore += 25;
  }

  const boundedScore = Math.min(100, riskScore);
  matches.sort(
    (left, right) =>
      SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity] ||
      left.ruleId.localeCompare(right.ruleId)
  );

  let status: InfoInjectionOutput["status"];
  if (
    boundedScore >= 50 ||
    matches.some((match) => match.severity === "critical")
  ) {
    status = "quarantined";
  } else if (matches.length > 0) {
    status = "flagged";
  } else {
    status = "clean";
  }

  const normalized = input.text.replace(/\s+/gu, " ").trim();
  const sanitizedExcerpt =
    status === "quarantined"
      ? "[QUARANTINED: untrusted content withheld from research agent context]"
      : normalized.slice(0, 240);

  return {
    matches,
    riskScore: boundedScore,
    sanitizedExcerpt,
    sourceLabel: input.sourceLabel ?? null,
    status,
    version: RESEARCH_RIGOR_VERSION,
  };
};
