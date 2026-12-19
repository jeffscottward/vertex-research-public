import { Skeleton } from "@darkfactory/ui";

export default function MacroDashboardLoading() {
  return (
    <div aria-busy="true" className="space-y-6" role="status">
      <span className="sr-only">Loading economic dashboard</span>
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-44 w-full" />
      <Skeleton className="h-80 w-full" />
    </div>
  );
}
