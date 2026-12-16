import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import { ZONES } from './shared/constants';
import { SensorReading } from './shared/types';

const iot = new IoTDataPlaneClient({});

export function generateReading(zoneId: string): SensorReading {
  const hour = new Date().getHours();
  const isOccupied = hour >= 8 && hour < 18;
  const baseTemp = isOccupied ? 72 : 68;
  const spike = Math.random() < 1 / 20;
  const spikeDim = Math.floor(Math.random() * 3);
  return {
    zoneId,
    timestamp: Date.now(),
    temperature: parseFloat((spike && spikeDim === 0 ? 86 + Math.random() * 4 : baseTemp + Math.random() * 20 - 5).toFixed(1)),
    co2: Math.floor(spike && spikeDim === 1 ? 1201 + Math.random() * 200 : 400 + (isOccupied ? 300 : 0) + Math.random() * 400),
    humidity: parseFloat((spike && spikeDim === 2 ? 76 + Math.random() * 4 : 45 + Math.random() * 30).toFixed(1)),
    hvacState: Math.random() > 0.6 ? 'cooling' : Math.random() > 0.5 ? 'heating' : 'idle',
    occupancy: isOccupied && Math.random() > 0.2,
  };
}

export const handler = async () => {
  await Promise.all(ZONES.map(async (zoneId) => {
    const reading = generateReading(zoneId);
    await iot.send(new PublishCommand({
      topic: `bms/${zoneId}/sensors`,
      payload: Buffer.from(JSON.stringify(reading)),
      qos: 0,
    }));
  }));
  return { status: 'published', zones: ZONES.length, timestamp: Date.now() };
};
