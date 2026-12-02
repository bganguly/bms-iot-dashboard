import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { APIGatewayProxyWebsocketHandlerV2 } from 'aws-lambda';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  await ddb.send(new PutCommand({
    TableName: process.env.CONNECTIONS_TABLE!,
    Item: {
      connectionId: event.requestContext.connectionId,
      connectedAt: Date.now(),
    },
  }));
  return { statusCode: 200, body: 'Connected' };
};
