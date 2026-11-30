export const dynamic = 'force-dynamic';

export function GET() {
  const dsn = process.env.SENTRY_BROWSER_DSN;
  if (!dsn) return new Response(null, { status: 204 });

  // DSN браузера содержит только публичный ключ приёма событий.
  return Response.json(
    {
      dsn,
      release: process.env.GIT_SHA ?? 'unknown',
      environment: process.env.SENTRY_ENVIRONMENT ?? 'development',
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
