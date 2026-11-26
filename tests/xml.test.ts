import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseScene } from '../apps/server/src/live-xml';

const scene = (nodes: string) =>
  '<Scene id="test" label="Test" tone="neutral" backdrop="ambient:lake" mode="pinned">' + nodes + '</Scene>';

test('ships three valid scenes and derives deterministic typed bindings', async () => {
  const clock = parseScene(await readFile('examples/scenes/clock.xml', 'utf8'));
  assert.equal(clock.ast.schemaVersion, 1);
  assert.deepEqual(clock.bindings, ['$clock.date', '$clock.time']);
  for (const path of ['study', 'window']) {
    assert.equal(parseScene(await readFile('examples/scenes/' + path + '.xml', 'utf8')).ast.id.startsWith(path), true);
  }
});

test('validates all twelve primitives including trusted artwork and read-only progress', () => {
  const combos = '<Split ratio="40:60"><Stack><Artwork src="/art/lake.webp" alt="Lake" />'
    + '<Text role="body">Good &amp; quiet</Text><Metric label="CO₂" unit="ppm" value="$air.co2" />'
    + '<Sparkline label="Trend" data="$air.co2_series" /></Stack><Stack>'
    + '<Progress label="Progress" min="0" max="100" value="15" /><Slider label="Fan" min="0" max="100" step="5" value="$air.fan_speed" onChange="cmd:air.set_fan_speed" />'
    + '<Scrubber label="Position" min="0" max="100" value="15" /><ActionRow><Button label="Reset" onPress="cmd:air.reset_fan" /></ActionRow>'
    + '</Stack></Split>';
  assert.equal(parseScene(scene(combos)).ast.children[0]?.kind, 'Split');
});

test('rejects malformed XML, excessive resource use, injection and invalid typed handles', () => {
  const fragments = [
    '<script />', '<iframe />', '<Stack style="color:red"><Text role="body">Allowed</Text></Stack>',
    '<Text role="body"><b>HTML</b></Text>', '<Text role="body" onClick="alert(1)">Click</Text>',
    '<Artwork src="https://example.org/img" alt="External" />',
    '<Artwork src="//example.org/img" alt="External" />',
    '<Artwork src="javascript:alert(1)" alt="Script" />',
    '<Metric value="$clock.date" label="Date" unit="ppm" />',
    '<Metric value="$air.other" label="Other" unit="ppm" />',
    '<Text role="body" bind="$air.co2 * 2" />',
    '<Text role="body" bind="$clock.date">Ambiguous</Text>',
    '<Button label="write" onPress="cmd:ha.write" />',
    '<Slider value="$air.co2" min="0" max="100" step="5" label="Fan" onChange="cmd:air.set_fan_speed" />',
    '<Progress label="Out of range" min="0" max="100" value="200" />',
    '<Text role="body" role="title">Duplicate</Text>',
    '<Text role="body">oops</Stack>', '<Text role="body"><![CDATA[plain]]></Text>',
    '<Stack>'.repeat(9) + '<Text role="body">deep</Text>' + '</Stack>'.repeat(9),
    '<Text role="body">' + 'x'.repeat(17_000) + '</Text>',
    '<Stack>' + ('<Stack>' + '<Text role="body">x</Text>'.repeat(10) + '</Stack>').repeat(7) + '</Stack>',
    '<ActionRow>' + '<Button label="Reset" onPress="cmd:air.reset_fan" />'.repeat(4) + '</ActionRow>',
  ];
  for (const fragment of fragments) assert.throws(() => parseScene(scene(fragment)), fragment.slice(0, 90));
  assert.throws(() => parseScene('<!DOCTYPE Scene [<!ENTITY value "text">]>' + scene('<Text role="body">&value;</Text>')));
  assert.throws(() => parseScene(scene('<Text role="body">One</Text>') + scene('<Text role="body">Two</Text>')));
});
