'use client';

import { useEffect } from 'react';

let browserSdk: Promise<typeof import('@sentry/browser') | undefined> | undefined;

function getBrowserSdk() {
  browserSdk ??= (async () => {
    const config = await fetch('/monitoring-config');
    if (!config.ok || config.status === 204) return;
    const { dsn, release, environment } = await config.json();
    const [Sentry, { cleanErrorEvent }] = await Promise.all([
      import('@sentry/browser'),
      import('@dkp/shared'),
    ]);
    Sentry.init({
      dsn,
      release,
      environment,
      defaultIntegrations: false,
      integrations: [Sentry.globalHandlersIntegration()],
      sendDefaultPii: false,
      sendClientReports: false,
      beforeSend: (event) => cleanErrorEvent(event, release, environment),
    });
    return Sentry;
  })().catch(() => undefined);
  return browserSdk;
}

export function captureBrowserError(error: unknown) {
  void getBrowserSdk().then((sdk) => sdk?.captureException(error));
}

export function ErrorMonitoring() {
  useEffect(() => {
    void getBrowserSdk();
  }, []);
  return null;
}
