import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import * as https from 'https';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
};

const RANGE_INTERVAL: Record<string, string> = {
  '1h':  'now() - 1h',
  '6h':  'now() - 6h',
  '24h': 'now() - 24h',
  '7d':  'now() - 7d',
};

const MAX_ROWS: Record<string, number> = {
  '1h': 1000, '6h': 2000, '24h': 4000, '7d': 10000,
};

function httpsGet(url: string, token: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { Authorization: `Token ${token}` } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.setTimeout(10000, () => { req.destroy(); reject(new Error('timeout')); });
  });
}

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const zoneId = event.pathParameters?.zoneId;
  if (!zoneId) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'zoneId required' }) };

  const range = (event.queryStringParameters?.range as string) ?? '1h';
  if (!RANGE_INTERVAL[range]) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'range must be 1h|6h|24h|7d' }) };

  const { INFLUX_URL, INFLUX_TOKEN } = process.env;
  if (!INFLUX_URL || !INFLUX_TOKEN) {
    return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: 'InfluxDB not configured' }) };
  }

  const influxql = encodeURIComponent(
    `SELECT time, temperature, co2, humidity FROM sensor ` +
    `WHERE "zoneId" = '${zoneId}' AND time >= ${RANGE_INTERVAL[range]} ` +
    `ORDER BY time LIMIT ${MAX_ROWS[range]}`
  );
  const url = `https://${INFLUX_URL}/query?db=sensor-readings&epoch=ms&q=${influxql}`;

  let raw: string;
  try {
    raw = await httpsGet(url, INFLUX_TOKEN);
  } catch (err) {
    return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: 'InfluxDB unreachable', detail: String(err) }) };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { statusCode: 502, headers: CORS, body: JSON.stringify({ error: 'Bad response from InfluxDB', raw }) };
  }

  const series = parsed?.results?.[0]?.series?.[0];
  if (!series) {
    return { statusCode: 200, headers: CORS, body: JSON.stringify([]) };
  }

  const colIdx = (name: string) => series.columns.indexOf(name);
  const tIdx = colIdx('time');
  const tempIdx = colIdx('temperature');
  const co2Idx = colIdx('co2');
  const humIdx = colIdx('humidity');

  const rows = (series.values as any[][]).map((v) => ({
    time: new Date(v[tIdx] as number).toISOString(),
    temperature: Number(v[tempIdx] ?? 0),
    co2: Number(v[co2Idx] ?? 0),
    humidity: Number(v[humIdx] ?? 0),
  }));

  return { statusCode: 200, headers: CORS, body: JSON.stringify(rows) };
};
