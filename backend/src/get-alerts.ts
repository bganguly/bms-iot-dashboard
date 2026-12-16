import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand, BatchWriteCommand } from '@aws-sdk/lib-dynamodb';
import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Content-Type': 'application/json',
};

export const handler = async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  if (event.requestContext.http.method === 'DELETE') {
    let lastKey: Record<string, unknown> | undefined;
    do {
      const { Items = [], LastEvaluatedKey } = await ddb.send(new ScanCommand({
        TableName: process.env.ALERTS_TABLE!,
        ProjectionExpression: 'alertId, #ts',
        ExpressionAttributeNames: { '#ts': 'timestamp' },
        ExclusiveStartKey: lastKey,
      }));
      lastKey = LastEvaluatedKey as Record<string, unknown> | undefined;
      for (let i = 0; i < Items.length; i += 25) {
        await ddb.send(new BatchWriteCommand({
          RequestItems: {
            [process.env.ALERTS_TABLE!]: Items.slice(i, i + 25).map(item => ({
              DeleteRequest: { Key: { alertId: item.alertId, timestamp: item.timestamp } },
            })),
          },
        }));
      }
    } while (lastKey);
    return { statusCode: 200, headers: CORS, body: JSON.stringify({ cleared: true }) };
  }

  const hoursParam = event.queryStringParameters?.hours ?? '24';
  const hours = Number(hoursParam);
  if (isNaN(hours) || hours <= 0 || hours > 168) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'hours must be 1–168' }) };
  }

  const since = Date.now() - hours * 60 * 60 * 1000;

  const { Items = [] } = await ddb.send(new ScanCommand({
    TableName: process.env.ALERTS_TABLE!,
    FilterExpression: '#ts >= :since',
    ExpressionAttributeNames: { '#ts': 'timestamp' },
    ExpressionAttributeValues: { ':since': since },
  }));

  Items.sort((a, b) => (b.timestamp as number) - (a.timestamp as number));

  return { statusCode: 200, headers: CORS, body: JSON.stringify(Items) };
};
