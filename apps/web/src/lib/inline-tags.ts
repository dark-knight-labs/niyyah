/**
 * Inline #tags in plan text (B-167): "AI Engineering #podcast", "প্রশ্নবিদ্যা সিরিজ #প্রশ্নবিদ্যা", "#alamin-thinks". A tag is # and then
 * letters (any script, with their combining marks, so Bengali vowel signs and the virama stay inside the tag), digits, _ or -.
 */
export const TAG_RE = /#[\p{L}\p{M}\p{N}_-]+/gu;

export type TextPiece = { tag: false; text: string } | { tag: true; text: string };

/** The text cut into plain runs and #tags, in order; joining the pieces gives the text back. */
export function splitTags(text: string): TextPiece[] {
  const out: TextPiece[] = [];
  let at = 0;
  for (const m of text.matchAll(TAG_RE)) {
    const start = m.index ?? 0;
    // "a#b" is not a tag: one must start the text or follow a space or an opening bracket.
    if (start > 0 && !/[\s([{]/u.test(text[start - 1])) continue;
    if (start > at) out.push({ tag: false, text: text.slice(at, start) });
    out.push({ tag: true, text: m[0] });
    at = start + m[0].length;
  }
  if (at < text.length) out.push({ tag: false, text: text.slice(at) });
  return out;
}

/** The #tags of a text, without the #, in order and once each. */
export const tagsOf = (text: string): string[] => [...new Set(splitTags(text).filter((p) => p.tag).map((p) => p.text.slice(1)))];

/** Tags to show after an item's title: its tags (products and plain tags) not already typed in the text and not the row's own product. */
export function extraTags(text: string, tags: string[] = [], rowProduct: string | null = null): string[] {
  const typed = new Set(tagsOf(text).map((t) => t.toLowerCase()));
  const own = rowProduct?.toLowerCase();
  return [...new Set(tags)].filter((t) => !typed.has(t.toLowerCase()) && t.toLowerCase() !== own);
}
