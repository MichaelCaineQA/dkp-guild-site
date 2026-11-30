import { cleanErrorEvent } from '@dkp/shared';
import * as Sentry from '@sentry/node';

const dsn = process.env.SENTRY_DSN;
if (dsn) {
  process.setSourceMapsEnabled(true);
  const release = process.env.GIT_SHA ?? 'unknown';
  const environment = process.env.SENTRY_ENVIRONMENT ?? 'development';
  Sentry.init({
    dsn,
    release,
    environment,
    defaultIntegrations: false,
    integrations: [
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration(),
    ],
    sendDefaultPii: false,
    sendClientReports: false,
    beforeSend: (event) => cleanErrorEvent(event, release, environment),
  });
}
