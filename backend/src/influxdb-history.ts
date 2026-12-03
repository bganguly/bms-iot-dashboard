import { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };

export const handler = async (_event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> => {
  return { statusCode: 200, headers: CORS, body: JSON.stringify([]) };
};
