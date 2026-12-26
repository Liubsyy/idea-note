/** 列表和搜索结果里显示的文字：去掉 Markdown 标记。 */
export const plainText = (line: string) =>
  line
    .replace(/^\s*(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|#{1,6}\s+|>\s*(?:\[![^\]]*\]\s*)?|\|\s*)+/, "")
    .replace(/!\[([^\]]*)\]\((?:<[^>]*>|[^)]*)\)/g, (_, alt: string) => alt || "图片")
    .replace(/\[([^\]]+)\]\((?:<[^>]*>|[^)]*)\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\s*\|\s*/g, "  ")
    .replace(/\*\*|~~|`/g, "")
    .trim();

/** 字数：不算空白、标记和密文。 */
export const countWords = (md: string) =>
  md
    .replace(/^\s*```secret[^\n]*\n[\s\S]*?^\s*```\s*$/gm, "")
    .split("\n")
    .filter((l) => !/^\s*(```|\|?[\s:|-]+\|?\s*$)/.test(l))
    .map(plainText)
    .join("")
    .replace(/\s/g, "").length;

/** 把文字按搜索词切开，匹配的部分单独成段。 */
export function markTerms(text: string, query: string): { text: string; hit: boolean }[] {
  const terms = query.trim().split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!terms.length) return [{ text, hit: false }];
  return text.split(new RegExp(`(${terms.join("|")})`, "gi")).map((part, i) => ({ text: part, hit: i % 2 === 1 })).filter((p) => p.text);
}
