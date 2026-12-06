import { describe, expect, it } from "vitest";
import {
  NotificationAuthorityError,
  notificationBinding,
  notificationEpochNanoseconds,
  notificationKey,
  notificationMilliseconds,
  notificationVersion,
  notificationVertexIdentifier,
  snapshotNotificationConsent,
  snapshotNotificationDispatchEvent,
  snapshotNotificationRecipientGrant,
} from "./validation.ts";

const baseRecipient = {
  accountAlias: "acct-1",
  channel: "phone" as const,
  destinationRef: "dest-1",
  environment: "research" as const,
  purpose: "operational-alert" as const,
  recipientKey: "recip-key-1",
  recipientRef: "recip-ref-1",
  tenantKey: "tenant-1",
};

describe("notification dispatch validation", () => {
  it("rejects invalid opaque keys, identifiers, timestamps, versions, channels, and intervals", () => {
    expect(() => notificationKey("")).toThrow(NotificationAuthorityError);
    expect(() => notificationVertexIdentifier(42)).toThrow(
      NotificationAuthorityError
    );
    expect(() => notificationVertexIdentifier("bad/id")).toThrow(
      NotificationAuthorityError
    );
    expect(() => notificationMilliseconds(-0)).toThrow(
      NotificationAuthorityError
    );
    expect(() => notificationVersion(1)).toThrow(NotificationAuthorityError);
    expect(() => notificationVersion("01")).toThrow(NotificationAuthorityError);
    expect(() =>
      notificationBinding({
        ...baseRecipient,
        channel: "sms" as never,
      })
    ).toThrow(NotificationAuthorityError);
    expect(() => notificationEpochNanoseconds(123)).toThrow(
      NotificationAuthorityError
    );
  });

  it("validates consent, recipient grant, and dispatch event snapshots", () => {
    const consent = snapshotNotificationConsent({
      ...baseRecipient,
      consentId: "consent-1",
      expiresAt: 2000,
      validFrom: 1000,
      version: "1",
    });
    expect(consent.consentId).toBe("consent-1");

    expect(() =>
      snapshotNotificationConsent({
        ...baseRecipient,
        consentId: "consent-1",
        expiresAt: 1000,
        validFrom: 1000,
        version: "1",
      })
    ).toThrow(NotificationAuthorityError);

    expect(() =>
      snapshotNotificationRecipientGrant({
        ...baseRecipient,
        configurationRef: "cfg-1",
        consentId: "consent-1",
        consentVersion: "1",
        cooldownMs: 500,
        expiresAt: 2000,
        grantId: "grant-1",
        templateVersion: "vertex-notification-v1",
        validFrom: 1000,
        version: "1",
      })
    ).toThrow(NotificationAuthorityError);

    expect(() =>
      snapshotNotificationDispatchEvent({
        accountAlias: "acct-1",
        environment: "research",
        eventId: "evt-1",
        expiresAt: "2026-09-25T01:00:00Z",
        kind: "unknown-kind",
        occurredAt: "2026-09-25T00:00:00Z",
      })
    ).toThrow(NotificationAuthorityError);
  });
});
