import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@darkfactory/ui";
import type { ReactNode } from "react";

export type ValidationTableProps = Readonly<{
  caption: string;
  columns: readonly string[];
  /** The first cell of a row is its header. */
  rows: readonly Readonly<{ key: string; cells: readonly ReactNode[] }>[];
}>;

/** A table of the sealed validation section: a scroll container of its own on a narrow screen. */
export const ValidationTable = ({
  caption,
  columns,
  rows,
}: ValidationTableProps) => (
  <div className="max-h-[32rem] overflow-auto">
    <Table
      className="w-full text-sm tabular-nums"
      containerClassName="overflow-visible"
      data-click-private=""
    >
      <TableCaption className="sr-only">{caption}</TableCaption>
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHead
              className="whitespace-nowrap py-1 pr-4 text-muted-foreground text-xs"
              key={column}
              scope="col"
            >
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            {row.cells.map((cell, index) =>
              index === 0 ? (
                <TableHead
                  className="h-auto min-w-40 whitespace-normal py-2 pr-4 font-normal"
                  key={columns[index]}
                  scope="row"
                >
                  {cell}
                </TableHead>
              ) : (
                <TableCell
                  className="whitespace-nowrap py-2 pr-4"
                  key={columns[index]}
                >
                  {cell}
                </TableCell>
              )
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </div>
);
