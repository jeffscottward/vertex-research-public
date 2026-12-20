import { headers } from "next/headers";

import { Breadth90Card } from "../../../components/portal/breadth-90-card.tsx";
import { CrossAssetCard } from "../../../components/portal/cross-asset-card.tsx";
import { MacroReentryCard } from "../../../components/portal/macro-reentry-card.tsx";
import { MacroSentimentCard } from "../../../components/portal/macro-sentiment-card.tsx";
import { MarketContextPage } from "../../../components/portal/market-context-page.tsx";
import { MarketReadoutsCard } from "../../../components/portal/market-readouts-card.tsx";
import { OwnerMarketNotesCard } from "../../../components/portal/owner-market-notes-card.tsx";
import { OpenbbMarketsSection } from "../../../features/openbb/openbb-panels.tsx";
import { getRequestPortalSession } from "../../../lib/request-portal-session.ts";

export const metadata = { title: "Market context" };

export default async function MarketsPage() {
  const requestHeaders = await headers();
  const session = await getRequestPortalSession(
    requestHeaders.get("cookie"),
    requestHeaders.get("cf-connecting-ip")
  );
  const isGuest = session?.isGuest === true || session?.role === "guest";
  return (
    <MarketContextPage
      belowHeader={
        <>
          {isGuest ? null : <OwnerMarketNotesCard />}
          <Breadth90Card />
          <MacroReentryCard />
          <MarketReadoutsCard />
          <CrossAssetCard />
          <MacroSentimentCard />
        </>
      }
      macroCurves={<OpenbbMarketsSection />}
    />
  );
}
