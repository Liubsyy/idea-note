import "./lib/share/renderRuntime";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import { SettingsWindow } from "./components/SettingsWindow";
import { GitCredentialModal } from "./components/GitCredentialModal";
import "./styles/globals.css";
import "./styles/print.css";
import { initializeNativeLanguage } from "./i18n/native";
import { CloudClipboard } from "./components/Sidebar/CloudClipboard";
import { CLIPBOARD_WINDOW } from "./lib/clipboardWindow";

function windowLabel() {
  try { return getCurrentWindow().label; }
  catch { return "main"; }
}

// Note: StrictMode is intentionally omitted — its double-mount in dev would
// rebuild the CodeMirror EditorView twice (it self-cleans, but it's wasteful).
const label = windowLabel();
const clipboard = label === CLIPBOARD_WINDOW;
void initializeNativeLanguage().catch(console.error).then(() => ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  clipboard ? <CloudClipboard /> : <>
    {label === "settings" ? <SettingsWindow /> : <App />}
    <GitCredentialModal />
  </>,
));

// Dev-only automated test hook for the native PDF export pipeline; see
// lib/print/pdfExportTest.ts. Tree-shaken out of production builds.
const pdfTestOut = import.meta.env.DEV && import.meta.env.VITE_PDF_EXPORT_TEST;
if (pdfTestOut && !clipboard && label !== "settings") {
  setTimeout(() => {
    void import("./lib/print/pdfExportTest").then((m) =>
      m.runPdfExportTest(String(pdfTestOut)),
    );
  }, 4000);
}
