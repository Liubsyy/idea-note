import { Fingerprint, LockOpen, ScanFace } from "lucide-react";
import logoUrl from "../../assets/logo.png";
import { BIOMETRY_NAMES, useBiometry } from "../../lib/biometry";
import { unlockApp, useAppLockStore } from "../../store/useAppLockStore";

/** 打开应用时的锁屏。一出现就会自动开始验证，取消或没通过时再用按钮重试。 */
export function LockScreen() {
  const { asking, error } = useAppLockStore();
  const bio = useBiometry();
  const Icon = bio === "face" ? ScanFace : bio === "finger" ? Fingerprint : LockOpen;
  return (
    <div className="lock-screen" role="dialog" aria-modal="true" aria-label="应用已锁定">
      <div className="lock-text">
        <img src={logoUrl} alt="" width={72} height={72} />
        <h1>Idea Note 已锁定</h1>
        {error && <p role="alert">{error}</p>}
      </div>
      <button className="primary large" disabled={asking} onClick={() => void unlockApp()}>
        <Icon size={22} />{bio ? `用${BIOMETRY_NAMES[bio]}打开` : "打开"}
      </button>
    </div>
  );
}
