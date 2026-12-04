import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { APIGatewayProxyHandlerV2 } from 'aws-lambda';

const sfn = new SFNClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler: APIGatewayProxyHandlerV2 = async () => {
  const result = await sfn.send(new StartExecutionCommand({
    stateMachineArn: process.env.STATE_MACHINE_ARN!,
    name: `sim-${Date.now()}`,
  }));

  await ddb.send(new PutCommand({
    TableName: process.env.SIM_STATE_TABLE!,
    Item: { pk: 'CURRENT', executionArn: result.executionArn, startedAt: Date.now() },
  }));

  if (process.env.WS_ENDPOINT) {
    const apigw = new ApiGatewayManagementApiClient({ endpoint: process.env.WS_ENDPOINT });
    const { Items = [] } = await ddb.send(new ScanCommand({ TableName: process.env.CONNECTIONS_TABLE! }));
    await Promise.allSettled(Items.map(({ connectionId }) =>
      apigw.send(new PostToConnectionCommand({
        ConnectionId: connectionId as string,
        Data: Buffer.from(JSON.stringify({ type: 'sim_started' })),
      }))
    ));
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ executionArn: result.executionArn }),
  };
};
