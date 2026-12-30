import { ConfirmSheet } from "./components/ConfirmSheet";
import { PromptModal } from "./components/PromptModal";
import { VaultModal } from "./components/VaultModal";
import { LockScreen } from "./components/shell/LockScreen";
import { EdgeBack } from "./components/shell/EdgeBack";
import { Sheets } from "./components/shell/Sheets";
import { ClipboardScreen } from "./screens/ClipboardScreen";
import { DirScreen } from "./screens/DirScreen";
import { AccountScreen } from "./screens/AccountScreen";
import { ChatScreen } from "./screens/ChatScreen";
import { ImageScreen } from "./screens/ImageScreen";
import { ModelScreen, ModelsScreen } from "./screens/ModelsScreen";
import { NoteScreen } from "./screens/NoteScreen";
import { RemoteScreen } from "./screens/RemoteScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { SharesScreen } from "./screens/SharesScreen";
import { SourceScreen } from "./screens/SourceScreen";
import { SyncScreen } from "./screens/SyncScreen";
import { WelcomeScreen } from "./screens/WelcomeScreen";
import { useAppLockStore } from "./store/useAppLockStore";
import { useAppStore } from "./store/useAppStore";

export default function App() {
  const ready = useAppStore((s) => s.ready);
  const stack = useAppStore((s) => s.stack);
  const toast = useAppStore((s) => s.toast);
  const locked = useAppLockStore((s) => s.locked);
  const top = stack[stack.length - 1];

  return (
    <>
    {/* 锁着时，下面的内容点不到，读屏也读不到，正在输入的会失去焦点。 */}
    <div className="app" inert={locked}>
      {ready && !top && <WelcomeScreen />}
      {top?.kind === "dir" && <DirScreen key={top.path} path={top.path} home={stack.length === 1} />}
      {top?.kind === "note" && <NoteScreen />}
      {top?.kind === "image" && <ImageScreen path={top.path} />}
      {top?.kind === "search" && <SearchScreen />}
      {top?.kind === "sync" && <SyncScreen />}
      {top?.kind === "settings" && <SettingsScreen />}
      {top?.kind === "clipboard" && <ClipboardScreen path={top.path} />}
      {top?.kind === "shares" && <SharesScreen />}
      {top?.kind === "chat" && <ChatScreen />}
      {top?.kind === "models" && <ModelsScreen />}
      {top?.kind === "model" && <ModelScreen id={top.id} />}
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
    {locked && <LockScreen />}
    </>
  );
}
