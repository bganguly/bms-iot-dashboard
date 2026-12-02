export interface SensorReading {
  zoneId: string;
  timestamp: number;
  temperature: number;
  co2: number;
  humidity: number;
  hvacState: 'cooling' | 'heating' | 'idle';
  occupancy: boolean;
}

export interface Alert {
  alertId: string;
  zoneId: string;
  timestamp: number;
  type: 'HIGH_TEMP' | 'HIGH_CO2' | 'HIGH_HUMIDITY';
  value: number;
  threshold: number;
  ttl: number;
}

export interface WsMessage {
  type: 'reading' | 'alert';
  data: SensorReading | Alert;
}
