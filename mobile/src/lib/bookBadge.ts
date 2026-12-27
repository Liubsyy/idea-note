/** 色块有几种颜色，要和 mobile.css 里的 .hue-0 到 .hue-7 对得上。 */
export const HUES = 8;

const hash = (s: string) => [...s].reduce((n, c) => (n * 31 + c.codePointAt(0)!) >>> 0, 7);

/** 每个笔记本的颜色由名字决定，撞色时往后顺延，所以 8 个以内互不相同。 */
export function bookHues(names: string[]): Map<string, number> {
  const hues = new Map<string, number>();
  const used = new Set<number>();
  for (const name of [...new Set(names)].sort()) {
    let hue = hash(name) % HUES;
    if (used.size < HUES) while (used.has(hue)) hue = (hue + 1) % HUES;
    used.add(hue);
    hues.set(name, hue);
  }
  return hues;
}

/** 色块上的字：名字里第一个文字或数字，都没有时用第一个字符。 */
export const bookInitial = (name: string) => (name.match(/[\p{L}\p{N}]/u)?.[0] ?? [...name][0] ?? "").toUpperCase();
