import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;
// @ts-expect-error process is a nodejs global
const isAndroid = process.env.TAURI_ENV_PLATFORM === "android";

// 手机内核只会取 woff2，其余 KaTeX 字体不打进安装包（和电脑版相同）。
const dropKatexLegacyFonts = {
  name: "drop-katex-legacy-fonts",
  generateBundle(_options: unknown, bundle: Record<string, unknown>) {
    for (const fileName of Object.keys(bundle))
      if (/KaTeX_.*\.(ttf|woff)$/.test(fileName)) delete bundle[fileName];
  },
};

export default defineConfig({
  plugins: [react(), dropKatexLegacyFonts],
  resolve: {
    dedupe: ["react", "react-dom", "lucide-react"],
    alias: {
      // 原因见 src/lib/elk-stub.ts。
      "elkjs/lib/elk.bundled.js": fileURLToPath(new URL("./src/lib/elk-stub.ts", import.meta.url)),
    },
  },
  build: {
    target: isAndroid ? "chrome105" : "safari15",
    chunkSizeWarningLimit: 2000,
    reportCompressedSize: false,
  },
  clearScreen: false,
  server: {
    fs: { allow: [".", "../share-service/clipboard"] },
    // 电脑版用 1420，两边可以同时调试。
    port: 1450,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1451 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/samples/**"] },
  },
});
