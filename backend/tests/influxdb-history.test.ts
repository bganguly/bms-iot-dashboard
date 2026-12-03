jest.mock('@influxdata/influxdb-client', () => ({
  InfluxDB: jest.fn().mockImplementation(() => ({
    getQueryApi: () => ({
      queryRows: (_flux: string, callbacks: { next: Function; complete: Function; error: Function }) => {
        callbacks.next(
          ['2024-01-01T00:00:00Z', '1', '1', 'sensor', 'A1', '22.5', '650', '55.0'],
          {
            toObject: (row: string[]) => ({
              _time: row[0],
              temperature: row[5],
              co2: row[6],
              humidity: row[7],
            }),
          }
        );
        callbacks.complete();
      },
    }),
  })),
}));

process.env.INFLUX_URL = 'influx.example.com:8086';
process.env.INFLUX_TOKEN = 'test-token';
process.env.SENSOR_TABLE = 'bms-sensor-readings';
process.env.CONNECTIONS_TABLE = 'bms-ws-connections';
process.env.ALERTS_TABLE = 'bms-alerts';
process.env.SIM_STATE_TABLE = 'bms-sim-state';
process.env.ALERT_TOPIC_ARN = 'arn:aws:sns:us-east-1:000000000000:bms-alerts';
process.env.COLD_BUCKET = 'bms-cold-storage-test';

import { handler } from '../src/influxdb-history';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';

function makeEvent(zoneId: string, range?: string): APIGatewayProxyEventV2 {
  return {
    pathParameters: { zoneId },
    queryStringParameters: range ? { range } : {},
  } as unknown as APIGatewayProxyEventV2;
}

describe('influxdb-history handler', () => {
  it('returns 400 when zoneId is missing', async () => {
    const res = await handler({ pathParameters: {}, queryStringParameters: {} } as unknown as APIGatewayProxyEventV2);
    expect((res as { statusCode: number }).statusCode).toBe(400);
  });

  it('returns 400 for an invalid range value', async () => {
    const res = await handler(makeEvent('A1', '2h'));
    expect((res as { statusCode: number }).statusCode).toBe(400);
  });

  it('defaults range to 1h and returns rows', async () => {
    const res = await handler(makeEvent('A1')) as { statusCode: number; body: string };
    expect(res.statusCode).toBe(200);
    const rows = JSON.parse(res.body);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ temperature: 22.5, co2: 650, humidity: 55 });
  });

  it('accepts all valid range values', async () => {
    for (const range of ['1h', '6h', '24h', '7d']) {
      const res = await handler(makeEvent('B1', range)) as { statusCode: number };
      expect(res.statusCode).toBe(200);
    }
  });

  it('response includes CORS header', async () => {
    const res = await handler(makeEvent('A1')) as { headers: Record<string, string> };
    expect(res.headers['Access-Control-Allow-Origin']).toBe('*');
  });
});
