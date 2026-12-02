# AWS Context — BMS IoT Dashboard

## Service Map

| Service | Role |
|---------|------|
| AWS IoT Core | MQTT broker; topic rule routes `bms/+/sensors` to ingest Lambda |
| Amazon Timestream | Time-series store; 24h memory tier, 7d magnetic tier |
| DynamoDB | Hot store for latest readings, connections, alerts, sim state |
| DynamoDB Streams | Triggers alert-processor on new readings |
| Step Functions (Express) | Drives the simulator loop; `Wait(3s) → GenerateReadings` forever |
| SNS + SQS | Alert fan-out; DLQ captures failures |
| S3 + Lake Formation | Cold storage for historical exports; Athena-queryable |
| API Gateway WebSocket | Real-time push to browser |
| API Gateway HTTP | REST endpoints: /simulate/start, /simulate/stop, /query |
| Amazon Bedrock | NL query answering; model: `anthropic.claude-haiku-5-5` |
| AWS CDK (TypeScript) | IaC; generates CloudFormation; `cdk deploy` in deploy.sh |

## Lambda Handlers

| Function | File | Trigger |
|----------|------|---------|
| simulator | backend/src/simulator.ts | Step Functions state |
| iot-ingest | backend/src/iot-ingest.ts | IoT Topic Rule |
| ws-connect | backend/src/ws-connect.ts | WS $connect route |
| ws-disconnect | backend/src/ws-disconnect.ts | WS $disconnect route |
| alert-processor | backend/src/alert-processor.ts | DynamoDB Stream |
| query-bedrock | backend/src/query-bedrock.ts | HTTP POST /query |
| sim-start | backend/src/sim-start.ts | HTTP POST /simulate/start |
| sim-stop | backend/src/sim-stop.ts | HTTP POST /simulate/stop |

## Key Constants

- **Bedrock model ID**: `anthropic.claude-haiku-5-5`
- **Default region**: `us-east-1`
- **IoT endpoint**: resolved at runtime via `DescribeEndpointCommand` (iot:Data-ATS)
- **CDK bootstrap required**: run `cdk bootstrap aws://ACCOUNT/REGION` once per account/region before first deploy

## Development Notes

- Backend Lambdas are compiled TypeScript (`tsc`) bundled with `esbuild` via CDK `NodejsFunction`
- Frontend env vars (`VITE_API_URL`, `VITE_WS_URL`) are written from CDK stack outputs in `deploy.sh`
- MCP server runs locally (`python mcp-server/server.py`) with AWS credentials in env; not deployed to AWS
