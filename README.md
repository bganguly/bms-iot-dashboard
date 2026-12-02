# BMS IoT Dashboard

Real-time Building Management System dashboard built on AWS. Demonstrates IoT Core, Timestream, DynamoDB Streams, Step Functions, API Gateway WebSocket, and Bedrock — all wired together in a live data path triggered from the UI.

## Architecture

```
UI → API GW HTTP → Lambda → Step Functions (3-second loop)
                                    ↓
                         Lambda (simulator) → IoT Core (MQTT via SDK)
                                                      ↓ Rule
                                             Lambda (ingest) → DynamoDB + Timestream
                                                                      ↓             ↓
                                                             DDB Streams       API GW WS
                                                                  ↓                ↓
                                                            SNS → SQS        Browser live feed
UI → API GW HTTP → Lambda → Bedrock (Claude) → streaming NL answer
```

## Stack

| Layer | Tech |
|---|---|
| IaC | AWS CDK (TypeScript) |
| Compute | AWS Lambda (Node.js 20.x) |
| IoT | AWS IoT Core — MQTT via SDK publish |
| Time-series | Amazon Timestream |
| State | Amazon DynamoDB + DynamoDB Streams |
| Messaging | SNS + SQS |
| Real-time | API Gateway WebSocket |
| AI | Amazon Bedrock (Claude claude-haiku-5-5) |
| Frontend | React 19 + TypeScript + Vite |
| MCP | Python stdio MCP server |

## Kiro

`.kiro/specs/bms-dashboard.md` and `.kiro/steering/aws-context.md` are Kiro-spec files demonstrating Agentic AI tool integration as described in the JD.

## Deploy

```bash
./deploy.sh
```

Requires: AWS CLI configured, CDK bootstrapped (`cdk bootstrap`), Node 20+, Python 3.12+.
