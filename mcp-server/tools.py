import os
import boto3
from boto3.dynamodb.conditions import Key
from datetime import datetime, timezone

dynamodb = boto3.resource("dynamodb", region_name=os.environ.get("AWS_REGION", "us-east-1"))
sensor_table = dynamodb.Table(os.environ.get("SENSOR_TABLE", "bms-sensor-readings"))
alerts_table = dynamodb.Table(os.environ.get("ALERTS_TABLE", "bms-alerts"))


def get_zone_readings(zone_id: str | None = None) -> list[dict]:
    if zone_id:
        resp = sensor_table.query(
            KeyConditionExpression=Key("zoneId").eq(zone_id),
            Limit=10,
            ScanIndexForward=False,
        )
    else:
        resp = sensor_table.scan(Limit=50)
    return resp.get("Items", [])


def get_alerts(limit: int = 20) -> list[dict]:
    resp = alerts_table.scan(Limit=limit)
    items = resp.get("Items", [])
    items.sort(key=lambda x: int(x.get("timestamp", 0)), reverse=True)
    return items


def query_sensor_history(zone_id: str, metric: str = "temperature", hours: int = 1) -> list[dict]:
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    cutoff_ms = now_ms - hours * 3600 * 1000
    resp = sensor_table.query(
        KeyConditionExpression=Key("zoneId").eq(zone_id) & Key("timestamp").gte(cutoff_ms),
        ScanIndexForward=False,
    )
    items = resp.get("Items", [])
    return [{"timestamp": r.get("timestamp"), metric: r.get(metric)} for r in items]
