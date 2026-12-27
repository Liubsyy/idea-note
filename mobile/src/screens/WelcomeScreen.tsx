import logoUrl from "../assets/logo.png";
import { useAppStore } from "../store/useAppStore";
import { openRemote } from "../store/useAccountStore";

export function WelcomeScreen() {
  const { openSheet } = useAppStore.getState();
  return (
    <div className="welcome">
      <div className="welcome-text">
        <img src={logoUrl} alt="" width={84} height={84} />
        <h1>Idea Note</h1>
        <p>笔记是你自己的 Markdown 文件，存在这台手机里，没有网络也能看、能写。</p>
      </div>
      <div className="welcome-go">
        <button className="primary large" onClick={() => openRemote("clone")}>克隆已有的笔记本</button>
        <button className="secondary" onClick={() => openSheet("newBook")}>新建一个空笔记本</button>
        <p>电脑版已经在用 Git 同步？选第一项，克隆同一个仓库。</p>
      </div>
    </div>
  );
}
