import { InfluxDB } from '@influxdata/influxdb-client';
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
};

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  const zoneId = event.pathParameters?.zoneId;
  if (!zoneId) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'zoneId required' }) };

  const range = (event.queryStringParameters?.range as string) ?? '1h';
  const allowed = new Set(['1h', '6h', '24h', '7d']);
  if (!allowed.has(range)) return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'range must be 1h|6h|24h|7d' }) };

  const { INFLUX_URL, INFLUX_TOKEN } = process.env;
  if (!INFLUX_URL || !INFLUX_TOKEN) {
    return { statusCode: 503, headers: CORS, body: JSON.stringify({ error: 'InfluxDB not configured' }) };
  }

  const influx = new InfluxDB({ url: `https://${INFLUX_URL}`, token: INFLUX_TOKEN });
  const queryApi = influx.getQueryApi('bms');

  const flux = `
from(bucket: "sensor-readings")
  |> range(start: -${range})
  |> filter(fn: (r) => r._measurement == "sensor")
  |> filter(fn: (r) => r.zoneId == "${zoneId}")
  |> filter(fn: (r) => r._field == "temperature" or r._field == "co2" or r._field == "humidity")
  |> pivot(rowKey:["_time"], columnKey: ["_field"], valueColumn: "_value")
  |> sort(columns: ["_time"])
`;

  const rows: { time: string; temperature: number; co2: number; humidity: number }[] = [];

  await new Promise<void>((resolve, reject) => {
    queryApi.queryRows(flux, {
      next(row, tableMeta) {
        const obj = tableMeta.toObject(row);
        rows.push({
          time: obj._time as string,
          temperature: Number(obj.temperature ?? 0),
          co2: Number(obj.co2 ?? 0),
          humidity: Number(obj.humidity ?? 0),
        });
      },
      error: reject,
      complete: resolve,
    });
  });

  return { statusCode: 200, headers: CORS, body: JSON.stringify(rows) };
};
