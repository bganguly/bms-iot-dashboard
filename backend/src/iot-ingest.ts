import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { TimestreamWriteClient, WriteRecordsCommand } from '@aws-sdk/client-timestream-write';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { SensorReading } from './shared/types';
import { TTL_SECONDS } from './shared/constants';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ts = new TimestreamWriteClient({});

export const handler = async (event: SensorReading & { _topic?: string }) => {
  const reading: SensorReading = {
    zoneId: event.zoneId,
    timestamp: event.timestamp,
    temperature: event.temperature,
    co2: event.co2,
    humidity: event.humidity,
    hvacState: event.hvacState,
    occupancy: event.occupancy,
  };

  const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;

  await ddb.send(new PutCommand({
    TableName: process.env.SENSOR_TABLE!,
    Item: { ...reading, ttl },
  }));

  await ts.send(new WriteRecordsCommand({
    DatabaseName: process.env.TS_DATABASE!,
    TableName: process.env.TS_TABLE!,
    Records: [
      { MeasureName: 'temperature', MeasureValue: String(reading.temperature), MeasureValueType: 'DOUBLE', Time: String(reading.timestamp) },
      { MeasureName: 'co2', MeasureValue: String(reading.co2), MeasureValueType: 'BIGINT', Time: String(reading.timestamp) },
      { MeasureName: 'humidity', MeasureValue: String(reading.humidity), MeasureValueType: 'DOUBLE', Time: String(reading.timestamp) },
    ].map(r => ({ ...r, Dimensions: [{ Name: 'zoneId', Value: reading.zoneId }] })),
  }));

  if (process.env.WS_ENDPOINT) {
    const apigw = new ApiGatewayManagementApiClient({ endpoint: process.env.WS_ENDPOINT });
    const { Items = [] } = await ddb.send(new ScanCommand({ TableName: process.env.CONNECTIONS_TABLE! }));
    await Promise.allSettled(Items.map(({ connectionId }) =>
      apigw.send(new PostToConnectionCommand({
        ConnectionId: connectionId as string,
        Data: Buffer.from(JSON.stringify({ type: 'reading', data: reading })),
      }))
    ));
  }
};
