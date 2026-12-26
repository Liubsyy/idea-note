import { tr } from "../i18n/core.ts";
import { useLanguage } from "../i18n/react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { KeyRound, Lock } from "lucide-react";

import { emit } from "@tauri-apps/api/event";

import { VAULT_EVENT, useVaultStore } from "../store/useVaultStore";
import { vaultInit, vaultUnlock, vaultErrorMessage } from "../lib/crypto/vault";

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

  const [secret, setSecret] = useState("");
  const [confirmSecret, setConfirmSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!request) return;
    setSecret("");
    setConfirmSecret("");
    setError(null);
    setBusy(false);
    setRecoveryCode(null);
    setAcknowledged(false);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      // Escape can't dismiss the recovery-code step: that is the one screen
      // where closing early loses something unrecoverable.
      if (e.key === "Escape" && !recoveryCode) close(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, recoveryCode, close]);

  if (!request) return null;
  const isInit = request.mode === "init";

  const cancel = () => {
    if (recoveryCode) return;
    close(false);
  };

  const submit = async () => {
    if (busy) return;
    setError(null);
    if (isInit && secret !== confirmSecret) {
      setError(tr("两次输入的口令不一致。"));
      return;
    }
    setBusy(true);
    try {
      if (isInit) {
        const { recoveryCode: code } = await vaultInit(request.workspace, secret);
        await refresh(request.workspace);
        emit(VAULT_EVENT, { workspace: request.workspace }).catch(() => {});
        // Stay open on the recovery code; the promise resolves when it's saved.
        setRecoveryCode(code);
        setBusy(false);
        return;
      }
      await vaultUnlock(request.workspace, secret);
      await refresh(request.workspace);
      emit(VAULT_EVENT, { workspace: request.workspace }).catch(() => {});
      close(true);
    } catch (e) {
      setError(vaultErrorMessage(e));
      setBusy(false);
    }
  };

  const finishInit = () => {
    if (!acknowledged) return;
    setRecoveryCode(null);
    close(true);
  };

  const title = recoveryCode
    ? tr("请保存恢复码")
    : isInit
      ? tr("为这个工作区设置加密口令")
      : tr("解锁加密内容");

  // 手机版：从底部弹出，放在 .app 里，键盘弹出时跟着上移。
  const modal = (
    <div className="scrim vault-scrim" onMouseDown={cancel}>
      <div className="sheet vault-sheet" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        <div className="grip" />
        <span className="vault-icon">{recoveryCode ? <KeyRound size={30} strokeWidth={1.7} /> : <Lock size={30} strokeWidth={1.7} />}</span>
        <h2>{title}</h2>
        <p>
          {recoveryCode
            ? tr("忘记口令时，这串恢复码是唯一的入口。抄到密码管理器或纸上，它只显示这一次。")
            : isInit
              ? tr("口令用来保护这个工作区里的加密内容。它不会被存到任何地方，也无法找回——所以请选一个你不会忘的。")
              : "解锁后 15 分钟内有效。离开应用或锁屏，会立刻重新上锁。"}
        </p>
        {recoveryCode ? (
          <>
            <div className="recovery">{recoveryCode}</div>
            <label className="vault-ack">
              <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
              <span>{tr("我已经保存好恢复码。我明白同时丢失口令和恢复码，这些加密内容将永远无法恢复。")}</span>
            </label>
            <button className="primary large" disabled={!acknowledged} onClick={finishInit}>{tr("完成")}</button>
          </>
        ) : (
          <form className={isInit ? "vault-init" : "vault-unlock"} onSubmit={(e) => { e.preventDefault(); if (secret) void submit(); }}>
            <input ref={inputRef} className="field" type="password" value={secret} disabled={busy}
              aria-label={isInit ? tr("设置口令") : tr("口令或恢复码")} placeholder={isInit ? tr("设置口令") : tr("口令或恢复码")} onChange={(e) => setSecret(e.target.value)} />
            {isInit && (
              <input className="field" type="password" value={confirmSecret} disabled={busy}
                aria-label={tr("再次输入口令")} placeholder={tr("再次输入口令")} onChange={(e) => setConfirmSecret(e.target.value)} />
            )}
            <button className={isInit ? "primary large" : "vault-go"} disabled={busy || !secret}>
              {busy ? tr("校验中…") : isInit ? tr("设置口令") : tr("解锁")}
            </button>
          </form>
        )}
        {busy && !recoveryCode && <p className="form-hint">{tr("正在派生密钥…整个过程依赖内存和计算，难以暴力破解")}</p>}
        {error && <p className="form-error">{error}</p>}
      </div>
    </div>
  );

  return createPortal(modal, document.querySelector(".app") ?? document.body);
}
