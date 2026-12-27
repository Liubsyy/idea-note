import { useState } from "react";
import { useAppStore, type ConfirmRequest } from "../store/useAppStore";

/** 运行代码前的确认，盖在运行输出面板之上。 */
export function ConfirmSheet() {
  const confirm = useAppStore((s) => s.confirm);
  return confirm && <Confirm request={confirm} />;
}

function Confirm({ request }: { request: ConfirmRequest }) {
  const [skip, setSkip] = useState(false);
  const close = () => useAppStore.setState({ confirm: null });
  const ok = () => {
    // 先执行再关：自动运行靠“关掉时有没有同意过”判断要不要丢掉排队的代码块。
    if (skip) request.onSkip?.();
    request.onConfirm();
    close();
  };
  return (
    <>
      <div className="scrim confirm-scrim" onClick={close} />
      <div className="sheet confirm-sheet" role="alertdialog" aria-modal="true" aria-label={request.title}>
        <div className="grip" />
        <div className="sheet-form">
          <h2>{request.title}</h2>
          <p className="c-soft">{request.message}</p>
          {request.skipLabel && (
            <label className="check-line">
              <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />{request.skipLabel}
            </label>
          )}
          <button className="primary" onClick={ok}>{request.confirmLabel}</button>
          <button className="plain" onClick={close}>取消</button>
        </div>
      </div>
    </>
  );
}
