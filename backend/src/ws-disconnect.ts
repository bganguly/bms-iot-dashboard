import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { APIGatewayProxyWebsocketHandlerV2 } from 'aws-lambda';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler: APIGatewayProxyWebsocketHandlerV2 = async (event) => {
  await ddb.send(new DeleteCommand({
    TableName: process.env.CONNECTIONS_TABLE!,
    Key: { connectionId: event.requestContext.connectionId },
  }));
  return { statusCode: 200, body: 'Disconnected' };
};
