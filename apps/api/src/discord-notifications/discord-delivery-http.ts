import { createHash } from 'node:crypto';

type Outcome = {
  status: 'SENT' | 'PENDING' | 'FAILED';
  error?: string;
  retryAfter?: number;
};

async function failure(response: Response, dm: boolean): Promise<Outcome> {
  if (response.status === 429) {
    const body = (await response.json().catch(() => null)) as { retry_after?: unknown } | null;
    const retry = Number(response.headers.get('retry-after') ?? body?.retry_after);
    return {
      status: 'PENDING',
      error: 'RATE_LIMIT',
      retryAfter: Number.isFinite(retry) && retry > 0 ? retry * 1000 : 60000,
    };
  }
  if (response.status >= 500 || response.status === 408) {
    return { status: 'PENDING', error: `HTTP_${response.status}` };
  }
  if (dm) {
    const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
    if (body?.code === 50007) return { status: 'FAILED', error: 'DM_BLOCKED' };
    if (body?.code === 10003) return { status: 'PENDING', error: 'DM_CHANNEL_NOT_FOUND' };
  }
  return { status: 'FAILED', error: `HTTP_${response.status}` };
}

function post(token: string, path: string, body: object, timeout: number) {
  return fetch(`https://discord.com/api/v10/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
}

export async function openDiscordDm(
  token: string,
  discordId: string,
): Promise<{ channelId: string } | { outcome: Outcome }> {
  try {
    const response = await post(token, 'users/@me/channels', { recipient_id: discordId }, 8000);
    if (!response.ok) return { outcome: await failure(response, true) };
    const channel = (await response.json()) as {
      id?: string;
      type?: number;
      recipients?: { id?: string }[];
    } | null;
    if (
      channel?.type !== 1 ||
      typeof channel.id !== 'string' ||
      !/^\d+$/.test(channel.id) ||
      !Array.isArray(channel.recipients) ||
      channel.recipients.length !== 1 ||
      channel.recipients[0]?.id !== discordId
    )
      return { outcome: { status: 'FAILED', error: 'DM_RECIPIENT_MISMATCH' } };
    return { channelId: channel.id };
  } catch {
    return { outcome: { status: 'PENDING', error: 'NETWORK' } };
  }
}

export async function sendDiscordMessage(
  token: string,
  channelId: string,
  content: string,
  key: string,
  dm: boolean,
): Promise<Outcome> {
  const nonce = createHash('sha256').update(key).digest('hex').slice(0, 24);
  try {
    const response = await post(
      token,
      `channels/${channelId}/messages`,
      {
        content,
        allowed_mentions: { parse: [] },
        nonce,
        enforce_nonce: true,
      },
      dm ? 8000 : 15000,
    );
    return response.ok ? { status: 'SENT' } : await failure(response, dm);
  } catch {
    // Discord may have accepted the message; retry uses the same nonce.
    return { status: 'PENDING', error: 'NETWORK' };
  }
}
