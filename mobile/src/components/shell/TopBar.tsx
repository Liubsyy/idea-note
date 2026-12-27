import { ChevronLeft } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";

export function TopBar({ label, center, children }: { label?: React.ReactNode; center?: boolean; children?: React.ReactNode }) {
  const back = useAppStore((s) => s.back);
  return (
    <div className="topbar">
      <button className="tap" aria-label="返回" onClick={back}><ChevronLeft size={26} /></button>
      <span className={`topbar-label ${center ? "center" : ""}`}>{label}</span>
      {children}
    </div>
  );
}
