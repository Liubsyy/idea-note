// 分享服务的地址和密钥，规则和电脑版相同。

/** 只收 HTTPS 的根地址，密钥才不会明文经过网络；本机调试可以用 HTTP。 */
export function serviceUrl(value: string): string {
  let url: URL | null = null;
  try { url = new URL(value.trim()); } catch { /* 下面统一提示 */ }
  const local = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || url.username || url.password || url.search || url.hash || url.pathname !== "/" || !(url.protocol === "https:" || local))
    throw new Error("服务地址要以 https:// 开头，只写到域名，如 https://share.example.com");
  return url.origin;
}

export function checkedKey(value: string): string {
  const key = value.trim();
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("发布密钥不对，重新复制完整的密钥");
  return key;
}

/** 选的有效期（天）换成到期时间。0 是永久，-1 保持原来的。 */
export const expiryOf = (days: number, now: number, before: number | null): number | null =>
  days < 0 ? before : days ? now + days * 86_400_000 : null;

export const sizeText = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
