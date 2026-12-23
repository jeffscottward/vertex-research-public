import { oc } from "@orpc/contract";
import { z } from "zod";

import { PORTFOLIO_ACCOUNT_MODES } from "./portfolio-monitor.ts";

// Read-only margin alert (card vertex-margin-use-alert): warns when the IBKR account uses much of
// its margin, or when the portfolio monitor's margin data stopped updating in the regular session.
// Percentages and times only, no money amounts. Nothing here can place, change or cancel an order,
// and no order gate reads these thresholds.

// fresh: IBKR sent account values recently. stale: it did not, in the regular session. waiting: a
// short gap (reader start or reconnect). off-hours: old or absent data outside the regular session,
// which is normal. not-reported: the reader is an old version that sends no margin time.
export const MARGIN_DATA_STATES = [
  "fresh",
  "stale",
  "waiting",
  "off-hours",
  "not-reported",
] as const;
export const MARGIN_USE_LEVELS = ["ok", "warning", "critical"] as const;
const MARGIN_ALERT_KINDS = ["alert", "recovery"] as const;

const MarginAlertMessageSchema = z.strictObject({
  body: z.string(),
  kind: z.enum(MARGIN_ALERT_KINDS),
  title: z.string(),
});

const MarginAlertCheckOutputSchema = z.strictObject({
  accountMode: z.enum(PORTFOLIO_ACCOUNT_MODES).nullable(),
  action: z.enum([
    "noop",
    "in-flight",
    "prune-active",
    "clear-pending",
    "alert",
    "recovery",
  ]),
  activeAlertKeys: z.array(z.string()),
  checkedAt: z.date(),
  dataState: z.enum(MARGIN_DATA_STATES),
  delivery: z.enum(["sent", "not-configured", "failed", "dry-run"]).nullable(),
  dryRun: z.boolean(),
  // Last IBKR account value received by the reader; null when unknown.
  marginAsOf: z.string().nullable(),
  // False: some account sent no margin values, so the real use can be higher than marginUsePct.
  marginUseComplete: z.boolean(),
  marginUseLevel: z.enum(MARGIN_USE_LEVELS).nullable(),
  // Maintenance margin as a percent of equity with loan value; null when unknown.
  marginUsePct: z.number().nullable(),
  ntfyConfigured: z.boolean(),
  // Set when ntfy did not deliver: the scheduler posts it to chat, then calls recordChat.
  pendingChat: MarginAlertMessageSchema.extend({
    eventId: z.string(),
  }).nullable(),
  plannedAlert: MarginAlertMessageSchema.nullable(),
  staleReason: z.string().nullable(),
});

const MarginAlertChatSchema = z.strictObject({
  delivery: z.enum(["sent", "failed"]),
  eventId: z.string().min(1).max(80),
});

export type MarginDataState = (typeof MARGIN_DATA_STATES)[number];
export type MarginUseLevel = (typeof MARGIN_USE_LEVELS)[number];
export type MarginAlertMessage = z.infer<typeof MarginAlertMessageSchema>;
export type MarginAlertCheckOutput = z.infer<
  typeof MarginAlertCheckOutputSchema
>;
export type MarginAlertChat = z.infer<typeof MarginAlertChatSchema>;

const marginAlert = oc.errors({
  BAD_REQUEST: { message: "Invalid request", status: 400 },
  FORBIDDEN: { message: "Forbidden", status: 403 },
  NOT_CONFIGURED: {
    message: "Portfolio monitor endpoint not configured",
    status: 503,
  },
  STORAGE_ERROR: {
    message: "Margin alert storage: database request failed",
    status: 503,
  },
  UNAUTHORIZED: { message: "Authentication required", status: 401 },
});
const tags = ["Portfolio monitor"];

export const marginAlertContract = {
  check: marginAlert
    .route({
      method: "POST",
      operationId: "marginAlert.check",
      path: "/portfolio-monitor/margin-alert/check",
      summary:
        "Scheduler: read the IBKR margin use and margin data age, and send an alert when a limit is crossed (read-only for the account)",
      tags,
    })
    .input(z.strictObject({ dryRun: z.boolean().default(false) }))
    .output(MarginAlertCheckOutputSchema),
  recordChat: marginAlert
    .route({
      method: "POST",
      operationId: "marginAlert.recordChat",
      path: "/portfolio-monitor/margin-alert/chat-delivery",
      summary:
        "Scheduler: acknowledge chat fallback delivery of a pending margin alert",
      tags,
    })
    .input(MarginAlertChatSchema)
    .output(MarginAlertChatSchema.extend({ committed: z.boolean() })),
};
