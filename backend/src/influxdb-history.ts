import { InfluxDBClient } from '@influxdata/influxdb3-client';
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
};

const RANGE_INTERVAL: Record<string, string> = {
  '1h':  '1 hour',
  '6h':  '6 hours',
  '24h': '24 hours',
  '7d':  '7 days',
};

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const zoneId = event.pathParameters?.zoneId;
  if (!zoneId) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'zoneId required' }) };

  const range = (event.queryStringParameters?.range as string) ?? '1h';
  if (!RANGE_INTERVAL[range]) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'range must be 1h|6h|24h|7d' }) };

  const { INFLUX_URL, INFLUX_TOKEN } = process.env;
  if (!INFLUX_URL || !INFLUX_TOKEN) {
    return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: 'InfluxDB not configured' }) };
  }

  const client = new InfluxDBClient({
    host: `https://${INFLUX_URL}`,
    token: INFLUX_TOKEN,
  });

  const sql = `
    SELECT time, temperature, co2, humidity
    FROM sensor
    WHERE zoneId = '${zoneId}'
      AND time >= now() - interval '${RANGE_INTERVAL[range]}'
    ORDER BY time
  `;

  const rows: { time: string; temperature: number; co2: number; humidity: number }[] = [];
  try {
    const result = client.query(sql, 'sensor-readings');
    for await (const row of result) {
      rows.push({
        time: row['time'] instanceof Date ? (row['time'] as Date).toISOString() : String(row['time'] ?? ''),
        temperature: Number(row['temperature'] ?? 0),
        co2: Number(row['co2'] ?? 0),
        humidity: Number(row['humidity'] ?? 0),
      });
    }
  } finally {
    await client.close();
  }

  return { statusCode: 200, headers: CORS, body: JSON.stringify(rows) };
};
