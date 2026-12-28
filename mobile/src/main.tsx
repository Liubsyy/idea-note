import "./lib/share/renderRuntime";
import ReactDOM from "react-dom/client";
import App from "./App";
import { listenForEditMenu } from "./lib/editMenu";
import { listenForStatusBar } from "./lib/toTop";
import { listenForLeaving, useAppStore } from "./store/useAppStore";
import { startAppLock } from "./store/useAppLockStore";
import { listenForAccounts } from "./store/useAccountStore";
import { listenForBook } from "./store/useChatStore";
import { startSettings } from "./store/useSettingsStore";
import { listenForChanges } from "./store/useSyncStore";
import "./styles/globals.css";
import "./styles/mobile.css";

startSettings();
startAppLock();

// 键盘弹出时，可见区域变小，整个界面跟着缩到键盘上方，格式栏就贴着键盘。
const viewport = window.visualViewport;
const fit = () => {
  if (!viewport) return;
  document.documentElement.style.setProperty("--app-height", `${viewport.height}px`);
  document.documentElement.style.setProperty("--app-top", `${viewport.offsetTop}px`);
  // iOS 上 innerHeight 会跟着键盘一起变小，要和不受键盘影响的 clientHeight 比。
  const { classList, clientHeight } = document.documentElement;
  classList.toggle("keyboard-open", clientHeight - viewport.height > 120);
};
viewport?.addEventListener("resize", fit);
viewport?.addEventListener("scroll", fit);
fit();

listenForLeaving();
listenForEditMenu();
listenForChanges();
listenForBook();
void listenForStatusBar();
void listenForAccounts();
void useAppStore.getState().init().catch((e) => {
  useAppStore.setState({ ready: true });
  useAppStore.getState().showToast(`启动失败：${String(e)}`, "error");
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
