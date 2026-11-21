import type { Fixture, Reading } from '@homeview/protocol';
import fixtures from '../../../examples/fixtures/air.json';

export class MockStateBus {
  seq = 0;
  fixture: Fixture = 'clear';
  values: Record<string, Reading> = {};
  fan = 25;

  constructor() {
    this.load('clear');
  }

  load(fixture: Fixture) {
    this.fixture = fixture;
    this.values = {};
    this.seq++;
    const now = Date.now();
    const isStale = fixture === 'stale';
    const observedAt = isStale ? now - 300_000 : now;
    const readings = fixture === 'window_closed' ? fixtures.window_closed : fixtures.clear;
    if (fixture !== 'unknown') {
      for (const [name, value] of Object.entries(readings)) {
        this.values['air.' + name] = { value, source: 'mock', observedAt,
          ...(isStale && { expiresAt: now - 240_000 }) };
      }
    }
    this.values['air.updated_label'] = { value: fixture === 'unknown' ? 'Awaiting readings'
      : isStale ? 'Last observed 5 minutes before fixture load' : 'Mock sensor readings',
    source: 'mock', observedAt };
    this.values['air.fan_speed'] = { value: this.fan, source: 'mock', observedAt: now };
  }

  setFan(value: number) {
    this.fan = value;
    const reading: Reading = { value, source: 'mock', observedAt: Date.now() };
    this.values['air.fan_speed'] = reading;
    return { type: 'state.patch', seq: ++this.seq, values: { 'air.fan_speed': reading } } as const;
  }
}
