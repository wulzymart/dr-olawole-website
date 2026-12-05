import Image, { type ImageProps } from "next/image";
import { coverImageUrl } from "@/lib/article-urls";
import type { Post } from "@/lib/types";

type Props = Omit<ImageProps, "src" | "alt"> & { post: Pick<Post, "cover_media_id" | "cover_url" | "cover_alt"> };

export function ArticleImage({ post, ...props }: Props) {
  const src = coverImageUrl(post);
  if (!src) return null;
  return <Image {...props} src={src} alt={post.cover_alt ?? ""} unoptimized={!src.startsWith("/")} />;
}
