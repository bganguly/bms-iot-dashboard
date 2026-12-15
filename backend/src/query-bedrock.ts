import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { InfluxDBClient } from '@influxdata/influxdb3-client';
import { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { ZONES } from './shared/constants';

const bedrock = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const MODEL_ID = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

const HISTORY_KEYWORDS = /\b(average|avg|trend|history|historical|over the last|past|ago|mean|min(?:imum)?|max(?:imum)?|compare|highest|lowest|how has|changed|spike|drop|increase|decrease|last hour|last \d+)\b/i;

function isHistoricalQuestion(q: string): boolean {
  return HISTORY_KEYWORDS.test(q);
}

async function fetchCurrentContext(): Promise<string> {
  const results = await Promise.all(ZONES.map(zoneId =>
    ddb.send(new QueryCommand({
      TableName: process.env.SENSOR_TABLE!,
      KeyConditionExpression: 'zoneId = :z',
      ExpressionAttributeValues: { ':z': zoneId },
      ScanIndexForward: false,
      Limit: 1,
    }))
  ));
  const readings = results.flatMap(r => r.Items ?? []);
  if (!readings.length) return 'No sensor readings available. Simulation may not be running.';
  return readings
    .map(r => `Zone ${r.zoneId}: ${r.temperature}°F, CO2=${r.co2}ppm, Humidity=${r.humidity}%, HVAC=${r.hvacState}`)
    .join('\n');
}

async function fetchHistoricalContext(): Promise<string> {
  const { INFLUX_URL, INFLUX_TOKEN } = process.env;
  if (!INFLUX_URL || !INFLUX_TOKEN) return 'Historical data unavailable (InfluxDB not configured).';

  const client = new InfluxDBClient({ host: INFLUX_URL, token: INFLUX_TOKEN });
  const sql = `
    SELECT "zoneId",
           AVG(temperature) AS avg_temp,
           AVG(co2)         AS avg_co2,
           AVG(humidity)    AS avg_humidity
    FROM sensor
    WHERE time >= now() - interval '1 hour'
    GROUP BY "zoneId"
    ORDER BY "zoneId"
  `;

  try {
    const byZone: Record<string, { temp: number; co2: number; humidity: number }> = {};
    for await (const row of client.query(sql, process.env.INFLUX_DATABASE ?? 'sensor-readings')) {
      const z = String(row['zoneId'] ?? '');
      byZone[z] = {
        temp:     parseFloat(Number(row['avg_temp'] ?? 0).toFixed(1)),
        co2:      parseFloat(Number(row['avg_co2'] ?? 0).toFixed(0)),
        humidity: parseFloat(Number(row['avg_humidity'] ?? 0).toFixed(1)),
      };
    }
    if (!Object.keys(byZone).length) return 'No historical data available for the last hour. Simulation may not have run recently.';
    return Object.entries(byZone)
      .map(([z, f]) => `Zone ${z} (1h avg): temp=${f.temp}°F, CO2=${f.co2}ppm, humidity=${f.humidity}%`)
      .join('\n');
  } finally {
    await client.close();
  }
}

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const { question } = JSON.parse(event.body ?? '{}');
  if (!question) return { statusCode: 400, headers: CORS, body: JSON.stringify({ answer: 'Missing question' }) };

  try {
    const historical = isHistoricalQuestion(question);
    const context = historical ? await fetchHistoricalContext() : await fetchCurrentContext();
    const contextLabel = historical ? 'Last-hour averages per zone' : 'Current sensor readings';

    const payload = {
      anthropic_version: 'bedrock-2023-05-31',
      max_tokens: 512,
      messages: [{
        role: 'user',
        content: `You are a building management system assistant. Use this sensor data to answer the question concisely in plain text without markdown.\n\n${contextLabel}:\n${context}\n\nQuestion: ${question}`,
      }],
    };

    const response = await bedrock.send(new InvokeModelCommand({
      modelId: MODEL_ID,
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify(payload),
    }));

    const result = JSON.parse(new TextDecoder().decode(response.body));
    const answer = result?.content?.[0]?.text ?? 'No response from model';
    return { statusCode: 200, headers: CORS, body: JSON.stringify({ answer }) };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('Bedrock error:', msg);
    const isAccess = msg.includes('use case') || msg.includes('AccessDenied') || msg.includes('ResourceNotFound');
    const answer = isAccess
      ? 'Bedrock model access not enabled. Go to AWS Console → Bedrock → Model access and submit the use case form for Claude.'
      : `Bedrock error: ${msg}`;
    return { statusCode: 200, headers: CORS, body: JSON.stringify({ answer }) };
  }
};
