import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { signatureLabel, type SignatureLabel } from "../../lib/signature";

/** 设置里的一行。装到自己手机上的版本才有签名有效期，其他版本什么都不显示。 */
export function SignatureStatus() {
  const [label, setLabel] = useState<SignatureLabel | null>(null);
  useEffect(() => {
    let live = true;
    const refresh = () => {
      if (document.hidden) return;
      invoke<string | null>("signature_expires").then(
        (expires) => live && setLabel(signatureLabel(expires)),
        (e) => console.warn("读取签名有效期失败", e),
      );
    };
    refresh();
    // 应用常在后台放几天，切回来时重新算剩余时间。
    document.addEventListener("visibilitychange", refresh);
    return () => { live = false; document.removeEventListener("visibilitychange", refresh); };
  }, []);
  if (!label) return null;
  return (
    <div className="group-row">
      <span className="row-main">签名有效期<span className={`group-note ${label.urgent ? "tone-warn" : ""}`}>{label.note}</span></span>
      <span className={label.urgent ? "tone-warn" : "c-muted"}>{label.left}</span>
    </div>
  );
}
