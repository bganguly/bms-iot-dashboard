export function useSimulator(apiUrl: string, setRunning: (v: boolean) => void) {
  const start = async () => {
    if (!apiUrl) return;
    setRunning(true);
    await fetch(`${apiUrl}/simulate/start`, { method: 'POST' });
  };

  const stop = async () => {
    if (!apiUrl) return;
    setRunning(false);
    await fetch(`${apiUrl}/simulate/stop`, { method: 'POST' });
  };

  return { start, stop };
}
