import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { ZONES } from './shared/constants';

const bedrock = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const MODEL_ID = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';

const CORS = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const { question } = JSON.parse(event.body ?? '{}');
  if (!question) return { statusCode: 400, headers: CORS, body: JSON.stringify({ answer: 'Missing question' }) };

  try {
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

    const context = readings.length
      ? readings.map(r => `Zone ${r.zoneId}: ${r.temperature}°F, CO2=${r.co2}ppm, Humidity=${r.humidity}%, HVAC=${r.hvacState}`).join('\n')
      : 'No sensor readings available. Simulation may not be running.';

    const payload = {
      anthropic_version: 'bedrock-2023-05-31',
      max_tokens: 512,
      messages: [{
        role: 'user',
        content: `You are a building management system assistant. Use this sensor data to answer the question concisely in plain text without markdown.\n\nSensor readings:\n${context}\n\nQuestion: ${question}`,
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
