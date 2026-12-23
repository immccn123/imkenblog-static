import { visit } from "unist-util-visit";
import { MEDIA_BASE_URL } from "./consts";

function resolveMediaUrl(url: string): string {
	if (url.startsWith("media://")) {
		const path = url.slice("media://".length).replace(/^\/+/, "");
		return `${MEDIA_BASE_URL}/${path}`;
	}
	return url;
}

export function rehypeRewriteUrl() {
	return (ast: import("hast").Root) => {
		visit(ast, "element", (node) => {
			if (node.tagName === "a") {
				const href = node.properties.href;
				if (href === undefined || href === null) return;
				const resolved = resolveMediaUrl(href.toString());
				node.properties.href = resolved;
				if (resolved.match(/^(http|https):\/\//)) {
					node.properties.target = "_blank";
					node.properties.rel = ["noreferrer", "noopener"];
				}
			} else if (node.tagName === "img") {
				const src = node.properties.src;
				if (src === undefined || src === null) return;
				node.properties.src = resolveMediaUrl(src.toString());
				node.properties.loading ??= "lazy";
			}
		});
	};
}
