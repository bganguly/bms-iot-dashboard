import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { InfluxDBClient } from '@influxdata/influxdb3-client';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
};

const RANGE_SQL: Record<string, string> = {
  '1h':  "interval '1 hour'",
  '6h':  "interval '6 hours'",
  '24h': "interval '24 hours'",
  '7d':  "interval '7 days'",
};

const MAX_ROWS: Record<string, number> = {
  '1h': 1000, '6h': 2000, '24h': 4000, '7d': 10000,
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

  const client = new InfluxDBClient({ host: INFLUX_URL, token: INFLUX_TOKEN });

  try {
    const sql =
      `SELECT time, temperature, co2, humidity ` +
      `FROM sensor ` +
      `WHERE "zoneId" = '${zoneId.replace(/'/g, "''")}' ` +
      `AND time >= now() - ${RANGE_SQL[range]} ` +
      `ORDER BY time ` +
      `LIMIT ${MAX_ROWS[range]}`;

    const rows: { time: string; temperature: number; co2: number; humidity: number }[] = [];
    for await (const row of client.query(sql, process.env.INFLUX_DATABASE ?? 'sensor-readings')) {
      rows.push({
        time: new Date(Number(row['time'])).toISOString(),
        temperature: Number(row['temperature'] ?? 0),
        co2: Number(row['co2'] ?? 0),
        humidity: Number(row['humidity'] ?? 0),
      });
    }

    return { statusCode: 200, headers: CORS, body: JSON.stringify(rows) };
  } catch (err) {
    return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: 'InfluxDB query failed', detail: String(err) }) };
  } finally {
    await client.close();
  }
};
