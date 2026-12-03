import { generateReading } from '../src/simulator';
import { ZONES } from '../src/shared/constants';

describe('generateReading', () => {
  it('returns all required fields', () => {
    const r = generateReading('A1');
    expect(r).toMatchObject({
      zoneId: 'A1',
      hvacState: expect.stringMatching(/^(cooling|heating|idle)$/),
    });
    expect(typeof r.timestamp).toBe('number');
    expect(typeof r.temperature).toBe('number');
    expect(typeof r.co2).toBe('number');
    expect(typeof r.humidity).toBe('number');
    expect(typeof r.occupancy).toBe('boolean');
  });

  it('temperature is within plausible HVAC range (60–105 °F)', () => {
    for (let i = 0; i < 50; i++) {
      const { temperature } = generateReading('B2');
      expect(temperature).toBeGreaterThanOrEqual(60);
      expect(temperature).toBeLessThanOrEqual(105);
    }
  });

  it('co2 is within plausible indoor range (400–1200 ppm)', () => {
    for (let i = 0; i < 50; i++) {
      const { co2 } = generateReading('A2');
      expect(co2).toBeGreaterThanOrEqual(400);
      expect(co2).toBeLessThanOrEqual(1200);
    }
  });

  it('humidity is between 0 and 100 %', () => {
    for (let i = 0; i < 50; i++) {
      const { humidity } = generateReading('C1');
      expect(humidity).toBeGreaterThanOrEqual(0);
      expect(humidity).toBeLessThanOrEqual(100);
    }
  });

  it('timestamp is a recent epoch-ms value', () => {
    const before = Date.now();
    const { timestamp } = generateReading('D1');
    const after = Date.now();
    expect(timestamp).toBeGreaterThanOrEqual(before);
    expect(timestamp).toBeLessThanOrEqual(after);
  });

  it('propagates zoneId to reading', () => {
    for (const zone of ZONES) {
      expect(generateReading(zone).zoneId).toBe(zone);
    }
  });
});
