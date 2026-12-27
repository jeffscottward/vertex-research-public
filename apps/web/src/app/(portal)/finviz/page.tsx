import { parseFinvizView } from "../../../features/finviz/finviz-views.ts";
import { FinvizWorkspace } from "../../../features/finviz/finviz-workspace.tsx";

export const metadata = { title: "Finviz lists" };

type SearchParams = Promise<
  Readonly<Record<string, string | readonly string[] | undefined>>
>;

/** `?view=` restores the list; the workspace renders the header and keeps the URL in sync. */
export default async function FinvizPage({
  searchParams,
}: Readonly<{ searchParams: SearchParams }>) {
  return <FinvizWorkspace initial={parseFinvizView(await searchParams)} />;
}
