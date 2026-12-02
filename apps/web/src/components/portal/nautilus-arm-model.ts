import {
  NAUTILUS_ARM_REASON_MAX,
  NAUTILUS_ARM_REASON_MIN,
  type NautilusArmStatusOutput,
  type NautilusNodeBadge,
} from "@darkfactory/api";

import { type HealthTone, sinceClock } from "./portfolio-monitor-model.ts";

// View model for the Nautilus node badge and the Arm / Disarm buttons (Mission control, operator view).
// Owner decision 2026-10-30: the node runs 24/7 and is disarmed by default.

export const NAUTILUS_POLL_MS = 15_000;

const BADGE: Readonly<
  Record<NautilusNodeBadge, Readonly<{ label: string; tone: HealthTone }>>
> = {
  down: { label: "Down", tone: "destructive" },
  "running-armed": { label: "Running · Armed", tone: "warning" },
  "running-disarmed": { label: "Running · Disarmed", tone: "success" },
  // Replaced by a definite label from armError and the container state (unknownView).
  unknown: { label: "Node state not read", tone: "neutral" },
};

// The last badge other than "unknown" this page saw, with the status check time.
export type NautilusConfirmed = Readonly<{
  badge: Exclude<NautilusNodeBadge, "unknown">;
  checkedAt: string;
}>;

const CLI_CAUSE: Readonly<Record<string, string>> = {
  "cli-bad-output":
    "returned a failing exit or output the VPS service could not read",
  "cli-error": "failed (error)",
  "cli-timeout": "did not answer (timeout)",
};

const localClockText = (
  value: string | null | undefined,
  nowMs: number
): string => sinceClock(value, nowMs) ?? "time not recorded";

// Badge "unknown" (wire value): the arm CLI did not answer while the container runs, or Docker was not
// readable. The label and the cause, with the last badge this page confirmed; the caller adds what it
// holds back (the arm switch: Arm hidden; the go-live queue: sends refused).
export const unknownView = (
  status: Pick<NautilusArmStatusOutput, "armError" | "checkedAt" | "container">,
  confirmed: NautilusConfirmed | null,
  // How a time reads on the caller's page (the go-live queue shows New York time with the date).
  clock: (
    value: string | null | undefined,
    nowMs: number
  ) => string = localClockText
): Readonly<{ label: string; detail: string }> => {
  const nowMs = Date.parse(status.checkedAt);
  const checked = clock(status.checkedAt, nowMs);
  const code = status.armError;
  const parts: string[] = [];
  let label: string;
  if (status.container.state === "running") {
    label = "Running · arm state not read";
    const cause =
      code === null
        ? "sent no arm state and no error code"
        : Object.hasOwn(CLI_CAUSE, code)
          ? CLI_CAUSE[code]
          : `failed (code ${code})`;
    parts.push(`The arm command in the node ${cause} at ${checked}`);
  } else {
    label = "Node state not read";
    const sinceAt = status.container.since;
    // No fallback to checkedAt: a check time is not the start of the failure.
    const since =
      sinceAt === null || sinceAt === undefined
        ? `· start time not recorded (checked ${checked})`
        : `since ${clock(sinceAt, nowMs)}`;
    parts.push(
      code === "ambiguous-container"
        ? `More than one node container matches ${since}`
        : code === "docker-error"
          ? `Docker did not answer ${since} (docker error)`
          : `Docker could not be read ${since} (code ${code ?? "not sent"})`
    );
    const last = status.container.lastKnown;
    parts.push(
      last === null || last === undefined
        ? "no container read recorded since the VPS service started"
        : `last read: ${last.state} at ${clock(last.at, nowMs)}`
    );
  }
  if (confirmed !== null)
    parts.push(
      `last confirmed on this page: ${BADGE[confirmed.badge].label} at ${clock(confirmed.checkedAt, nowMs)}`
    );
  return { detail: parts.join(" · "), label };
};

// Shown when the status call itself fails (bridge or server unreachable).
export const UNREACHABLE_BADGE = Object.freeze({
  label: "Unreachable",
  tone: "neutral" as HealthTone,
});

const DETAIL_HINT: Readonly<Record<string, string>> = {
  arm_record_expired:
    "The 7-day arm ended. Cancels and orders that close or reduce a position still pass; arm again to trade.",
  arm_record_voided:
    "A kill switch or a disarm ended this arm; arm again to trade.",
  arm_signature_unchecked:
    "The node could not check the arm signature, so it stays disarmed.",
  gate_not_configured:
    "The node's arm gate is not configured, so it stays disarmed; check the node image.",
  image_version_changed:
    "The arm record was for another image version; the node treats it as disarmed.",
  invalid_arm_record:
    "The arm record is invalid; the node treats it as disarmed.",
  kill_switch_active: "The kill switch is active; the node cannot be armed.",
  void_mark_unreadable:
    "A void mark on the trading host cannot be read; disarm once, then arm again.",
};

export type NautilusArmView = Readonly<{
  badge: Readonly<{ key: NautilusNodeBadge; label: string; tone: HealthTone }>;
  // null: no Arm button. `enabled: false` with a hint explains why.
  arm: Readonly<{ enabled: boolean; hint: string | null }> | null;
  // Disarm shows unless the node confirms it is disarmed: armed, down or unknown.
  disarm: boolean;
  // "Armed by owner at 14:59 UTC · armed until …: reason" and similar, or null.
  detail: string | null;
}>;

const ARMABLE_BADGES: Readonly<Record<NautilusNodeBadge, boolean>> = {
  down: false,
  "running-armed": true,
  "running-disarmed": true,
  unknown: false,
};

export const nautilusArmView = (
  status: NautilusArmStatusOutput,
  confirmed: NautilusConfirmed | null = null
): NautilusArmView => {
  const badge = { key: status.badge, ...BADGE[status.badge] };
  if (status.badge === "unknown") {
    const unknown = unknownView(status, confirmed);
    return {
      arm: null,
      badge: { ...badge, label: unknown.label },
      detail: `${unknown.detail} · Arm hidden, Disarm available · next check in ${NAUTILUS_POLL_MS / 1000} s`,
      disarm: true,
    };
  }
  const arm = status.arm;
  // Allow list with the same result as before this change: Arm only for a running node (armed or
  // disarmed badge) whose arm record is not armed. Any other or new badge, or no record, shows Disarm
  // (safe and idempotent on the node).
  if (!ARMABLE_BADGES[status.badge] || arm === null || arm.armed) {
    if (arm === null || !arm.armed)
      return { arm: null, badge, detail: null, disarm: true };
    return {
      arm: null,
      badge,
      detail: `Armed by ${arm.armedBy ?? "arming user not recorded by the node"} at ${arm.armedAt ?? "arm time not recorded by the node"}${typeof arm.expiresAt === "string" ? ` · armed until ${arm.expiresAt}` : ""}${arm.reason === null ? "" : `: ${arm.reason}`}`,
      disarm: true,
    };
  }
  const hint = DETAIL_HINT[arm.detail] ?? null;
  return {
    arm: { enabled: !arm.killSwitchActive, hint },
    badge,
    detail: null,
    disarm: arm.closeOnly === true || arm.detail === "void_mark_unreadable",
  };
};

// The same rules the server checks: one line, 10..280 characters, no edge spaces, not starting with "-".
export const reasonProblem = (reason: string): string | null => {
  if (reason.length < NAUTILUS_ARM_REASON_MIN)
    return `Write at least ${NAUTILUS_ARM_REASON_MIN} characters.`;
  if (reason.length > NAUTILUS_ARM_REASON_MAX)
    return `Use at most ${NAUTILUS_ARM_REASON_MAX} characters.`;
  if (reason !== reason.trim())
    return "Remove the spaces at the start and end.";
  if (/[\u0000-\u001f\u007f]/u.test(reason)) return "Use one line only.";
  if (reason.startsWith("-")) return "Do not start with -.";
  return null;
};
