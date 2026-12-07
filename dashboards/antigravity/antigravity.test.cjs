/**
 * [INPUT]: depends on ../../test-utils/metrixbar-assert.cjs, node:fs, node:os, node:path, node:child_process, node:vm, node:assert/strict, antigravity.bar, and statusline_bridge.sh
 * [OUTPUT]: 无导出，直接执行 AGY Quota v2.0.0 纯本地看板离线契约与桥接脚本安全约束测试并以退出码反馈结果
 * [POS]: dashboards/antigravity 的离线回归验证入口（15 项离线契约检查），覆盖零网络/零凭据安全约束、statusLine JSON 解析、Pace Marker（轨道刻度 + ⇡/⇣ 偏差 + 耗尽预测）、实时输出 tok/s 测算、上下文窗口、SQLite 趋势、多表面严格契约及 statusline_bridge.sh 原子写入与回环守卫
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {
  extractBarScript,
  flatten,
  textOf,
  validatePanelTree,
  validateWidgetTree,
  validateTrayContent,
  validateViewContract,
} = require('../../test-utils/metrixbar-assert.cjs');

const { rawXml, script: source } = extractBarScript(path.join(__dirname, 'antigravity.bar'));

const H5 = 5 * 3600e3;
const D7 = 7 * 86400e3;

function makeStatusPayload(nowMs, overrides = {}) {
  const base = {
    conversation_id: 'conv-alpha',
    session_id: 'conv-alpha',
    version: '1.5.25',
    product: 'antigravity',
    plan_tier: 'Google AI Pro',
    email: 'dev@example.invalid',
    agent_state: 'idle',
    model: {
      id: 'Gemini 4 Neon (XHigh)',
      display_name: 'Gemini 4 Neon (XHigh)',
      effort: 'xhigh',
    },
    workspace: {
      current_dir: '/Users/dev/project',
      project_dir: '/Users/dev/project',
    },
    context_window: {
      total_input_tokens: 88244,
      total_output_tokens: 61074,
      context_window_size: 1048576,
      used_percentage: 14.24,
      remaining_percentage: 85.76,
      current_usage: {
        input_tokens: 6338,
        output_tokens: 346,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 36000,
      },
    },
    exceeds_200k_tokens: false,
    cost: {
      total_usd: 0.4213,
      subagent_usd: 0,
      estimated: false,
    },
    quota: {
      // 44% elapsed (2h 12m elapsed, 2h 48m left), 72% remaining -> 28% used vs 44% elapsed => ⇣16% headroom
      'gemini-5h': {
        remaining_fraction: 0.72,
        reset_time: new Date(nowMs + Math.round(H5 * 0.56)).toISOString(),
        reset_in_seconds: Math.round((H5 * 0.56) / 1000),
      },
      // 76% elapsed (1d 16h left), 21% remaining -> 79% used vs 76% elapsed => ⇡3% fast burn
      'gemini-weekly': {
        remaining_fraction: 0.21,
        reset_time: new Date(nowMs + Math.round(D7 * 0.24)).toISOString(),
        reset_in_seconds: Math.round((D7 * 0.24) / 1000),
      },
      // Disabled 3p-5h with epoch reset_time (real agy 1.5.20 shape)
      '3p-5h': {
        remaining_fraction: 1,
        reset_time: '1970-01-01T00:00:00.000Z',
        reset_in_seconds: 0,
        disabled: true,
      },
      // Active 3p-weekly
      '3p-weekly': {
        remaining_fraction: 0.55,
        reset_time: new Date(nowMs + Math.round(D7 * 0.5)).toISOString(),
        reset_in_seconds: Math.round((D7 * 0.5) / 1000),
      },
    },
  };
  return {
    ...base,
    ...overrides,
    context_window: overrides.context_window === null ? null : { ...base.context_window, ...(overrides.context_window || {}) },
    quota: overrides.quota !== undefined ? overrides.quota : base.quota,
  };
}

function createMockSqlite(seed = []) {
  const rows = seed.map(r => ({ ...r }));
  return {
    rows,
    prepare(sql) {
      const exec = (params = []) => {
        const s = sql.trim();
        if (s.startsWith('CREATE TABLE')) return { run: async () => ({}) };
        if (s.startsWith('INSERT OR REPLACE INTO samples')) {
          const [acct, bucket, cycle, ts, left_pct] = params;
          const idx = rows.findIndex(r => r.acct === acct && r.bucket === bucket && r.ts === ts);
          if (idx >= 0) rows.splice(idx, 1);
          rows.push({ acct, bucket, cycle, ts, left_pct });
          return { run: async () => ({}) };
        }
        if (s.startsWith('DELETE FROM samples WHERE ts < ?')) {
          const [cutoff] = params;
          for (let i = rows.length - 1; i >= 0; i--) if (rows[i].ts < cutoff) rows.splice(i, 1);
          return { run: async () => ({}) };
        }
        if (s.startsWith('SELECT cycle, left_pct FROM samples')) {
          const [acct, bucket] = params;
          const hit = rows.filter(r => r.acct === acct && r.bucket === bucket).sort((a, b) => b.ts - a.ts)[0] || null;
          return { first: async () => (hit ? { cycle: hit.cycle, left_pct: hit.left_pct } : null) };
        }
        if (s.startsWith('SELECT ts, left_pct FROM samples')) {
          const [acct, bucket, cycle] = params;
          const results = rows.filter(r => r.acct === acct && r.bucket === bucket && r.cycle === cycle).sort((a, b) => a.ts - b.ts).map(r => ({ ts: r.ts, left_pct: r.left_pct }));
          return { all: async () => ({ results }) };
        }
        if (s.startsWith('SELECT cycle, MIN(left_pct) AS left_pct FROM samples')) {
          const [acct, bucket, maxCycle, limit] = params;
          const byCycle = new Map();
          for (const r of rows) {
            if (r.acct === acct && r.bucket === bucket && r.cycle > 0 && r.cycle < maxCycle) {
              const prev = byCycle.get(r.cycle);
              if (prev === undefined || r.left_pct < prev) byCycle.set(r.cycle, r.left_pct);
            }
          }
          const results = [...byCycle.entries()].sort((a, b) => b[0] - a[0]).slice(0, limit).map(([cycle, left_pct]) => ({ cycle, left_pct }));
          return { all: async () => ({ results }) };
        }
        throw new Error(`Unexpected SQL in mock sqlite: ${sql}`);
      };
      return { run: () => exec([]).run(), bind: (...params) => exec(params) };
    },
  };
}

function setup(options = {}) {
  const copied = [];
  const toasts = [];
  const readPaths = [];
  const storage = new Map();
  const mockDb = options.sqlite ? createMockSqlite(options.sqliteSeed || []) : null;
  let currentNow = options.nowMs || Date.now();
  let fileText = options.fileText !== undefined
    ? options.fileText
    : JSON.stringify(makeStatusPayload(currentNow, options.payloadOverrides));
  let fileMtime = options.fileMtime !== undefined ? options.fileMtime : currentNow;
  let readError = options.readError || null;

  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(currentNow);
      else super(...args);
    }
    static now() { return currentNow; }
  }

  const context = vm.createContext({
    Map, Set, JSON, Promise, Math, Number, String, Array, Object, Error,
    Date: FakeDate,
    Blob: class FakeBlob { constructor(parts) { this.parts = parts; } },
    ClipboardItem: class FakeClipboardItem { constructor(map) { this.map = map; } },
    navigator: {
      languages: options.languages || ['zh-CN', 'en-US'],
      clipboard: {
        write: async items => {
          const textBlob = items[0] && items[0].map && items[0].map['text/plain'];
          copied.push(textBlob ? textBlob.parts.join('') : '');
        },
      },
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    // Strictly forbid any network fetch calls!
    fetch: async () => { throw new Error('FORBIDDEN: network fetch must never be called'); },
    $metrix: {
      platform: options.platform || 'darwin',
      readCredential: async () => { throw new Error('FORBIDDEN: readCredential must never be called'); },
      secret: () => { throw new Error('FORBIDDEN: secret must never be called'); },
      readFile: async p => {
        readPaths.push(p);
        if (readError) throw readError;
        return fileText;
      },
      files: options.disableStat ? undefined : {
        stat: async () => ({ size: Buffer.byteLength(String(fileText || '')), mtime: fileMtime, identity: null }),
      },
      caniuse: async cap => (
        typeof options.caniuse === 'function'
          ? Boolean(options.caniuse(cap))
          : (options.caniuse && Object.prototype.hasOwnProperty.call(options.caniuse, cap)
            ? Boolean(options.caniuse[cap])
            : (cap === 'sqlite' ? Boolean(mockDb) : false))
      ),
      sqlite: mockDb ? { open: async () => mockDb } : undefined,
      outputs: () => ({ tray: true, panel: true, notch: options.notchState || 'compact', widget: { known: true, families: ['small', 'medium', 'large'] } }),
      invalidate: () => {},
      toast: msg => toasts.push(msg),
    },
    console,
  });

  vm.runInContext(source.replace('export default {', 'globalThis.dashboard = {'), context);
  const env = {
    inputs: {
      statusFile: '',
      zeroFiveHourWhenWeeklyEmpty: false,
      showDisabledBuckets: false,
      notchActivity: true,
      lowQuotaThreshold: 20,
      notchForecastAlert: true,
      richTray: true,
      trayShowSpeed: true,
      ...(options.inputs || {}),
    },
    viewport: { width: 420, height: 620 },
  };
  return {
    context, env, copied, toasts, readPaths,
    setNow: ms => { currentNow = ms; },
    setFile: (objOrText, mtimeMs) => {
      readError = null;
      fileText = typeof objOrText === 'string' ? objOrText : JSON.stringify(objOrText);
      if (mtimeMs !== undefined) fileMtime = mtimeMs;
    },
    setReadError: err => { readError = err; },
    run: (reason = 'interval') => context.dashboard.scheduled({ ...env, reason }),
    event: (name, payload) => context.dashboard.event(name, payload),
    render: () => context.dashboard.render(env),
    call: expr => vm.runInContext(expr, context),
  };
}

(async () => {
  // 1. Strict Zero-OAuth / Zero-Network XML & Source Security Contract
  assert(rawXml.includes('id="antigravity"'), 'root id must remain antigravity for in-place instance update');
  assert(rawXml.includes('title="AGY Quota"'), 'title must be AGY Quota');
  assert(rawXml.includes('version="2.0.0"'), 'version must be 2.0.0');
  assert(rawXml.includes('refresh="30s"'), 'local file refresh interval must be 30s');
  assert(rawXml.includes('<file path="~/.gemini/antigravity-cli/latest_status.json" />'), 'must declare latest_status.json file permission');
  assert(!rawXml.includes('<network'), 'STRICT: must never declare <network> permission');
  assert(!rawXml.includes('<credential'), 'STRICT: must never declare <credential> permission');
  assert(!/oauth|googleapis\.com|readCredential|cloudflare:sockets|\bfetch\s*\(/i.test(rawXml), 'STRICT: must contain zero OAuth/Google/network code');

  // 2. Core local statusLine JSON parsing (.quota + .context_window + HeroDualRings 5H & 7D)
  const t0 = Date.parse('2026-12-07T10:00:00.000Z');
  const s = setup({ nowMs: t0, notchState: 'expanded' });
  await s.run('initial');
  assert.deepEqual(s.readPaths, ['~/.gemini/antigravity-cli/latest_status.json']);
  const view = s.render();
  validateViewContract(view, { requireWidget: true, requireNotch: true });
  assert.equal(view.panel.props.preferredWidth, 420);
  assert.equal(view.tray.error, '');
  assert(view.tray.title.includes('21%'), 'tightest active Gemini bucket (21%) must appear in tray.title');
  assert(view.tray.title.includes('⇡3%'), 'pace delta ⇡3% must appear in tray.title');
  const panelJson = JSON.stringify(view.panel);
  assert(panelJson.includes('AGY Quota') && panelJson.includes('AI Pro'));
  assert(panelJson.includes('Gemini 4 Neon (XHigh)'));
  assert(panelJson.includes('72%') && panelJson.includes('21%') && panelJson.includes('55%'));
  assert(panelJson.includes('⇣16%') && panelJson.includes('⇡3%'), 'panel must show agy-powerline style ⇣/⇡ pace deltas');
  assert(panelJson.includes('14.2%') && panelJson.includes('149.3K / 1.0M') && panelJson.includes('缓存 85%'));
  assert(panelJson.includes('$0.42'));
  assert(!panelJson.includes('已停用'), 'disabled 3p-5h bucket must be hidden by default');

  const heroGrid = flatten(view.panel).find(n => n.props && n.props.key === 'hero-rings');
  const heroRings = flatten(heroGrid).filter(n => n.props && String(n.props.key || '').startsWith('ring-'));
  assert.deepEqual(heroRings.map(r => r.props.key), ['ring-gemini-5h', 'ring-gemini-weekly'], 'HeroDualRings must pair active model family 5H & 7D');

  // 3. PaceBar renders vertical Pace Marker ticks on timed buckets & expanded notch
  const panelTicks = flatten(view.panel).filter(
    n => n.type === 'Box' && n.props.absolute === true && n.props.width === 2 && n.props.height === 10 && typeof n.props.leftPercent === 'number'
  );
  assert.equal(panelTicks.length, 3, '3 active timed buckets must each render a Pace Marker tick');
  assert.equal(panelTicks[0].props.leftPercent, 56, 'gemini-5h paceLeftPct must sit at 56%');
  assert.equal(panelTicks[1].props.leftPercent, 24, 'gemini-weekly paceLeftPct must sit at 24%');
  const notchTicks = flatten(view.notch.expanded).filter(
    n => n.type === 'Box' && n.props.absolute === true && n.props.width === 2 && n.props.height === 10 && typeof n.props.leftPercent === 'number'
  );
  assert(notchTicks.length >= 2, 'expanded notch must render Pace Marker ticks');

  // 4. Live Output Speed (x tokens/s): streaming increments, end-of-turn jump, unchanged poll stability, conversation reset
  const sp = setup({
    nowMs: t0,
    payloadOverrides: {
      agent_state: 'idle',
      context_window: { total_output_tokens: 1000, current_usage: { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    },
  });
  await sp.run('initial');
  assert.equal(sp.call('snapshot.speed.currentTps'), null, 'first idle snapshot has no prior timing baseline yet');

  // Transition idle -> working (starts burst clock at t0 + 10s)
  sp.setNow(t0 + 10000);
  sp.setFile(makeStatusPayload(t0 + 10000, {
    agent_state: 'working',
    context_window: { total_output_tokens: 1000 },
  }), t0 + 10000);
  await sp.run('manual');
  assert.equal(sp.call('snapshot.speed.live'), true);

  // Mid-stream update: +130 tokens in 2.0s => 65.0 tok/s
  sp.setNow(t0 + 12000);
  sp.setFile(makeStatusPayload(t0 + 12000, {
    agent_state: 'working',
    context_window: { total_output_tokens: 1130 },
  }), t0 + 12000);
  await sp.run('manual');
  assert.equal(sp.call('snapshot.speed.currentTps'), 65);
  assert.equal(sp.call('snapshot.speed.live'), true);
  assert(sp.render().tray.title.includes('65t/s'), 'live working state must show compact tok/s in tray.title');

  // Second streaming tick: +150 tokens in next 2.0s => 280 / 4.0s = 70.0 tok/s, peak = 70
  sp.setNow(t0 + 14000);
  sp.setFile(makeStatusPayload(t0 + 14000, {
    agent_state: 'working',
    context_window: { total_output_tokens: 1280 },
  }), t0 + 14000);
  await sp.run('manual');
  assert.equal(sp.call('snapshot.speed.currentTps'), 70);
  assert.equal(sp.call('snapshot.speed.peakTps'), 70);
  const speedCard = flatten(sp.render().panel).find(n => n.props && n.props.key === 'speed-card');
  assert(textOf(speedCard).includes('70.0 tok/s'), 'speed card must display 70.0 tok/s');
  assert(flatten(speedCard).some(n => n.type === 'Chart' && n.props.type === 'area'), 'speed card must render mini sparkline after >= 2 samples');

  // Turn finishes -> idle (+60 tokens in 1.0s => 340 / 5.0s = 68.0 tok/s, live becomes false, peak remains 70)
  sp.setNow(t0 + 15000);
  sp.setFile(makeStatusPayload(t0 + 15000, {
    agent_state: 'idle',
    context_window: { total_output_tokens: 1340 },
  }), t0 + 15000);
  await sp.run('manual');
  assert.equal(sp.call('snapshot.speed.currentTps'), 68);
  assert.equal(sp.call('snapshot.speed.peakTps'), 70);
  assert.equal(sp.call('snapshot.speed.live'), false);

  // Periodic 30s poll on unchanged file (even without files.stat): must preserve 68.0 tok/s cleanly
  sp.setNow(t0 + 45000);
  await sp.run('interval');
  assert.equal(sp.call('snapshot.speed.currentTps'), 68);
  assert.equal(sp.call('snapshot.speed.live'), false);

  // Conversation switch resets peak & baseline cleanly without producing bogus speed
  sp.setNow(t0 + 46000);
  sp.setFile(makeStatusPayload(t0 + 46000, {
    conversation_id: 'conv-beta',
    session_id: 'conv-beta',
    agent_state: 'idle',
    context_window: { total_output_tokens: 50 },
  }), t0 + 46000);
  await sp.run('manual');
  assert.equal(sp.call('snapshot.speed.peakTps'), null, 'new conversation must reset peakTps');
  assert.equal(sp.call('snapshot.speed.currentTps'), 68, 'new idle conversation retains last measured speed cleanly');

  // 5. Single end-of-turn jump (non-streaming agy tick pattern: working -> idle with delta)
  const jump = setup({
    nowMs: t0,
    disableStat: true,
    payloadOverrides: { agent_state: 'working', context_window: { total_output_tokens: 500 } },
  });
  await jump.run('initial');
  jump.setNow(t0 + 4000);
  jump.setFile(makeStatusPayload(t0 + 4000, { agent_state: 'idle', context_window: { total_output_tokens: 740 } }));
  await jump.run('manual');
  assert.equal(jump.call('snapshot.speed.currentTps'), 60, 'non-streaming 240 tok / 4s jump must measure 60.0 tok/s without files.stat');
  // Unchanged file on subsequent 30s poll without files.stat must not drift fileMs
  const savedFileMs = jump.call('snapshot.fileMs');
  jump.setNow(t0 + 34000);
  await jump.run('interval');
  assert.equal(jump.call('snapshot.fileMs'), savedFileMs, 'unchanged file without files.stat must preserve original fileMs');

  // 6. reset_in_seconds fallback anchored to file mtime & epoch reset_time ignored
  const fallbackReset = setup({
    nowMs: t0 + 60000,
    fileMtime: t0,
    payloadOverrides: {
      quota: {
        'gemini-5h': { remaining_fraction: 0.8, reset_time: '1970-01-01T00:00:00.000Z', reset_in_seconds: 3600 },
      },
    },
  });
  await fallbackReset.run('initial');
  assert.equal(fallbackReset.call('snapshot.buckets[0].resetMs'), t0 + 3600e3, 'reset_in_seconds must anchor to fileMtime, not Date.now()');

  // 7. zeroFiveHourWhenWeeklyEmpty & showDisabledBuckets toggles (agy-powerline parity)
  const depleted7d = setup({
    nowMs: t0,
    inputs: { zeroFiveHourWhenWeeklyEmpty: true },
    payloadOverrides: {
      quota: {
        '3p-5h': { remaining_fraction: 1, reset_time: '1970-01-01T00:00:00.000Z', reset_in_seconds: 0, disabled: true },
        '3p-weekly': { remaining_fraction: 0, reset_time: new Date(t0 + D7 * 0.5).toISOString(), reset_in_seconds: Math.round(D7 * 0.5 / 1000) },
      },
    },
  });
  await depleted7d.run('initial');
  const b3p5h = depleted7d.call('snapshot.buckets.find(b => b.id === "3p-5h")');
  assert(b3p5h && b3p5h.leftPct === 0 && !b3p5h.disabled, 'zeroFiveHourWhenWeeklyEmpty must zero paired disabled 5h bucket');

  const showDisabled = setup({ nowMs: t0, inputs: { showDisabledBuckets: true } });
  await showDisabled.run('initial');
  assert(JSON.stringify(showDisabled.render().panel).includes('已停用'), 'showDisabledBuckets=true must display disabled bucket');

  // 8. Context >200K danger badge & copy summary action
  const highCtx = setup({
    nowMs: t0,
    payloadOverrides: {
      exceeds_200k_tokens: true,
      context_window: { used_percentage: 91.2, context_window_size: 1048576 },
    },
  });
  await highCtx.run('initial');
  const highCtxCard = flatten(highCtx.render().panel).find(n => n.props && n.props.key === 'context-card');
  assert(textOf(highCtxCard).includes('>200K') && textOf(highCtxCard).includes('91.2%'));
  await highCtx.call('copyText(buildSummaryText())');
  assert(highCtx.copied[0].includes('Gemini · 5H 72% ⇣16%') && highCtx.copied[0].includes('Ctx 91.2%'));

  // 9. Interactive Hero Ring / Bucket Row / Trend Segmented switching
  const trendSegBefore = flatten(view.panel).find(n => n.type === 'Segmented' && n.props.key === 'trend-bucket');
  assert.equal(trendSegBefore.props.value, 'gemini-5h');
  heroRings[1].props.onClick();
  assert.equal(s.call('trendKey'), 'gemini-weekly');
  const afterRing = s.render();
  const row3p = flatten(afterRing.panel).find(n => n.props && n.props.key === 'b-3p-weekly');
  row3p.props.onClick();
  assert.equal(s.call('trendKey'), '3p-weekly');
  const trendSegAfter = flatten(s.render().panel).find(n => n.type === 'Segmented' && n.props.key === 'trend-bucket');
  assert.equal(trendSegAfter.props.value, '3p-weekly');
  trendSegAfter.props.onChange('gemini-5h');
  assert.equal(s.call('trendKey'), 'gemini-5h');

  // 10. Waiting (missing file) & corrupt JSON error recovery (preserves last tray.title)
  const missing = setup({ nowMs: t0, readError: new Error('ENOENT: no such file') });
  await missing.run('initial');
  const missView = missing.render();
  validateViewContract(missView, { requireWidget: true, requireNotch: true });
  assert.equal(missView.tray.error, '', 'missing file before first agy run is a clean waiting state, not a hard tray error');
  assert(JSON.stringify(missView.panel).includes('等待 agy 写入状态快照'));

  s.setFile('{broken-json');
  await s.run('manual');
  const corruptView = s.render();
  assert(corruptView.tray.title.includes('21%'), 'corrupt JSON must preserve last successful tray.title');
  assert(corruptView.tray.error.includes('不是有效的 JSON'));

  // 11. SQLite history, PastCyclesChart & weekly 6h short-burst forecast smoothing
  const weekly6dMs = t0 + 6 * 86400e3;
  const weeklyCycle = Math.round(weekly6dMs);
  const withDb = setup({
    nowMs: t0,
    sqlite: true,
    sqliteSeed: [
      { acct: 'dev@example.invalid', bucket: 'bucket:gemini-weekly', cycle: weeklyCycle - 2 * D7, ts: weeklyCycle - 2 * D7 - 600e3, left_pct: 40 },
      { acct: 'dev@example.invalid', bucket: 'bucket:gemini-weekly', cycle: weeklyCycle - D7, ts: weeklyCycle - D7 - 600e3, left_pct: 15 },
      { acct: 'dev@example.invalid', bucket: 'bucket:gemini-weekly', cycle: weeklyCycle, ts: t0 - 45 * 60e3, left_pct: 95 },
    ],
    payloadOverrides: {
      quota: {
        'gemini-weekly': { remaining_fraction: 0.89, reset_time: new Date(weekly6dMs).toISOString(), reset_in_seconds: 6 * 86400 },
      },
    },
  });
  await withDb.run('initial');
  const dbTrends = withDb.call('trends["bucket:gemini-weekly"]');
  assert.deepEqual(Array.from(dbTrends.past.map(p => p.left_pct)), [40, 15]);
  assert.equal(withDb.call('forecastBucket(snapshot.buckets[0]).runsOutMs'), null, '45m short burst (< 6h minAge) on ahead-of-pace 7d bucket must not false-alarm');
  const dbBar = flatten(withDb.render().panel).find(n => n.type === 'Chart' && n.props.type === 'bar');
  assert(dbBar && dbBar.props.series[0].points.length === 2);

  // 12. Fresh window (< 10m elapsed) suppresses premature stateless run-out forecast
  const freshWin = setup({
    nowMs: t0,
    payloadOverrides: {
      quota: {
        'gemini-5h': { remaining_fraction: 0.96, reset_time: new Date(t0 + H5 - 300e3).toISOString(), reset_in_seconds: (H5 - 300e3) / 1000 },
      },
    },
  });
  await freshWin.run('initial');
  assert.equal(freshWin.call('forecastBucket(snapshot.buckets[0]).runsOutMs'), null, 'first 10m of a fresh window must suppress premature forecast');

  // 13. Native richTray (tray.content) with 5H/7D + Pace Delta + tok/s, with & without icon cap, and off toggle
  const richOn = setup({
    nowMs: t0,
    inputs: { richTray: true, trayShowSpeed: true },
    caniuse: { 'render.tray.content': true, 'render.tray.content.icon': true },
    payloadOverrides: { agent_state: 'working', context_window: { total_output_tokens: 100 } },
  });
  await richOn.run('initial');
  richOn.setNow(t0 + 2000);
  richOn.setFile(makeStatusPayload(t0 + 2000, { agent_state: 'working', context_window: { total_output_tokens: 228 } }), t0 + 2000);
  await richOn.run('manual');
  const richView = richOn.render();
  validateTrayContent(richView.tray.content, { allowIcon: true }, 'richTray.withIcon');
  validateViewContract(richView, { requireWidget: true, requireNotch: true, allowTrayIcon: true });
  const richTexts = flatten(richView.tray.content).filter(n => n.type === 'Text').map(n => n.props.text);
  assert(richTexts.some(tx => tx.includes('5H') && tx.includes('72%') && tx.includes('⇣16%')), `richTray top row expected 5H 72% ⇣16%, got ${JSON.stringify(richTexts)}`);
  assert(richTexts.some(tx => tx.includes('7D') && tx.includes('21%') && tx.includes('64t/s')), `richTray bottom row expected 7D 21% 64t/s, got ${JSON.stringify(richTexts)}`);

  const richNoIcon = setup({ nowMs: t0, inputs: { richTray: true }, caniuse: { 'render.tray.content': true, 'render.tray.content.icon': false } });
  await richNoIcon.run('initial');
  validateTrayContent(richNoIcon.render().tray.content, { allowIcon: false }, 'richTray.noIcon');
  assert(!flatten(richNoIcon.render().tray.content).some(n => n.type === 'Icon'));

  const richOff = setup({ nowMs: t0, inputs: { richTray: false }, caniuse: { 'render.tray.content': true, 'render.tray.content.icon': true } });
  await richOff.run('initial');
  assert.equal(richOff.render().tray.content, undefined);

  // 14. Multi-surface strict Widget subset & configurable Notch low/pace alerts across macOS & Windows
  const win = setup({ nowMs: t0, platform: 'windows', inputs: { lowQuotaThreshold: 25, notchForecastAlert: false } });
  await win.run('initial');
  const winView = win.render();
  assert(winView.notch.activity && winView.notch.activity.id.includes(':low:'), '21% <= 25% must trigger :low: notch activity');
  for (const [label, v] of [['darwin-loaded', view], ['darwin-rich', richView], ['windows-loaded', winView], ['waiting', missView], ['sqlite', withDb.render()]]) {
    validateViewContract(v, { requireWidget: true, requireNotch: true, allowTrayIcon: label === 'darwin-rich' });
    for (const fam of ['small', 'medium', 'large']) validateWidgetTree(v.widget[fam], `${label}.${fam}`);
  }

  // 15. statusline_bridge.sh security & atomic write contract (zero Google/OAuth, loopback-only, malformed stdin guard)
  const bridgePath = path.join(__dirname, 'statusline_bridge.sh');
  const bridgeSrc = fs.readFileSync(bridgePath, 'utf8');
  assert(!/googleapis\.com|oauth-token|readCredential|security\s+find-generic-password/i.test(bridgeSrc), 'bridge script must never access OAuth files, Keychain, or Google hosts');
  assert(bridgeSrc.includes('http://127.0.0.1:*|http://localhost:*'), 'bridge script must enforce loopback-only Metrix.Bar URL');
  const syntaxRes = spawnSync('bash', ['-n', bridgePath], { encoding: 'utf8' });
  assert.equal(syntaxRes.status, 0, `statusline_bridge.sh syntax error: ${syntaxRes.stderr}`);
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bridge-test-'));
  try {
    const validInput = JSON.stringify({ agent_state: 'working', context_window: { total_output_tokens: 321 }, quota: { 'gemini-5h': { remaining_fraction: 0.88 } } });
    const run1 = spawnSync('bash', [bridgePath], { input: validInput, env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    assert.equal(run1.status, 0);
    const savedPath = path.join(tmpHome, '.gemini', 'antigravity-cli', 'latest_status.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(savedPath, 'utf8')), JSON.parse(validInput));
    const runBad = spawnSync('bash', [bridgePath], { input: 'not-valid-json', env: { ...process.env, HOME: tmpHome }, encoding: 'utf8' });
    assert.equal(runBad.status, 0, 'malformed stdin must still exit 0 so agy never disables statusLine');
    assert.deepEqual(JSON.parse(fs.readFileSync(savedPath, 'utf8')), JSON.parse(validInput), 'malformed stdin must not overwrite previous valid snapshot');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  console.log('PASS: AGY Quota v2.0.0 full offline contract suite (15 checks: zero-OAuth/zero-network security, statusLine .quota & .context_window, 5H/7D HeroDualRings, Pace Marker ticks & ⇡/⇣ deltas, streaming & turn-jump tok/s, SQLite trend & smoothing, richTray, Notch, strict Widget subset & statusline_bridge.sh)');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
