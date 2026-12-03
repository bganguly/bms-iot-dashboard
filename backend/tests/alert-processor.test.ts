import { checkThresholds } from '../src/alert-processor';
import { THRESHOLDS } from '../src/shared/constants';

const base = { zoneId: 'A1', timestamp: 1700000000000 };

describe('checkThresholds', () => {
  it('returns no alerts for normal readings', () => {
    const alerts = checkThresholds({ ...base, temperature: 72, co2: 600, humidity: 50 });
    expect(alerts).toHaveLength(0);
  });

  it('fires HIGH_TEMP when temperature exceeds alert threshold', () => {
    const alerts = checkThresholds({ ...base, temperature: THRESHOLDS.temperature.alert + 1, co2: 600, humidity: 50 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].type).toBe('HIGH_TEMP');
    expect(alerts[0].value).toBe(THRESHOLDS.temperature.alert + 1);
    expect(alerts[0].threshold).toBe(THRESHOLDS.temperature.alert);
  });

  it('does not fire HIGH_TEMP at exactly the threshold (must exceed)', () => {
    const alerts = checkThresholds({ ...base, temperature: THRESHOLDS.temperature.alert, co2: 600, humidity: 50 });
    expect(alerts.find(a => a.type === 'HIGH_TEMP')).toBeUndefined();
  });

  it('fires HIGH_CO2 when co2 exceeds alert threshold', () => {
    const alerts = checkThresholds({ ...base, temperature: 72, co2: THRESHOLDS.co2.alert + 1, humidity: 50 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].type).toBe('HIGH_CO2');
  });

  it('fires HIGH_HUMIDITY when humidity exceeds alert threshold', () => {
    const alerts = checkThresholds({ ...base, temperature: 72, co2: 600, humidity: THRESHOLDS.humidity.alert + 1 });
    expect(alerts).toHaveLength(1);
    expect(alerts[0].type).toBe('HIGH_HUMIDITY');
  });

  it('fires multiple alerts when several fields breach simultaneously', () => {
    const alerts = checkThresholds({
      ...base,
      temperature: THRESHOLDS.temperature.alert + 10,
      co2: THRESHOLDS.co2.alert + 100,
      humidity: THRESHOLDS.humidity.alert + 5,
    });
    const types = alerts.map(a => a.type);
    expect(types).toContain('HIGH_TEMP');
    expect(types).toContain('HIGH_CO2');
    expect(types).toContain('HIGH_HUMIDITY');
    expect(alerts).toHaveLength(3);
  });

  it('preserves zoneId and timestamp in each alert', () => {
    const alerts = checkThresholds({ zoneId: 'B2', timestamp: 999, temperature: 90, co2: 600, humidity: 50 });
    expect(alerts[0].zoneId).toBe('B2');
    expect(alerts[0].timestamp).toBe(999);
  });
});
