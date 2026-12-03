import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { InfluxDB, Point } from '@influxdata/influxdb-client';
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
    const writeApi = new InfluxDB({
      url: `https://${process.env.INFLUX_URL}`,
      token: process.env.INFLUX_TOKEN,
    }).getWriteApi('bms', 'sensor-readings', 'ns');
    const point = new Point('sensor')
      .tag('zoneId', reading.zoneId)
      .floatField('temperature', reading.temperature)
      .intField('co2', reading.co2)
      .floatField('humidity', reading.humidity)
      .tag('hvacState', reading.hvacState)
      .intField('occupancy', reading.occupancy ? 1 : 0)
      .timestamp(new Date(reading.timestamp));
    writeApi.writePoint(point);
    await writeApi.flush();
    await writeApi.close();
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
