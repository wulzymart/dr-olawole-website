"use client";

import { useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Subscriber, SubscriberStatus } from "@/lib/types";

const STATUS_LABEL: Record<SubscriberStatus, string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  unsubscribed: "Unsubscribed",
};

const STATUS_VARIANT: Record<SubscriberStatus, "warning" | "success" | "muted"> = {
  pending: "warning",
  confirmed: "success",
  unsubscribed: "muted",
};

type Filter = SubscriberStatus | "all";

export function SubscriberList({ subscribers }: { subscribers: Subscriber[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const rows = filter === "all" ? subscribers : subscribers.filter((s) => s.status === filter);

  return (
    <section aria-labelledby="subscribers-title" className="mt-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="subscribers-title" className="font-display text-2xl font-semibold">Newsletter subscribers</h2>
          <p className="mt-1 max-w-[60ch] text-muted-foreground">
            The latest 100 addresses. Confirmed means the person opened the double opt-in link.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link href="/dashboard/content/subscribers/export">
            <Download /> Export CSV
          </Link>
        </Button>
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        {(["all", "confirmed", "pending", "unsubscribed"] as const).map((value) => (
          <Button key={value} size="sm" variant={filter === value ? "default" : "outline"} onClick={() => setFilter(value)}>
            {value === "all" ? "All" : STATUS_LABEL[value]}
          </Button>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed py-12 text-center">
          <p className="font-display text-xl font-semibold">No subscribers here yet</p>
          <p className="mt-1 text-muted-foreground">Sign-ups from the website will appear in this list.</p>
        </div>
      ) : (
        <div className="mt-6 rounded-2xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Joined</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((s) => (
                <TableRow key={s.id}>
                  <TableCell>
                    <p className="font-medium">{s.email}</p>
                    {s.name && <p className="text-sm text-muted-foreground">{s.name}</p>}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[s.status]}>{STATUS_LABEL[s.status]}</Badge>
                  </TableCell>
                  <TableCell className="capitalize text-muted-foreground">{s.source}</TableCell>
                  <TableCell className="text-muted-foreground">{s.created_at.slice(0, 10)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
