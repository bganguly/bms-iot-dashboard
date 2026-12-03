import { InfluxDBClient } from '@influxdata/influxdb3-client';
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
};

const RANGE_SQL: Record<string, string> = {
  '1h':  "1 HOUR",
  '6h':  "6 HOURS",
  '24h': "24 HOURS",
  '7d':  "7 DAYS",
};

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const zoneId = event.pathParameters?.zoneId;
  if (!zoneId) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'zoneId required' }) };

  const range = (event.queryStringParameters?.range as string) ?? '1h';
  if (!RANGE_SQL[range]) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'range must be 1h|6h|24h|7d' }) };

  const { INFLUX_URL, INFLUX_TOKEN } = process.env;
  if (!INFLUX_URL || !INFLUX_TOKEN) {
    return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: 'InfluxDB not configured' }) };
  }

  const client = new InfluxDBClient({
    host: `https://${INFLUX_URL}`,
    token: INFLUX_TOKEN,
    database: 'sensor-readings',
  });

  const sql = `
    SELECT time, temperature, co2, humidity
    FROM sensor
    WHERE "zoneId" = '${zoneId}'
      AND time >= now() - INTERVAL '${RANGE_SQL[range]}'
    ORDER BY time ASC
  `;

  const rows: { time: string; temperature: number; co2: number; humidity: number }[] = [];
  for await (const row of client.query(sql, 'sensor-readings')) {
    rows.push({
      time: String(row['time'] ?? ''),
      temperature: Number(row['temperature'] ?? 0),
      co2: Number(row['co2'] ?? 0),
      humidity: Number(row['humidity'] ?? 0),
    });
  }
  await client.close();

  return { statusCode: 200, headers: CORS, body: JSON.stringify(rows) };
};
