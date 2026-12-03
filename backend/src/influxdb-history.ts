import { InfluxDB } from '@influxdata/influxdb-client';
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
};

const RANGE_FLUX: Record<string, string> = {
  '1h':  '-1h',
  '6h':  '-6h',
  '24h': '-24h',
  '7d':  '-7d',
};

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const zoneId = event.pathParameters?.zoneId;
  if (!zoneId) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'zoneId required' }) };

  const range = (event.queryStringParameters?.range as string) ?? '1h';
  if (!RANGE_FLUX[range]) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'range must be 1h|6h|24h|7d' }) };

  const { INFLUX_URL, INFLUX_TOKEN } = process.env;
  if (!INFLUX_URL || !INFLUX_TOKEN) {
    return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: 'InfluxDB not configured' }) };
  }

  const queryApi = new InfluxDB({
    url: `https://${INFLUX_URL}`,
    token: INFLUX_TOKEN,
  }).getQueryApi('bms');

  const flux = `
    from(bucket: "sensor-readings")
      |> range(start: ${RANGE_FLUX[range]})
      |> filter(fn: (r) => r._measurement == "sensor" and r.zoneId == "${zoneId}")
      |> filter(fn: (r) => r._field == "temperature" or r._field == "co2" or r._field == "humidity")
      |> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")
      |> sort(columns: ["_time"])
  `;

  const rows: { time: string; temperature: number; co2: number; humidity: number }[] = [];
  await new Promise<void>((resolve, reject) => {
    queryApi.queryRows(flux, {
      next(row, tableMeta) {
        const o = tableMeta.toObject(row);
        rows.push({
          time: String(o['_time'] ?? ''),
          temperature: Number(o['temperature'] ?? 0),
          co2: Number(o['co2'] ?? 0),
          humidity: Number(o['humidity'] ?? 0),
        });
      },
      error: reject,
      complete: resolve,
    });
  });

  return { statusCode: 200, headers: CORS, body: JSON.stringify(rows) };
};
