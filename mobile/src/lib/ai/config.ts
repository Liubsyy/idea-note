// 模型配置，存在这台手机上（src-tauri/src/assistant.rs），密钥在系统钥匙串里。
// 格式和电脑版相同。

import { invoke } from "@tauri-apps/api/core";
import type { AiModel, AiProvider, ThinkingLevel } from "./types";

export const PROVIDERS: Record<AiProvider, { name: string; baseUrl: string; example: string }> = {
  openai: { name: "OpenAI 兼容", baseUrl: "https://api.openai.com/v1", example: "如 gpt-5、deepseek-chat" },
  anthropic: { name: "Anthropic", baseUrl: "https://api.anthropic.com", example: "如 claude-opus-5-6" },
};

export const THINKING: [ThinkingLevel, string][] = [
  ["default", "默认"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "超高"], ["max", "最高"],
];

function isModel(v: unknown): v is AiModel {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return ["id", "label", "baseUrl", "apiKey", "model"].every((k) => typeof m[k] === "string")
    && (m.provider === "openai" || m.provider === "anthropic")
    && (m.models === undefined || (Array.isArray(m.models) && m.models.every((id) => typeof id === "string")));
}

export const loadModels = async (): Promise<AiModel[]> => (await invoke<unknown[]>("ai_models_load")).filter(isModel);
export const saveModels = (models: AiModel[]) => invoke<void>("ai_models_save", { models });

/** 几个模型编号写在一起，用逗号、空格或换行分开。 */
export const splitModelIds = (text: string): string[] => [...new Set(text.split(/[\s,，、]+/).filter(Boolean))];
