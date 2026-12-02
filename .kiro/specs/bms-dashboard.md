# BMS IoT Dashboard — Kiro Spec

## Requirements

| ID | Requirement |
|----|-------------|
| REQ-1 | Sensor simulator runs fully server-side via AWS Step Functions + Lambda; no local MQTT process |
| REQ-2 | IoT Core topic rule `bms/+/sensors` routes all readings to the ingest Lambda |
| REQ-3 | Every sensor reading is written to both DynamoDB (hot) and Amazon Timestream (time-series) |
| REQ-4 | DynamoDB Streams triggers alert-processor Lambda on threshold breaches |
| REQ-5 | Alert fan-out: SNS → SQS (bms-alert-queue) with DLQ for failed deliveries |
| REQ-6 | Real-time readings pushed to browser via API Gateway WebSocket |
| REQ-7 | Natural-language sensor queries answered by Amazon Bedrock (Claude Haiku) via /query endpoint |
| REQ-8 | Cold storage: S3 bucket registered with Lake Formation for Athena/Glue access |
| REQ-9 | MCP server exposes `get_zone_readings`, `get_alerts`, `query_sensor_history` tools over stdio |

## Threshold Table

| Metric | Warning | Alert |
|--------|---------|-------|
| Temperature (°F) | > 78 | > 85 |
| CO₂ (ppm) | > 900 | > 1200 |
| Humidity (%) | > 65 | > 75 |

## Data Flow

```
UI Start → POST /simulate/start
  → sim-start Lambda → StartExecution (Step Functions)
    → simulator Lambda (every 3s, 8 zones)
      → IoTDataPlaneClient.publish() → IoT Core topic bms/{zone}/sensors
        → IoT Topic Rule → iot-ingest Lambda
          ├── DynamoDB bms-sensor-readings (PK: zoneId, SK: timestamp)
          ├── Timestream bms.sensor_readings
          └── API GW WebSocket → browser ZoneGrid
        → DynamoDB Stream → alert-processor Lambda
          ├── DynamoDB bms-alerts
          └── SNS → SQS bms-alert-queue
```

## Acceptance Criteria

- AC-1: Start/Stop simulator buttons change zone tiles from grey to color-coded (green/amber/red) within 5s
- AC-2: Alert panel populates within 10s of a threshold breach
- AC-3: NL query returns a coherent answer citing specific zone readings
- AC-4: CDK deploy completes without manual console steps (`./deploy.sh`)
- AC-5: MCP server responds to `get_zone_readings` with valid JSON
