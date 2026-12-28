import { useState } from "react";
import { BASE_NAMES, cleanSub, DEFAULT_DIRS, type FileBase, type FileKind } from "../../lib/fileDirs";
import { basename } from "../../lib/fs";
import { useAppStore } from "../../store/useAppStore";
import { fileDirsOf, useSettingsStore } from "../../store/useSettingsStore";

const BASES: FileBase[] = ["project", "relative"];
const NAMES: Record<FileKind, string> = { image: "图片", attachment: "附件" };

export const ImageDir = () => <FileDirSheet kind="image" />;
export const AttachmentDir = () => <FileDirSheet kind="attachment" />;

/** 图片或附件存到哪里，改的是当前笔记本的。 */
function FileDirSheet({ kind }: { kind: FileKind }) {
  const book = basename(useAppStore((s) => s.workspacePath) ?? "");
  const [dir, setDir] = useState(() => fileDirsOf(book)[kind]);
  const [error, setError] = useState("");
  const name = NAMES[kind];
  const initial = DEFAULT_DIRS[kind];
  let sub: string | null = null;
  try { sub = cleanSub(dir.sub); } catch { /* 还没填对，先不显示例子 */ }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const next = { base: dir.base, sub: cleanSub(dir.sub) };
      const { fileDirs, update } = useSettingsStore.getState();
      update({ fileDirs: { ...fileDirs, [book]: { ...fileDirsOf(book), [kind]: next } } });
      useAppStore.getState().closeSheet();
      useAppStore.getState().showToast("已保存", "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <form className="sheet-form" onSubmit={submit}>
      <h2>{name}存到哪里</h2>
      <div className="chips" role="radiogroup" aria-label="从哪里算起">
        {BASES.map((base) => (
          <button key={base} type="button" role="radio" aria-checked={dir.base === base} className={dir.base === base ? "on" : ""} onClick={() => setDir({ ...dir, base })}>{BASE_NAMES[base]}</button>
        ))}
      </div>
      <label className="field-label">子文件夹，可以不填
        <input className={`field ${error ? "wrong" : ""}`} autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
          placeholder={initial.sub} value={dir.sub} onChange={(e) => { setDir({ ...dir, sub: e.target.value }); setError(""); }} />
      </label>
      {error ? <p className="form-error" role="alert">{error}</p> : sub !== null && (
        <p className="form-hint">例如，在“会议/周会”里插入的{name}会存到“{[dir.base === "relative" ? "会议" : book, sub].filter(Boolean).join("/")}”。没有的文件夹会自动建好，以前的文件不会移动。</p>
      )}
      <button className="primary">保存</button>
      {(dir.base !== initial.base || dir.sub !== initial.sub) && <button type="button" className="plain" onClick={() => { setDir(initial); setError(""); }}>恢复默认</button>}
    </form>
  );
}
