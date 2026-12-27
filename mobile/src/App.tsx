import { ConfirmSheet } from "./components/ConfirmSheet";
import { PromptModal } from "./components/PromptModal";
import { VaultModal } from "./components/VaultModal";
import { EdgeBack } from "./components/shell/EdgeBack";
import { Sheets } from "./components/shell/Sheets";
import { DirScreen } from "./screens/DirScreen";
import { AccountScreen } from "./screens/AccountScreen";
import { ImageScreen } from "./screens/ImageScreen";
import { NoteScreen } from "./screens/NoteScreen";
import { RemoteScreen } from "./screens/RemoteScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { SourceScreen } from "./screens/SourceScreen";
import { SyncScreen } from "./screens/SyncScreen";
import { WelcomeScreen } from "./screens/WelcomeScreen";
import { useAppStore } from "./store/useAppStore";

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const stack = useAppStore((s) => s.stack);
  const toast = useAppStore((s) => s.toast);
  const top = stack[stack.length - 1];

  return (
    <div className="app">
      {ready && !top && <WelcomeScreen />}
      {top?.kind === "dir" && <DirScreen key={top.path} path={top.path} home={stack.length === 1} />}
      {top?.kind === "note" && <NoteScreen />}
      {top?.kind === "image" && <ImageScreen path={top.path} />}
      {top?.kind === "search" && <SearchScreen />}
      {top?.kind === "sync" && <SyncScreen />}
      {top?.kind === "settings" && <SettingsScreen />}
      {top?.kind === "remote" && <RemoteScreen purpose={top.purpose} />}
      {top?.kind === "source" && <SourceScreen purpose={top.purpose} />}
      {top?.kind === "account" && <AccountScreen platform={top.platform} purpose={top.purpose} />}
      <EdgeBack />
      <Sheets />
      <PromptModal />
      <ConfirmSheet />
      <VaultModal />
      {toast && (
        <div className="toast" role="status">
          <span className={toast.kind}>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
