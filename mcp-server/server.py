import asyncio
import json
from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.types import Tool, TextContent
from tools import get_zone_readings, get_alerts, query_sensor_history

app = Server("bms-mcp-server")


@app.list_tools()
async def list_tools() -> list[Tool]:
    return [
        Tool(
            name="get_zone_readings",
            description="Get latest sensor readings for one or all BMS zones",
            inputSchema={
                "type": "object",
                "properties": {
                    "zone_id": {"type": "string", "description": "Zone ID (e.g. ZONE-1); omit for all zones"}
                },
            },
        ),
        Tool(
            name="get_alerts",
            description="Get recent threshold breach alerts",
            inputSchema={
                "type": "object",
                "properties": {
                    "limit": {"type": "integer", "default": 20, "description": "Max number of alerts to return"}
                },
            },
        ),
        Tool(
            name="query_sensor_history",
            description="Get historical readings for a zone metric over the last N hours",
            inputSchema={
                "type": "object",
                "required": ["zone_id"],
                "properties": {
                    "zone_id": {"type": "string"},
                    "metric": {"type": "string", "enum": ["temperature", "co2", "humidity"], "default": "temperature"},
                    "hours": {"type": "integer", "default": 1, "description": "Hours of history to return"},
                },
            },
        ),
    ]


@app.call_tool()
async def call_tool(name: str, arguments: dict):
    if name == "get_zone_readings":
        result = get_zone_readings(arguments.get("zone_id"))
    elif name == "get_alerts":
        result = get_alerts(arguments.get("limit", 20))
    elif name == "query_sensor_history":
        result = query_sensor_history(
            arguments["zone_id"],
            arguments.get("metric", "temperature"),
            arguments.get("hours", 1),
        )
    else:
        return [TextContent(type="text", text=f"Unknown tool: {name}")]
    return [TextContent(type="text", text=json.dumps(result, default=str))]


async def main():
    async with stdio_server() as (read_stream, write_stream):
        await app.run(read_stream, write_stream, app.create_initialization_options())


if __name__ == "__main__":
    asyncio.run(main())
