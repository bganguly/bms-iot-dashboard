import os
import boto3
from boto3.dynamodb.conditions import Key
from datetime import datetime, timezone

_sensor_table = None
_alerts_table = None


def _get_sensor_table():
    global _sensor_table
    if _sensor_table is None:
        ddb = boto3.resource("dynamodb", region_name=os.environ.get("AWS_REGION", "us-east-1"))
        _sensor_table = ddb.Table(os.environ.get("SENSOR_TABLE", "bms-sensor-readings"))
    return _sensor_table


def _get_alerts_table():
    global _alerts_table
    if _alerts_table is None:
        ddb = boto3.resource("dynamodb", region_name=os.environ.get("AWS_REGION", "us-east-1"))
        _alerts_table = ddb.Table(os.environ.get("ALERTS_TABLE", "bms-alerts"))
    return _alerts_table


def get_zone_readings(zone_id: str | None = None) -> list[dict]:
    table = _get_sensor_table()
    if zone_id:
        resp = table.query(
            KeyConditionExpression=Key("zoneId").eq(zone_id),
            Limit=10,
            ScanIndexForward=False,
        )
    else:
        resp = table.scan(Limit=50)
    return resp.get("Items", [])


def get_alerts(limit: int = 20) -> list[dict]:
    table = _get_alerts_table()
    resp = table.scan(Limit=limit)
    items = resp.get("Items", [])
    items.sort(key=lambda x: int(x.get("timestamp", 0)), reverse=True)
    return items


def query_sensor_history(zone_id: str, metric: str = "temperature", hours: int = 1) -> list[dict]:
    table = _get_sensor_table()
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    cutoff_ms = now_ms - hours * 3600 * 1000
    resp = table.query(
        KeyConditionExpression=Key("zoneId").eq(zone_id) & Key("timestamp").gte(cutoff_ms),
        ScanIndexForward=False,
    )
    items = resp.get("Items", [])
    return [{"timestamp": r.get("timestamp"), metric: r.get(metric)} for r in items]
