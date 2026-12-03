import Anthropic from '@anthropic-ai/sdk';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { ZONES } from './shared/constants';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler: APIGatewayProxyHandlerV2 = async (event) => {
  const { question } = JSON.parse(event.body ?? '{}');
  if (!question) return { statusCode: 400, body: 'Missing question' };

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

  const context = readings.map(r =>
    `Zone ${r.zoneId}: ${r.temperature}°F, CO2=${r.co2}ppm, Humidity=${r.humidity}%, HVAC=${r.hvacState}`
  ).join('\n');

  const message = await anthropic.messages.create({
    model: 'claude-haiku-5-5',
    max_tokens: 512,
    messages: [{
      role: 'user',
      content: `You are a building management system assistant. Use this sensor data to answer the question.\n\nSensor readings:\n${context}\n\nQuestion: ${question}`,
    }],
  });

  const textBlock = message.content.find(b => b.type === 'text');
  const answer = textBlock && textBlock.type === 'text' ? textBlock.text : 'No response';

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ answer }),
  };
};
