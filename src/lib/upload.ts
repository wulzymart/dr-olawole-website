"use client";

import { isMediaType, mediaSizeLimit, mediaSizeMessage, type MediaItem, type MediaKind } from "@/lib/media/types";

/** Downscales large photos before upload so pages stay fast. */
async function shrinkImage(file: File, maxEdge = 2000): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 1_500_000) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const type = file.type === "image/png" ? "image/webp" : file.type;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.86));
    if (!blob || blob.type !== type || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, type === "image/webp" ? ".webp" : ".jpg"), { type });
  } finally {
    bitmap.close();
  }
}

async function uploadRequest(url: string, init: RequestInit, retry = false): Promise<Response> {
  const response = await fetch(url, init).catch((error: unknown) => {
    if (retry) return fetch(url, init);
    throw error;
  });
  if (retry && response.status >= 500) return uploadRequest(url, init);
  if (response.ok) return response;
  const body = await response.json().catch(() => null);
  throw new Error(body?.error ?? "Upload failed. Please try again.");
}

export async function uploadEditorialMedia(
  file: File,
  { alt = "", kind }: { alt?: string; kind?: MediaKind } = {},
): Promise<MediaItem> {
  if (!isMediaType(file.type) || (kind && !file.type.startsWith(`${kind}/`))) {
    throw new Error(kind === "image" ? "Choose a JPG, PNG, WebP, GIF or AVIF image." : "Choose a supported image or video.");
  }
  const prepared = await shrinkImage(file);
  if (!prepared.size) throw new Error("Choose a file that contains an image or video.");
  if (prepared.size > mediaSizeLimit(prepared.type)) throw new Error(mediaSizeMessage(prepared.type));

  const initiated = await uploadRequest("/api/media", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: file.name, type: prepared.type, size: prepared.size, alt }),
  });
  const { id } = await initiated.json() as { id: string };
  const path = `/api/media/${id}`;
  await uploadRequest(path, { method: "PUT", headers: { "Content-Type": prepared.type }, body: prepared }, true);
  const completed = await uploadRequest(path, { method: "POST" }, true);
  return completed.json();
}

export async function uploadMedia(file: File, folder = "uploads"): Promise<string> {
  const kind = folder === "profile" || folder === "covers" ? "image" : undefined;
  return (await uploadEditorialMedia(file, { kind })).url;
}
