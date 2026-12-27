import { bookHues, bookInitial } from "../../lib/bookBadge";
import { useAppStore } from "../../store/useAppStore";

/** 笔记本的标识：带首字的色块，首页和切换笔记本的列表里颜色一致。 */
export function BookBadge({ name }: { name: string }) {
  const books = useAppStore((s) => s.books);
  const hue = bookHues([name, ...books.map((b) => b.name)]).get(name);
  return <span className={`book-badge hue-${hue}`} aria-hidden="true">{bookInitial(name)}</span>;
}
