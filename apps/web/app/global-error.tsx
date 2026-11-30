'use client';

import { useEffect } from 'react';
import { captureBrowserError } from '../components/error-monitoring';

export default function GlobalError({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => {
    captureBrowserError(error);
  }, [error]);

  return (
    <html lang="ru">
      <body>
        <h1>Не удалось открыть страницу</h1>
        <button onClick={reset}>Попробовать снова</button>
      </body>
    </html>
  );
}
