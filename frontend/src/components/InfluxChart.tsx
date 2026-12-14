import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";

type Metric = "temperature" | "co2" | "humidity";
type Range = "1h" | "6h" | "24h" | "7d";

interface Row {
  time: string;
  temperature: number;
  co2: number;
  humidity: number;
}
interface PlotRow {
  ts: number;
  temperature: number | null;
  co2: number | null;
  humidity: number | null;
}

const RANGE_MS: Record<string, number> = {
  "1h": 1 * 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};
const GAP_MS = 20_000;

const METRIC_CONFIG: Record<
  Metric,
  { label: string; unit: string; color: string }
> = {
  temperature: { label: "Temperature", unit: "°C", color: "#f97316" },
  co2: { label: "CO₂", unit: "ppm", color: "#22d3ee" },
  humidity: { label: "Humidity", unit: "%", color: "#a78bfa" },
};

const RANGES: { value: Range; label: string }[] = [
  { value: "1h", label: "1 h" },
  { value: "6h", label: "6 h" },
  { value: "24h", label: "24 h" },
  { value: "7d", label: "7 d" },
];

interface Props {
  zoneId: string;
  apiUrl: string;
  running?: boolean;
}

export function InfluxChart({ zoneId, apiUrl, running = false }: Props) {
  const [metric, setMetric] = useState<Metric>("temperature");
  const [range, setRange] = useState<Range>("1h");
  const [rows, setRows] = useState<PlotRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const lastTsRef = useRef<number>(0);

  const toPlotRows = (data: Row[], afterTs = 0): PlotRow[] => {
    const pts = data
      .map((r) => ({
        ts: new Date(r.time).getTime(),
        temperature: r.temperature,
        co2: r.co2,
        humidity: r.humidity,
      }))
      .filter((p) => p.ts > afterTs)
      .sort((a, b) => a.ts - b.ts);
    const out: PlotRow[] = [];
    pts.forEach((p, i) => {
      const prev =
        i === 0 ? (afterTs > 0 ? { ts: afterTs } : null) : pts[i - 1];
      if (prev && p.ts - prev.ts > GAP_MS)
        out.push({
          ts: Math.round((prev.ts + p.ts) / 2),
          temperature: null,
          co2: null,
          humidity: null,
        });
      out.push(p);
    });
    return out;
  };

  const fullFetch = useCallback(() => {
    if (!apiUrl) return;
    setLoading(true);
    setError("");
    fetch(
      `${apiUrl}/readings/influx/${encodeURIComponent(zoneId)}?range=${range}`,
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then((data: Row[]) => {
        const plotRows = toPlotRows(data);
        const realPts = plotRows.filter((p) => p.temperature !== null);
        lastTsRef.current = realPts.length ? realPts[realPts.length - 1].ts : 0;
        setRows(plotRows);
      })
      .catch((e) => {
        const msg = String(e);
        setError(
          msg.includes("Failed to fetch") || msg.includes("NetworkError")
            ? ""
            : msg,
        );
      })
      .finally(() => setLoading(false));
  }, [zoneId, range, apiUrl]);

  const incrementalFetch = useCallback(() => {
    if (!apiUrl) return;
    fetch(`${apiUrl}/readings/influx/${encodeURIComponent(zoneId)}?range=1h`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then((data: Row[]) => {
        const newPts = toPlotRows(data, lastTsRef.current);
        if (!newPts.length) return;
        setRows((prev) => {
          const realPrev = prev.filter((p) => p.temperature !== null);
          const lastPrev = realPrev[realPrev.length - 1];
          const lastPrevTs = lastPrev?.ts ?? 0;
          const trulyNew = newPts.filter((p) => p.ts > lastPrevTs);
          if (!trulyNew.length) return prev;
          const trulyNewReal = trulyNew.filter((p) => p.temperature !== null);
          if (!trulyNewReal.length) return prev;
          lastTsRef.current = trulyNewReal[trulyNewReal.length - 1].ts;
          const gap =
            trulyNewReal[0].ts - lastPrevTs > GAP_MS
              ? [
                  {
                    ts: Math.round((lastPrevTs + trulyNewReal[0].ts) / 2),
                    temperature: null,
                    co2: null,
                    humidity: null,
                  } as PlotRow,
                ]
              : [];
          return [...prev, ...gap, ...trulyNew];
        });
      })
      .catch(() => {});
  }, [zoneId, apiUrl]);

  useEffect(() => {
    lastTsRef.current = 0;
    fullFetch();
  }, [fullFetch]);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(incrementalFetch, 10_000);
    return () => clearInterval(id);
  }, [running, incrementalFetch]);

  const { chartData, segKeys } = useMemo(() => {
    const real = rows.filter((r) => r.temperature !== null);
    if (!real.length)
      return {
        chartData: [] as Record<string, number>[],
        segKeys: [] as string[],
      };
    const segs: PlotRow[][] = [];
    let cur: PlotRow[] = [real[0]];
    for (let i = 1; i < real.length; i++) {
      if (real[i].ts - real[i - 1].ts > GAP_MS) {
        segs.push(cur);
        cur = [];
      }
      cur.push(real[i]);
    }
    segs.push(cur);
    const keys = segs.map((_, i) => `s${i}`);
    const pts: Record<string, number>[] = [];
    segs.forEach((seg, si) => {
      seg.forEach((r) => {
        const val = r[metric as keyof PlotRow] as number;
        pts.push({ ts: r.ts, [keys[si]]: val });
      });
    });
    return { chartData: pts, segKeys: keys };
  }, [rows, metric]);

  const cfg = METRIC_CONFIG[metric];

  const tickFormatter = (ts: number) => {
    const d = new Date(ts);
    if (range === "7d" || range === "24h") {
      return (
        d.toLocaleDateString([], { month: "short", day: "numeric" }) +
        " " +
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      );
    }
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  const domain = useMemo(() => {
    const now = Date.now();
    return [now - (RANGE_MS[range] ?? RANGE_MS["1h"]), now] as [number, number];
  }, [range]);

  const btnBase: React.CSSProperties = {
    padding: "3px 10px",
    fontSize: "0.75rem",
    borderRadius: "5px",
    border: "1px solid #334155",
    cursor: "pointer",
    fontWeight: 500,
  };
  const active: React.CSSProperties = {
    background: "#1e3a5f",
    color: "#93c5fd",
    borderColor: "#3b82f6",
  };
  const inactive: React.CSSProperties = {
    background: "transparent",
    color: "#94a3b8",
  };

  return (
    <div
      style={{ background: "#1e293b", borderRadius: "12px", padding: "16px" }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "12px",
          flexWrap: "wrap",
          gap: "8px",
        }}
      >
        <span
          style={{ fontSize: "0.85rem", fontWeight: 600, color: "#94a3b8" }}
        >
          Zone {zoneId} — InfluxDB History
        </span>
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          {(Object.keys(METRIC_CONFIG) as Metric[]).map((m) => (
            <button
              key={m}
              style={{ ...btnBase, ...(metric === m ? active : inactive) }}
              onClick={() => setMetric(m)}
            >
              {METRIC_CONFIG[m].label}
            </button>
          ))}
          <div
            style={{ width: "1px", background: "#334155", margin: "0 2px" }}
          />
          {RANGES.map((r) => (
            <button
              key={r.value}
              style={{ ...btnBase, ...(range === r.value ? active : inactive) }}
              onClick={() => setRange(r.value)}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {loading && rows.length === 0 && (
        <div
          style={{
            textAlign: "center",
            color: "#64748b",
            fontSize: "0.8rem",
            padding: "32px 0",
          }}
        >
          Loading…
        </div>
      )}
      {error && (
        <div
          style={{
            textAlign: "center",
            color: "#ef4444",
            fontSize: "0.8rem",
            padding: "32px 0",
          }}
        >
          {error}
        </div>
      )}
      {!loading && !error && chartData.length === 0 && (
        <div
          style={{
            textAlign: "center",
            color: "#64748b",
            fontSize: "0.8rem",
            padding: "32px 0",
          }}
        >
          No data for this range — start the simulation to populate InfluxDB.
        </div>
      )}

      {!error && chartData.length > 0 && (
        <ResponsiveContainer width="100%" height={200}>
          <LineChart
            data={chartData}
            margin={{ top: 4, right: 8, bottom: 4, left: 0 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#1e3a5f" />
            <XAxis
              dataKey="ts"
              type="number"
              scale="time"
              domain={domain}
              tickFormatter={tickFormatter}
              tick={{ fill: "#64748b", fontSize: 10 }}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={{ fill: "#64748b", fontSize: 10 }}
              unit={cfg.unit}
              width={48}
            />
            <Tooltip
              contentStyle={{
                background: "#0f172a",
                border: "1px solid #334155",
                borderRadius: "6px",
                fontSize: "0.75rem",
              }}
              labelStyle={{ color: "#94a3b8" }}
              itemStyle={{ color: cfg.color }}
              labelFormatter={(ts: number) => new Date(ts).toLocaleString()}
              formatter={(v: number) => [
                `${v.toFixed(1)} ${cfg.unit}`,
                cfg.label,
              ]}
            />
            {segKeys.map((k) => (
              <Line
                key={k}
                type="monotone"
                dataKey={k}
                stroke={cfg.color}
                dot={false}
                strokeWidth={2}
                isAnimationActive={false}
                name={cfg.label}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
