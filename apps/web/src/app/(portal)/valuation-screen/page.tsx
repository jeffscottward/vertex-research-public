import { ValuationScreenWorkspace } from "../../../components/portal/valuation-screen-workspace.tsx";

export const metadata = { title: "Valuation screen" };

/** The workspace renders the header, loads the favorites pick list and screens each ticker. */
export default function ValuationScreenPage() {
  return <ValuationScreenWorkspace />;
}
