type Frame = {
  filename?: string;
  abs_path?: string;
  lineno?: number;
  colno?: number;
};

type ErrorEvent = {
  event_id?: string;
  timestamp?: number;
  exception?: { values?: { stacktrace?: { frames?: Frame[] } }[] };
  debug_meta?: { images?: { type: string; code_file?: string; debug_id: string }[] };
};

function cleanFrame(frame: Frame): Frame | undefined {
  const filename = (frame.filename ?? frame.abs_path ?? '').replaceAll('\\', '/');
  // Сохраняем пути собранного кода. URL страниц, файлы пользователей и
  // абсолютные пути хоста не должны попадать в систему мониторинга.
  const source = filename.match(
    /(?:^|\/)((?:_next\/static\/chunks|\.next\/server|dist|src)\/[\w./()[\]@-]+\.[cm]?[jt]sx?)(?:[?#].*)?$/,
  )?.[1];
  if (!source) return undefined;
  const publicPath = source.startsWith('_next/') ? `~/${source}` : `app:///${source}`;
  return { filename: publicPath, abs_path: publicPath, lineno: frame.lineno, colno: frame.colno };
}

export function cleanErrorEvent(event: ErrorEvent, release: string, environment: string) {
  const values = (event.exception?.values ?? []).map((exception) => ({
    type: 'Error',
    value: 'Ошибка приложения',
    stacktrace: {
      frames: (exception.stacktrace?.frames ?? [])
        .map(cleanFrame)
        .filter((frame) => frame !== undefined),
    },
  }));
  const files = new Set(
    values.flatMap(({ stacktrace }) => stacktrace.frames.map((frame) => frame.filename)),
  );
  const images = (event.debug_meta?.images ?? []).flatMap((image) => {
    const file = cleanFrame({ filename: image.code_file })?.filename;
    if (
      image.type !== 'sourcemap' ||
      !file ||
      !files.has(file) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(image.debug_id)
    ) {
      return [];
    }
    return [{ type: 'sourcemap' as const, code_file: file, debug_id: image.debug_id }];
  });
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    release,
    environment,
    platform: 'javascript',
    level: 'error' as const,
    exception: { values },
    ...(images.length > 0 && { debug_meta: { images } }),
  };
}
