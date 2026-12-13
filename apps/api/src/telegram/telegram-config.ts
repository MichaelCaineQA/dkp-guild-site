import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export function telegramConfig() {
  const {
    TELEGRAM_ENABLED,
    TELEGRAM_BOT_TOKEN,
    TELEGRAM_BOT_USERNAME,
    TELEGRAM_WEBHOOK_SECRET,
    WEB_URL,
  } = process.env;
  const tokenMatch = TELEGRAM_BOT_TOKEN?.match(/^(\d+):[\w-]+$/);
  if (
    TELEGRAM_ENABLED !== 'true' ||
    !TELEGRAM_BOT_TOKEN ||
    !tokenMatch ||
    !TELEGRAM_BOT_USERNAME ||
    !/^[a-zA-Z0-9_]{5,32}$/.test(TELEGRAM_BOT_USERNAME) ||
    !TELEGRAM_WEBHOOK_SECRET ||
    !/^[a-zA-Z0-9_-]{32,256}$/.test(TELEGRAM_WEBHOOK_SECRET) ||
    !WEB_URL
  ) {
    return null;
  }

  const webUrl = URL.canParse(WEB_URL) ? new URL(WEB_URL) : null;
  if (!webUrl || webUrl.protocol !== 'https:' || webUrl.username || webUrl.password) return null;
  return {
    botId: tokenMatch[1],
    token: TELEGRAM_BOT_TOKEN,
    secret: TELEGRAM_WEBHOOK_SECRET,
    botUrl: `https://t.me/${TELEGRAM_BOT_USERNAME}`,
    webUrl: webUrl.origin,
  };
}

export type TelegramConfig = NonNullable<ReturnType<typeof telegramConfig>>;

export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export function verifySecret(supplied: string | undefined, expected: string): boolean {
  if (!supplied || supplied.length !== expected.length) return false;
  const value = Buffer.from(supplied);
  const target = Buffer.from(expected);
  return value.length === target.length && timingSafeEqual(value, target);
}

export function confirmationCode(secret: string, challengeId: string): string {
  const digest = createHmac('sha256', secret).update(`telegram-link:${challengeId}`).digest();
  return String(digest.readUInt32BE() % 1_000_000).padStart(6, '0');
}
