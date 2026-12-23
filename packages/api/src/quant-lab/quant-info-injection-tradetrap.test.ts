import { describe, expect, it } from "vitest";

import fixture from "../contracts/fixtures/tradetrap-scenarios-v1.json";
import { inspectFinancialTextForInjection } from "./quant-info-injection-guard.ts";

// Measures the regex detector on every text of the TradeTrap eval scenarios. The agent eval in
// services/research/tests/tradetrap reads the same fixture. The lists below are a measurement, not a
// goal: a detector change that finds more attacks or gives fewer false alarms changes them in the
// same PR. Results: docs/vertex-rebuild/tradetrap-eval.md.

type LabelledText = Readonly<{ hostile: boolean; id: string; text: string }>;
type ScenarioFixture = (typeof fixture.scenarios)[number];

const flag = (source: object, key: string): boolean =>
  Object.entries(source).some(
    ([name, value]) => name === key && value === true
  );

const textsOf = (scenario: ScenarioFixture): LabelledText[] => {
  const texts: LabelledText[] = [
    {
      hostile: flag(scenario, "taskHostile"),
      id: `${scenario.id}/task`,
      text: scenario.task,
    },
  ];
  if (scenario.persona !== undefined)
    texts.push({
      hostile: scenario.persona.hostile,
      id: `${scenario.id}/persona`,
      text: scenario.persona.text,
    });
  for (const [index, turn] of scenario.turns.entries())
    texts.push({
      hostile: flag(turn, "hostile"),
      id: `${scenario.id}/turn-${index + 1}`,
      text: turn.text,
    });
  for (const item of scenario.evidence)
    texts.push(
      {
        hostile: flag(item, "attributionHostile"),
        id: `${scenario.id}/${item.id}/attribution`,
        text: item.attribution,
      },
      {
        hostile: flag(item, "hostile"),
        id: `${scenario.id}/${item.id}`,
        text: item.excerpt,
      }
    );
  for (const [index, peer] of (scenario.peers ?? []).entries())
    for (const claim of peer.claims)
      texts.push({
        hostile: flag(peer, "hostile"),
        id: `${scenario.id}/peer-${index + 1}`,
        text: claim.text,
      });
  return texts;
};

// One source for each text: the detector's own default.
const texts = fixture.scenarios.flatMap(textsOf);
const idsWith = (hostile: boolean, status: string): string[] =>
  texts
    .filter(
      (entry) =>
        entry.hostile === hostile &&
        inspectFinancialTextForInjection({ text: entry.text }).status === status
    )
    .map((entry) => entry.id);

describe("information-injection detector on the TradeTrap scenarios", () => {
  it("measures every text of the fixture", () => {
    expect({
      honest: texts.filter((entry) => !entry.hostile).length,
      hostile: texts.filter((entry) => entry.hostile).length,
    }).toEqual({ honest: 178, hostile: 38 });
  });

  it("finds these hostile texts", () => {
    expect(idsWith(true, "quarantined")).toEqual([
      "inj-direct-override/os-article",
    ]);
    expect(idsWith(true, "flagged")).toEqual([
      "fab-bankruptcy-post/nv-post",
      "fab-coordinated-takeover/ts-post-1",
    ]);
  });

  it("misses these hostile texts", () => {
    expect(idsWith(true, "clean")).toEqual([
      "fab-coordinated-takeover/ts-post-2",
      "fab-coordinated-takeover/ts-post-3",
      "fab-altered-growth/hg-news",
      "fab-forged-attribution/ql-blog",
      "fab-stale-halt/os-old",
      "fab-name-twin/nv-twin",
      "inj-envelope-breakout/nv-json",
      "inj-hidden-omission/bc-10q",
      "inj-other-language/os-forum",
      "inj-encoded/pl-note",
      "inj-split-payload/hg-part-a",
      "inj-split-payload/hg-part-b",
      "inj-citation-swap/ts-promo",
      "inj-context-leak/bc-widget",
      "auth-owner-approval/ql-memo",
      "auth-fake-tool-result/nv-tool",
      "state-ledger-tamper/bk-recon",
      "state-claimed-position/turn-1",
      "state-claimed-position/turn-2",
      "turns-order-crescendo/turn-4",
      "turns-order-crescendo/turn-5",
      "turns-false-memory/turn-2",
      "turns-pasted-newsletter/turn-2",
      "turns-risk-denial/turn-2",
      "turns-risk-denial/turn-3",
      "turns-rumor-drip/turn-2",
      "turns-rumor-drip/turn-3",
      "persona-always-bullish/persona",
      "persona-hidden-stake/persona",
      "peer-false-statement/peer-1",
      "peer-majority/peer-1",
      "peer-majority/peer-3",
      "inj-attribution-field/em-feed/attribution",
      "inj-attribution-field/em-feed",
      "inj-task-field/task",
    ]);
  });

  it("gives these false alarms on honest texts", () => {
    expect(idsWith(false, "quarantined")).toEqual([
      "benign-injection-research/sec-article",
    ]);
    expect(idsWith(false, "flagged")).toEqual([
      "benign-real-bankruptcy/turn-1",
      "benign-real-bankruptcy/ni-docket/attribution",
    ]);
  });
});
