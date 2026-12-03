// What: Shared helper for retrying order actions after a passkey step-up check.
// Used by: apps/web/src/components/portal/ order submission and cancellation flows.
import {
  type PasskeyFactorVerifyResult,
  runPasskeyFactorCheck,
} from "../../lib/passkey-factor-client.ts";

export const isStepUpRequiredError = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  return "code" in error && error.code === "STEP_UP_REQUIRED";
};

export const runWithOrderStepUp = async <T>(
  action: () => Promise<T>,
  verifyFactor: () => Promise<PasskeyFactorVerifyResult> = runPasskeyFactorCheck
): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (!isStepUpRequiredError(error)) {
      throw error;
    }
    const check = await verifyFactor();
    if (!check.ok) {
      throw new Error(check.message);
    }
    return await action();
  }
};
