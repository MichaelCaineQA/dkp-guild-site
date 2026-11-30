import { describe, expect, it } from 'vitest';
import { cleanErrorEvent } from './error-monitoring';

describe('cleanErrorEvent', () => {
  it('excludes request data, session details, breadcrumbs and exception messages', () => {
    const event = {
      event_id: 'event-id',
      release: 'untrusted-release',
      request: { cookies: 'session-cookie', data: { reason: 'absence-reason' } },
      user: { id: 'discord-user' },
      extra: { gearScore: 12345 },
      breadcrumbs: [{ message: 'screenshot-address' }],
      exception: { values: [{ value: 'postgres-secret', stacktrace: { frames: [] } }] },
    };

    const cleaned = cleanErrorEvent(event, 'd2e114f970ba', 'staging');

    expect(cleaned).toEqual({
      type: undefined,
      event_id: 'event-id',
      timestamp: undefined,
      release: 'd2e114f970ba',
      environment: 'staging',
      platform: 'javascript',
      level: 'error',
      exception: {
        values: [{ type: 'Error', value: 'Ошибка приложения', stacktrace: { frames: [] } }],
      },
    });
  });

  it('keeps build coordinates and removes URL parameters and unrelated files', () => {
    const event = {
      exception: {
        values: [
          {
            stacktrace: {
              frames: [
                { filename: 'https://stage.suneclipse.ru/uploads/private.js' },
                {
                  filename: 'https://stage.suneclipse.ru/_next/static/chunks/main.js?token=secret',
                  lineno: 1,
                  colno: 20,
                  vars: { cookie: 'secret' },
                },
                { filename: '/repo/apps/api/dist/events/events.service.js', lineno: 17 },
              ],
            },
          },
        ],
      },
    };

    expect(cleanErrorEvent(event, 'sha', 'staging').exception.values[0].stacktrace.frames).toEqual([
      {
        filename: '~/_next/static/chunks/main.js',
        abs_path: '~/_next/static/chunks/main.js',
        lineno: 1,
        colno: 20,
      },
      {
        filename: 'app:///dist/events/events.service.js',
        abs_path: 'app:///dist/events/events.service.js',
        lineno: 17,
      },
    ]);
  });
});
