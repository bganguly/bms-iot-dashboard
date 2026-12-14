import { SensorReading } from "../types";

interface Props {
  zoneId: string;
  reading?: SensorReading;
}

function statusColor(reading?: SensorReading): string {
  if (!reading) return "#1e293b";
  if (reading.temperature > 85 || reading.co2 > 1200 || reading.humidity > 75)
    return "#7f1d1d";
  if (reading.temperature > 78 || reading.co2 > 900 || reading.humidity > 65)
    return "#78350f";
  return "#14532d";
}

const hvacIcon: Record<string, string> = {
  cooling: "❄️",
  heating: "🔥",
  idle: "—",
};

export function ZoneTile({ zoneId, reading }: Props) {
  const bg = statusColor(reading);
  return (
    <div
      style={{
        background: bg,
        border: "1px solid #334155",
        borderRadius: "12px",
        padding: "16px",
        transition: "background 0.3s",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          marginBottom: "8px",
        }}
      >
        <span style={{ fontWeight: 700, fontSize: "1rem" }}>Zone {zoneId}</span>
        <span style={{ fontSize: "1rem" }}>
          {reading ? hvacIcon[reading.hvacState] : "·"}
        </span>
      </div>
      {reading ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, 1fr)",
            gap: "4px 6px",
            fontSize: "0.8rem",
          }}
        >
          <div>
            <span style={{ color: "#94a3b8", fontSize: "0.68rem" }}>Temp</span>
            <br />
            <b>{reading.temperature}°F</b>
          </div>
          <div>
            <span style={{ color: "#94a3b8", fontSize: "0.68rem" }}>CO₂</span>
            <br />
            <b>{reading.co2} ppm</b>
          </div>
          <div>
            <span style={{ color: "#94a3b8", fontSize: "0.68rem" }}>RH</span>
            <br />
            <b>{reading.humidity}%</b>
          </div>
          <div>
            <span style={{ color: "#94a3b8", fontSize: "0.68rem" }}>Occ.</span>
            <br />
            <b>{reading.occupancy ? "Yes" : "No"}</b>
          </div>
        </div>
      ) : (
        <div style={{ color: "#475569", fontSize: "0.8rem" }}>
          Waiting for data…
        </div>
      )}
    </div>
  );
}
