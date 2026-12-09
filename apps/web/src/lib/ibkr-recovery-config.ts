import { resolveDeployStatusConfig } from "@darkfactory/api/server";
import { parseServerEnv } from "@darkfactory/config/server";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

// The 2FA recovery control needs the recovery service URL and its own token. Without them the
// account card and portfolio monitor show no button and send no recovery request.
export const isIbkrRecoveryConfigured = (
  source: EnvironmentSource = process.env
): boolean => {
  try {
    const env = parseServerEnv(source);
    return (
      resolveDeployStatusConfig(
        env.VERTEX_IBKR_RECOVERY_URL,
        env.VERTEX_IBKR_RECOVERY_TOKEN
      ) !== null
    );
  } catch {
    return false;
  }
};
