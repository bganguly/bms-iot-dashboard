# BMS MCP Server — Setup & Usage

The MCP server is a Python stdio process that gives Claude (Claude Desktop or Kiro) live read access to the deployed AWS stack. Claude can call it as a tool mid-conversation — no copy-pasting of sensor data required.

**Requires:** stack deployed via `./scripts/deploy.sh` and AWS credentials configured locally.

---

## Prerequisites

- Python 3.9+
- AWS credentials pointing at the deployed stack (`~/.aws/credentials` or env vars `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_REGION`)

Install dependencies:

```bash
cd mcp-server
pip install -r requirements.txt
```

---

## Wiring into Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (create the file if it does not exist):

```json
{
  "mcpServers": {
    "bms": {
      "command": "python",
      "args": ["/absolute/path/to/bms-iot-dashboard/mcp-server/server.py"],
      "env": {
        "AWS_REGION": "us-east-1",
        "SENSOR_TABLE": "bms-sensor-readings",
        "ALERTS_TABLE": "bms-alerts"
      }
    }
  }
}
```

Restart Claude Desktop. A hammer icon appears in the chat input when the server connects.

---

## Wiring into Kiro

Add to `.kiro/settings/mcp.json` inside the repo:

```json
{
  "mcpServers": {
    "bms": {
      "command": "python",
      "args": ["/absolute/path/to/bms-iot-dashboard/mcp-server/server.py"],
      "env": {
        "AWS_REGION": "us-east-1",
        "SENSOR_TABLE": "bms-sensor-readings",
        "ALERTS_TABLE": "bms-alerts"
      }
    }
  }
}
```

---

## Wiring into Claude Code CLI

If you use Claude Code in the terminal rather than Claude Desktop, add the server to `~/.claude/settings.json`. Run this once — it merges the entry without touching anything else in the file:

```bash
python3 -c "
import json, pathlib, sys
p = pathlib.Path.home() / '.claude' / 'settings.json'
s = json.loads(p.read_text()) if p.exists() else {}
s.setdefault('mcpServers', {})['bms'] = {
    'command': 'python',
    'args': ['$(pwd)/server.py'],
    'env': {'AWS_REGION': 'us-east-1', 'SENSOR_TABLE': 'bms-sensor-readings', 'ALERTS_TABLE': 'bms-alerts'}
}
p.write_text(json.dumps(s, indent=2))
print('Done —', p)
"
```

Run from inside `mcp-server/` so `$(pwd)` resolves to the correct absolute path. Start a new Claude Code session after running it — the CLI spawns `server.py` automatically at startup and the three tools become available.

---

## Tools

| Tool | Required args | Optional args | Returns |
|---|---|---|---|
| `get_zone_readings` | — | `zone_id` (e.g. `ZONE-3`) | Last 10 readings for that zone, or a 50-row scan of all zones |
| `get_alerts` | — | `limit` (default 20) | Recent threshold-breach alerts sorted by timestamp desc |
| `query_sensor_history` | `zone_id` | `metric` (`temperature`\|`co2`\|`humidity`), `hours` (default 1) | `[{timestamp, <metric>}]` rows from DynamoDB for the last N hours |

---

## Example conversation

> **Simulator is running. Claude Desktop is open with the BMS server connected.**

---

**You:** Which zones are currently over the CO₂ warning threshold?

**Claude:** *(calls `get_zone_readings`)*

Based on the latest readings:
- **ZONE-2**: CO₂ = 1,047 ppm — above the 900 ppm warning threshold
- **ZONE-5**: CO₂ = 1,183 ppm — above warning, approaching the 1,200 ppm alert threshold
- All other zones are within normal range (400–820 ppm)

---

**You:** Show me ZONE-5 temperature over the last hour

**Claude:** *(calls `query_sensor_history(zone_id="ZONE-5", metric="temperature", hours=1)`)*

ZONE-5 temperature over the last hour ranged from **71.2°F to 88.4°F**. It spiked around the last 15 minutes, which correlates with the elevated CO₂ — likely indicating high occupancy during that period.

---

**You:** Any alerts fired today?

**Claude:** *(calls `get_alerts(limit=20)`)*

Three alerts in the last hour:
1. `HIGH_CO2` — ZONE-5, value 1,210 ppm (threshold 1,200), 14 min ago
2. `HIGH_TEMP` — ZONE-5, value 88.4°F (threshold 85°F), 11 min ago
3. `HIGH_CO2` — ZONE-2, value 1,047 ppm (threshold 900 warning), 8 min ago

---

## Testing without a client

You can smoke-test the server by piping a raw JSON-RPC call to stdin:

```bash
cd mcp-server
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | python server.py
```

Expected: a JSON response listing `get_zone_readings`, `get_alerts`, and `query_sensor_history`.

> **Note** — `query_sensor_history` reads from DynamoDB (not InfluxDB). It returns timestamped rows written by the ingest Lambda. The `/query` Bedrock endpoint uses InfluxDB for aggregated averages; this tool gives you raw per-tick rows from DynamoDB instead.
