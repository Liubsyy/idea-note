import logoUrl from "../assets/logo.png";
import { useAppStore } from "../store/useAppStore";

export function WelcomeScreen() {
  const openSheet = useAppStore((s) => s.openSheet);
  return (
    <div className="welcome">
      <div className="welcome-text">
        <img src={logoUrl} alt="" width={84} height={84} />
        <h1>Idea Note</h1>
        <p>笔记是你自己的 Markdown 文件，存在这台手机里，没有网络也能看、能写。</p>
      </div>
      <button className="primary large" onClick={() => openSheet("newBook")}>新建一个空笔记本</button>
    </div>
  );
}
