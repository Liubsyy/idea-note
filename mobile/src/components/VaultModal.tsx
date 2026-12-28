import { tr } from "../i18n/core.ts";
import { useLanguage } from "../i18n/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Fingerprint, KeyRound, Lock, ScanFace } from "lucide-react";

import { emit } from "@tauri-apps/api/event";

import { VAULT_EVENT, useVaultStore, type VaultMode } from "../store/useVaultStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { BIOMETRY_NAMES, biometryKind, disableBiometry, enableBiometry, unlockWithBiometry, type Biometry } from "../lib/biometry";
import { vaultChangePassword, vaultErrorMessage, vaultInit, vaultRegenerateRecovery, vaultUnlock } from "../lib/crypto/vault";

/** 每种用途的标题、要填的内容和按钮。unlock 只有一个输入框，按钮在同一行。 */
const FORMS: Record<VaultMode, { title: string; fields: string[]; action: string }> = {
  unlock: { title: "解锁加密内容", fields: ["口令或恢复码"], action: "解锁" },
  init: { title: "为这个工作区设置加密口令", fields: ["设置口令", "再次输入口令"], action: "设置口令" },
  password: { title: "修改口令", fields: ["当前口令或恢复码", "新口令", "再次输入新口令"], action: "修改口令" },
  recovery: { title: "重新生成恢复码", fields: ["当前口令或恢复码"], action: "生成新恢复码" },
  biometry: { title: "解锁", fields: ["当前口令或恢复码"], action: "打开" },
};

const lasts = (ttl: number) =>
  ttl < 0 ? "解锁后只用一次，用完就上锁。" : ttl === 0 ? "" : `解锁后 ${ttl} 分钟内有效。`;

/**
 * Unlocking a workspace's encrypted content, and setting it up the first time.
 *
 * The setup path has one rule that isn't negotiable: the recovery code is shown
 * exactly once, and the user has to confirm they saved it before the dialog
 * will close. Losing both the password and the code means the notes are gone —
 * there is no reset, no backup key and nobody to appeal to — so the moment of
 * generating it is the only chance to make that concrete.
 */
export function VaultModal() {
  useLanguage();
  const request = useVaultStore((s) => s.unlockRequest);
  const close = useVaultStore((s) => s.closeUnlockRequest);
  const refresh = useVaultStore((s) => s.refresh);

  const ttl = useSettingsStore((s) => s.vaultTtl);

  const [values, setValues] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [bio, setBio] = useState<Biometry | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!request) return;
    setValues([]);
    setError(null);
    setBusy(false);
    setRecoveryCode(null);
    setAcknowledged(false);
    setBio(null);
    let live = true;
    const { mode, workspace } = request;
    void (async () => {
      const kind = mode === "unlock" || mode === "biometry" ? await biometryKind().catch(() => null) : null;
      const status = useVaultStore.getState().status;
      const usable = mode === "biometry" || (!!status?.keyMark && useSettingsStore.getState().bioKeys.includes(status.keyMark));
      if (!live) return;
      if (kind && usable) {
        setBio(kind);
        // 打开过的，直接开始验证，不用再点一下。
        if (mode === "unlock") return void byBiometry(workspace, kind);
      }
      window.setTimeout(() => live && inputRef.current?.focus(), 30);
    })();
    return () => { live = false; };
    // byBiometry 只用到传进去的参数和稳定的函数。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape can't dismiss the recovery-code step: that is the one screen
      // where closing early loses something unrecoverable.
      if (e.key === "Escape" && !useVaultStore.getState().holdOpen) close(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, close]);

  const byBiometry = async (workspace: string, kind: Biometry) => {
    const asked = request;
    /** 验证时弹窗可能已经关了，或者换成了另一次。 */
    const current = () => useVaultStore.getState().unlockRequest === asked;
    setError(null);
    setBusy(true);
    try {
      const result = await unlockWithBiometry(workspace);
      if (result === "ok") {
        await refresh(workspace);
        emit(VAULT_EVENT, { workspace }).catch(() => {});
        if (current()) close(true);
        return;
      }
      if (result === "gone") {
        const { bioKeys, update } = useSettingsStore.getState();
        update({ bioKeys: bioKeys.filter((k) => k !== useVaultStore.getState().status?.keyMark) });
        if (current()) {
          setBio(null);
          setError(`手机里的${BIOMETRY_NAMES[kind]}有变动，请输入口令。之后可以在设置里重新打开${BIOMETRY_NAMES[kind]}解锁。`);
        }
      }
    } catch (e) {
      if (current()) setError(vaultErrorMessage(e));
    }
    if (current()) setBusy(false);
  };

  if (!request) return null;
  const { mode, workspace } = request;
  const { title: formTitle, fields, action } = FORMS[mode];
  const title = mode === "biometry" ? `用${BIOMETRY_NAMES[bio ?? "face"]}解锁` : formTitle;
  const BioIcon = bio === "finger" ? Fingerprint : ScanFace;
  const [secret = "", next = ""] = values;
  const filled = fields.every((_, i) => values[i]);
  const hold = (holdOpen: boolean) => useVaultStore.setState({ holdOpen });

  const cancel = () => {
    if (!useVaultStore.getState().holdOpen) close(false);
  };

  const submit = async () => {
    if (busy || !filled) return;
    setError(null);
    // 最后两格是新口令和再次输入。
    if (fields.length > 1 && values[fields.length - 1] !== values[fields.length - 2]) {
      setError(tr("两次输入的口令不一致。"));
      return;
    }
    setBusy(true);
    // 除了解锁都会改口令文件，中途关掉会错过结果或恢复码。
    hold(mode !== "unlock");
    try {
      let code = "";
      if (mode === "init") code = (await vaultInit(workspace, secret)).recoveryCode;
      else if (mode === "recovery") code = (await vaultRegenerateRecovery(workspace, secret)).recoveryCode;
      else if (mode === "password") await vaultChangePassword(workspace, secret, next);
      else if (mode === "biometry") {
        const key = await enableBiometry(workspace, secret);
        const { bioKeys, update } = useSettingsStore.getState();
        update({ bioKeys: [...bioKeys.filter((k) => k !== key), key] });
      }
      else await vaultUnlock(workspace, secret);
      // 先把恢复码显示出来，后面的刷新出错也不会丢。
      if (code) setRecoveryCode(code);
      if (mode === "recovery") await keepBiometry(workspace, code);
      await refresh(workspace);
      emit(VAULT_EVENT, { workspace }).catch(() => {});
      if (code) setBusy(false);
      else close(true);
    } catch (e) {
      hold(false);
      setError(vaultErrorMessage(e));
      setBusy(false);
    }
  };

  /** 换了恢复码，主密钥的标识也变了：打开过面容或指纹解锁的，用新的标识重新存一份。没存上就当作关掉了。 */
  const keepBiometry = async (workspace: string, code: string) => {
    const { bioKeys, update } = useSettingsStore.getState();
    const old = useVaultStore.getState().status?.keyMark;
    if (!old || !bioKeys.includes(old)) return;
    const mark = await enableBiometry(workspace, code).catch(() => null);
    update({ bioKeys: [...bioKeys.filter((k) => k !== old), ...(mark ? [mark] : [])] });
    void disableBiometry(old).catch(() => {});
  };

  const finishCode = () => {
    if (!acknowledged) return;
    setRecoveryCode(null);
    close(true);
  };

  const about: Record<VaultMode, string> = {
    unlock: `${lasts(ttl)}离开应用或锁屏，会立刻重新上锁。`,
    init: tr("口令用来保护这个工作区里的加密内容。它不会被存到任何地方，也无法找回——所以请选一个你不会忘的。"),
    password: "笔记内容不会改动，恢复码也不变。同步后，其他设备要输入新口令。",
    recovery: "生成后旧的恢复码立即失效，口令和笔记内容不变。",
    biometry: `先输入一次口令确认。以后在这台手机上可以直接用${BIOMETRY_NAMES[bio ?? "face"]}解锁，口令仍然有效。`,
  };

  // 手机版：从底部弹出，放在 .app 里，键盘弹出时跟着上移。
  const modal = (
    <div className="scrim vault-scrim" onMouseDown={cancel}>
      <div className="sheet vault-sheet" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        <div className="grip" />
        <span className="vault-icon">{recoveryCode ? <KeyRound size={30} strokeWidth={1.7} /> : <Lock size={30} strokeWidth={1.7} />}</span>
        <h2>{recoveryCode ? tr("请保存恢复码") : title}</h2>
        <p>
          {recoveryCode
            ? tr("忘记口令时，这串恢复码是唯一的入口。抄到密码管理器或纸上，它只显示这一次。")
            : about[mode]}
        </p>
        {recoveryCode ? (
          <>
            <div className="recovery">{recoveryCode}</div>
            <label className="vault-ack">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
              <span>{tr("我已经保存好恢复码。我明白同时丢失口令和恢复码，这些加密内容将永远无法恢复。")}</span>
            </label>
            <button className="primary large" disabled={!acknowledged} onClick={finishCode}>{tr("完成")}</button>
          </>
        ) : (
          <form className={mode === "unlock" ? "vault-unlock" : "vault-init"} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            {fields.map((label, i) => (
              <input key={label} ref={i === 0 ? inputRef : undefined} className="field" type="password" value={values[i] ?? ""} disabled={busy}
                aria-label={label} placeholder={label} onChange={(e) => setValues(fields.map((_, n) => (n === i ? e.target.value : values[n] ?? "")))} />
            ))}
            <button className={mode === "unlock" ? "vault-go" : "primary large"} disabled={busy || !filled}>{busy ? tr("校验中…") : action}</button>
          </form>
        )}
        {mode === "unlock" && bio && !recoveryCode && (
          <button className="primary large vault-bio" disabled={busy} onClick={() => void byBiometry(workspace, bio)}><BioIcon size={22} />用{BIOMETRY_NAMES[bio]}解锁</button>
        )}
        {busy && !recoveryCode && !(mode === "unlock" && !secret) && <p className="form-hint">{tr("正在派生密钥…整个过程依赖内存和计算，难以暴力破解")}</p>}
        {error && <p className="form-error">{error}</p>}
      </div>
    </div>
  );

  return createPortal(modal, document.querySelector(".app") ?? document.body);
}
