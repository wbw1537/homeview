import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { expect, test, type WebSocketRoute } from '@playwright/test';
import type { ClientMessage, ServerMessage } from '@homeview/protocol';
import type { A2uiAgentMessage } from '@homeview/a2ui-kit';
import { catalogId, updateCard } from './a2ui-fixture';

test('renders XML, changes fixtures, acknowledges mock input, and recovers from gaps and disconnect', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/?surface=dev-preview');
  await expect(page.locator('.text-clock')).toHaveText(/^\d{2}:\d{2}$/);
  await expect(page.getByText('客厅环境')).toBeVisible();
  await expect(page.getByText('612')).toBeVisible();
  await page.screenshot({ path: info.outputPath('clock.png') });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 950, y: 500 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 760, y: 505 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByRole('heading', { name: '客厅空气' })).toBeVisible();
  await expect(page.locator('.metric-reading').first()).toContainText('612');
  await page.screenshot({ path: info.outputPath('air.png') });

  await page.getByRole('button', { name: '调试控制' }).click();
  await expect(page.getByText('模拟运行态')).toBeVisible();
  await page.getByLabel('数据场景').selectOption('window_closed');
  await expect(page.locator('.metric-reading').first()).toContainText('1248');
  await expect(page.locator('.surface')).toHaveClass(/tone-amber/);
  await page.getByRole('button', { name: '调试控制' }).click();
  await page.screenshot({ path: info.outputPath('air-amber.png') });

  await page.getByRole('button', { name: '调试控制' }).click();
  await page.getByLabel('数据场景').selectOption('stale');
  await expect(page.getByText('已过期', { exact: true }).first()).toBeVisible();
  await page.getByLabel('数据场景').selectOption('unknown');
  await expect(page.getByText('暂无数据', { exact: true }).first()).toBeVisible();
  await page.getByLabel('数据场景').selectOption('clear');
  await page.getByLabel('存在状态').selectOption('near');
  await expect(page.locator('.surface')).toHaveClass(/presence-near/);

  await page.getByRole('button', { name: '触发临时卡片' }).click();
  await expect(page.getByText('建议开窗换气')).toBeVisible();
  await page.getByRole('button', { name: '调试控制' }).click();
  await page.screenshot({ path: info.outputPath('overlay.png') });
  await page.getByRole('button', { name: '关闭卡片' }).click();
  await expect(page.getByText('建议开窗换气')).toBeHidden();

  await page.getByRole('button', { name: '调试控制' }).click();
  await page.getByRole('button', { name: '850 ms 延迟' }).click();
  await page.getByRole('button', { name: '注入序列缺口' }).click();
  await expect(page.getByText('重同步次数 1')).toBeVisible();
  await page.getByRole('button', { name: '850 ms 延迟' }).click();

  const slider = page.getByRole('slider', { name: '净化器风速' });
  await slider.press('ArrowRight');
  await expect(page.getByText('已调至 30%')).toBeVisible();
  await expect(slider).toHaveAttribute('aria-valuenow', '30');
  await page.getByRole('button', { name: '恢复默认' }).click();
  await expect(slider).toHaveAttribute('aria-valuenow', '25');

  await page.getByRole('button', { name: '切换夜间暗雾' }).click();
  await expect(page.locator('.surface')).toHaveClass(/theme-night/);
  await page.getByRole('button', { name: '切回日间浅雾' }).click();
  await expect(page.locator('.surface')).toHaveClass(/theme-light/);

  await page.getByRole('button', { name: '模拟断网' }).click();
  await expect(page.locator('.offline-chip')).toBeVisible();
  await expect(page.locator('.text-clock')).toBeVisible();
  await page.getByRole('button', { name: '重新连接' }).click();
  await expect(page.locator('.offline-chip')).toBeHidden();
  await expect(page.getByRole('heading', { name: '客厅空气' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('works on offline reload after caching the application', async ({ page, context }) => {
  await page.goto('/?surface=offline-test');
  await expect(page.getByText('客厅环境')).toBeVisible();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.offline-chip')).toBeVisible();
  await expect(page.locator('.text-clock')).toHaveText(/^\d{2}:\d{2}$/);
  expect(await page.locator('.lake-backdrop').count()).toBe(1);
  await context.setOffline(false);
  await expect(page.locator('.offline-chip')).toBeHidden();
});

test('expires a targeted temporary scene while keeping the pinned selection', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto('/?surface=desk-main');
  await page.goto('/?surface=ttl-test');
  await expect(other.getByText('客厅环境')).toBeVisible();
  await expect(page.getByText('客厅环境')).toBeVisible();
  await page.getByRole('button', { name: '调试控制' }).click();
  await page.getByRole('button', { name: '触发临时卡片' }).click();
  await expect(page.getByText('建议开窗换气')).toBeVisible();
  await expect(other.getByText('建议开窗换气')).toBeHidden();
  await expect(page.getByText('建议开窗换气')).toBeHidden({ timeout: 15_000 });
  await expect(page.locator('.text-clock')).toBeVisible();
});

test('renders A2UI controls in both glass themes and round-trips actions through the built Runtime', async ({ page }, info) => {
  const id = 'control-card';
  const create = { version: '1.0', createSurface: { surfaceId: id, catalogId,
    dataModel: { name: 'Living room', enabled: false, level: 25, status: 'Ready' },
    components: [
      { id: 'root', component: 'Column', children: ['heading', 'name', 'enabled', 'level', 'apply', 'status', 'guide', 'art'] },
      { id: 'heading', component: 'Text', text: '## Room settings' },
      { id: 'name', component: 'TextField', label: 'Room', value: { '@path': '/name' }, weight: 1 },
      { id: 'enabled', component: 'CheckBox', label: 'Enable schedule', value: { '@path': '/enabled' } },
      { id: 'level', component: 'Slider', label: 'Target level', min: 0, max: 100, steps: 20, value: { '@path': '/level' } },
      { id: 'apply', component: 'Button', child: 'apply_label', action: { event: { name: 'apply', context: {
        name: { '@path': '/name' }, enabled: { '@path': '/enabled' }, level: { '@path': '/level' },
      } } } },
      { id: 'apply_label', component: 'Text', text: 'Apply' },
      { id: 'status', component: 'Text', text: { '@path': '/status' } },
      { id: 'guide', component: 'Text', text: 'Schedule settings apply each day.\n\n'.repeat(44) },
      { id: 'art', component: 'Image', url: '/art/lake.webp', variant: 'icon' },
    ],
  } } satisfies A2uiAgentMessage;
  const frame = (event: string, data: unknown) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  const received: Record<string, unknown>[] = [];
  let actionResponse: ServerResponse | undefined;
  const provider = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/turn') return res.writeHead(404).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const turn = JSON.parse(body);
    received.push(turn);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (turn.a2uiAction) {
      actionResponse = res;
      res.write(frame('status', { phase: 'thinking' }));
    } else {
      res.end(frame('a2ui', { messages: [create] }) + frame('done', { version: 1, text: 'Room settings', a2ui: [create] }));
    }
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const address = provider.address() as { port: number };
  const origin = 'http://127.0.0.1:4176';
  const runtime = spawn(process.execPath, ['dist/runtime.cjs'], { env: {
    ...process.env, HOMEVIEW_PORT: '4176', HOMEVIEW_AGENT_URL: 'http://127.0.0.1:' + address.port,
    HOMEVIEW_AGENT_TOKEN: 'loopback-fixture-agent-token', HOMEVIEW_AGENT_EVENTS: '0', HOMEVIEW_AUDIO_OUTPUT: '0',
  } });
  try {
    const errors: string[] = [];
    const sent: ClientMessage[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('websocket', socket => socket.on('framesent', ({ payload }) => sent.push(JSON.parse(payload.toString()))));
    await page.addInitScript(() => {
      const violations: string[] = [];
      Object.assign(window, { violations });
      document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective + ' ' + event.blockedURI));
    });
    await expect.poll(async () => (await fetch(origin + '/healthz').catch(() => undefined))?.status).toBe(200);
    await page.goto(origin + '/?surface=a2ui-browser&theme=light&debug=1');
    await expect(page.locator('.text-clock')).toHaveText(/^\d{2}:\d{2}$/);
    const nav = page.getByRole('navigation', { name: '场景切换' });
    await nav.getByRole('button', { name: '客厅空气' }).click();
    await expect(page.getByRole('heading', { name: '客厅空气' })).toBeVisible();

    const toggleAgent = page.getByRole('button', { name: '助手', exact: true });
    const drawer = page.getByRole('complementary', { name: '助手面板' });
    const openCard = async () => {
      await toggleAgent.click();
      await drawer.getByLabel('输入指令或问题').fill('Show the room settings');
      await drawer.getByRole('button', { name: '发送', exact: true }).click();
      await expect(drawer.getByText('Room settings')).toBeVisible();
      await toggleAgent.click();
    };
    await openCard();
    const sheet = page.getByRole('dialog', { name: '助手卡片' });
    const card = sheet.locator('hv-a2ui-surface[data-theme="homeview"]');
    const room = card.getByRole('textbox', { name: 'Room' });
    const slider = card.getByRole('slider', { name: 'Target level' });
    await expect(page.locator('.overlay-sheet')).toContainText('Room settings');
    await expect(room).toHaveValue('Living room');
    await expect(room).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.74)');
    await expect(room).toHaveCSS('color', 'rgba(20, 29, 42, 0.9)');
    await expect(card).toHaveCSS('background-image', /linear-gradient/);
    const lightGlass = await card.evaluate(element => getComputedStyle(element).backgroundImage);
    await page.screenshot({ path: info.outputPath('a2ui-light.png') });

    await page.getByRole('button', { name: '切换夜间模式' }).click();
    await expect(page.locator('.surface')).toHaveClass(/theme-night/);
    await expect(room).toHaveCSS('background-color', 'rgba(16, 21, 29, 0.72)');
    await expect(room).toHaveCSS('color', 'rgba(242, 244, 248, 0.9)');
    await expect(card).not.toHaveCSS('background-image', lightGlass);
    await page.screenshot({ path: info.outputPath('a2ui-night.png') });

    const scroller = sheet.locator('.overlay-body');
    const scrollBox = (await scroller.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    async function swipe(x: number, y: number, dx: number, dy: number) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const step of [1, 2, 3, 4]) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: x + dx * step / 4, y: y + dy * step / 4 }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await swipe(scrollBox.x + 400, scrollBox.y + scrollBox.height - 85, 0, -225);
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(60);
    await scroller.evaluate(element => element.scrollTop = 0);
    await room.fill('Kitchen');
    const enabled = card.getByRole('checkbox', { name: 'Enable schedule' });
    await enabled.tap();
    await expect(enabled).toBeChecked();
    const box = (await slider.boundingBox())!;
    await swipe(box.x + box.width * .25, box.y + box.height / 2, box.width * .35, 0);
    const value = Number(await slider.inputValue());
    expect(value).toBeGreaterThan(25);
    await expect(page.locator('.page-dots [aria-current="page"]')).toHaveAttribute('aria-label', '客厅空气');
    expect(sent.filter(message => message.type === 'surface.gesture')).toEqual([]);
    const input = await room.elementHandle();
    await card.getByRole('button', { name: 'Apply' }).tap();
    await expect(sheet.getByText('正在更新…')).toBeVisible();
    await expect.poll(() => received.length).toBe(2);
    const action = sent.find(message => message.type === 'a2ui.action');
    expect(action).toMatchObject({ type: 'a2ui.action', a2uiAction: { version: '1.0', action: {
      surfaceId: id, name: 'apply', sourceComponentId: 'apply', context: { name: 'Kitchen', enabled: true, level: value },
    } } });
    expect(received[1]).toMatchObject({ originSurfaceId: 'a2ui-browser', replyModes: ['text'], a2uiAction: action?.a2uiAction });
    expect(received[1]).not.toHaveProperty('text');
    const update = updateCard(id, 'Settings applied');
    actionResponse!.write(frame('a2ui', { messages: [update] }));
    await expect(card.getByText('Settings applied')).toBeVisible();
    await expect(sheet.getByText('正在更新…')).toBeVisible();
    actionResponse!.end(frame('done', { version: 1, text: 'Applied', a2ui: [update] }));
    await expect(sheet.getByText('正在更新…')).toBeHidden();
    await expect(room).toHaveValue('Kitchen');
    expect(await room.evaluate((element, previous) => element === previous, input)).toBe(true);

    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('heading', { name: '客厅空气' })).toBeVisible();
    expect(sent).toContainEqual({ type: 'a2ui.dismiss', surfaceId: id });

    await openCard();
    await page.locator('.overlay-scrim').tap({ position: { x: 100, y: 100 } });
    await expect(sheet).toBeHidden();
    await openCard();
    await sheet.getByRole('button', { name: '关闭卡片' }).tap();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('heading', { name: '客厅空气' })).toBeVisible();
    expect(sent.filter(message => message.type === 'a2ui.dismiss')).toHaveLength(3);
    expect(await page.evaluate(() => Reflect.get(window, 'violations'))).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    if (runtime.exitCode === null) {
      const exited = once(runtime, 'exit');
      runtime.kill('SIGTERM');
      await exited;
    }
    provider.closeAllConnections();
    provider.close();
  }
});

test('uses a separate fixture Agent for text, voice and A2UI', async ({ page }) => {
  test.skip(!process.env.HOMEVIEW_AGENT_URL, 'Requires the separate fixture Agent');
  await page.goto('/?surface=agent-browser');
  await page.getByRole('button', { name: '助手', exact: true }).click();
  await page.getByLabel('输入指令或问题').fill('Show me the living room air');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '助手面板' })
    .getByText('Fixture answer.')).toBeVisible();
  const card = page.locator('.overlay-sheet hv-a2ui-surface[data-theme="homeview"]');
  await expect(card.getByRole('heading', { name: 'Living room air overview' })).toBeVisible();
  await page.getByRole('button', { name: '关闭卡片' }).click();
  if (process.env.HOMEVIEW_VOICE_URL || process.env.HOMEVIEW_VOICE_VIA_AGENT === '1') {
    await page.getByRole('button', { name: '语音', exact: true }).click();
    await expect(page.getByRole('button', { name: '停止并发送' })).toBeVisible();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: '停止并发送' }).click();
    await expect(card.getByRole('heading', { name: 'Living room air overview' })).toBeVisible();
    await page.getByRole('button', { name: '朗读回复' }).click();
    await expect(page.getByRole('button', { name: '停止播报' })).toBeVisible();
    await page.getByRole('button', { name: '停止播报' }).click();
    await page.getByRole('button', { name: '关闭卡片' }).click();
  }
  await expect(card).toBeHidden();
  await expect(page.locator('.text-clock')).toBeVisible();
});

function silentWav(seconds: number) {
  const rate = 8000;
  const length = Math.round(rate * seconds) * 2;
  const bytes = Buffer.alloc(44 + length);
  bytes.write('RIFF');
  bytes.writeUInt32LE(36 + length, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(length, 40);
  return { mime: 'audio/wav' as const, data: bytes.toString('base64') };
}

test('streams feedback, schedules ordered audio consecutively, and cleans up on barge-in', async ({ page }) => {
  let surface!: WebSocketRoute;
  const send = (message: ServerMessage) => surface.send(JSON.stringify(message));
  const turns: Extract<ClientMessage, { type: 'agent.input' }>[] = [];
  await page.routeWebSocket('**/ws/surface', route => {
    surface = route;
    route.onMessage(data => {
      const message = JSON.parse(data.toString()) as ClientMessage;
      if (message.type === 'agent.input') turns.push(message);
      if (message.type !== 'surface.hello') return;
      send({ type: 'surface.welcome', surfaceId: message.surfaceId, stateSeq: 0, activeSceneId: 'clock',
        presence: 'ambient', airSource: 'mock', agent: true, artifacts: false, voice: true, scenes: [], temporary: null });
      send({ type: 'state.snapshot', seq: 0, values: {}, fixture: 'clear' });
    });
  });
  const cspViolations: string[] = [];
  page.on('console', message => {
    if (/Content Security Policy directive: "(?:media|connect)-src /.test(message.text())) cspViolations.push(message.text());
  });
  await page.addInitScript(() => {
    const log = { starts: [] as { when: number; duration: number }[], created: [] as string[], revoked: [] as string[] };
    Object.assign(window, { playbackLog: log });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, when = 0) {
      log.starts.push({ when, duration: this.buffer!.duration });
      start.call(this, when);
    };
    const create = URL.createObjectURL;
    URL.createObjectURL = blob => {
      const url = create(blob);
      log.created.push(url);
      return url;
    };
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = url => { log.revoked.push(url); revoke(url); };
  });
  const playback = () => page.evaluate(() => (window as unknown as { playbackLog: {
    starts: { when: number; duration: number }[]; created: string[]; revoked: string[];
  } }).playbackLog);
  const drawer = page.getByRole('complementary', { name: '助手面板' });
  const response = await page.goto('/?surface=stream-test');
  expect(response?.headers()['content-security-policy']).toContain("media-src 'self' blob:;");
  await page.getByRole('button', { name: '助手', exact: true }).click();
  const submit = async (text: string) => {
    await drawer.getByLabel('输入指令或问题').fill(text);
    await drawer.getByRole('button', { name: '发送', exact: true }).click();
  };
  await submit('First question');
  await expect.poll(() => turns.length).toBe(1);
  const first = turns[0]!.requestId;
  send({ type: 'agent.status', requestId: first, phase: 'queued' });
  await expect(drawer.getByText('正在排队…')).toBeVisible();
  send({ type: 'agent.status', requestId: first, phase: 'tool_start', tool: 'weather' });
  send({ type: 'agent.delta', requestId: first, delta: 'Live ' });
  send({ type: 'agent.delta', requestId: first, delta: 'answer' });
  await expect(drawer.getByText('正在使用工具… weather')).toBeVisible();
  await expect(drawer.getByText('Live answer')).toBeVisible();
  await expect(page.locator('.voice-reply')).toHaveText('Live answer');

  send({ type: 'agent.audio', requestId: first, seq: 1, ...silentWav(1.2) });
  await expect.poll(async () => (await playback()).created.length).toBe(1);
  expect((await playback()).starts).toHaveLength(0);
  send({ type: 'agent.audio', requestId: first, seq: 0, ...silentWav(0.8) });
  await expect.poll(async () => (await playback()).starts.length).toBe(2);
  const { created, starts: [head, tail] } = await playback();
  expect(head!.duration).toBeCloseTo(0.8);
  expect(tail!.duration).toBeCloseTo(1.2);
  expect(tail!.when).toBeCloseTo(head!.when + head!.duration, 8);

  await submit('Replace that request');
  await expect.poll(() => turns.length).toBe(2);
  expect(turns[1]!.interrupt).toBe(true);
  await expect.poll(async () => (await playback()).revoked).toEqual(expect.arrayContaining(created));
  send({ type: 'agent.audio', requestId: first, seq: 2, ...silentWav(0.1) });
  send({ type: 'agent.delta', requestId: first, delta: 'Stale answer' });
  const second = turns[1]!.requestId;
  send({ type: 'agent.audio', requestId: second, seq: 1, ...silentWav(0.1) });
  await expect.poll(async () => (await playback()).created.length).toBe(3);
  expect((await playback()).starts).toHaveLength(2);
  send({ type: 'agent.result', requestId: second, status: 'succeeded', text: 'Replacement answer' });
  await expect(drawer.getByText('Replacement answer')).toBeVisible();
  await expect.poll(async () => (await playback()).revoked.length).toBe(3);
  expect((await playback()).starts).toHaveLength(3);

  send({ type: 'attention.pill', label: 'Weather update', expiresAt: Date.now() + 15_000 });
  send({ type: 'agent.notification', id: 'weather-update', urgency: 'normal', title: 'Weather update',
    text: 'Rain <b>tonight</b>', createdAt: Date.now(), audio: silentWav(0.2) });
  const notification = page.getByRole('complementary', { name: '助手通知' });
  await expect(notification.getByText('Rain <b>tonight</b>')).toBeVisible();
  await expect.poll(async () => (await playback()).starts.length).toBe(4);
  await expect.poll(async () => (await playback()).revoked.length).toBe(4);
  await notification.getByRole('button', { name: '关闭通知' }).click();
  await expect(notification).toBeHidden();
  await expect(page.locator('.top-pill')).toBeHidden();
  expect(cspViolations).toEqual([]);
});

test('renders read-only provider data and a proxied cover through the production entry point', async ({ page }, info) => {
  const livingRoomSensors = {
    co2: 'sensor.fixture_co2', pm25: 'sensor.fixture_pm25',
    temperature: 'sensor.fixture_temperature', humidity: 'sensor.fixture_humidity',
  };
  const readings: Record<string, string> = {
    [livingRoomSensors.co2]: '778', [livingRoomSensors.pm25]: '9',
    [livingRoomSensors.temperature]: '23.7', [livingRoomSensors.humidity]: '51',
  };
  const provider = createServer((req, res) => {
    const path = new URL(req.url!, 'http://127.0.0.1').pathname;
    if (path === '/rest/getNowPlaying.view') {
      return res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', nowPlaying: { entry: [
        { username: 'fixture', minutesAgo: 0, title: 'Night train', artist: 'Example artist', coverArt: 'example-cover' },
      ] } } }));
    }
    if (path === '/rest/getCoverArt.view') {
      const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
      return res.writeHead(200, { 'Content-Type': 'image/png' }).end(pixel);
    }
    const entityId = path.startsWith('/api/states/') ? path.slice('/api/states/'.length) : '';
    const state = readings[entityId];
    if (state && req.method === 'GET') {
      return res.end(JSON.stringify({ entity_id: entityId, state, last_updated: new Date().toISOString() }));
    }
    res.writeHead(404).end();
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const address = provider.address() as { port: number };
  const source = 'http://127.0.0.1:' + address.port;
  const origin = 'http://127.0.0.1:4175';
  const runtime = spawn(process.execPath, ['dist/runtime.cjs'], { env: {
    ...process.env, HOMEVIEW_PORT: '4175',
    HOMEVIEW_NAVIDROME_URL: source, HOMEVIEW_NAVIDROME_USER: 'fixture', HOMEVIEW_NAVIDROME_PASSWORD: 'fixture',
    HOMEVIEW_HA_URL: source, HOMEVIEW_HA_TOKEN: 'fixture', HOMEVIEW_HA_SENSORS: JSON.stringify(livingRoomSensors),
  } });
  try {
    await expect.poll(async () => (await fetch(origin + '/healthz').catch(() => undefined))?.status).toBe(200);
    await page.goto(origin + '/?surface=provider-browser');
    await expect(page.getByRole('heading', { name: 'Night train' })).toBeVisible();
    await expect(page.getByText('正在同步播放状态')).toBeVisible();
    const image = page.getByRole('img', { name: '专辑封面' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(1);
    await page.screenshot({ path: info.outputPath('music.png') });

    await page.getByRole('navigation', { name: '场景切换' }).getByRole('button', { name: '客厅空气' }).click();
    await expect(page.getByText('778')).toBeVisible();
    await expect(page.getByText('9µg/m³')).toBeVisible();
    await expect(page.getByText('23.7')).toBeVisible();
    await expect(page.getByText('51')).toBeVisible();
    await expect(page.getByText('净化器风速')).toBeVisible();
    await expect(page.locator('.top-pill')).toContainText('Example artist · Night train');
  } finally {
    if (runtime.exitCode === null) {
      const exited = once(runtime, 'exit');
      runtime.kill('SIGTERM');
      await exited;
    }
    provider.close();
  }
});
