import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { SensorReading } from '../types';

interface Props { readings: SensorReading[]; metric: 'temperature' | 'co2' | 'humidity'; }

export function HistoryChart({ readings, metric }: Props) {
  const data = readings.map(r => ({ time: new Date(r.timestamp).toLocaleTimeString(), value: r[metric] }));
  return (
    <ResponsiveContainer width="100%" height={160}>
      <LineChart data={data}>
        <XAxis dataKey="time" tick={{ fontSize: 10, fill: '#64748b' }} />
        <YAxis tick={{ fontSize: 10, fill: '#64748b' }} width={40} />
        <Tooltip contentStyle={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '8px', fontSize: '0.8rem' }} />
        <Line type="monotone" dataKey="value" stroke="#3b82f6" dot={false} strokeWidth={2} />
      </LineChart>
    </ResponsiveContainer>
  );
}
