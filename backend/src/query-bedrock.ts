import { BedrockRuntimeClient, InvokeModelWithResponseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { APIGatewayProxyHandlerV2 } from 'aws-lambda';

const bedrock = new BedrockRuntimeClient({ region: process.env.AWS_REGION ?? 'us-east-1' });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const { question } = JSON.parse(event.body ?? '{}');
  if (!question) return { statusCode: 400, body: 'Missing question' };

  const { Items: readings = [] } = await ddb.send(new ScanCommand({
    TableName: process.env.SENSOR_TABLE!,
    Limit: 32,
  }));

  const context = readings.map(r =>
    `Zone ${r.zoneId}: ${r.temperature}°F, CO2=${r.co2}ppm, Humidity=${r.humidity}%, HVAC=${r.hvacState}`
  ).join('\n');

  const payload = {
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: 512,
    messages: [{
      role: 'user',
      content: `You are a building management system assistant. Use this sensor data to answer the question.\n\nSensor readings:\n${context}\n\nQuestion: ${question}`,
    }],
  };

  const response = await bedrock.send(new InvokeModelWithResponseStreamCommand({
    modelId: 'anthropic.claude-haiku-5-5',
    contentType: 'application/json',
    accept: 'application/json',
    body: Buffer.from(JSON.stringify(payload)),
  }));

  let answer = '';
  if (response.body) {
    for await (const chunk of response.body) {
      if (chunk.chunk?.bytes) {
        const parsed = JSON.parse(Buffer.from(chunk.chunk.bytes).toString());
        if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
          answer += parsed.delta.text;
        }
      }
    }
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ answer }),
  };
};
