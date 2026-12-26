import { PromptModal } from "./components/PromptModal";
import { VaultModal } from "./components/VaultModal";
import { Sheets } from "./components/shell/Sheets";
import { DirScreen } from "./screens/DirScreen";
import { ImageScreen } from "./screens/ImageScreen";
import { NoteScreen } from "./screens/NoteScreen";
import { SearchScreen } from "./screens/SearchScreen";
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
      <Sheets />
      <PromptModal />
      <VaultModal />
      {toast && (
        <div className="toast" role="status">
          <span className={toast.kind}>{toast.message}</span>
        </div>
      )}
    </div>
  );
}
