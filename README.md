# BMS IoT Dashboard — AWS IoT Core · Timestream · Bedrock · WebSocket

Real-time **Building Management System** dashboard on AWS. Runs simulated BMS sensor read-in through IoT Core, persisted to DynamoDB and Timestream, streamed live to the browser via API Gateway WebSocket — with a Bedrock-powered natural-language query layer on top.

---

## Live Service

| Service | Note |
|---|---|
| **App** | https://bms-iot-dashboard.pages.dev/ |
| **Portfolio demo** | https://bganguly.github.io/#bms_iot_dashboard |
| **Demo walkthrough** | https://claude.ai/artifact/UUTkJxFU52AL2ibuB7q9xy |

> Timestream for InfluxDB bills ~$0.371/hr with no scale-to-zero. Deploy with `./scripts/deploy.sh` (~10 min). Tear down when not in use (`./scripts/infra-down.sh`).

---

## Using the App

1. **Begin simulated BMS sensor read-in** — click **Start** in the UI; this triggers Step Functions, which loops a Lambda every 3 seconds publishing MQTT sensor readings to IoT Core. Select 1, 2, or 5 minutes in the auto-stop dropdown before starting — the UI countdown will automatically call the stop endpoint when it expires, limiting DynamoDB and InfluxDB write costs.
2. **Watch the live feed** — the dashboard receives real-time WebSocket pushes as readings arrive; gauges and charts update automatically.
3. **Ask a question** — type a natural-language query (e.g. "Which zone has the highest CO₂ trend?") and press **Ask**; Bedrock returns a grounded answer.
4. **Stop the sensor feed** — click **Stop** at any time to halt the Step Functions loop immediately; the auto-stop countdown does the same thing automatically at expiry.
5. **Tear down** — run `./scripts/infra-down.sh` to destroy all resources and stop billing.

> **Note on SQS** — the `bms-alert-queue` receives threshold-breach alerts via SNS fan-out but has no consumer in the current stack. It is scaffolding for a future downstream integration (email, paging, third-party). Messages expire after 4 days.

---

## Architecture

### IoT data flow — step by step

1. **UI → API Gateway HTTP** — clicking **Start** (or a page refresh) POSTs to an HTTP API endpoint that invokes a Lambda, which starts a Step Functions state machine.
2. **Step Functions → Simulator Lambda** — the state machine loops every 3 seconds (up to the duration selected in the UI dropdown — 1, 2, or 5 minutes), invoking the simulator Lambda, which publishes an MQTT message to AWS IoT Core via the IoT Device SDK.
3. **IoT Core Rule → Ingest Lambda** — an IoT rule matches the topic and triggers an ingest Lambda that writes the reading to both DynamoDB (latest state) and Timestream (time-series history).
4. **DynamoDB Streams → SNS → SQS** — the DynamoDB stream fires an event; a stream Lambda fans it out through SNS → SQS for async downstream consumers.
5. **API Gateway WebSocket → Browser** — a connection management Lambda pushes each new reading to all connected WebSocket clients; gauges and charts update live.

```mermaid
sequenceDiagram
    participant UI as Browser
    participant APIH as API GW (HTTP)
    participant SF as Step Functions
    participant SIM as Lambda (simulator)
    participant IOT as IoT Core (MQTT)
    participant ING as Lambda (ingest)
    participant DDB as DynamoDB
    participant TS as Timestream
    participant WS as API GW (WebSocket)

    UI->>APIH: POST /start-simulation
    APIH->>SF: StartExecution
    loop every 3 s
        SF->>SIM: invoke
        SIM->>IOT: publish MQTT message
        IOT->>ING: rule trigger
        ING->>DDB: put_item (latest state)
        ING->>TS: write_records (time-series)
        DDB->>WS: DDB Stream → push to connections
        WS-->>UI: live WebSocket frame
    end
```

### AI query flow

```mermaid
sequenceDiagram
    participant UI as Browser
    participant APIH as API GW (HTTP)
    participant QL as Lambda (query)
    participant DDB as DynamoDB
    participant IDB as InfluxDB
    participant BR as Bedrock (Claude)

    UI->>APIH: POST /query { question }
    APIH->>QL: invoke
    Note over QL: keyword classifier:<br/>current-state → DynamoDB<br/>avg/trend/history → InfluxDB
    alt current-state question
        QL->>DDB: QueryCommand Limit=1 per zone
        DDB-->>QL: latest reading per zone
    else historical / average question
        QL->>IDB: Flux range(-1h) → mean() by zone+field
        IDB-->>QL: 1-hour averages per zone
    end
    Note over QL: build context, inject into prompt
    QL->>BR: InvokeModelCommand
    BR-->>UI: answer (JSON)
```

### Key design decisions

| Concern | Approach |
|:--|:--|
| **Time-series store** | **Amazon Timestream for InfluxDB** (`db.influx.medium`, single-node). Native Amazon Timestream (LiveAnalytics) was evaluated but is [closed to new customers as of 2025-06-20](https://docs.aws.amazon.com/timestream/latest/developerguide/what-is-timestream.html) and in maintenance mode; AWS now directs new workloads to Timestream for InfluxDB. Cluster variant shelved due to a CloudFormation `DeploymentType` gap and mandatory Marketplace subscription. |
| **Real-time push** | API Gateway WebSocket with connection IDs stored in DynamoDB; Step Functions 3-second Wait state drives the loop without polling from the browser |
| **State vs history** | DynamoDB holds the latest reading per sensor (point-in-time lookups); Timestream holds the full time-series (trend queries, Bedrock context) |
| **AI grounding** | Keyword classifier in `query-bedrock.ts` routes current-state questions to DynamoDB (latest reading per zone) and historical/average questions to InfluxDB (1-hour Flux `mean()` per zone/field) — prevents hallucination and answers both "which zone is hottest now" and "what was the average CO₂ last hour" |
| **IaC** | AWS CDK (TypeScript) — single `cdk deploy` provisions IoT Core rules, Lambdas, Step Functions, DynamoDB, Timestream, SNS, SQS, API GW HTTP + WebSocket, Bedrock IAM |
| **MCP server** | Python stdio MCP server exposes `get_zone_readings`, `get_alerts`, and `query_sensor_history` tools; demonstrates agentic tool integration (Kiro spec in `.kiro/`) |

---

## Stack

| Component | Implementation |
|---|---|
| **IaC** | AWS CDK (TypeScript) — single `cdk deploy` wires all resources |
| **Compute** | AWS Lambda (Node.js 20.x) — simulator, ingest, query, WebSocket connection manager |
| **IoT** | AWS IoT Core — MQTT publish via AWS IoT Device SDK |
| **Time-series** | Amazon Timestream for InfluxDB (`db.influx.medium`, single-node) |
| **State store** | Amazon DynamoDB + DynamoDB Streams |
| **Messaging** | SNS + SQS — async fan-out from DynamoDB Streams |
| **Real-time** | API Gateway WebSocket API |
| **Orchestration** | AWS Step Functions — 3-second sensor simulation loop |
| **AI** | Amazon Bedrock — `claude-haiku-5-5`, streamed via `InvokeModelWithResponseStream` |
| **Frontend** | React 19 + TypeScript + Vite |
| **MCP** | Python stdio MCP server (`mcp-server/`) |

---

## MCP Server (local)

The `mcp-server/` directory is a Python stdio MCP server that gives Claude (Claude Desktop or Kiro) live read access to the deployed AWS stack via `boto3`. No Docker required.

See **[mcp-server/SETUP.md](mcp-server/SETUP.md)** for prerequisites, Claude Desktop / Kiro config, tool reference, and an example conversation.

---

## Deployment / Running

```bash
./scripts/deploy.sh
```

```bash
./scripts/infra-down.sh
```

Requires: AWS CLI configured, CDK bootstrapped (`cdk bootstrap`), Node 20+, Python 3.12+.

`deploy.sh` is the single entry point for all infrastructure. It runs sequentially, end-to-end: compiles the backend, provisions all AWS resources via CDK/CloudFormation, wires up the InfluxDB token, then builds and deploys the frontend to Cloudflare Workers. It is triggered manually — never on git push. Total runtime ~10–12 min, dominated by the CloudFormation stack (~8 min).

| Step | What runs | Where to watch progress |
|---|---|---|
| 1 | npm install + esbuild backend compile | Terminal |
| 2 | `cdk bootstrap` (no-op if done before) | Terminal |
| 3 | `cdk deploy` → CloudFormation provisions all AWS infra (~10 min) | Terminal + [AWS CloudFormation console](https://console.aws.amazon.com/cloudformation) → BmsStack → Events tab |
| 4 | Extract stack outputs, create InfluxDB token, patch Lambda env vars | Terminal |
| 5 | `vite build` + `wrangler deploy` → frontend live on Cloudflare Workers | Terminal |
| 6 | Post-deploy health checks (stack status, HTTP endpoints, Lambda state) | Terminal |

> **Cost warning** — `db.influx.medium` bills ~$0.371/hr (~$268/mo) with no stop/start API and no scale-to-zero. Run `./scripts/infra-down.sh` when the demo is not in active use. Do not delete resources individually via the AWS console — that causes CloudFormation drift and breaks the next `cdk deploy`.

> **TODO** — Replace the AWS-managed Timestream InfluxDB instance with [InfluxDB Cloud](https://cloud2.influxdata.com) free tier. Remove the `CfnResource` block and Secrets Manager secret from the CDK stack; store the Cloud URL + token in Secrets Manager manually; update Lambda env vars to point at the Cloud endpoint. Eliminates the ~$0.371/hr charge with no code change to query logic.

---

## Post-Deployment Testing / Optimisations

| Date | Commit | Summary |
|---|---|---|
| 2026-12-15 | `1c379ee`…`16478ee` | Switch default InfluxDB target to Cloud Serverless — CDK context flags for `aws`/`cloud` target, `.influx-creds` gitignored plaintext file, dynamic deploy.sh prompt reuses saved config, Cloud skips Timestream CDK and defensively deletes any existing AWS cluster; fixed v2→v3 client `ENOTFOUND https` crash in Bedrock card |
| 2026-12-15 | `dafe849`…`49097ce` | InfluxDB v3 Core (`INFLUXDB_V3_CORE`, port 8181) managed via CDK custom resource — used CloudTrail to confirm console uses `dbParameterGroupIdentifier=InfluxDBV3Core`; iteratively discovered required Lambda IAM/EC2 permissions |
| 2026-12-14 | `d8a41bd` `a533128` | InfluxDB chart improved to report separate datasets per session — lowered gap threshold to 20s and fixed row sort order before gap detection |
| 2026-12-14 | `0925397` | Button kept switching between "Stop" and "Stopping…" after feed stopped — fixed by resetting `stoppingRef` on completion |
| 2026-12-14 | `37b9132` | Ask button redesign — gradient, glow, hover lift, shimmer loading state |
| 2026-12-14 | `728127e` `161b3fc` | Auto-stop countdown and offline banner showed stale/incorrect state before first WebSocket reading — gated both on first data received |
| 2026-12-14 | `a9289f1` | Add 🏢 emoji favicon |
| 2026-12-13 | `f69a45c` | Consolidate auto-stop timer, duration picker, and Start/Stop button into a single sub-nav strip below the nav bar |
| 2026-12-13 | `8317dd2` | True 3-col flex centering in nav; shorten offline banner text |
| 2026-12-13 | `5a481dd` | Sticky status strip; compact zone cards; hide Portfolio label on small screens |
