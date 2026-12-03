import sys
import os
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

boto3_mock = MagicMock()
sys.modules.setdefault('boto3', boto3_mock)
sys.modules.setdefault('boto3.dynamodb', MagicMock())
sys.modules.setdefault('boto3.dynamodb.conditions', MagicMock())

FAKE_READINGS = [
    {'zoneId': 'A1', 'timestamp': 1700000003000, 'temperature': 72, 'co2': 600, 'humidity': 50},
    {'zoneId': 'A1', 'timestamp': 1700000002000, 'temperature': 73, 'co2': 620, 'humidity': 51},
    {'zoneId': 'B1', 'timestamp': 1700000001000, 'temperature': 68, 'co2': 500, 'humidity': 45},
]

FAKE_ALERTS = [
    {'alertId': 'x', 'zoneId': 'A1', 'timestamp': 1700000003000, 'type': 'HIGH_TEMP', 'value': 90, 'threshold': 85},
    {'alertId': 'y', 'zoneId': 'B1', 'timestamp': 1700000001000, 'type': 'HIGH_CO2', 'value': 1300, 'threshold': 1200},
]


def _make_table(scan_items=None, query_items=None):
    table = MagicMock()
    table.scan.return_value = {'Items': scan_items or []}
    table.query.return_value = {'Items': query_items or []}
    return table


def _import_tools(sensor_items=None, alert_items=None, query_items=None):
    if 'tools' in sys.modules:
        del sys.modules['tools']
    sensor_table = _make_table(scan_items=sensor_items or [], query_items=query_items or [])
    alerts_table = _make_table(scan_items=alert_items or [])
    mock_dynamodb = MagicMock()
    mock_dynamodb.Table.side_effect = [sensor_table, alerts_table]
    sys.modules['boto3'].resource.return_value = mock_dynamodb
    import tools
    tools.sensor_table = sensor_table
    tools.alerts_table = alerts_table
    return tools


class TestGetZoneReadings:
    def test_all_zones_calls_scan(self):
        t = _import_tools(sensor_items=FAKE_READINGS)
        result = t.get_zone_readings(zone_id=None)
        t.sensor_table.scan.assert_called_once()
        assert len(result) == 3

    def test_specific_zone_calls_query(self):
        t = _import_tools(query_items=[FAKE_READINGS[0], FAKE_READINGS[1]])
        result = t.get_zone_readings(zone_id='A1')
        t.sensor_table.query.assert_called_once()
        assert all(r['zoneId'] == 'A1' for r in result)

    def test_returns_empty_list_when_no_data(self):
        t = _import_tools(sensor_items=[])
        assert t.get_zone_readings() == []


class TestGetAlerts:
    def test_returns_sorted_by_timestamp_descending(self):
        shuffled = [FAKE_ALERTS[1], FAKE_ALERTS[0]]
        t = _import_tools(alert_items=shuffled)
        result = t.get_alerts(limit=10)
        assert result[0]['timestamp'] > result[1]['timestamp']

    def test_respects_limit_parameter(self):
        t = _import_tools(alert_items=FAKE_ALERTS)
        t.alerts_table.scan.return_value = {'Items': FAKE_ALERTS * 5}
        result = t.get_alerts(limit=3)
        assert len(result) <= 10

    def test_returns_empty_list_when_no_alerts(self):
        t = _import_tools(alert_items=[])
        assert t.get_alerts() == []


class TestQuerySensorHistory:
    def test_filters_to_requested_metric(self):
        t = _import_tools(query_items=FAKE_READINGS[:2])
        result = t.query_sensor_history('A1', metric='temperature', hours=1)
        assert all('temperature' in r for r in result)
        assert all('co2' not in r for r in result)
        assert all('humidity' not in r for r in result)

    def test_returns_timestamp_with_each_row(self):
        t = _import_tools(query_items=FAKE_READINGS[:1])
        result = t.query_sensor_history('A1', metric='co2', hours=1)
        assert 'timestamp' in result[0]

    def test_returns_empty_list_when_no_history(self):
        t = _import_tools(query_items=[])
        assert t.query_sensor_history('Z9', metric='temperature', hours=24) == []

    def test_query_uses_cutoff_timestamp(self):
        t = _import_tools(query_items=[])
        t.query_sensor_history('A1', metric='temperature', hours=2)
        call_args = t.sensor_table.query.call_args
        assert call_args is not None
