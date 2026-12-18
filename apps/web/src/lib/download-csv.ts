// Shared client-side CSV download helper using a temporary Blob URL.
// Defers URL revocation briefly so Safari and Firefox finish reading the Blob.

export type CsvDownloadPayload = Readonly<{
  csv: string;
  filename: string;
}>;

export type CsvDownloadResult =
  | Readonly<{ saved: true }>
  | Readonly<{ saved: false; message: string }>;

const REVOKE_DELAY_MS = 1000;

export const downloadCsv = (
  output: CsvDownloadPayload,
  target: Document = document,
  revokeAfterMs: number = REVOKE_DELAY_MS
): void => {
  const url = URL.createObjectURL(
    new Blob([output.csv], { type: "text/csv;charset=utf-8" })
  );
  const link = target.createElement("a");
  link.href = url;
  link.download = output.filename;
  link.rel = "noopener";
  target.body.append(link);
  link.click();
  link.remove();
  if (revokeAfterMs <= 0) {
    URL.revokeObjectURL(url);
    return;
  }
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, revokeAfterMs);
};

/** Safe wrapper that catches Blob/URL failures and returns a definite status message. */
export const saveCsvFile = (
  output: CsvDownloadPayload,
  target: Document = document,
  revokeAfterMs: number = REVOKE_DELAY_MS
): CsvDownloadResult => {
  try {
    downloadCsv(output, target, revokeAfterMs);
    return { saved: true };
  } catch {
    return {
      message: "CSV export failed: this browser blocked Blob download.",
      saved: false,
    };
  }
};
