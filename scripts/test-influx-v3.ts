import { InfluxDBClient, Point } from '@influxdata/influxdb3-client';

const HOST  = process.env.INFLUX_URL!;   // e.g. https://hostname:8181
const TOKEN = process.env.INFLUX_TOKEN!;
const DB    = 'sensor-readings';

async function main() {
  if (!HOST || !TOKEN) {
    console.error('Set INFLUX_URL and INFLUX_TOKEN env vars');
    process.exit(1);
  }

  const client = new InfluxDBClient({
    host: HOST,
    token: TOKEN,
    grpcOptions: { 'grpc.max_receive_message_length': -1 },
  });

  // 1 — connectivity
  console.log('==> 1. connectivity check');
  try {
    const res = await fetch(`${HOST}/health`);
    const body = await res.text();
    console.log('   status:', res.status);
    console.log('   x-influxdb-version:', res.headers.get('x-influxdb-version'));
    console.log('   x-influxdb-build:', res.headers.get('x-influxdb-build'));
    console.log('   body:', body.slice(0, 120));
  } catch (e) {
    console.error('   FAIL:', e);
  }

  // 2 — write
  console.log('\n==> 2. write test point');
  try {
    const point = Point.measurement('sensor')
      .setTag('zoneId', 'TEST-ZONE')
      .setTag('hvacState', 'cooling')
      .setFloatField('temperature', 72.5)
      .setIntegerField('co2', 450)
      .setFloatField('humidity', 42.0)
      .setIntegerField('occupancy', 1)
      .setTimestamp(new Date());
    await client.write(point, DB, 'bms');
    console.log('   OK');
  } catch (e) {
    console.error('   FAIL:', e);
  }

  // 3 — read back via SQL (Arrow Flight)
  console.log('\n==> 3. SQL query via Arrow Flight');
  try {
    const sql = `SELECT time, temperature, co2, humidity
                 FROM sensor
                 WHERE "zoneId" = 'TEST-ZONE'
                 ORDER BY time DESC LIMIT 5`;
    const rows: any[] = [];
    for await (const row of client.query(sql, DB)) {
      rows.push(row);
    }
    console.log('   rows returned:', rows.length);
    if (rows.length) console.log('   sample:', JSON.stringify(rows[0]));
    else console.log('   (empty — may need a moment for data to be queryable)');
  } catch (e) {
    console.error('   FAIL:', e);
  }

  await client.close();
}

main();
