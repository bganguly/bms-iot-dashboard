import { useState, useEffect } from 'react';
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';

type Metric = 'temperature' | 'co2' | 'humidity';
type Range = '1h' | '6h' | '24h' | '7d';

interface Row { time: string; temperature: number; co2: number; humidity: number }
interface PlotRow { ts: number; temperature: number | null; co2: number | null; humidity: number | null }

const RANGE_MS: Record<string, number> = {
  '1h':  1 * 60 * 60 * 1000,
  '6h':  6 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d':  7 * 24 * 60 * 60 * 1000,
};
const GAP_MS = 90_000;

const METRIC_CONFIG: Record<Metric, { label: string; unit: string; color: string }> = {
  temperature: { label: 'Temperature', unit: '°C', color: '#f97316' },
  co2:         { label: 'CO₂',        unit: 'ppm', color: '#22d3ee' },
  humidity:    { label: 'Humidity',   unit: '%',   color: '#a78bfa' },
};

const RANGES: { value: Range; label: string }[] = [
  { value: '1h',  label: '1 h'  },
  { value: '6h',  label: '6 h'  },
  { value: '24h', label: '24 h' },
  { value: '7d',  label: '7 d'  },
];

interface Props { zoneId: string; apiUrl: string; running?: boolean }

export function InfluxChart({ zoneId, apiUrl, running = false }: Props) {
  const [metric, setMetric] = useState<Metric>('temperature');
  const [range, setRange]   = useState<Range>('1h');
  const [rows, setRows]     = useState<PlotRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError]   = useState('');

  const fetchData = () => {
    if (!apiUrl) return;
    setLoading(true);
    setError('');
    fetch(`${apiUrl}/readings/influx/${encodeURIComponent(zoneId)}?range=${range}`)
      .then(r => r.ok ? r.json() : Promise.reject(r.statusText))
      .then((data: Row[]) => {
        const pts: PlotRow[] = data.map(r => ({
          ts: new Date(r.time).getTime(),
          temperature: r.temperature,
          co2: r.co2,
          humidity: r.humidity,
        }));
        const withGaps: PlotRow[] = [];
        pts.forEach((p, i) => {
          if (i > 0 && p.ts - pts[i - 1].ts > GAP_MS) {
            withGaps.push({ ts: pts[i - 1].ts + 1, temperature: null, co2: null, humidity: null });
          }
          withGaps.push(p);
        });
        setRows(withGaps);
      })
      .catch(e => {
        const msg = String(e);
        setError(msg.includes('Failed to fetch') || msg.includes('NetworkError') ? '' : msg);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchData();
    if (!running) return;
    const id = setInterval(fetchData, 10_000);
    return () => clearInterval(id);
  }, [zoneId, range, apiUrl, running]);

  const cfg = METRIC_CONFIG[metric];

  const tickFormatter = (ts: number) => {
    const d = new Date(ts);
    if (range === '7d' || range === '24h') {
      return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' +
             d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const now = Date.now();
  const domainMin = now - (RANGE_MS[range] ?? RANGE_MS['1h']);
  const domainMax = now;

  const btnBase: React.CSSProperties = {
    padding: '3px 10px', fontSize: '0.75rem', borderRadius: '5px',
    border: '1px solid #334155', cursor: 'pointer', fontWeight: 500,
  };
  const active: React.CSSProperties   = { background: '#1e3a5f', color: '#93c5fd', borderColor: '#3b82f6' };
  const inactive: React.CSSProperties = { background: 'transparent', color: '#94a3b8' };

  return (
    <div style={{ background: '#1e293b', borderRadius: '12px', padding: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
        <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#94a3b8' }}>
          Zone {zoneId} — InfluxDB History
        </span>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {(Object.keys(METRIC_CONFIG) as Metric[]).map(m => (
            <button key={m} style={{ ...btnBase, ...(metric === m ? active : inactive) }} onClick={() => setMetric(m)}>
              {METRIC_CONFIG[m].label}
            </button>
          ))}
          <div style={{ width: '1px', background: '#334155', margin: '0 2px' }} />
          {RANGES.map(r => (
            <button key={r.value} style={{ ...btnBase, ...(range === r.value ? active : inactive) }} onClick={() => setRange(r.value)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {loading && <div style={{ textAlign: 'center', color: '#64748b', fontSize: '0.8rem', padding: '32px 0' }}>Loading…</div>}
      {error   && <div style={{ textAlign: 'center', color: '#ef4444', fontSize: '0.8rem', padding: '32px 0' }}>{error}</div>}
      {!loading && !error && rows.length === 0 && (
        <div style={{ textAlign: 'center', color: '#64748b', fontSize: '0.8rem', padding: '32px 0' }}>
          No data for this range — start the simulation to populate InfluxDB.
        </div>
      )}

      {!loading && !error && rows.length > 0 && (
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 4, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e3a5f" />
            <XAxis dataKey="ts" type="number" scale="time" domain={[domainMin, domainMax]} tickFormatter={tickFormatter} tick={{ fill: '#64748b', fontSize: 10 }} interval="preserveStartEnd" />
            <YAxis tick={{ fill: '#64748b', fontSize: 10 }} unit={cfg.unit} width={48} />
            <Tooltip
              contentStyle={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '6px', fontSize: '0.75rem' }}
              labelStyle={{ color: '#94a3b8' }}
              itemStyle={{ color: cfg.color }}
              labelFormatter={(ts: number) => new Date(ts).toLocaleString()}
              formatter={(v: number) => [`${v.toFixed(1)} ${cfg.unit}`, cfg.label]}
            />
            <Line type="monotone" dataKey={metric} stroke={cfg.color} dot={false} strokeWidth={2} connectNulls={false} />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
