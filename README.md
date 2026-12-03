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

## InfluxDB: Instance vs Cluster

The time-series layer uses **`AWS::Timestream::InfluxDBInstance`** (single-node).

`AWS::Timestream::InfluxDBCluster` with `MULTI_NODE_READ_REPLICAS` was attempted and shelved for two reasons:

1. **Missing `DeploymentType`**: CloudFormation requires it but the AWS docs for the resource type omit it entirely — the error only surfaces at deploy time.
2. **Marketplace subscription gate**: Even with `DeploymentType: 'MULTI_NODE_READ_REPLICAS'` (the only accepted value), the cluster deploy fails unless the account has an active AWS Marketplace subscription for *Timestream for InfluxDB Read Replicas* (InfluxData Inc., ~$0.06/vCPU-hr). There is no auto-scale-to-zero; the cluster bills continuously while running, making it unsuitable for a demo/interview-prep workload.

## InfluxDB: Cost Warning

`db.influx.medium` is the **only** available instance type for Timestream for InfluxDB. It bills **~$0.371/hr (~$268/mo)** continuously — there is no stop/start API and no scale-to-zero.

**Current state (commit `528edee`):** InfluxDB has already been removed from `bms-stack.ts`. The code change alone does not stop billing — the live AWS instance keeps running until `cdk deploy` actually applies the diff and deletes it.

**To stop billing now (without full teardown):**

```bash
./scripts/deploy.sh
```

CDK will diff the live stack against the updated `bms-stack.ts`, see the InfluxDB resources gone, and delete the instance. The rest of the stack stays live.

**To restore InfluxDB:** revert commit `528edee` and run `./scripts/deploy.sh` again.

Do **not** delete the instance out-of-band (AWS console or CLI) while the stack is live — that causes CloudFormation drift and breaks the next `cdk deploy`.

The rest of the demo (live zone tiles via WebSocket, NL query via Claude) continues to work without InfluxDB since those use DynamoDB. The history chart returns empty data.
