/**
 * Notification delivery targets are credentials: a Feishu/Lark webhook URL carries the
 * bot hook token in its path (`https://open.feishu.cn/open-apis/bot/v2/hook/<token>`), so
 * anyone who can read a send log can post arbitrary messages into the target chat.
 *
 * The send log therefore stores a redacted target (host + path branch + last 4 chars).
 * The schedule row keeps the full URL — that is the only copy a sender needs.
 *
 * Email addresses are not secrets (and the logs UI already shows the channel), so they are
 * stored unchanged.
 */
const HTTP_URL = /^https?:\/\//i;

export function redactNotificationTarget(channel: string, target: string): string {
  const trimmed = target.trim();
  // Email (or any non-URL target on a non-webhook channel) is not a credential.
  if (channel !== "feishu" && !HTTP_URL.test(trimmed)) {
    return target;
  }
  return redactWebhookUrl(trimmed);
}

/**
 * `https://open.feishu.cn/open-apis/bot/v2/hook/0123…cdef`
 *   → `https://open.feishu.cn/…/hook/****cdef`
 *
 * The query string is dropped as well: it is not needed to identify the target and may
 * carry a signing secret in self-hosted setups.
 */
function redactWebhookUrl(target: string): string {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return maskTail(target);
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  const parent = segments.length >= 2 ? segments[segments.length - 2] : null;
  const tail = last.length > 4 ? last.slice(-4) : "";
  const label = tail ? `****${tail}` : "****";
  const origin = `${url.protocol}//${url.host}`;
  return parent ? `${origin}/…/${parent}/${label}` : `${origin}/${label}`;
}

function maskTail(value: string): string {
  const tail = value.length > 4 ? value.slice(-4) : "";
  return tail ? `****${tail}` : "****";
}
