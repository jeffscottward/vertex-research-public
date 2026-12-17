import { Breadth90Card } from "../../../components/portal/breadth-90-card.tsx";
import { CrossAssetCard } from "../../../components/portal/cross-asset-card.tsx";
import { MacroReentryCard } from "../../../components/portal/macro-reentry-card.tsx";
import { MacroSentimentCard } from "../../../components/portal/macro-sentiment-card.tsx";
import { MarketContextPage } from "../../../components/portal/market-context-page.tsx";
import { MarketReadoutsCard } from "../../../components/portal/market-readouts-card.tsx";
import { OwnerMarketNotesCard } from "../../../components/portal/owner-market-notes-card.tsx";
import { OpenbbMarketsSection } from "../../../features/openbb/openbb-panels.tsx";

export const metadata = { title: "Market context" };

export default function MarketsPage() {
  return (
    <MarketContextPage
      belowHeader={
        <>
          <OwnerMarketNotesCard />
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
