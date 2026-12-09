"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Upload } from "lucide-react";
import { importCsv, type CsvImportSummary } from "@/app/dashboard/social/actions";
import { fmtDateTime } from "@/lib/format";
import { CSV_HEADER, MAX_CSV_ROWS, parseScheduledCsv } from "@/lib/social/csv";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Paste-or-upload CSV importer: previews every line, then schedules the valid ones. */
export function BulkImport({ timezone }: { timezone: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [raw, setRaw] = useState("");
  const [summary, setSummary] = useState<CsvImportSummary | null>(null);

  const parsed = useMemo(() => (raw.trim() ? parseScheduledCsv(raw, timezone) : null), [raw, timezone]);

  function replace(text: string) {
    setRaw(text);
    setSummary(null);
  }

  async function loadFile(file: File | null) {
    if (!file) return;
    replace(await file.text());
  }

  function submit() {
    start(async () => {
      const result = await importCsv(raw);
      setSummary(result);
      if (result.created > 0) {
        toast.success(`${plural(result.created, "post")} scheduled`);
        router.refresh();
        if (result.errors.length === 0) setRaw("");
      } else if (result.skipped > 0) {
        toast.info(`${plural(result.skipped, "row")} already scheduled`);
        if (result.errors.length === 0) setRaw("");
      } else if (result.errors.length > 0) {
        toast.error("Nothing was scheduled. Check the errors.");
      } else {
        toast.error("Nothing to import.");
      }
    });
  }

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Upload a CSV</CardTitle>
          <p className="text-sm text-muted-foreground">
            One post per row, starting with the header{" "}
            <code className="font-mono text-xs">{CSV_HEADER}</code>. Dates and times are read
            in {timezone}, up to {MAX_CSV_ROWS} rows per import.
          </p>
        </CardHeader>
        <CardContent className="grid gap-5">
          <div className="grid gap-2">
            <Label htmlFor="csv-file">CSV file</Label>
            <Input
              id="csv-file"
              type="file"
              accept=".csv,text/csv"
              disabled={pending}
              onChange={(event) => void loadFile(event.target.files?.[0] ?? null)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="csv-text">Or paste it</Label>
            <Textarea
              id="csv-text"
              value={raw}
              rows={8}
              spellCheck={false}
              className="font-mono text-sm"
              placeholder={`${CSV_HEADER}\n2026-12-10,09:00,x,post,Hello`}
              onChange={(event) => replace(event.target.value)}
            />
          </div>
        </CardContent>
      </Card>

      {parsed && (
        <Card>
          <CardHeader>
            <CardTitle>Preview</CardTitle>
            <p className="text-sm text-muted-foreground">
              {plural(parsed.rows.length, "row")} ready to schedule
              {parsed.errors.length > 0 ? `, ${plural(parsed.errors.length, "line")} with problems` : ""}.
              Valid rows are imported even when other lines fail.
            </p>
          </CardHeader>
          <CardContent className="grid gap-5">
            {parsed.rows.length > 0 && (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Line</TableHead>
                      <TableHead>When</TableHead>
                      <TableHead>Network</TableHead>
                      <TableHead>Kind</TableHead>
                      <TableHead>Content</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {parsed.rows.map((row) => (
                      <TableRow key={row.line}>
                        <TableCell className="text-sm text-muted-foreground">{row.line}</TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {fmtDateTime(row.scheduledAt, timezone)}
                        </TableCell>
                        <TableCell><Badge variant="outline">{PLATFORM_LABELS[row.platform]}</Badge></TableCell>
                        <TableCell className="text-sm">{row.kind}</TableCell>
                        <TableCell className="max-w-72 truncate text-sm">{row.content}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {parsed.errors.length > 0 && (
              <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
                <p className="text-sm font-semibold text-destructive">These lines will be skipped</p>
                <ul className="mt-2 grid gap-1 text-sm">
                  {parsed.errors.map((error) => (
                    <li key={`${error.line}-${error.message}`}>
                      <span className="font-mono text-xs text-muted-foreground">Line {error.line}:</span>{" "}
                      {error.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex justify-end">
              <Button type="button" disabled={pending || parsed.rows.length === 0} onClick={submit}>
                {pending ? <Loader2 className="animate-spin" /> : <Upload />}
                Import {plural(parsed.rows.length, "post")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {summary && (
        <Card>
          <CardHeader>
            <CardTitle>Import result</CardTitle>
            <p className="text-sm text-muted-foreground">
              {summary.created} scheduled, {summary.skipped} skipped, {plural(summary.errors.length, "problem")}.
              Nothing was published.
            </p>
          </CardHeader>
          {summary.errors.length > 0 && (
            <CardContent>
              <ul className="grid gap-1 text-sm">
                {summary.errors.map((error) => (
                  <li key={`${error.line}-${error.message}`}>
                    <span className="font-mono text-xs text-muted-foreground">Line {error.line}:</span>{" "}
                    {error.message}
                  </li>
                ))}
              </ul>
            </CardContent>
          )}
        </Card>
      )}
    </div>
  );
}
