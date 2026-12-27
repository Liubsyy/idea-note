import { useMemo } from "react";
import { GitBranch } from "lucide-react";
import { settleConflict, splitConflicts, type Choice, type Part } from "../lib/conflicts";
import { useAppStore } from "../store/useAppStore";

/** 加密内容不解密就看不出差别，也不该把密文铺满屏幕。 */
function readable(lines: string[]): string {
  return lines
    .join("\n")
    .replace(/^[ \t]*(`{3,}|~{3,})[ \t]*secret\b[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm, "（一段加密内容）")
    .replace(/`secret \{[^}]*\}[^`]*`/g, "（加密内容）")
    .trim();
}

function Side({ name, lines }: { name: string; lines: string[] }) {
  const text = readable(lines);
  return (
    <div className="conflict-side">
      <div className="conflict-name">{name}</div>
      <div className={`conflict-text ${text ? "" : "c-muted"}`}>{text || "这里没有内容"}</div>
    </div>
  );
}

/** 冲突前后各留几行，看得出是哪一处；前面加上所在的小标题。 */
function context(part: Part | undefined, after: boolean): string {
  if (part?.kind !== "text") return "";
  const lines = part.lines.filter((l) => l.trim());
  if (after) return lines.slice(0, 2).join("\n");
  const near = lines.slice(-2);
  const heading = lines.filter((l) => /^#{1,6}\s/.test(l)).pop();
  return (heading && !near.includes(heading) ? [heading, "…", ...near] : near).join("\n");
}

/** 有冲突的笔记先在这里逐处选择，选完自动回到正常的阅读界面。 */
export function ConflictView() {
  const content = useAppStore((s) => s.content);
  const parts = useMemo(() => splitConflicts(content), [content]);
  const total = parts.filter((p) => p.kind === "conflict").length;

  const pick = (index: number, choice: Choice) => {
    const { setContent, save, showToast } = useAppStore.getState();
    setContent(settleConflict(content, index, choice));
    void save().then((ok) => {
      if (ok && total === 1) showToast("这篇的冲突处理完了，下次同步会推送", "success");
    });
  };

  let index = -1;
  return (
    <div className="scroll conflict-view">
      <p className="page-note">两台设备改了同样的地方，还有 {total} 处要选。选完后才会推送。</p>
      {parts.map((part, i) => {
        if (part.kind === "text") return null;
        const at = ++index;
        const [before, after] = [context(parts[i - 1], false), context(parts[i + 1], true)];
        return (
          <section key={i} aria-label={`第 ${at + 1} 处冲突`}>
            {before && <p className="conflict-context">{before}</p>}
            <div className="conflict">
              <div className="conflict-head"><GitBranch size={17} />两台设备改了同一处</div>
              <Side name="这台手机" lines={part.ours} />
              <Side name="电脑，已同步到远端" lines={part.theirs} />
              <div className="conflict-picks">
                <button onClick={() => pick(at, "ours")}>用手机的</button>
                <button onClick={() => pick(at, "theirs")}>用电脑的</button>
                <button onClick={() => pick(at, "both")}>都留下</button>
              </div>
            </div>
            {after && <p className="conflict-context">{after}</p>}
          </section>
        );
      })}
    </div>
  );
}
