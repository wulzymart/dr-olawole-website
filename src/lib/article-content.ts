import "server-only";
import { getSchema } from "@tiptap/core";
import { DOMSerializer, type Node } from "@tiptap/pm/model";
import { parseHTML } from "linkedom";
import { articleExtensions } from "@/components/editor/article-extensions";
import { isArticleLinkUrl, isLocalAssetUrl } from "./article-urls";
import { isEmbedFrame, isEmbedVideo } from "./embed";

const schema = getSchema(articleExtensions());
const serializer = DOMSerializer.fromSchema(schema);

export function readArticleDocument(value: unknown): Node | null {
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
    if (node.marks.some(({ type, attrs }) => type.name === "link" && !isArticleLinkUrl(attrs.href))) {
      throw new Error("Unsupported link");
    }
  });
  return document;
}

export function renderArticleDocument(article: Node): string {
  const { document } = parseHTML("<!doctype html><html></html>");
  const container = document.createElement("div");
  container.appendChild(serializer.serializeFragment(article.content, { document }));
  return container.innerHTML;
}
