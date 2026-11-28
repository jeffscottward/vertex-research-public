import { QuantLabWorkspace } from "../../../components/portal/quant-lab-workspace.tsx";

export const metadata = { title: "Quant lab" };

/** Research calculators that rebuild the London Strategic Edge tools; see docs/vertex-rebuild/londonstrategicedge-tools.md. */
export default function QuantLabPage() {
  return <QuantLabWorkspace />;
}
