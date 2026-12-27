// 运行输出面板。内容和电脑版的 RunOutputPanel.tsx 相同：当前笔记的每次运行一张卡片，新的在上面。

import { useEffect, useMemo, useRef } from "react";
import { ChevronDown, ChevronRight, FileInput, LocateFixed, Play, Square, Trash2 } from "lucide-react";
import { getActiveView } from "../../lib/codemirror/activeView";
import { parseAnsiSegments } from "../../lib/codeRun/ansi";
import { insertOutput, revealBlock } from "../../lib/codeRun/document";
import { renderOutput, renderOutputError } from "../../renderer/lib/codeRun/renderOutput";
import { stopRun } from "../../lib/codeRun/run";
import { runBlock } from "../../lib/codeRun/runBlock";
import { useAppStore } from "../../store/useAppStore";
import { useRunStore, type RunRecord } from "../../store/useRunStore";

const failed = (r: RunRecord) =>
  r.status === "error" || r.status === "timeout" || r.status === "killed" || (r.exitCode !== null && r.exitCode !== 0);

function status(r: RunRecord): [label: string, tone: string] {
  switch (r.status) {
    case "running": return ["运行中", "c-accent"];
    case "timeout": return ["已超时", "tone-warn"];
    case "killed": return ["已停止", "tone-warn"];
    case "error": return ["启动失败", "c-bad"];
    default: return r.exitCode ? [`退出码 ${r.exitCode}`, "c-bad"] : ["完成", "c-ok"];
  }
}

const duration = (ms: number) => (ms < 1000 ? `${ms} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`);

export function RunOutput() {
  const path = useAppStore((s) => s.activeFilePath) ?? "";
  const records = useRunStore((s) => s.records);
  const mine = records.filter((r) => r.filePath === path);
  return (
    <>
      <div className="run-head">
        <h2>运行输出</h2>
        {mine.length > 0 && (
          <button className="tap c-soft" aria-label="清空运行输出" onClick={() => {
            mine.filter((r) => r.status === "running").forEach((r) => stopRun(r.runId));
            useRunStore.getState().clearFile(path);
          }}><Trash2 size={20} /></button>
        )}
      </div>
      <div className="sheet-list run-list">
        {mine.length === 0 && <p className="run-empty">还没有运行结果。在代码块右上角点运行按钮。</p>}
        {mine.map((r) => <Card key={r.runId} record={r} />)}
      </div>
    </>
  );
}

function Rich({ record }: { record: RunRecord }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    if (record.componentResult) renderOutput(host.current, record.componentResult);
    else if (record.protocolError) renderOutputError(host.current, record.protocolError);
    else host.current.replaceChildren();
  }, [record.componentResult, record.protocolError]);
  return <div ref={host} />;
}

function Card({ record: r }: { record: RunRecord }) {
  const body = useRef<HTMLDivElement>(null);
  const runs = useMemo(() => parseAnsiSegments(r.segs), [r.segs]);
  const [label, tone] = status(r);
  const open = !r.collapsed;

  // 输出不断增加时跟到最后，和终端一样。
  useEffect(() => {
    if (r.status === "running" && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [r.segs, r.status]);

  const inNote = (action: (record: RunRecord) => boolean) => () => {
    if (action(r)) useAppStore.getState().closeSheet();
    else useAppStore.getState().showToast("找不到对应的代码块，可能已经改过", "error");
  };
  const rerun = () => {
    const view = getActiveView();
    if (view) void runBlock(view, r.info, r.code);
  };

  return (
    <section className="run-card">
      <button className="run-title" aria-expanded={open} onClick={() => useRunStore.getState().setCollapsed(r.runId, open)}>
        {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
        <span className={`run-status ${tone}`}>{label}</span>
        <span className="one run-first">{r.firstLine}</span>
      </button>
      {open && (
        <>
          <div className="run-body" ref={body}>
            {r.error ? <pre className="c-bad">{r.error}</pre>
              : !failed(r) && (r.componentResult || r.protocolError) ? <Rich record={r} />
              : r.segs.length === 0 ? <p className="c-muted">{r.status === "running" ? "等待输出…" : "没有输出"}</p>
              : <pre>{runs.map((run, i) => <span key={i} style={run.style}>{run.text}</span>)}</pre>}
          </div>
          <p className="run-meta">
            {[
              `${r.command}，就在手机上计算`,
              r.inputSummary && `参数：${r.inputSummary}`,
              r.status !== "running" && duration(r.ms),
              r.truncated && "输出太长，后面的没有保留",
            ].filter(Boolean).join(" · ")}
          </p>
        </>
      )}
      {(open || r.status === "running") && (
        <div className="run-actions">
          {r.status === "running"
            ? <button onClick={() => stopRun(r.runId)}><Square size={17} />停止</button>
            : <button onClick={rerun}><Play size={17} />重跑</button>}
          <button disabled={r.segs.length === 0} onClick={inNote(insertOutput)}><FileInput size={17} />插入笔记</button>
          <button onClick={inNote(revealBlock)}><LocateFixed size={17} />定位</button>
        </div>
      )}
    </section>
  );
}
