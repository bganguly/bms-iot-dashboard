#!/usr/bin/env bash
set -euo pipefail

_STEP="startup"
_on_exit() { local c=$?; [[ $c -ne 0 ]] && printf '\n[deploy.sh] ABORTED (exit %d) at step: %s\n' "$c" "$_STEP" >&2; }
trap _on_exit EXIT

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND_ONLY=0
for _arg in "$@"; do [[ "$_arg" == "--frontend-only" ]] && FRONTEND_ONLY=1; done
ENV_FILE="$ROOT/.env.aws"
CREDS_FILE="$ROOT/.influx-creds"
REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="BmsStack"
_CP=0
_CF=0

INFLUX_TARGET=""
INFLUX_URL=""
INFLUX_TOKEN=""
INFLUX_DATABASE=""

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

# ── InfluxDB target resolution ────────────────────────────────────────────────

_resolve_influx_creds() {
  if [[ -f "$CREDS_FILE" ]]; then
    local saved_target
    saved_target="$(grep '^INFLUX_TARGET=' "$CREDS_FILE" | cut -d= -f2- | tr -d '[:space:]')"
    local label="AWS Timestream"
    [[ "$saved_target" == "cloud" ]] && label="InfluxDB Cloud"
    printf '\nReuse %s config? [Y/n]: ' "$label"
    read -r _REUSE
    if [[ "${_REUSE:-Y}" =~ ^[Yy]$ ]]; then
      INFLUX_TARGET="$(grep '^INFLUX_TARGET=' "$CREDS_FILE" | cut -d= -f2-)"
      INFLUX_URL="$(grep '^INFLUX_URL=' "$CREDS_FILE" | cut -d= -f2-)"
      INFLUX_TOKEN="$(grep '^INFLUX_TOKEN=' "$CREDS_FILE" | cut -d= -f2-)"
      INFLUX_DATABASE="$(grep '^INFLUX_DATABASE=' "$CREDS_FILE" | cut -d= -f2-)"
      printf '  · Loaded %s config from %s\n' "$label" "$CREDS_FILE"
      return 0
    fi
  fi

  printf '\nInfluxDB target:\n'
  printf '  [1] InfluxDB Cloud Serverless (default)\n'
  printf '  [2] AWS Timestream for InfluxDB\n'
  printf 'Choice [1/2, default 1]: '
  read -r _T
  case "${_T:-1}" in
    2) INFLUX_TARGET="aws"
       printf '  ⚠  Warning: your InfluxDB Cloud instance will remain alive and may incur charges.\n' ;;
    *) INFLUX_TARGET="cloud" ;;
  esac

  if [[ "$INFLUX_TARGET" == "cloud" ]]; then
    printf 'InfluxDB Cloud URL: '
    read -r INFLUX_URL
    printf 'InfluxDB Cloud token: '
    read -rs INFLUX_TOKEN; printf '\n'
    printf 'InfluxDB database name [influx_test]: '
    read -r INFLUX_DATABASE
    INFLUX_DATABASE="${INFLUX_DATABASE:-influx_test}"
    printf 'INFLUX_TARGET=%s\nINFLUX_URL=%s\nINFLUX_TOKEN=%s\nINFLUX_DATABASE=%s\n' \
      "$INFLUX_TARGET" "$INFLUX_URL" "$INFLUX_TOKEN" "$INFLUX_DATABASE" > "$CREDS_FILE"
    printf '  · Saved Cloud config to %s\n' "$CREDS_FILE"
  else
    INFLUX_URL=""
    INFLUX_TOKEN=""
    INFLUX_DATABASE="sensor-readings"
    printf 'INFLUX_TARGET=%s\nINFLUX_URL=%s\nINFLUX_DATABASE=%s\n' \
      "$INFLUX_TARGET" "$INFLUX_URL" "$INFLUX_DATABASE" > "$CREDS_FILE"
    printf '  · Saved AWS Timestream target to %s\n' "$CREDS_FILE"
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
  local CDK_CONTEXT="-c influxTarget=${INFLUX_TARGET:-cloud}"
  if [[ "${INFLUX_TARGET:-cloud}" == "cloud" ]]; then
    CDK_CONTEXT+=" -c influxCloudUrl=${INFLUX_URL} -c influxCloudToken=${INFLUX_TOKEN} -c influxDatabase=${INFLUX_DATABASE}"
  fi
  npx cdk deploy --require-approval never --outputs-file cdk-outputs.json $CDK_CONTEXT
  cd "$ROOT"
}

# ── Post-CDK: extract outputs + set INFLUX_TOKEN ─────────────────────────────

_post_cdk() {
  _STEP="extract outputs"
  printf '\n==> Extracting stack outputs...\n'
  local OUTPUTS="$ROOT/infra/cdk-outputs.json"
  HTTP_URL=$(jq -r ".${STACK_NAME}.HttpApiUrl" "$OUTPUTS")
  WS_URL=$(jq -r ".${STACK_NAME}.WsApiUrl" "$OUTPUTS")
  printf '  HTTP API  : %s\n' "$HTTP_URL"
  printf '  WS  API   : %s\n' "$WS_URL"

  if [[ "${INFLUX_TARGET:-cloud}" == "cloud" ]]; then
    printf '  InfluxDB  : %s (Cloud)\n' "$INFLUX_URL"
    printf '  · INFLUX_TOKEN and INFLUX_DATABASE set via CDK context — no Secrets Manager step needed\n'
    return 0
  fi

  local INFLUX_ENDPOINT INFLUX_AUTH_SECRET
  INFLUX_ENDPOINT=$(jq -r ".${STACK_NAME}.InfluxDbEndpoint" "$OUTPUTS")
  INFLUX_AUTH_SECRET=$(jq -r ".${STACK_NAME}.InfluxAuthSecretArn" "$OUTPUTS")
  printf '  InfluxDB  : %s\n' "$INFLUX_ENDPOINT"

  _STEP="InfluxDB token"
  printf '\n==> Retrieving InfluxDB operator token (v3 Cluster)...\n'
  local INFLUX_AUTH_JSON INFLUX_TOKEN
  INFLUX_AUTH_JSON=$(aws secretsmanager get-secret-value \
    --secret-id "${INFLUX_AUTH_SECRET}" --region "${REGION}" \
    --query "SecretString" --output text)
  INFLUX_TOKEN=$(echo "${INFLUX_AUTH_JSON}" | python3 -c "
import sys, json
d = json.load(sys.stdin)
print(d.get('token') or d.get('password') or '')
")

  _STEP="set Lambda env"
  for FN_NAME in bms-iot-ingest bms-influx-history bms-query-bedrock; do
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
  printf '\n==> Deploying frontend to Cloudflare Workers...\n'
  cd "$ROOT"
  npx wrangler deploy
  printf '  Frontend live at https://bms-iot-dashboard.gangulybikramjit.workers.dev\n'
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

# ── Cleanup AWS Timestream cluster (cloud target only) ───────────────────────

_cleanup_aws_influx() {
  [[ "${INFLUX_TARGET:-cloud}" != "cloud" ]] && return 0

  _STEP="cleanup AWS InfluxDB"
  printf '\n==> Checking for AWS Timestream InfluxDB clusters to remove...\n'

  local CLUSTER_IDS
  CLUSTER_IDS=$(aws timestream-influxdb list-db-clusters \
    --region "$REGION" \
    --query "items[].dbClusterId" \
    --output text 2>/dev/null || true)

  [[ -z "$CLUSTER_IDS" || "$CLUSTER_IDS" == "None" ]] && {
    printf '  No AWS Timestream clusters found.\n'
    return 0
  }

  for CID in $CLUSTER_IDS; do
    printf '  Found cluster: %s\n' "$CID"
    printf '  Delete to avoid charges? [Y/n]: '
    read -r _DEL
    if [[ "${_DEL:-Y}" =~ ^[Yy]$ ]]; then
      aws timestream-influxdb delete-db-cluster \
        --db-cluster-id "$CID" --region "$REGION" >/dev/null
      printf '  Deletion initiated for %s (takes a few minutes)\n' "$CID"
    else
      printf '  Skipped — cluster %s still running (charges apply)\n' "$CID"
    fi
  done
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
  printf '  Frontend  : https://bms-iot-dashboard.gangulybikramjit.workers.dev/\n'
  printf '\nTear down: ./scripts/infra-down.sh\n'
}

# ── Frontend-only deploy ──────────────────────────────────────────────────────

_deploy_frontend_only() {
  _STEP="frontend-only deploy"
  [[ -f "$ENV_FILE" ]] || {
    printf '\nNo %s found — run a full deploy first to get the API URLs.\n' "$ENV_FILE" >&2
    exit 1
  }
  source "$ENV_FILE"
  [[ -n "${HTTP_URL:-}" && -n "${WS_URL:-}" ]] || {
    printf '\nHTTP_URL / WS_URL not set in %s\n' "$ENV_FILE" >&2; exit 1
  }
  printf '\n=== frontend-only deploy (skipping CDK) ===\n'
  printf '  API → %s\n' "$HTTP_URL"
  _build_frontend
  printf '\nDone.\n'
}

# ── Main ──────────────────────────────────────────────────────────────────────

if (( FRONTEND_ONLY )); then
  _deploy_frontend_only
  exit 0
fi

_prompt_menu

if [[ "${TARGET:-cloud}" == "local" ]]; then
  _start_local
else
  _check_aws_auth
  _resolve_influx_creds
  _cdk_deploy
  _post_cdk
  _cleanup_aws_influx
  _build_frontend
  _persist_config
  _post_deploy_checks
fi

exit 0
