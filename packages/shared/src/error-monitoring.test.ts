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

  it('links only debug IDs of the sanitized stack frames', () => {
    const event = {
      exception: {
        values: [{ stacktrace: { frames: [{ filename: '/_next/static/chunks/main.js' }] } }],
      },
      debug_meta: {
        images: [
          {
            type: 'sourcemap',
            code_file: 'https://stage.suneclipse.ru/_next/static/chunks/main.js?token=secret',
            debug_id: '119d4fb9-d42a-5a19-b207-47cf88fde175',
          },
          {
            type: 'sourcemap',
            code_file: '/_next/static/chunks/unrelated.js',
            debug_id: '33b8e165-0428-5461-8830-eb3035235037',
          },
        ],
      },
    };

    expect(cleanErrorEvent(event, 'sha', 'staging').debug_meta?.images).toEqual([
      {
        type: 'sourcemap',
        code_file: '~/_next/static/chunks/main.js',
        debug_id: '119d4fb9-d42a-5a19-b207-47cf88fde175',
      },
    ]);
  });
});
