// 签名有效期的显示。到期时间由后端从应用的签名文件里读（src-tauri/src/signature.rs）。

const HOUR = 3_600_000;
/** 剩余不到 2 天时提醒。自动续签每 2 天一次，正常不会低于 4 天。 */
const WARN = 48 * HOUR;

/** left 是剩余时间，note 是到期时刻，快到期时加上提醒。 */
export interface SignatureLabel { left: string; note: string; urgent: boolean }

export function signatureLabel(expires: string | null, now = Date.now()): SignatureLabel | null {
  const at = expires ? Date.parse(expires) : NaN;
  if (Number.isNaN(at)) return null;
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  const rest = at - now;
  const days = Math.floor(rest / HOUR / 24);
  const date = `${d.getMonth() + 1}月${d.getDate()}日`;
  // 付费账号的签名约一年，隔得远时年份比几点几分有用。
  const when = days > 180 ? `${d.getFullYear()}年${date}` : `${date} ${two(d.getHours())}:${two(d.getMinutes())}`;
  if (rest >= WARN) return { left: `还剩 ${days} 天`, note: `${when} 到期`, urgent: false };
  const hours = Math.floor(rest / HOUR);
  const left = rest <= 0 ? "已过期" : hours ? `只剩 ${hours} 小时` : "不到 1 小时";
  return { left, note: `${when} 到期，请尽快续签`, urgent: true };
}
