import { Badge } from "@/components/ui/badge";
import { PLATFORM_LABELS, textLimit } from "@/lib/social/platforms";
import type { Platform } from "@/lib/social/types";

export interface PreviewAccount {
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
}

export interface PreviewMedia {
  id: string;
  url: string;
  type: string;
  alt: string;
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

/** The platform frame for one channel: header, caption, media and limit warning. */
export function PlatformPreview({
  platform,
  account,
  text,
  media,
}: {
  platform: Platform;
  account: PreviewAccount | null;
  text: string;
  media: PreviewMedia[];
}) {
  const label = PLATFORM_LABELS[platform];
  const over = text.length - textLimit(platform);
  const name = account?.displayName || label;
  const username = account?.username;

  return (
    <div aria-label={`${label} preview`} className="rounded-2xl border border-border bg-white p-4 shadow-xs">
      <div className="flex items-center gap-3">
        {account?.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={account.avatarUrl} alt="" className="size-10 shrink-0 rounded-full object-cover" />
        ) : (
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-mint-100 font-display text-base font-semibold text-pine-900">
            {initial(name)}
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {username ? `@${username} · ` : ""}{label}
          </p>
        </div>
        <Badge variant="muted" className="ml-auto">{label}</Badge>
      </div>

      <p className="mt-3 text-sm whitespace-pre-wrap break-words">
        {text.trim() ? text : <span className="text-muted-foreground">Your caption will appear here.</span>}
      </p>

      {media.length > 0 && (
        <ul className="mt-3 grid grid-cols-2 gap-2">
          {media.map((item) => (
            <li key={item.id} className="overflow-hidden rounded-lg border bg-mint-50">
              {item.type.startsWith("video/") ? (
                <video src={item.url} aria-label={item.alt} muted playsInline controls className="aspect-video w-full object-cover" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.url} alt={item.alt} className="aspect-video w-full object-cover" />
              )}
            </li>
          ))}
        </ul>
      )}

      {over > 0 && (
        <p role="alert" className="mt-3 text-sm font-medium text-destructive">
          {over} character{over === 1 ? "" : "s"} over the {label} limit of {textLimit(platform)}.
        </p>
      )}
    </div>
  );
}
