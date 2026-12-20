import { PageHeader } from "@darkfactory/ui";
import { headers } from "next/headers";

import { ChartsWorkspace } from "../../../components/portal/charts-workspace.tsx";
import { getRequestPortalSession } from "../../../lib/request-portal-session.ts";

export const metadata = { title: "Charts" };

export default async function ChartsPage() {
  const requestHeaders = await headers();
  const session = await getRequestPortalSession(
    requestHeaders.get("cookie"),
    requestHeaders.get("cf-connecting-ip")
  );
  const isGuest = session?.isGuest === true || session?.role === "guest";
  return (
    <div className="space-y-8">
      <PageHeader title="Charts" />
      <ChartsWorkspace guestMode={isGuest} />
    </div>
  );
}
