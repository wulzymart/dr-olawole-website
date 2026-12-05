import "server-only";
import { getSchema, type JSONContent } from "@tiptap/core";
import { articleExtensions } from "@/components/editor/article-extensions";
import { isLocalAssetUrl } from "./article-urls";
import { isEmbedFrame, isEmbedVideo } from "./embed";

const schema = getSchema(articleExtensions());

function isSafeLink(value: unknown) {
  return typeof value === "string" &&
    (isLocalAssetUrl(value) || /^(?:https?:\/\/|mailto:|tel:|#)[^\s\x00-\x1f\x7f]+$/i.test(value));
}

export function readArticleDocument(value: unknown): JSONContent | null {
  if (value == null) return null;
  if (JSON.stringify(value).length > 600_000) throw new Error("Article document too large");

  const document = schema.nodeFromJSON(value);
  if (document.type !== schema.topNodeType) throw new Error("Invalid document root");
  document.check();
  document.descendants((node) => {
    if (!Object.values(node.attrs).every((attr) => attr === null || ["string", "number", "boolean"].includes(typeof attr))) {
      throw new Error("Invalid document attributes");
    }

    const { kind, src } = node.attrs;
    if (node.type.name === "videoEmbed" &&
        (typeof src !== "string" || !(kind === "iframe" ? isEmbedFrame(src) : kind === "video" && isEmbedVideo(src)))) {
      throw new Error("Unsupported video source");
    }
    if (node.type.name === "image" &&
        (typeof src !== "string" || !(/^(https?:\/\/)/i.test(src) || isLocalAssetUrl(src)))) {
      throw new Error("Unsupported image source");
    }
    if (node.marks.some(({ type, attrs }) => type.name === "link" && !isSafeLink(attrs.href))) {
      throw new Error("Unsupported link");
    }
  });
  return document.toJSON();
}
