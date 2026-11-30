import { cleanErrorEvent } from '@dkp/shared';
import * as Sentry from '@sentry/node';

export function initialize() {
  process.setSourceMapsEnabled(true);
  const release = process.env.GIT_SHA ?? 'unknown';
  const environment = process.env.SENTRY_ENVIRONMENT ?? 'development';
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    release,
    environment,
    defaultIntegrations: false,
    sendDefaultPii: false,
    sendClientReports: false,
    beforeSend: (event) => cleanErrorEvent(event, release, environment),
  });
}

export function capture(error: unknown) {
  Sentry.captureException(error);
}
