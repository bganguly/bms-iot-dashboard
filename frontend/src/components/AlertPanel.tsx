import { Alert } from '../types';

interface Props { alerts: Alert[]; }

const typeLabel: Record<string, string> = {
  HIGH_TEMP: '🌡️ High Temp',
  HIGH_CO2: '💨 High CO₂',
  HIGH_HUMIDITY: '💧 High Humidity',
};

export function AlertPanel({ alerts }: Props) {
  return (
    <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '16px' }}>
      <h2 style={{ margin: '0 0 12px', fontSize: '1rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Alerts ({alerts.length})
      </h2>
      <div style={{ maxHeight: '280px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {alerts.length === 0 && <div style={{ color: '#475569', fontSize: '0.85rem' }}>No alerts</div>}
        {alerts.map(a => (
          <div key={a.alertId} style={{ background: '#7f1d1d33', border: '1px solid #991b1b', borderRadius: '8px', padding: '10px 12px', fontSize: '0.82rem' }}>
            <div style={{ fontWeight: 600, marginBottom: '2px' }}>{typeLabel[a.type]} · Zone {a.zoneId}</div>
            <div style={{ color: '#fca5a5' }}>{a.value.toFixed(1)} (threshold: {a.threshold})</div>
            <div style={{ color: '#64748b', marginTop: '2px' }}>{new Date(a.timestamp).toLocaleTimeString()}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
