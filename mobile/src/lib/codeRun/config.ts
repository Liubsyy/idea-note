// 手机上能运行哪些语言。界面沿用电脑版的运行器列表，没有运行环境的语言关掉，
// 代码块就不出现运行按钮。

import { defaultCodeRunConfig, type CodeRunConfig } from "./runners";
import { pythonSupported } from "./sandbox";

export function mobileCodeRunConfig(): CodeRunConfig {
  const config = defaultCodeRunConfig();
  const python = pythonSupported();
  return {
    ...config,
    runners: config.runners.map((r) => ({
      ...r,
      enabled: r.lang === "node" || (r.lang === "python" && python),
      command: r.lang === "node" ? "JavaScript" : r.lang === "python" ? "Python" : r.command,
      env: {},
    })),
  };
}
