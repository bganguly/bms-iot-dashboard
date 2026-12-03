#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env.aws"
REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="BmsStack"

TARGET=""

# ── Menu ──────────────────────────────────────────────────────────────────────

_run_preflight() {
  local _fe_running=0 _aws_deployed=0
  lsof -ti:5173 >/dev/null 2>&1 && _fe_running=1 || true
  [[ -f "$ENV_FILE" ]] && _aws_deployed=1 || true

  printf '\n=== bms-iot-dashboard teardown ===\n\n'
  printf '  [1] Local  — kill Vite dev server (:5173)'
  (( _fe_running )) && printf ' [running]' || printf ' [not detected]'
  printf '\n'
  printf '  [2] Cloud  — CDK destroy (Lambda, API GW, DynamoDB, InfluxDB instance)'
  (( _aws_deployed )) && printf ' [deployed]' || printf ' [no .env.aws found]'
  printf '\n'
  printf '\nChoice [1/2, default 2]: '
  read -r _MODE
  _MODE="${_MODE:-2}"
  case "$_MODE" in
    1) TARGET="local" ;;
    *) TARGET="cloud" ;;
  esac
}

# ── Local teardown ────────────────────────────────────────────────────────────

_teardown_local() {
  printf '\nStopping local processes...\n'
  local _pids
  _pids=$(lsof -ti:5173 2>/dev/null || true)
  if [[ -n "$_pids" ]]; then
    kill "$_pids" 2>/dev/null || true
    printf '  Killed PID(s) on :5173 (Vite dev server)\n'
  else
    printf '  No process on :5173\n'
  fi
  printf 'Local teardown complete.\n'
}

# ── Cloud teardown ────────────────────────────────────────────────────────────

_teardown_cloud() {
  local _ACCT
  if ! _ACCT=$(aws sts get-caller-identity --region "$REGION" \
       --query "Account" --output text 2>/dev/null); then
    printf '\nNot authenticated — run: aws configure\n' >&2; exit 1
  fi
  printf '\n  AWS account : %s\n  Region      : %s\n  Stack       : %s\n' \
    "$_ACCT" "$REGION" "$STACK_NAME"

  local _STATUS
  _STATUS=$(aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" --region "$REGION" \
    --query "Stacks[0].StackStatus" --output text 2>/dev/null || printf 'NOT_FOUND')

  if [[ "$_STATUS" == "NOT_FOUND" ]]; then
    printf '\nStack %s not found — nothing to destroy.\n' "$STACK_NAME"
    rm -f "$ENV_FILE"
    exit 0
  fi

  printf '\n  Current stack status: %s\n' "$_STATUS"

  printf '\n  !! COST NOTICE — InfluxDB instance (db.influx.medium):\n'
  printf '       ~$0.371/hr (~$268/mo) billed 24/7; no stop/start or scale-to-zero.\n'
  printf '       InfluxDB has been REMOVED from bms-stack.ts (commit 528edee).\n'
  printf '       Billing does NOT stop until cdk deploy actually runs and deletes it.\n'
  printf '       To stop billing without a full teardown: run ./scripts/deploy.sh\n'
  printf '       (CDK will diff the live stack, see InfluxDB gone, and delete it).\n'
  printf '       Alternatively, proceed below to destroy the entire stack.\n'

  printf '\n  !! This will delete ALL resources:\n'
  printf '       Lambda functions, API Gateway, DynamoDB tables, InfluxDB instance,\n'
  printf '       S3 cold-storage bucket, SNS topic, SQS queues, VPC security groups\n'
  printf '\n  Proceed? [y/N]: '
  read -r _CONFIRM
  [[ "${_CONFIRM:-N}" =~ ^[Yy] ]] || { printf 'Aborted.\n'; exit 0; }

  printf '\n==> CDK destroy...\n'
  cd "$ROOT/infra"
  npx cdk destroy --force
  cd "$ROOT"

  rm -f "$ENV_FILE"
  printf '\nRemoved %s\n' "$ENV_FILE"
  printf 'Cloud teardown complete.\n'
}

# ── Main ──────────────────────────────────────────────────────────────────────

_run_preflight

if [[ "$TARGET" == "local" ]]; then
  _teardown_local
else
  _teardown_cloud
fi
