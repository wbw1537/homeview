import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';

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

test('uses a separate Agent process for voice, temporary scenes, saving and rollback', async ({ page }) => {
  test.skip(!process.env.HOMEVIEW_AGENT_URL, 'Requires the separate fixture Agent and voice provider');
  await page.goto('/?surface=agent-browser');
  await page.getByRole('button', { name: '助手', exact: true }).click();
  await page.getByLabel('输入指令或问题').fill('Show me the living room air');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByText('Fixture answer. The card uses live Surface bindings.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Living room air overview' })).toBeVisible();
  await page.getByRole('button', { name: '关闭卡片' }).click();
  if (process.env.HOMEVIEW_VOICE_URL || process.env.HOMEVIEW_VOICE_VIA_AGENT === '1') {
    await page.getByRole('button', { name: '语音输入', exact: true }).click();
    await expect(page.getByRole('button', { name: '停止并发送' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => navigator.mediaDevices !== undefined)).toBe(true);
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: '停止并发送' }).click();
    await expect(page.getByRole('heading', { name: 'Living room air overview' })).toBeVisible();
    await page.getByRole('button', { name: '朗读回复' }).click();
    await expect(page.getByRole('button', { name: '停止播报' })).toBeVisible();
    await page.getByRole('button', { name: '停止播报' }).click();
    await page.getByRole('button', { name: '关闭卡片' }).click();
  }
  await page.getByLabel('输入指令或问题').fill('Help me make a permanent living room air scene');
  await page.getByRole('button', { name: '预览常驻场景' }).click();
  await expect(page.locator('.drawer').getByRole('button', { name: '保存为常驻场景' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '场景切换' }).getByRole('button', { name: 'Living room air overview' })).toHaveCount(0);
  await page.locator('.drawer').getByRole('button', { name: '保存为常驻场景' }).click();
  await expect(page.getByText('Scene saved and pinned.')).toBeVisible();
  await expect(page.getByRole('navigation', { name: '场景切换' }).getByRole('button', { name: 'Living room air overview' })).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Living room air overview' })).toBeVisible();
  await page.getByRole('button', { name: '助手', exact: true }).click();
  await page.getByRole('button', { name: '回滚当前场景' }).click();
  await expect(page.getByText('Scene rolled back.')).toBeVisible();
  await expect(page.locator('.text-clock')).toBeVisible();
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
