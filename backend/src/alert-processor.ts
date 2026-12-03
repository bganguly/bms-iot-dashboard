import { DynamoDBStreamEvent } from 'aws-lambda';
import { DynamoDBClient, AttributeValue } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { THRESHOLDS, TTL_SECONDS } from './shared/constants';
import { Alert } from './shared/types';
import { randomUUID } from 'crypto';

export function checkThresholds(reading: { zoneId: string; timestamp: number; temperature: number; co2: number; humidity: number }): Omit<Alert, 'alertId' | 'ttl'>[] {
  const hits: Omit<Alert, 'alertId' | 'ttl'>[] = [];
  if (reading.temperature > THRESHOLDS.temperature.alert)
    hits.push({ zoneId: reading.zoneId, timestamp: reading.timestamp, type: 'HIGH_TEMP', value: reading.temperature, threshold: THRESHOLDS.temperature.alert });
  if (reading.co2 > THRESHOLDS.co2.alert)
    hits.push({ zoneId: reading.zoneId, timestamp: reading.timestamp, type: 'HIGH_CO2', value: reading.co2, threshold: THRESHOLDS.co2.alert });
  if (reading.humidity > THRESHOLDS.humidity.alert)
    hits.push({ zoneId: reading.zoneId, timestamp: reading.timestamp, type: 'HIGH_HUMIDITY', value: reading.humidity, threshold: THRESHOLDS.humidity.alert });
  return hits;
}

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});

export const handler = async (event: DynamoDBStreamEvent) => {
  for (const record of event.Records) {
    if (record.eventName !== 'INSERT' || !record.dynamodb?.NewImage) continue;
    const reading = unmarshall(record.dynamodb.NewImage as Record<string, AttributeValue>);
    const alerts: Alert[] = [];
    const ttl = Math.floor(Date.now() / 1000) + TTL_SECONDS;

    if (reading.temperature > THRESHOLDS.temperature.alert) {
      alerts.push({ alertId: randomUUID(), zoneId: reading.zoneId, timestamp: reading.timestamp, type: 'HIGH_TEMP', value: reading.temperature, threshold: THRESHOLDS.temperature.alert, ttl });
    }
    if (reading.co2 > THRESHOLDS.co2.alert) {
      alerts.push({ alertId: randomUUID(), zoneId: reading.zoneId, timestamp: reading.timestamp, type: 'HIGH_CO2', value: reading.co2, threshold: THRESHOLDS.co2.alert, ttl });
    }
    if (reading.humidity > THRESHOLDS.humidity.alert) {
      alerts.push({ alertId: randomUUID(), zoneId: reading.zoneId, timestamp: reading.timestamp, type: 'HIGH_HUMIDITY', value: reading.humidity, threshold: THRESHOLDS.humidity.alert, ttl });
    }

    for (const alert of alerts) {
      await ddb.send(new PutCommand({ TableName: process.env.ALERTS_TABLE!, Item: alert }));
      await sns.send(new PublishCommand({
        TopicArn: process.env.ALERT_TOPIC_ARN!,
        Subject: `BMS Alert: ${alert.type} in zone ${alert.zoneId}`,
        Message: JSON.stringify(alert),
      }));
    }

    if (process.env.WS_ENDPOINT && alerts.length > 0) {
      const apigw = new ApiGatewayManagementApiClient({ endpoint: process.env.WS_ENDPOINT });
      const { Items: connections = [] } = await ddb.send(new ScanCommand({ TableName: process.env.CONNECTIONS_TABLE! }));
      for (const alert of alerts) {
        await Promise.allSettled(connections.map(({ connectionId }) =>
          apigw.send(new PostToConnectionCommand({
            ConnectionId: connectionId as string,
            Data: Buffer.from(JSON.stringify({ type: 'alert', data: alert })),
          }))
        ));
      }
    }
  }
};
