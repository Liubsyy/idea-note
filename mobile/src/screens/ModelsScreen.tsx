import { useEffect, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { TopBar } from "../components/shell/TopBar";
import { loadModels, PROVIDERS, splitModelIds } from "../lib/ai/config";
import { fetchUpstreamModels } from "../lib/ai/modelCatalog";
import { modelIdsOf } from "../lib/ai/modelSelection";
import type { AiProvider } from "../lib/ai/types";
import { useAppStore } from "../store/useAppStore";
import { useChatStore } from "../store/useChatStore";

const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 从设置直接进来时，配置可能还没有读过。 */
function useModels() {
  const models = useChatStore((s) => s.models);
  useEffect(() => {
    if (!models) loadModels().then((list) => useChatStore.setState({ models: list }), (e) => useAppStore.getState().showToast(`读不了模型配置：${say(e)}`, "error"));
  }, [models]);
  return models;
}

export function ModelsScreen() {
  const models = useModels();
  const { push } = useAppStore.getState();
  return (
    <div className="screen">
      <div className="scroll settings">
        <TopBar />
        <h1 className="page-title">模型</h1>
        <p className="page-note">助手用你自己的模型服务。你的问题和它读到的笔记会发给这个服务，加密内容只会发送密文。</p>
        <div className="group-box choices">
          {models?.map((m) => (
            <button key={m.id} className="group-row" onClick={() => push({ kind: "model", id: m.id })}>
              <span className="row-main"><span className="one choice-name">{m.label}</span><span className="one group-note">{modelIdsOf(m).join("、")}</span></span>
              <ChevronRight size={18} className="c-muted" />
            </button>
          ))}
          <button className="group-row c-accent" onClick={() => push({ kind: "model", id: null })}><Plus size={21} /><span className="row-main">添加模型</span></button>
        </div>
      </div>
    </div>
  );
}

export function ModelScreen({ id }: { id: string | null }) {
  const models = useModels();
  if (!models) return <div className="screen" />;
  return <Form id={id} />;
}

function Form({ id }: { id: string | null }) {
  const models = useChatStore((s) => s.models) ?? [];
  const old = models.find((m) => m.id === id);
  const [provider, setProvider] = useState<AiProvider>(old?.provider ?? "openai");
  const [label, setLabel] = useState(old?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(old?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState(old?.apiKey ?? "");
  const [ids, setIds] = useState(old ? modelIdsOf(old).join("\n") : "");
  /** 服务器上有哪些模型。 */
  const [found, setFound] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const { back, showToast } = useAppStore.getState();
  const chosen = splitModelIds(ids);
  const url = baseUrl.trim() || PROVIDERS[provider].baseUrl;

  const attempt = async (what: string, run: () => Promise<void>) => {
    if (busy) return;
    setBusy(what);
    setError("");
    try {
      if (!/^https?:\/\/[^/\s]+/.test(url)) throw new Error("接口地址要以 https:// 或 http:// 开头");
      await run();
    } catch (e) {
      setError(say(e).slice(0, 300));
    }
    setBusy("");
  };
  const fetchIds = () => void attempt("list", async () => {
    const list = await fetchUpstreamModels({ provider, baseUrl: url, apiKey: apiKey.trim() });
    if (!list.length) throw new Error("服务器没有返回模型，直接填写模型编号");
    setFound(list);
  });
  const toggle = (model: string) => setIds((chosen.includes(model) ? chosen.filter((m) => m !== model) : [...chosen, model]).join("\n"));
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void attempt("save", async () => {
      const model = {
        id: old?.id ?? crypto.randomUUID(), label: label.trim() || new URL(url).hostname, provider,
        baseUrl: url, apiKey: apiKey.trim(), model: chosen[0], models: chosen,
      };
      await useChatStore.getState().setModels(old ? models.map((m) => (m.id === old.id ? model : m)) : [...models, model]);
      back();
      showToast("已保存", "success");
    });
  };
  const remove = () => useAppStore.setState({
    confirm: {
      title: `删除「${old?.label}」？`, message: "地址和密钥会从这台手机上删除，以前的对话还在。", confirmLabel: "删除",
      onConfirm: () => void attempt("save", async () => {
        await useChatStore.getState().setModels(models.filter((m) => m.id !== id));
        back();
      }),
    },
  });

  return (
    <div className="screen">
      <div className="scroll settings">
        <TopBar />
        <h1 className="page-title">{old ? "修改模型" : "添加模型"}</h1>
        <form className="page-form" onSubmit={save}>
          <div className="chips" role="radiogroup" aria-label="接口类型">
            {(Object.keys(PROVIDERS) as AiProvider[]).map((p) => (
              <button key={p} type="button" role="radio" aria-checked={provider === p} className={provider === p ? "on" : ""} onClick={() => { setProvider(p); setFound([]); setError(""); }}>{PROVIDERS[p].name}</button>
            ))}
          </div>
          <label className="field-label">接口地址
            <input className="field" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder={PROVIDERS[provider].baseUrl} value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); setError(""); }} />
          </label>
          <label className="field-label">密钥
            <input className="field" type="password" autoComplete="off" placeholder="只存在这台手机的系统钥匙串里" value={apiKey} onChange={(e) => { setApiKey(e.target.value); setError(""); }} />
          </label>
          <label className="field-label">模型编号，可以填几个
            <textarea className="field model-ids" rows={2} autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder={PROVIDERS[provider].example} value={ids} onChange={(e) => { setIds(e.target.value); setError(""); }} />
          </label>
          {found.length > 0
            ? <div className="chips model-found">{found.map((m) => <button key={m} type="button" className={chosen.includes(m) ? "on" : ""} aria-pressed={chosen.includes(m)} onClick={() => toggle(m)}>{m}</button>)}</div>
            : <button type="button" className="prompt-pick" disabled={!!busy} onClick={fetchIds}>{busy === "list" ? "正在获取…" : "从服务器上选择"}</button>}
          <label className="field-label">名字，可以不填
            <input className="field" placeholder="如 DeepSeek" value={label} onChange={(e) => setLabel(e.target.value)} />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary" disabled={!!busy || !chosen.length}>保存</button>
          {old && <button type="button" className="plain c-bad" onClick={remove}>删除这个模型</button>}
        </form>
      </div>
    </div>
  );
}
