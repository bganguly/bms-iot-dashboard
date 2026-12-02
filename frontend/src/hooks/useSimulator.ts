import { useState } from 'react';

export function useSimulator(apiUrl: string) {
  const [running, setRunning] = useState(false);

  const start = async () => {
    if (!apiUrl) return;
    await fetch(`${apiUrl}/simulate/start`, { method: 'POST' });
    setRunning(true);
  };

  const stop = async () => {
    if (!apiUrl) return;
    await fetch(`${apiUrl}/simulate/stop`, { method: 'POST' });
    setRunning(false);
  };

  return { running, start, stop };
}
