#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="BmsStack"

echo "==> Installing dependencies..."
npm install --workspaces --include-workspace-root

echo "==> Building backend..."
npm run build --workspace=backend

echo "==> CDK bootstrap (safe to run multiple times)..."
cd /Users/bikram/Personal/interview-prep/grouped-projects/llm-implementations/bms-iot-dashboard/infra
npx cdk bootstrap
echo "==> CDK deploy..."
npx cdk deploy --require-approval never --outputs-file cdk-outputs.json
cd /Users/bikram/Personal/interview-prep/grouped-projects/llm-implementations/bms-iot-dashboard

echo "==> Extracting stack outputs..."
HTTP_URL=$(jq -r ".${STACK_NAME}.HttpApiUrl" infra/cdk-outputs.json)
WS_URL=$(jq -r ".${STACK_NAME}.WsApiUrl" infra/cdk-outputs.json)
INFLUX_ENDPOINT=$(jq -r ".${STACK_NAME}.InfluxDbEndpoint" infra/cdk-outputs.json)
INFLUX_AUTH_SECRET=$(jq -r ".${STACK_NAME}.InfluxAuthSecretArn" infra/cdk-outputs.json)

echo "  InfluxDB endpoint : ${INFLUX_ENDPOINT}"
echo "  InfluxDB auth secret: ${INFLUX_AUTH_SECRET}"
echo ""
echo "==> Fetching InfluxDB write token and setting on Lambda..."
INFLUX_CREDS=$(aws secretsmanager get-secret-value \
  --secret-id "${INFLUX_AUTH_SECRET}" --region "${REGION}" \
  --query "SecretString" --output text)
INFLUX_USER=$(echo "${INFLUX_CREDS}" | python3 -c "import sys,json; print(json.load(sys.stdin)['username'])")
INFLUX_PASS=$(echo "${INFLUX_CREDS}" | python3 -c "import sys,json; print(json.load(sys.stdin)['password'])")

SESSION=$(curl -s -c - -XPOST "https://${INFLUX_ENDPOINT}:8086/api/v2/signin" \
  -u "${INFLUX_USER}:${INFLUX_PASS}" | grep influxdb-oss-session | awk '{print $7}')
ORG_ID=$(curl -s "https://${INFLUX_ENDPOINT}:8086/api/v2/orgs" \
  -H "Cookie: influxdb-oss-session=${SESSION}" | python3 -c "import sys,json; print(json.load(sys.stdin)['orgs'][0]['id'])")
BUCKET_ID=$(curl -s "https://${INFLUX_ENDPOINT}:8086/api/v2/buckets?org=bms" \
  -H "Cookie: influxdb-oss-session=${SESSION}" | python3 -c "import sys,json; d=json.load(sys.stdin); print([b for b in d['buckets'] if b['name']=='sensor-readings'][0]['id'])")

AUTH_PAYLOAD=$(python3 -c "
import json, sys
perm = lambda action: {'action': action, 'resource': {'type': 'buckets', 'id': '${BUCKET_ID}', 'orgID': '${ORG_ID}'}}
print(json.dumps({'orgID': '${ORG_ID}', 'description': 'bms-iot-ingest-write', 'permissions': [perm('write'), perm('read')]}))
")

INFLUX_TOKEN=$(curl -s -XPOST "https://${INFLUX_ENDPOINT}:8086/api/v2/authorizations" \
  -H "Cookie: influxdb-oss-session=${SESSION}" \
  -H "Content-Type: application/json" \
  --data "${AUTH_PAYLOAD}" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")

CURRENT_ENV=$(aws lambda get-function-configuration --function-name bms-iot-ingest \
  --region "${REGION}" --query "Environment.Variables" --output json)
UPDATED_ENV=$(echo "${CURRENT_ENV}" | python3 -c "
import sys,json
env=json.load(sys.stdin)
env['INFLUX_TOKEN']='${INFLUX_TOKEN}'
print(json.dumps({'Variables':env}))
")
aws lambda update-function-configuration --function-name bms-iot-ingest \
  --region "${REGION}" --environment "${UPDATED_ENV}" --query "LastUpdateStatus" --output text
aws lambda wait function-updated --function-name bms-iot-ingest --region "${REGION}"
echo "  INFLUX_TOKEN set on bms-iot-ingest"

CURRENT_ENV_INFLUX=$(aws lambda get-function-configuration --function-name bms-influx-history \
  --region "${REGION}" --query "Environment.Variables" --output json)
UPDATED_ENV_INFLUX=$(echo "${CURRENT_ENV_INFLUX}" | python3 -c "
import sys,json
env=json.load(sys.stdin)
env['INFLUX_TOKEN']='${INFLUX_TOKEN}'
print(json.dumps({'Variables':env}))
")
aws lambda update-function-configuration --function-name bms-influx-history \
  --region "${REGION}" --environment "${UPDATED_ENV_INFLUX}" --query "LastUpdateStatus" --output text
aws lambda wait function-updated --function-name bms-influx-history --region "${REGION}"
echo "  INFLUX_TOKEN set on bms-influx-history"

echo "==> Writing frontend .env.production..."
cat > frontend/.env.production <<EOF
VITE_API_URL=${HTTP_URL}
VITE_WS_URL=${WS_URL}
EOF

echo "==> Building frontend..."
npm run build --workspace=frontend

echo ""
echo "Deploy complete."
echo "  HTTP API : ${HTTP_URL}"
echo "  WS  API  : ${WS_URL}"
echo ""
echo "To run the frontend locally against the deployed backend:"
echo "  cd frontend && VITE_API_URL=${HTTP_URL} VITE_WS_URL=${WS_URL} npm run dev"
