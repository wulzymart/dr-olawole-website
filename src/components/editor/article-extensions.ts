import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import TextAlign from "@tiptap/extension-text-align";
import { isArticleLinkUrl } from "@/lib/article-urls";
import { VideoEmbed } from "./video-embed";

export function articleExtensions() {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      link: { openOnClick: false, autolink: true, defaultProtocol: "https", isAllowedUri: isArticleLinkUrl },
    }),
    Image.configure({ allowBase64: false }),
    VideoEmbed,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
  ];
}
