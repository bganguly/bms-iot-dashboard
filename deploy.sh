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
echo "NEXT STEP: Retrieve the operator token from InfluxDB UI at"
echo "  https://${INFLUX_ENDPOINT}:8086"
echo "or from Secrets Manager, then run:"
echo "  aws lambda update-function-configuration \\"
echo "    --function-name bms-iot-ingest --region $REGION \\"
echo "    --environment 'Variables={INFLUX_TOKEN=<your-operator-token>}'"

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
