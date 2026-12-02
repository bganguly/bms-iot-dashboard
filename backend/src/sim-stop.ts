import { SFNClient, StopExecutionCommand } from '@aws-sdk/client-sfn';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { APIGatewayProxyHandlerV2 } from 'aws-lambda';

const sfn = new SFNClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const handler: APIGatewayProxyHandlerV2 = async () => {
  const { Item } = await ddb.send(new GetCommand({
    TableName: process.env.SIM_STATE_TABLE!,
    Key: { pk: 'CURRENT' },
  }));

  if (Item?.executionArn) {
    await sfn.send(new StopExecutionCommand({ executionArn: Item.executionArn }));
    await ddb.send(new DeleteCommand({ TableName: process.env.SIM_STATE_TABLE!, Key: { pk: 'CURRENT' } }));
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ stopped: true }),
  };
};
