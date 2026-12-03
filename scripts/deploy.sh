#!/usr/bin/env bash
set -euo pipefail

_STEP="startup"
_on_exit() { local c=$?; [[ $c -ne 0 ]] && printf '\n[deploy.sh] ABORTED (exit %d) at step: %s\n' "$c" "$_STEP" >&2; }
trap _on_exit EXIT

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env.aws"
REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="BmsStack"
_CP=0
_CF=0

# ── Helpers ───────────────────────────────────────────────────────────────────

_chk() {
  local n="$1" label="$2" ok="$3" detail="${4:-}"
  if [[ "$ok" == "1" ]]; then
    printf '  [%s] PASS  %s%s\n' "$n" "$label" "${detail:+  ($detail)}"
    _CP=$(( _CP + 1 ))
  else
    printf '  [%s] FAIL  %s%s\n' "$n" "$label" "${detail:+  — $detail}"
    _CF=$(( _CF + 1 ))
  fi
}

# ── Menu ──────────────────────────────────────────────────────────────────────

_prompt_menu() {
  local _fe_running=0 _aws_deployed=0
  lsof -ti:5173 >/dev/null 2>&1 && _fe_running=1 || true
  [[ -f "$ENV_FILE" ]] && _aws_deployed=1 || true

  printf '\n=== bms-iot-dashboard ===\n\n'
  printf '  [1] Local  — Vite dev server against deployed AWS backend'
  (( _fe_running )) && printf ' [running on :5173]' || printf ' [not running]'
  printf '\n'
  printf '  [2] Cloud  — AWS CDK deploy (Lambda + API GW + DynamoDB + InfluxDB)'
  (( _aws_deployed )) && printf ' [deployed]' || printf ' [not yet deployed]'
  printf '\n'
  printf '\nChoice [1/2, default 2]: '
  read -r _MODE
  _MODE="${_MODE:-2}"
  case "$_MODE" in
    1) TARGET="local" ;;
    *) TARGET="cloud" ;;
  esac
}

# ── Local ─────────────────────────────────────────────────────────────────────

_start_local() {
  _STEP="local dev"
  [[ -f "$ENV_FILE" ]] || {
    printf '\nNo %s found — deploy to AWS first (option 2) to get the API URLs.\n' "$ENV_FILE"
    exit 1
  }
  source "$ENV_FILE"
  [[ -n "${HTTP_URL:-}" && -n "${WS_URL:-}" ]] || {
    printf '\nHTTP_URL / WS_URL not set in %s\n' "$ENV_FILE" >&2; exit 1
  }

  printf '\nStarting Vite dev server...\n'
  cd "$ROOT/frontend"
  [[ -d node_modules ]] || npm install
  VITE_API_URL="$HTTP_URL" VITE_WS_URL="$WS_URL" npm run dev &
  local FE_PID=$!
  printf '  Frontend → http://localhost:5173\n'
  printf '  API      → %s\n' "$HTTP_URL"
  printf '  WS       → %s\n' "$WS_URL"
  trap 'kill "$FE_PID" 2>/dev/null || true' EXIT INT TERM
  wait "$FE_PID"
}

# ── AWS auth ──────────────────────────────────────────────────────────────────

_check_aws_auth() {
  _STEP="AWS auth"
  if ! command -v aws >/dev/null 2>&1; then
    printf '\naws CLI not found.\n'
    if command -v brew >/dev/null 2>&1; then
      printf 'Installing via Homebrew...\n'
      brew install awscli
    else
      printf 'Install from: https://docs.aws.amazon.com/cli/latest/userguide/install-cliv2.html\n'
      exit 1
    fi
  fi

  local _IDENTITY
  if ! _IDENTITY=$(aws sts get-caller-identity --region "$REGION" \
       --query "[Account, Arn]" --output text 2>/dev/null); then
    printf '\nNot authenticated — run: aws configure\n' >&2; exit 1
  fi
  local _ACCT _ARN
  _ACCT=$(echo "$_IDENTITY" | awk '{print $1}')
  _ARN=$(echo "$_IDENTITY" | awk '{print $2}')
  printf '\n  AWS account: %s\n  Identity:    %s\n  Region:      %s\n' "$_ACCT" "$_ARN" "$REGION"
}

# ── CDK deploy ────────────────────────────────────────────────────────────────

_cdk_deploy() {
  _STEP="npm install"
  printf '\n==> Installing dependencies...\n'
  cd "$ROOT"
  npm install --workspaces --include-workspace-root

  _STEP="backend build"
  printf '\n==> Building backend...\n'
  npm run build --workspace=backend

  _STEP="CDK bootstrap"
  printf '\n==> CDK bootstrap...\n'
  cd "$ROOT/infra"
  npx cdk bootstrap

  _STEP="CDK deploy"
  printf '\n==> CDK deploy...\n'
  npx cdk deploy --require-approval never --outputs-file cdk-outputs.json
  cd "$ROOT"
}

# ── Post-CDK: extract outputs + set INFLUX_TOKEN ─────────────────────────────

_post_cdk() {
  _STEP="extract outputs"
  printf '\n==> Extracting stack outputs...\n'
  local OUTPUTS="$ROOT/infra/cdk-outputs.json"
  HTTP_URL=$(jq -r ".${STACK_NAME}.HttpApiUrl" "$OUTPUTS")
  WS_URL=$(jq -r ".${STACK_NAME}.WsApiUrl" "$OUTPUTS")
  local INFLUX_ENDPOINT INFLUX_AUTH_SECRET
  INFLUX_ENDPOINT=$(jq -r ".${STACK_NAME}.InfluxDbEndpoint" "$OUTPUTS")
  INFLUX_AUTH_SECRET=$(jq -r ".${STACK_NAME}.InfluxAuthSecretArn" "$OUTPUTS")
  printf '  HTTP API  : %s\n' "$HTTP_URL"
  printf '  WS  API   : %s\n' "$WS_URL"
  printf '  InfluxDB  : %s\n' "$INFLUX_ENDPOINT"

  _STEP="InfluxDB token"
  printf '\n==> Fetching InfluxDB write token...\n'
  local INFLUX_CREDS INFLUX_USER INFLUX_PASS SESSION ORG_ID BUCKET_ID AUTH_PAYLOAD INFLUX_TOKEN
  INFLUX_CREDS=$(aws secretsmanager get-secret-value \
    --secret-id "${INFLUX_AUTH_SECRET}" --region "${REGION}" \
    --query "SecretString" --output text)
  INFLUX_USER=$(echo "${INFLUX_CREDS}" | python3 -c "import sys,json; print(json.load(sys.stdin)['username'])")
  INFLUX_PASS=$(echo "${INFLUX_CREDS}" | python3 -c "import sys,json; print(json.load(sys.stdin)['password'])")

  SESSION=$(curl -s -c - -XPOST "https://${INFLUX_ENDPOINT}:8086/api/v2/signin" \
    -u "${INFLUX_USER}:${INFLUX_PASS}" | grep influxdb-oss-session | awk '{print $7}')
  ORG_ID=$(curl -s "https://${INFLUX_ENDPOINT}:8086/api/v2/orgs" \
    -H "Cookie: influxdb-oss-session=${SESSION}" \
    | python3 -c "import sys,json; print(json.load(sys.stdin)['orgs'][0]['id'])")
  BUCKET_ID=$(curl -s "https://${INFLUX_ENDPOINT}:8086/api/v2/buckets?org=bms" \
    -H "Cookie: influxdb-oss-session=${SESSION}" \
    | python3 -c "import sys,json; d=json.load(sys.stdin); print([b for b in d['buckets'] if b['name']=='sensor-readings'][0]['id'])")

  AUTH_PAYLOAD=$(python3 -c "
import json
perm = lambda action: {'action': action, 'resource': {'type': 'buckets', 'id': '${BUCKET_ID}', 'orgID': '${ORG_ID}'}}
print(json.dumps({'orgID': '${ORG_ID}', 'description': 'bms-iot-ingest-write', 'permissions': [perm('write'), perm('read')]}))
")

  INFLUX_TOKEN=$(curl -s -XPOST "https://${INFLUX_ENDPOINT}:8086/api/v2/authorizations" \
    -H "Cookie: influxdb-oss-session=${SESSION}" \
    -H "Content-Type: application/json" \
    --data "${AUTH_PAYLOAD}" \
    | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")

  _STEP="Anthropic key"
  printf '\n==> Setting ANTHROPIC_API_KEY on bms-query-bedrock...\n'
  local _AKEY
  _AKEY=$(grep "^ANTHROPIC_API_KEY=" "$ROOT/../natural-language-to-llm-query-comparison/.env.local" 2>/dev/null | cut -d= -f2- || true)
  if [[ -z "$_AKEY" ]]; then
    _AKEY=$(grep "^ANTHROPIC_API_KEY=" "$ROOT/../knowledge-system-hackathon/.env" 2>/dev/null | cut -d= -f2- || true)
  fi
  if [[ -n "$_AKEY" ]]; then
    local _CURRENT_QFN_ENV _UPDATED_QFN_ENV
    _CURRENT_QFN_ENV=$(aws lambda get-function-configuration --function-name bms-query-bedrock \
      --region "${REGION}" --query "Environment.Variables" --output json)
    _UPDATED_QFN_ENV=$(echo "${_CURRENT_QFN_ENV}" | python3 -c "
import sys,json
env=json.load(sys.stdin)
env['ANTHROPIC_API_KEY']='${_AKEY}'
print(json.dumps({'Variables':env}))
")
    aws lambda update-function-configuration --function-name bms-query-bedrock \
      --region "${REGION}" --environment "${_UPDATED_QFN_ENV}" --query "LastUpdateStatus" --output text
    aws lambda wait function-updated --function-name bms-query-bedrock --region "${REGION}"
    printf '  ANTHROPIC_API_KEY set on bms-query-bedrock\n'
  else
    printf '  WARN: ANTHROPIC_API_KEY not found in sibling .env files — /query will fail\n'
  fi

  _STEP="set Lambda env"
  for FN_NAME in bms-iot-ingest bms-influx-history; do
    local CURRENT_ENV UPDATED_ENV
    CURRENT_ENV=$(aws lambda get-function-configuration --function-name "$FN_NAME" \
      --region "${REGION}" --query "Environment.Variables" --output json)
    UPDATED_ENV=$(echo "${CURRENT_ENV}" | python3 -c "
import sys,json
env=json.load(sys.stdin)
env['INFLUX_TOKEN']='${INFLUX_TOKEN}'
print(json.dumps({'Variables':env}))
")
    aws lambda update-function-configuration --function-name "$FN_NAME" \
      --region "${REGION}" --environment "${UPDATED_ENV}" --query "LastUpdateStatus" --output text
    aws lambda wait function-updated --function-name "$FN_NAME" --region "${REGION}"
    printf '  INFLUX_TOKEN set on %s\n' "$FN_NAME"
  done
}

# ── Build + deploy frontend ───────────────────────────────────────────────────

_build_frontend() {
  _STEP="frontend build"
  printf '\n==> Building frontend...\n'
  cat > "$ROOT/frontend/.env.production" <<EOF
VITE_API_URL=${HTTP_URL}
VITE_WS_URL=${WS_URL}
EOF
  npm run build --workspace=frontend
  printf '  Frontend built → frontend/dist/\n'
  printf '  Deploy dist/ to Cloudflare Pages via git push (auto-deploy wired to main).\n'
}

# ── Persist config ────────────────────────────────────────────────────────────

_persist_config() {
  _STEP="persist config"
  cat > "$ENV_FILE" <<ENVEOF
HTTP_URL=${HTTP_URL}
WS_URL=${WS_URL}
REGION=${REGION}
ENVEOF
  printf '\nSaved %s\n' "$ENV_FILE"
}

# ── Post-deploy health checks ─────────────────────────────────────────────────

_post_deploy_checks() {
  _STEP="health checks"
  printf '\n=== post-deploy checks ===\n'
  _CP=0; _CF=0

  local _STACK_STATUS
  _STACK_STATUS=$(aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" --region "$REGION" \
    --query "Stacks[0].StackStatus" --output text 2>/dev/null || printf 'UNKNOWN')
  [[ "$_STACK_STATUS" == "UPDATE_COMPLETE" || "$_STACK_STATUS" == "CREATE_COMPLETE" ]] \
    && _chk 1 "CloudFormation stack status" 1 "$_STACK_STATUS" \
    || _chk 1 "CloudFormation stack status" 0 "$_STACK_STATUS"

  local _HTTP
  _HTTP=$(curl -sf -o /dev/null -w "%{http_code}" \
    "${HTTP_URL}/simulate/start" -XPOST -H "Content-Type: application/json" -d '{}' \
    --max-time 10 2>/dev/null || printf '000')
  [[ "$_HTTP" == "200" || "$_HTTP" == "400" ]] \
    && _chk 2 "POST /simulate/start reachable" 1 "HTTP $_HTTP" \
    || _chk 2 "POST /simulate/start reachable" 0 "HTTP $_HTTP"

  local _INFLUX_HTTP
  _INFLUX_HTTP=$(curl -sf -o /dev/null -w "%{http_code}" \
    "${HTTP_URL}/readings/influx/A1?range=1h" --max-time 10 2>/dev/null || printf '000')
  [[ "$_INFLUX_HTTP" == "200" ]] \
    && _chk 3 "GET /readings/influx/A1 → 200" 1 \
    || _chk 3 "GET /readings/influx/A1 → 200" 0 "HTTP $_INFLUX_HTTP"

  for FN_NAME in bms-iot-ingest bms-influx-history bms-sim-start bms-sim-stop; do
    local _FN_STATE
    _FN_STATE=$(aws lambda get-function-configuration --function-name "$FN_NAME" \
      --region "$REGION" --query "State" --output text 2>/dev/null || printf 'Unknown')
    [[ "$_FN_STATE" == "Active" ]] \
      && _chk "λ" "$FN_NAME Active" 1 \
      || _chk "λ" "$FN_NAME Active" 0 "state: $_FN_STATE"
  done

  printf '\n  Results: %d passed, %d failed\n' "$_CP" "$_CF"
  (( _CF > 0 )) && printf '\n  !! %d CHECK(S) FAILED — review above\n' "$_CF" >&2 || true
  printf '\n  HTTP API  : %s\n' "$HTTP_URL"
  printf '  WS  API   : %s\n' "$WS_URL"
  printf '  Frontend  : https://694ecfd3.bms-iot-dashboard.pages.dev/\n'
  printf '\nTear down: ./scripts/infra-down.sh\n'
}

# ── Main ──────────────────────────────────────────────────────────────────────

_prompt_menu

if [[ "${TARGET:-cloud}" == "local" ]]; then
  _start_local
else
  _check_aws_auth
  _cdk_deploy
  _post_cdk
  _build_frontend
  _persist_config
  _post_deploy_checks
fi
