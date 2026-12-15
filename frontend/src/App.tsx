import { useState, useCallback, useRef, useEffect } from "react";
import { ZoneGrid } from "./components/ZoneGrid";
import { AlertPanel } from "./components/AlertPanel";
import { NLQuery } from "./components/NLQuery";
import { InfluxChart } from "./components/InfluxChart";
import { useWebSocket } from "./hooks/useWebSocket";
import { useSimulator } from "./hooks/useSimulator";
import { SensorReading, Alert } from "./types";
import "./app.css";

const API_URL = import.meta.env.VITE_API_URL ?? "";
const WS_URL = import.meta.env.VITE_WS_URL ?? "";

const ZONES = ["A1", "A2", "B1", "B2", "C1", "C2", "D1", "D2"];

const WS_IDLE_MS = 6_000;
const DEFAULT_AUTO_STOP_MINS = 1;

export default function App() {
  const [readings, setReadings] = useState<Record<string, SensorReading>>({});
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [selectedZone, setSelectedZone] = useState("A1");
  const [autoStopMins, setAutoStopMins] = useState(DEFAULT_AUTO_STOP_MINS);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [simDataFlowing, setSimDataFlowing] = useState(false);
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wsIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stoppingRef = useRef(false);
  const autoStopMinsRef = useRef(autoStopMins);
  autoStopMinsRef.current = autoStopMins;
  const runningRef = useRef(running);
  runningRef.current = running;

  const { start: startSim, stop: stopSim } = useSimulator(API_URL, setRunning);
  const stopSimRef = useRef(stopSim);
  stopSimRef.current = stopSim;
  const countdownStartedRef = useRef(false);
  const sessionEndedRef = useRef(false);

  const clearCountdown = () => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    setCountdown(null);
  };

  const handleStop = useCallback(async () => {
    stoppingRef.current = true;
    sessionEndedRef.current = true;
    setStopping(true);
    setSimDataFlowing(false);
    clearCountdown();
    if (wsIdleRef.current) {
      clearTimeout(wsIdleRef.current);
      wsIdleRef.current = null;
    }
    await stopSim();
    setReadings({});
    setTimeout(() => {
      setStopping(false);
      stoppingRef.current = false;
    }, 3000);
  }, [stopSim]);

  const handleStart = async () => {
    stoppingRef.current = false;
    sessionEndedRef.current = false;
    setStopping(false);
    setSimDataFlowing(false);
    countdownStartedRef.current = false;
    clearCountdown();
    await startSim();
  };

  const onMessage = useCallback((msg: { type: string; data: unknown }) => {
    if (msg.type === "sim_started") {
      if (stoppingRef.current) return;
      stoppingRef.current = false;
      sessionEndedRef.current = false;
      setStopping(false);
      setRunning(true);
      countdownStartedRef.current = false;
      clearCountdown();
    } else if (msg.type === "sim_stopped") {
      if (!runningRef.current && !stoppingRef.current) return;
      stoppingRef.current = true;
      sessionEndedRef.current = true;
      setStopping(true);
      setSimDataFlowing(false);
      clearCountdown();
      if (wsIdleRef.current) {
        clearTimeout(wsIdleRef.current);
        wsIdleRef.current = null;
      }
      setRunning(false);
      setReadings({});
      setTimeout(() => {
        setStopping(false);
        stoppingRef.current = false;
      }, 600);
    } else if (msg.type === "reading") {
      if (stoppingRef.current || sessionEndedRef.current) return;
      const r = msg.data as SensorReading;
      setReadings((prev) => ({ ...prev, [r.zoneId]: r }));
      setRunning(true);
      setSimDataFlowing(true);
      if (wsIdleRef.current) clearTimeout(wsIdleRef.current);
      wsIdleRef.current = setTimeout(() => {
        setRunning(false);
        setSimDataFlowing(false);
        setReadings({});
      }, WS_IDLE_MS);
      if (!countdownStartedRef.current) {
        countdownStartedRef.current = true;
        const totalSecs = autoStopMinsRef.current * 60;
        setCountdown(totalSecs);
        let remaining = totalSecs;
        if (countdownRef.current) clearInterval(countdownRef.current);
        countdownRef.current = setInterval(() => {
          remaining -= 1;
          if (remaining <= 0) {
            if (countdownRef.current) clearInterval(countdownRef.current);
            countdownRef.current = null;
            setCountdown(null);
            stoppingRef.current = true;
            sessionEndedRef.current = true;
            setStopping(true);
            if (wsIdleRef.current) {
              clearTimeout(wsIdleRef.current);
              wsIdleRef.current = null;
            }
            stopSimRef.current();
            setReadings({});
            setTimeout(() => {
              setStopping(false);
              stoppingRef.current = false;
            }, 3000);
          } else {
            setCountdown(remaining);
          }
        }, 1000);
      }
    } else if (msg.type === "alert") {
      setAlerts((prev) => [msg.data as Alert, ...prev].slice(0, 50));
    }
  }, []);

  const { connected, connecting: wsConnecting } = useWebSocket(
    WS_URL,
    onMessage,
  );
  const [backendOffline, setBackendOffline] = useState(false);

  useEffect(() => {
    if (connected) {
      setBackendOffline(false);
      return;
    }
    const t = setTimeout(() => setBackendOffline(true), 3000);
    return () => clearTimeout(t);
  }, [connected]);

  useEffect(() => {
    if (!API_URL) return;
    fetch(`${API_URL}/alerts?hours=24`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data: Alert[]) => setAlerts(data.slice(0, 50)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!API_URL) return;
    sessionEndedRef.current = false;
    startSim();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fmtCountdown = (secs: number) =>
    `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;

  return (
    <>
      <nav className="app-nav">
        <div className="app-nav-inner">
          <a
            href="https://bganguly.github.io/?open=bms_iot_dashboard"
            className="app-nav-portfolio"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M19 12H5M5 12l7-7M5 12l7 7" />
            </svg>
            <span className="portfolio-label">Portfolio</span>
          </a>
          <span className="app-nav-title">BMS IoT Dashboard</span>
        </div>
      </nav>

      <div className="app-nav-spacer" />

      <div className="app-status-strip">
        {wsConnecting ? (
          <span className="app-ws-connecting">
            <span className="app-spinner" />
            Connecting…
          </span>
        ) : (
          <span
            className={`app-ws-status ${connected ? "app-ws-status--live" : "app-ws-status--disconnected"}`}
          >
            ● {connected ? "Live" : "Disconnected"}
          </span>
        )}
        <div className="app-controls">
          {running && !stopping && (
            <span className="app-countdown">
              Auto-stop{" "}
              {simDataFlowing && countdown !== null
                ? fmtCountdown(countdown)
                : fmtCountdown(autoStopMins * 60)}
            </span>
          )}
          <select
            value={autoStopMins}
            onChange={(e) => setAutoStopMins(Number(e.target.value))}
            className="app-autostop-select"
          >
            <option value={1}>1 min</option>
            <option value={2}>2 min</option>
            <option value={5}>5 min</option>
          </select>
          {stopping ? (
            <button disabled className="app-btn-stopping">
              <span className="app-spinner" />
              Stopping…
            </button>
          ) : (
            <button
              onClick={running ? handleStop : handleStart}
              className={running ? "app-btn-stop" : "app-btn-start"}
            >
              {running ? "Stop" : "Start"}
            </button>
          )}
        </div>
      </div>

      <div className="app-content">
        {backendOffline && !running && !stopping && (
          <div className="app-offline-banner">
            <strong className="app-offline-title">Backend offline</strong> — run{" "}
            <code className="app-offline-code">./scripts/deploy.sh</code> to
            restore (~15 min).
          </div>
        )}

        <ZoneGrid readings={readings} />

        <div className="app-zone-section">
          <div className="app-zone-header">
            <span className="app-zone-label">Zone:</span>
            {ZONES.map((z) => (
              <button
                key={z}
                onClick={() => setSelectedZone(z)}
                className={`app-zone-btn${selectedZone === z ? " app-zone-btn--active" : ""}`}
              >
                {z}
              </button>
            ))}
          </div>
          <InfluxChart
            zoneId={selectedZone}
            apiUrl={API_URL}
            running={running}
          />
        </div>

        <div className="app-bottom-grid bottom-grid">
          <AlertPanel alerts={alerts} />
          <NLQuery apiUrl={API_URL} />
        </div>
      </div>
    </>
  );
}
