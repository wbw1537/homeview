import type { Fixture, Reading } from '@homeview/protocol';
import fixtures from '../../../examples/fixtures/air.json';

export class StateBus {
  seq = 0;
  fixture: Fixture = 'clear';
  values: Record<string, Reading> = {};
  fan = 25;

  constructor(readonly airSource: 'mock' | 'homeassistant' = 'mock') {
    this.load('clear');
    this.values['media.status'] = { value: 'Navidrome is not configured', source: 'navidrome', observedAt: Date.now() };
  }

  replace(namespace: 'air' | 'media', values: Record<string, Reading>) {
    const next = Object.fromEntries(Object.entries(this.values).filter(([key]) =>
      !key.startsWith(namespace + '.') || key === 'air.fan_speed'));
    this.values = { ...next, ...values };
    this.seq++;
  }

  disconnected(namespace: 'air' | 'media', source: 'navidrome' | 'homeassistant') {
    const now = Date.now();
    const current = Object.fromEntries(Object.entries(this.values).filter(([key, reading]) =>
      key.startsWith(namespace + '.') && reading.source === source)
      .map(([key, reading]) => [key, { ...reading, expiresAt: Math.min(now, reading.expiresAt ?? now) }]));
    const statusKey = namespace === 'air' ? 'air.updated_label' : 'media.status';
    current[statusKey] = { value: source === 'navidrome' ? 'Navidrome unavailable' : 'Home Assistant unavailable',
      source, observedAt: now, expiresAt: now };
    this.replace(namespace, current);
  }

  load(fixture: Fixture) {
    this.fixture = fixture;
    if (this.airSource === 'homeassistant') {
      this.values['air.fan_speed'] ??= { value: this.fan, source: 'mock', observedAt: Date.now() };
      return;
    }
    const values: Record<string, Reading> = {};
    const now = Date.now();
    const isStale = fixture === 'stale';
    const observedAt = isStale ? now - 300_000 : now;
    const readings = fixture === 'window_closed' ? fixtures.window_closed : fixtures.clear;
    if (fixture !== 'unknown') {
      for (const [name, value] of Object.entries(readings)) {
        values['air.' + name] = { value, source: 'mock', observedAt,
          ...(isStale && { expiresAt: now - 240_000 }) };
      }
    }
    values['air.updated_label'] = { value: fixture === 'unknown' ? 'Awaiting readings'
      : isStale ? 'Last observed 5 minutes before fixture load' : 'Mock sensor readings',
    source: 'mock', observedAt };
    this.replace('air', { ...values, 'air.fan_speed': { value: this.fan, source: 'mock', observedAt: now } });
  }

  setFan(value: number) {
    this.fan = value;
    const reading: Reading = { value, source: 'mock', observedAt: Date.now() };
    this.values['air.fan_speed'] = reading;
    return { type: 'state.patch', seq: ++this.seq, values: { 'air.fan_speed': reading } } as const;
  }
}
