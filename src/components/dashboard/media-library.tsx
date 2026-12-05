"use client";

import { useEffect, useId, useState } from "react";
import Image from "next/image";
import { CircleAlert, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MEDIA_TYPES, type MediaItem, type MediaKind, type MediaPage } from "@/lib/media/types";
import { uploadEditorialMedia } from "@/lib/upload";

const TYPE_LABELS = {
  "image/jpeg": "JPG",
  "image/png": "PNG",
  "image/webp": "WebP",
  "image/gif": "GIF",
  "image/avif": "AVIF",
  "video/mp4": "MP4",
  "video/webm": "WebM",
};

export function MediaPicker({ onSelect }: { onSelect: (item: MediaItem) => void }) {
  return <MediaBrowser kind="image" onSelect={onSelect} />;
}

function MediaBrowser({ kind, onSelect, revision = 0 }: {
  kind?: MediaKind;
  onSelect?: (item: MediaItem) => void;
  revision?: number;
}) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: MediaPage; error?: string }>();
  const params = new URLSearchParams({ q: query.trim(), page: String(page) });
  if (kind) params.set("kind", kind);
  const search = params.toString();
  const key = JSON.stringify([search, revision, retry]);
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/media?${search}`, { signal: controller.signal });
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.error ?? "Could not load your media.");
        }
        const data: MediaPage = await response.json();
        if (!controller.signal.aborted) setResult({ key, data });
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({ key, error: error instanceof Error ? error.message : "Could not load your media." });
        }
      }
    }, 180);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [key, search]);

  return (
    <div className="grid gap-4">
      <div className="grid max-w-md gap-2">
        <Label htmlFor={searchId}>Search media</Label>
        <Input id={searchId} type="search" value={query} maxLength={200} onChange={(event) => {
          setQuery(event.target.value);
          setPage(1);
        }} />
      </div>
      {!current && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 animate-spin" /> Loading media…
        </p>
      )}
      {current?.error && (
        <div className="grid justify-items-start gap-2">
          <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
            <CircleAlert aria-hidden className="size-4" /> {current.error}
          </p>
          <Button variant="outline" size="sm" type="button" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
        </div>
      )}
      {current?.data && (
        <>
          <span className="sr-only" role="status">{current.data.items.length} files on this page</span>
          {current.data.items.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">{query.trim() ? "No matching files." : "No media files yet."}</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {current.data.items.map((item) => (
                <li key={item.id} className="min-w-0 overflow-hidden rounded-xl border bg-card">
                  <MediaThumbnail item={item} />
                  <div className="grid gap-1 p-3">
                    <p className="break-words text-sm font-semibold">{item.name}</p>
                    <p className="text-xs text-muted-foreground">{TYPE_LABELS[item.type]}</p>
                    {item.alt && <p className="break-words text-xs text-muted-foreground">{item.alt}</p>}
                    {onSelect ? (
                      <Button size="sm" variant="outline" type="button" className="mt-2"
                        aria-label={`Select ${item.name}`} onClick={() => onSelect(item)}>Select</Button>
                    ) : (
                      <a href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.name} in a new tab`}
                        className="mt-2 w-fit text-sm font-semibold text-coral-700 underline underline-offset-4">Open file</a>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {(page > 1 || current.data.nextPage) && (
            <nav aria-label="Media pages" className="flex items-center justify-between gap-3">
              <Button size="sm" type="button" variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-sm text-muted-foreground">Page {page}</span>
              <Button size="sm" type="button" variant="outline" disabled={!current.data.nextPage} onClick={() => setPage(page + 1)}>Next</Button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}

function MediaThumbnail({ item }: { item: MediaItem }) {
  return (
    <div className="relative aspect-video overflow-hidden bg-mint-100">
      {item.type.startsWith("image/") ? (
        <Image src={item.url} alt={item.alt} fill sizes="(min-width: 1024px) 220px, (min-width: 640px) 30vw, 45vw" className="object-cover" />
      ) : (
        <video src={item.url} preload="metadata" muted playsInline aria-hidden className="size-full object-cover" />
      )}
    </div>
  );
}

export function MediaLibrary() {
  const [alt, setAlt] = useState("");
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  async function upload(file: File) {
    setUploading(true);
    setStatus("");
    setError("");
    try {
      const item = await uploadEditorialMedia(file, { alt });
      setStatus(`${item.name} uploaded.`);
      setAlt("");
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Upload failed. Please try again.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="grid gap-8">
      <div className="grid max-w-2xl gap-4 rounded-2xl border bg-card p-5 sm:grid-cols-2">
        <div className="grid content-start gap-2">
          <Label htmlFor="media-alt">Image description (alt text)</Label>
          <Input id="media-alt" value={alt} disabled={uploading} maxLength={200} onChange={(event) => setAlt(event.target.value)} />
        </div>
        <div className="grid content-start gap-2">
          <Label htmlFor="media-file">Upload an editorial file</Label>
          <Input id="media-file" type="file" accept={MEDIA_TYPES.join(",")} disabled={uploading} aria-describedby="media-file-hint"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void upload(file);
            }} />
          <p id="media-file-hint" className="text-xs text-muted-foreground">Images up to 50 MB and videos up to 50 MiB. Upload only files intended for the public website.</p>
        </div>
        {(uploading || status) && <p role="status" className="text-sm sm:col-span-2">{uploading ? "Uploading…" : status}</p>}
        {error && <p role="alert" className="text-sm text-destructive sm:col-span-2">{error}</p>}
      </div>
      <MediaBrowser revision={revision} />
    </div>
  );
}
