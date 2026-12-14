import { useState, useCallback, useRef, useEffect } from "react";
import { ZoneGrid } from "./components/ZoneGrid";
import { AlertPanel } from "./components/AlertPanel";
import { NLQuery } from "./components/NLQuery";
import { InfluxChart } from "./components/InfluxChart";
import { useWebSocket } from "./hooks/useWebSocket";
import { useSimulator } from "./hooks/useSimulator";
import { SensorReading, Alert } from "./types";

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
  autoStopMinsRef.current = autoStopMins; // keep current across renders
  const runningRef = useRef(running);
  runningRef.current = running; // keep current across renders

  const { start: startSim, stop: stopSim } = useSimulator(API_URL, setRunning);
  const stopSimRef = useRef(stopSim);
  stopSimRef.current = stopSim; // keep current across renders
  const countdownStartedRef = useRef(false);
  const sessionEndedRef = useRef(false);

  const clearCountdown = () => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    setCountdown(null);
  };

  const log = (msg: string) =>
    console.log(`[BMS ${new Date().toISOString().slice(11, 23)}] ${msg}`);

  const handleStop = useCallback(async () => {
    log("handleStop: manual stop");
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
    }, 3000); // fallback if sim_stopped never arrives
  }, [stopSim]);

  const handleStart = async () => {
    log("handleStart: explicit start");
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
      log(
        `sim_started rx — stopping=${stoppingRef.current} ended=${sessionEndedRef.current}`,
      );
      if (stoppingRef.current) {
        log("sim_started ignored (stopping)");
        return;
      }
      stoppingRef.current = false;
      sessionEndedRef.current = false;
      setStopping(false);
      setRunning(true);
      countdownStartedRef.current = false;
      clearCountdown();
    } else if (msg.type === "sim_stopped") {
      log(
        `sim_stopped rx — running=${runningRef.current} stopping=${stoppingRef.current}`,
      );
      if (!runningRef.current && !stoppingRef.current) {
        log("sim_stopped ignored (not running/stopping)");
        return;
      }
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
        log("sim_stopped: 600ms done → clearing stopping");
        setStopping(false);
        stoppingRef.current = false;
      }, 600);
    } else if (msg.type === "reading") {
      if (stoppingRef.current || sessionEndedRef.current) {
        log(
          `reading dropped — stopping=${stoppingRef.current} ended=${sessionEndedRef.current}`,
        );
        return;
      }
      const r = msg.data as SensorReading;
      setReadings((prev) => ({ ...prev, [r.zoneId]: r }));
      setRunning(true);
      setSimDataFlowing(true);
      if (wsIdleRef.current) clearTimeout(wsIdleRef.current);
      wsIdleRef.current = setTimeout(() => {
        log("wsIdle fired → setRunning(false)");
        setRunning(false);
        setSimDataFlowing(false);
        setReadings({});
      }, WS_IDLE_MS);
      if (!countdownStartedRef.current) {
        countdownStartedRef.current = true;
        const totalSecs = autoStopMinsRef.current * 60;
        log(`countdown started: ${totalSecs}s`);
        setCountdown(totalSecs);
        let remaining = totalSecs;
        if (countdownRef.current) clearInterval(countdownRef.current);
        countdownRef.current = setInterval(() => {
          remaining -= 1;
          if (remaining <= 0) {
            if (countdownRef.current) clearInterval(countdownRef.current);
            countdownRef.current = null;
            setCountdown(null);
            log("countdown expired → stopSim");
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
              log("countdown expiry 3s fallback → clearing stopping");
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
    log("mount: calling startSim");
    sessionEndedRef.current = false;
    startSim();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fmtCountdown = (secs: number) =>
    `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;

  return (
    <>
      <nav
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 40,
          borderBottom: "1px solid rgba(255,255,255,0.06)",
          background: "rgba(15,15,19,0.9)",
          backdropFilter: "blur(16px)",
          WebkitBackdropFilter: "blur(16px)",
        }}
      >
        <div
          style={{
            width: "100%",
            padding: "0 1.25rem",
            height: "3.5rem",
            display: "flex",
            alignItems: "center",
            position: "relative",
          }}
        >
          <a
            href="https://bganguly.github.io/?open=bms_iot_dashboard"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "0.875rem",
              color: "#a1a1aa",
              textDecoration: "none",
              transition: "color 0.15s",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.color = "#fff")}
            onMouseLeave={(e) => (e.currentTarget.style.color = "#a1a1aa")}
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
          <span
            style={{
              position: "absolute",
              left: "50%",
              transform: "translateX(-50%)",
              fontWeight: 600,
              fontSize: "0.9375rem",
              color: "#e2e4ef",
              whiteSpace: "nowrap",
              pointerEvents: "none",
            }}
          >
            BMS IoT Dashboard
          </span>
        </div>
      </nav>

      <div style={{ height: "3.5rem" }} />

      <div
        style={{
          position: "sticky",
          top: "3.5rem",
          zIndex: 30,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 1.25rem",
          height: "2.75rem",
          background: "rgba(15,15,19,0.85)",
          backdropFilter: "blur(10px)",
          WebkitBackdropFilter: "blur(10px)",
          borderBottom: "1px solid rgba(255,255,255,0.06)",
        }}
      >
        {wsConnecting ? (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "0.78rem",
              color: "#94a3b8",
            }}
          >
            <span
              style={{
                display: "inline-block",
                width: "8px",
                height: "8px",
                borderRadius: "50%",
                border: "2px solid rgba(148,163,184,0.3)",
                borderTopColor: "#94a3b8",
                animation: "spin 0.7s linear infinite",
                flexShrink: 0,
              }}
            />
            Connecting…
          </span>
        ) : (
          <span
            style={{
              fontSize: "0.78rem",
              color: connected ? "#22c55e" : "#ef4444",
            }}
          >
            ● {connected ? "Live" : "Disconnected"}
          </span>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {running && !stopping && (
            <span
              style={{
                fontSize: "0.78rem",
                color: "#fbbf24",
                fontVariantNumeric: "tabular-nums",
                whiteSpace: "nowrap",
              }}
            >
              Auto-stop{" "}
              {simDataFlowing && countdown !== null
                ? fmtCountdown(countdown)
                : fmtCountdown(autoStopMins * 60)}
            </span>
          )}
          <select
            value={autoStopMins}
            onChange={(e) => setAutoStopMins(Number(e.target.value))}
            style={{
              background: "#1e293b",
              border: "1px solid #334155",
              borderRadius: "6px",
              color: "#94a3b8",
              fontSize: "0.78rem",
              padding: "3px 6px",
              cursor: "pointer",
            }}
          >
            <option value={1}>1 min</option>
            <option value={2}>2 min</option>
            <option value={5}>5 min</option>
          </select>
          {stopping ? (
            <button
              disabled
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "5px 14px",
                borderRadius: "7px",
                border: "none",
                fontWeight: 600,
                background: "#374151",
                color: "#9ca3af",
                fontSize: "0.82rem",
                cursor: "not-allowed",
              }}
            >
              <span
                style={{
                  display: "inline-block",
                  width: "10px",
                  height: "10px",
                  borderRadius: "50%",
                  border: "2px solid rgba(156,163,175,0.3)",
                  borderTopColor: "#9ca3af",
                  animation: "spin 0.7s linear infinite",
                  flexShrink: 0,
                }}
              />
              Stopping…
            </button>
          ) : (
            <button
              onClick={running ? handleStop : handleStart}
              style={{
                padding: "5px 14px",
                borderRadius: "7px",
                border: "none",
                cursor: "pointer",
                fontWeight: 600,
                background: running ? "#ef4444" : "#3b82f6",
                color: "#fff",
                fontSize: "0.82rem",
              }}
            >
              {running ? "Stop" : "Start"}
            </button>
          )}
        </div>
      </div>

      <div
        style={{
          padding: "24px",
          paddingTop: "16px",
          maxWidth: "1200px",
          margin: "0 auto",
        }}
      >
        {backendOffline && !running && !stopping && (
          <div
            style={{
              marginBottom: "20px",
              padding: "14px 20px",
              borderRadius: "10px",
              background: "#1e1a2e",
              border: "1px solid #7c3aed",
              color: "#c4b5fd",
              fontSize: "0.875rem",
              lineHeight: "1.5",
            }}
          >
            <strong style={{ color: "#a78bfa" }}>Backend offline</strong> — run{" "}
            <code
              style={{
                display: "inline-block",
                margin: "0 4px",
                padding: "1px 6px",
                borderRadius: "4px",
                background: "#2d1f5e",
                color: "#e9d5ff",
                fontFamily: "monospace",
              }}
            >
              ./scripts/deploy.sh
            </code>{" "}
            to restore (~15 min).
          </div>
        )}

        <ZoneGrid readings={readings} />

        <div style={{ marginTop: "24px" }}>
          <div
            style={{
              display: "flex",
              gap: "8px",
              marginBottom: "12px",
              alignItems: "center",
            }}
          >
            <span
              style={{
                fontSize: "0.8rem",
                color: "#64748b",
                marginRight: "4px",
              }}
            >
              Zone:
            </span>
            {ZONES.map((z) => (
              <button
                key={z}
                onClick={() => setSelectedZone(z)}
                style={{
                  padding: "4px 12px",
                  borderRadius: "6px",
                  border: "1px solid",
                  cursor: "pointer",
                  fontSize: "0.8rem",
                  fontWeight: 600,
                  borderColor: selectedZone === z ? "#3b82f6" : "#334155",
                  background: selectedZone === z ? "#1e3a5f" : "transparent",
                  color: selectedZone === z ? "#93c5fd" : "#94a3b8",
                }}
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

        <div className="bottom-grid" style={{ marginTop: "24px" }}>
          <AlertPanel alerts={alerts} />
          <NLQuery apiUrl={API_URL} />
        </div>
      </div>
    </>
  );
}
