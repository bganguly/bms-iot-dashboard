import asyncio
import json
import logging
import sys

logging.basicConfig(
    filename="/tmp/bms-mcp.log",
    level=logging.DEBUG,
    format="%(asctime)s %(levelname)s %(message)s",
)
logging.info("server.py starting (pid=%s)", __import__("os").getpid())

from mcp.server.mcpserver import MCPServer
from tools import get_zone_readings, get_alerts, query_sensor_history

app = MCPServer("bms-mcp-server")


@app.tool(description="Get latest sensor readings for one or all BMS zones")
def get_zone_readings_tool(zone_id: str = None) -> str:
    result = get_zone_readings(zone_id)
    return json.dumps(result, default=str)


@app.tool(description="Get recent threshold breach alerts")
def get_alerts_tool(limit: int = 20) -> str:
    result = get_alerts(limit)
    return json.dumps(result, default=str)


@app.tool(description="Get historical readings for a zone metric over the last N hours")
def query_sensor_history_tool(zone_id: str, metric: str = "temperature", hours: int = 1) -> str:
    result = query_sensor_history(zone_id, metric, hours)
    return json.dumps(result, default=str)


if __name__ == "__main__":
    logging.info("entering run_stdio_async")
    try:
        asyncio.run(app.run_stdio_async())
        logging.info("run_stdio_async exited cleanly")
    except Exception as exc:
        logging.exception("run_stdio_async raised: %s", exc)
        sys.exit(1)
