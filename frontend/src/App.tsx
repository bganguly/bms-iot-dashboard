import { useState, useCallback, useRef, useEffect } from 'react';
import { ZoneGrid } from './components/ZoneGrid';
import { AlertPanel } from './components/AlertPanel';
import { NLQuery } from './components/NLQuery';
import { InfluxChart } from './components/InfluxChart';
import { useWebSocket } from './hooks/useWebSocket';
import { useSimulator } from './hooks/useSimulator';
import { SensorReading, Alert } from './types';

const API_URL = import.meta.env.VITE_API_URL ?? '';
const WS_URL = import.meta.env.VITE_WS_URL ?? '';

const ZONES = ['A1', 'A2', 'B1', 'B2'];

export default function App() {
  const [readings, setReadings] = useState<Record<string, SensorReading>>({});
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [selectedZone, setSelectedZone] = useState('A1');
  const [autoStopMins, setAutoStopMins] = useState(5);
  const [countdown, setCountdown] = useState<number | null>(null);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const runningRef = useRef(false);

  const { running, start: startSim, stop: stopSim } = useSimulator(API_URL);

  useEffect(() => { runningRef.current = running; }, [running]);

  const clearCountdown = () => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    setCountdown(null);
  };

  const handleStop = useCallback(async () => {
    clearCountdown();
    await stopSim();
    setReadings({});
  }, [stopSim]);

  const handleStart = async () => {
    await startSim();
    const totalSecs = autoStopMins * 60;
    setCountdown(totalSecs);
    countdownRef.current = setInterval(() => {
      setCountdown(prev => {
        if (prev === null || prev <= 1) {
          if (countdownRef.current) clearInterval(countdownRef.current);
          countdownRef.current = null;
          stopSim();
          setReadings({});
          return null;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const onMessage = useCallback((msg: { type: string; data: unknown }) => {
    if (msg.type === 'reading') {
      if (!runningRef.current) return;
      const r = msg.data as SensorReading;
      setReadings(prev => ({ ...prev, [r.zoneId]: r }));
    } else if (msg.type === 'alert') {
      setAlerts(prev => [msg.data as Alert, ...prev].slice(0, 50));
    }
  }, []);

  const { connected } = useWebSocket(WS_URL, onMessage);

  const fmtCountdown = (secs: number) =>
    `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  return (
    <div style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto' }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '24px' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.5rem', fontWeight: 700, color: '#f1f5f9' }}>
            BMS IoT Dashboard
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '0.85rem', color: '#64748b' }}>
            Building Management System · AWS IoT Core + InfluxDB + Claude
          </p>
        </div>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <span style={{ fontSize: '0.75rem', color: connected ? '#22c55e' : '#ef4444' }}>
            ● {connected ? 'Live' : 'Disconnected'}
          </span>
          {running && countdown !== null && (
            <span style={{ fontSize: '0.75rem', color: '#fbbf24', fontVariantNumeric: 'tabular-nums' }}>
              Auto-stop {fmtCountdown(countdown)}
            </span>
          )}
          {!running && (
            <select
              value={autoStopMins}
              onChange={e => setAutoStopMins(Number(e.target.value))}
              style={{
                background: '#1e293b', border: '1px solid #334155', borderRadius: '6px',
                color: '#94a3b8', fontSize: '0.8rem', padding: '4px 8px', cursor: 'pointer',
              }}
            >
              <option value={5}>5 min</option>
              <option value={10}>10 min</option>
            </select>
          )}
          <button
            onClick={running ? handleStop : handleStart}
            style={{
              padding: '8px 20px',
              borderRadius: '8px',
              border: 'none',
              cursor: 'pointer',
              fontWeight: 600,
              background: running ? '#ef4444' : '#3b82f6',
              color: '#fff',
              fontSize: '0.9rem',
            }}
          >
            {running ? 'Stop Simulation' : 'Start Simulation'}
          </button>
        </div>
      </header>

      <ZoneGrid readings={readings} />

      <div style={{ marginTop: '24px' }}>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', alignItems: 'center' }}>
          <span style={{ fontSize: '0.8rem', color: '#64748b', marginRight: '4px' }}>Zone:</span>
          {ZONES.map(z => (
            <button
              key={z}
              onClick={() => setSelectedZone(z)}
              style={{
                padding: '4px 12px', borderRadius: '6px', border: '1px solid',
                cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600,
                borderColor: selectedZone === z ? '#3b82f6' : '#334155',
                background: selectedZone === z ? '#1e3a5f' : 'transparent',
                color: selectedZone === z ? '#93c5fd' : '#94a3b8',
              }}
            >{z}</button>
          ))}
        </div>
        <InfluxChart zoneId={selectedZone} apiUrl={API_URL} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', marginTop: '24px' }}>
        <AlertPanel alerts={alerts} />
        <NLQuery apiUrl={API_URL} />
      </div>
    </div>
  );
}
