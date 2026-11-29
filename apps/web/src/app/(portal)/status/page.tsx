import { PageHeader } from "@darkfactory/ui";

import { SystemStatusWorkspace } from "../../../components/portal/system-status-workspace.tsx";

export const metadata = { title: "System status" };

export default function SystemStatusPage() {
  return (
    <div className="space-y-8">
      <PageHeader title="System status" />
      <SystemStatusWorkspace />
    </div>
  );
}
