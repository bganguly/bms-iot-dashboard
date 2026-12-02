import { SensorReading } from '../types';
import { ZoneTile } from './ZoneTile';

const ZONES = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'D1', 'D2'];

interface Props { readings: Record<string, SensorReading>; }

export function ZoneGrid({ readings }: Props) {
  return (
    <div>
      <h2 style={{ margin: '0 0 12px', fontSize: '1rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Zones
      </h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '12px' }}>
        {ZONES.map(z => <ZoneTile key={z} zoneId={z} reading={readings[z]} />)}
      </div>
    </div>
  );
}
