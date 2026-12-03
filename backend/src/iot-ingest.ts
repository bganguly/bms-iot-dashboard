import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { InfluxDBClient, Point } from '@influxdata/influxdb3-client';
import { SensorReading } from './shared/types';
import { TTL_SECONDS } from './shared/constants';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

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

  if (process.env.INFLUX_URL && process.env.INFLUX_TOKEN) {
    const client = new InfluxDBClient({
      host: `https://${process.env.INFLUX_URL}`,
      token: process.env.INFLUX_TOKEN,
      database: 'sensor-readings',
    });
    const point = Point.measurement('sensor')
      .setTag('zoneId', reading.zoneId)
      .setFloatField('temperature', reading.temperature)
      .setIntegerField('co2', reading.co2)
      .setFloatField('humidity', reading.humidity)
      .setTag('hvacState', reading.hvacState)
      .setIntegerField('occupancy', reading.occupancy ? 1 : 0)
      .setTimestamp(new Date(reading.timestamp));
    await client.writePoint(point);
    await client.close();
  }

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
