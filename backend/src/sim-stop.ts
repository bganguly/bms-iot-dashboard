import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { APIGatewayProxyHandlerV2 } from 'aws-lambda';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler: APIGatewayProxyHandlerV2 = async () => {
  await ddb.send(new DeleteCommand({
    TableName: process.env.SIM_STATE_TABLE!,
    Key: { pk: 'CURRENT' },
  }));

  if (process.env.WS_ENDPOINT) {
    const apigw = new ApiGatewayManagementApiClient({ endpoint: process.env.WS_ENDPOINT });
    const { Items = [] } = await ddb.send(new ScanCommand({ TableName: process.env.CONNECTIONS_TABLE! }));
    await Promise.allSettled(Items.map(({ connectionId }) =>
      apigw.send(new PostToConnectionCommand({
        ConnectionId: connectionId as string,
        Data: Buffer.from(JSON.stringify({ type: 'sim_stopped' })),
      }))
    ));
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ stopped: true }),
  };
};
