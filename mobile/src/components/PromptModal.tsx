import { useEffect, useRef, useState } from "react";
import { Folder, FileText } from "lucide-react";
import { useAppStore, type PromptRequest } from "../store/useAppStore";

type PromptField = NonNullable<PromptRequest["fields"]>[number];

const reason = (e: unknown) => (typeof e === "string" ? e : (e as Error)?.message || "操作失败");

/** 填名字、链接、图片地址的面板，从底部弹出。请求的格式和电脑版相同，编辑器那边不用改。 */
export function PromptModal() {
  const prompt = useAppStore((s) => s.prompt);
  const [seen, setSeen] = useState({ prompt, id: 0 });
  // 每次打开都从头开始，不带上一次填的内容。
  if (seen.prompt !== prompt) setSeen({ prompt, id: seen.id + 1 });
  return prompt && <Prompt key={seen.id} request={prompt} />;
}

function Prompt({ request }: { request: PromptRequest }) {
  const close = useAppStore((s) => s.closePrompt);
  const { title, subtitle, icon, placeholder, confirmLabel, fields } = request;
  const [value, setValue] = useState(request.defaultValue);
  const [values, setValues] = useState(() => Object.fromEntries((fields ?? []).map((f) => [f.name, f.defaultValue])));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  // 点按钮的同时就聚焦，iOS 才会弹出键盘。
  useEffect(() => {
    const input = form.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, []);

  // 同一个 group 的几项（图片的宽 × 高）排在一行，共用标签和说明。
  const rows: PromptField[][] = [];
  for (const field of fields ?? []) {
    const last = rows[rows.length - 1];
    if (field.group && last?.[0].group === field.group) last.push(field);
    else rows.push([field]);
  }

  const attempt = async (run: () => void | Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await run();
    } catch (e) {
      setError(reason(e));
    }
    setBusy(false);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fields && !value.trim()) return;
    void attempt(async () => { await request.onSubmit(value, values); close(); });
  };
  const change = (name: string, next: string) => { setValues((v) => ({ ...v, [name]: next })); setError(""); };
  const pick = (field: PromptField) => void attempt(async () => {
    const next = await field.onAction?.();
    if (next) change(field.name, next);
  });

  return (
    <>
      <div className="scrim prompt-scrim" onClick={close} />
      <div className="sheet prompt-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="grip" />
        <form ref={form} className="sheet-form" onSubmit={submit}>
          <div className="prompt-head">
            {icon && <span className={`prompt-icon ${icon}`}>{icon === "folder" ? <Folder size={24} strokeWidth={1.9} /> : <FileText size={24} strokeWidth={1.8} />}</span>}
            <div className="row-main">
              <h2>{title}</h2>
              {subtitle && <p className="one">{subtitle}</p>}
            </div>
          </div>
          {!fields && (
            <input className={`field ${error ? "wrong" : ""}`} aria-label={title} placeholder={placeholder} enterKeyHint="done"
              value={value} onChange={(e) => { setValue(e.target.value); setError(""); }} />
          )}
          {rows.map((row) => {
            const hint = row.find((f) => f.hint)?.hint;
            return (
              <div key={row[0].name} className="field-label">
                {row[0].label}
                <div className="prompt-row">
                  {row.map((f) => (
                    <span key={f.name} className="prompt-cell">
                      {f.prefix && <span className="c-muted">{f.prefix}</span>}
                      <input className="field" aria-label={f.label} placeholder={f.placeholder} autoCapitalize="off" value={values[f.name] ?? ""} onChange={(e) => change(f.name, e.target.value)} />
                      {f.actionLabel && f.onAction && <button type="button" className="prompt-pick" disabled={busy} onClick={() => pick(f)}>{f.actionLabel}</button>}
                    </span>
                  ))}
                </div>
                {hint && <span className="form-hint">{hint}</span>}
              </div>
            );
          })}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="prompt-foot">
            <button type="button" className="prompt-cancel" onClick={close}>取消</button>
            {/* 不抢走输入框的焦点：名字不行时键盘还在，接着改。 */}
            <button className="primary" disabled={busy || (!fields && !value.trim())} onMouseDown={(e) => e.preventDefault()}>{confirmLabel ?? "确定"}</button>
          </div>
        </form>
      </div>
    </>
  );
}
