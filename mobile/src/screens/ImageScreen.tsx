import { convertFileSrc } from "@tauri-apps/api/core";
import { TopBar } from "../components/shell/TopBar";
import { basename } from "../lib/fs";

export function ImageScreen({ path }: { path: string }) {
  return (
    <div className="screen paper">
      <TopBar label={basename(path)} />
      <div className="image-view"><img src={convertFileSrc(path)} alt={basename(path)} /></div>
    </div>
  );
}
