import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/background/library-create.ts', import.meta.url))],
  bundle: true, format: 'cjs', write: false,
  alias: { '@shared': fileURLToPath(new URL('../../shared', import.meta.url)) },
});
const protocolBundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/library/protocol.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
});
const protocol = await import(`data:text/javascript;base64,${Buffer.from(protocolBundle.outputFiles[0].text).toString('base64')}`);
const newUrl = protocol.LIBRARY_NEW_URL;
const backendUrl = 'http://localhost:8787';
const source = { id: 'extension-id', frameId: 0, url: `${backendUrl}/aliexpress/library`, tab: { id: 1, url: `${backendUrl}/aliexpress/library` } };
const baseJob = () => ({
  id: 'job-fixture-1', materialId: 'material-1', materialVersion: 1, status: 'queued', step: 'queued',
  material: { id: 'material-1', title: 'Ocean Test Tee', description: 'Local fixture only', images: ['/api/aliexpress/library/images/abc123.webp'], version: 1, imageReview: 'approved' },
  config: { fields: [{ id: 'targetShop', enabled: true, value: 'Fixture shop' }] },
});

function harness(options = {}) {
  let job = { ...baseJob(), ...options.job };
  const data = { [protocol.LIBRARY_STORAGE_KEY]: options.seed || null };
  const listeners = [], requests = [], messages = [], created = [], reports = [];
  const tabs = new Map([[70, { id: 70, url: `${newUrl}?id=1234` }]]);
  const chrome = {
    runtime: { id: 'extension-id', getManifest: () => ({ version: '0.4.0' }), onMessage: { addListener: fn => listeners.push(fn) } },
    storage: { local: {
      get: async () => structuredClone(data),
      set: async patch => Object.assign(data, structuredClone(patch)),
    } },
    tabs: {
      create: async props => { const tab = { id: 99, ...props }; created.push(structuredClone(tab)); tabs.set(99, tab); return tab; },
      get: async id => { if (!tabs.has(id)) throw new Error('标签页已关闭'); return tabs.get(id); },
      sendMessage: async (id, message) => {
        messages.push({ id, message });
        assert.equal(id, 99, '不得操作原有商品标签页');
        if (message.type === 'ERP_LIBRARY_READY') return { ready: true };
        if (message.type === 'ERP_LIBRARY_FILL') {
          if (options.gate) await options.gate;
          if (options.timeoutFill) return new Promise(() => {});
          if (options.switchAfterFill) tabs.get(id).url = `${newUrl}?id=9999`;
          if (options.switchToExternal) tabs.get(id).url = 'https://outside.example/';
          return { ok: true, report: { complete: !options.partial, issues: options.partial ? ['图片未完成'] : [] } };
        }
        if (message.type === 'ERP_LIBRARY_VERIFY') return options.verifyFailure || options.switchToExternal
          ? { ok: false, error: '主图顺序已改变或新建页已切换' } : { ok: true };
        if (message.type === 'ERP_LIBRARY_CANCEL') return { ok: true };
        if (message.type === 'ERP_LIBRARY_SAVE') {
          if (options.timeoutSave) return new Promise(() => {});
          if (options.saveFailure) return { ok: false, error: 'ERP 没有返回成功回执' };
          tabs.get(id).url = `${newUrl}?id=5678`;
          return { ok: true, saved: true, editorUrl: tabs.get(id).url, remoteId: options.wrongId ? '9999' : '5678' };
        }
        throw new Error(`未知消息 ${message.type}`);
      },
    },
  };
  const fetch = async (urlValue, init = {}) => {
    const url = new URL(urlValue);
    requests.push({ url: url.href, method: init.method || 'GET', body: init.body && JSON.parse(init.body) });
    if (options.offline) throw new Error('本机服务暂不可用');
    if (url.pathname.includes('/images/')) {
      assert.equal(url.searchParams.get('format'), 'jpeg', '本机WebP必须实际转换后下载');
      return new Response(options.badImage ? 'bad' : new Uint8Array([255, 216, 255]), { headers: { 'Content-Type': options.badImage ? 'image/webp' : 'image/jpeg' } });
    }
    if (url.pathname.endsWith('/claim')) {
      if (job.status !== 'queued') return Response.json({ error: '任务已被接收' }, { status: 409 });
      job.status = 'running'; return Response.json(job);
    }
    if (url.pathname.endsWith('/validate')) {
      const calls = requests.filter(request => request.url.endsWith('/validate')).length;
      if (options.riskBeforeSave && calls > 1) return Response.json({ error: '品牌风险状态发生变化' }, { status: 409 });
      return Response.json(job);
    }
    if (url.pathname.endsWith('/report')) {
      const body = JSON.parse(init.body); reports.push(body);
      if (body.editorUrl && new URL(body.editorUrl).origin !== 'https://erp2.cnfth.com') return Response.json({ error: '无效编辑器地址' }, { status: 400 });
      if (['succeeded', 'failed', 'uncertain'].includes(job.status) && job.status !== body.status) return Response.json({ error: '终态任务不可改写' }, { status: 409 });
      Object.assign(job, body);
      if (options.loseSuccessAck && body.status === 'succeeded') throw new Error('报告响应丢失');
      return Response.json(job);
    }
    return Response.json(job);
  };
  vm.runInNewContext(bundle.outputFiles[0].text, {
    chrome, fetch, URL, URLSearchParams, AbortSignal, Uint8Array, Blob, btoa, crypto: webcrypto, structuredClone,
    setTimeout: (fn, ms) => setTimeout(fn, ms >= 45000 ? 40 : 1), clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
  });
  const send = (message, sender = source) => new Promise(resolve => {
    for (const listener of listeners) listener(message, sender, resolve);
  });
  const until = async predicate => {
    for (let i = 0; i < 600; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 1)); }
    assert.fail(`等待超时：${JSON.stringify({ job, reports, data })}`);
  };
  return { send, until, messages, requests, created, reports, tabs, data, job: () => job };
}

test('bridge只接受精确配置的本机origin与同主机5173端口', () => {
  for (const origin of ['http://localhost:8787', 'http://localhost:5173/path']) assert.equal(protocol.isLibraryWorkbenchOrigin(origin, backendUrl), true);
  for (const origin of ['https://evil.example', 'http://localhost:9999', 'http://127.0.0.1:8787', 'http://localhost.evil:8787', 'http://user@localhost:8787']) {
    assert.equal(protocol.isLibraryWorkbenchOrigin(origin, backendUrl), false, origin);
  }
  assert.equal(protocol.isLibraryWorkbenchOrigin('https://remote.example', 'https://remote.example'), false);
});

test('素材新建严格区分无id新建页与已有商品页', () => {
  assert.equal(protocol.isLibraryNewUrl(newUrl), true);
  for (const url of [`${newUrl}?id=123`, `${newUrl}?id=`, 'https://evil.example/#/product/aliexpress/add']) assert.equal(protocol.isLibraryNewUrl(url), false);
  assert.deepEqual(protocol.savedLibraryIdentity(`${newUrl}?id=5678`), { editorUrl: `${newUrl}?id=5678`, remoteId: '5678' });
  assert.equal(protocol.savedLibraryIdentity(newUrl), null);
});

test('完整fixture：原子领取→本地图JPEG转换→独立新建→填写→重验→保存回执及ID', async () => {
  const h = harness();
  assert.equal((await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1', material: { title: '恶意页面payload' } })).ok, true);
  await h.until(() => h.data[protocol.LIBRARY_STORAGE_KEY]?.stage === 'finished');
  assert.equal(h.job().status, 'succeeded');
  assert.equal(h.job().remoteId, '5678');
  assert.equal(h.created.length, 1);
  assert.equal(h.created[0].url, newUrl);
  assert.equal(h.tabs.get(70).url, `${newUrl}?id=1234`);
  const fill = h.messages.find(({ message }) => message.type === 'ERP_LIBRARY_FILL').message;
  assert.equal(fill.job.material.title, 'Ocean Test Tee', '只能采用后端快照');
  assert.equal(fill.images[0].type, 'image/jpeg');
  assert.equal(h.requests.filter(request => request.url.endsWith('/validate')).length, 2);
  assert.ok(h.messages.every(({ message }) => !/PUBLISH/.test(message.type)));
});

test('重复CREATE只处理同一任务一次，完成后不重复创建', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const h = harness({ gate });
  await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
  await h.until(() => h.messages.some(({ message }) => message.type === 'ERP_LIBRARY_FILL'));
  assert.equal((await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' })).ok, true);
  release();
  await h.until(() => h.data[protocol.LIBRARY_STORAGE_KEY]?.stage === 'finished');
  await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
  assert.equal(h.created.length, 1);
  assert.equal(h.messages.filter(({ message }) => message.type === 'ERP_LIBRARY_SAVE').length, 1);
});

test('远端网页、iframe及其它扩展不能触发任务', async () => {
  for (const change of [
    { url: 'https://evil.example', tab: { id: 1, url: 'https://evil.example' } },
    { frameId: 1 }, { id: 'another-extension' },
  ]) {
    const h = harness();
    assert.equal((await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' }, { ...source, ...change })).ok, false);
    assert.equal(h.requests.length, 0); assert.equal(h.created.length, 0);
  }
});

test('缺少目标店铺在领取前拒绝，不猜默认店铺', async () => {
  const h = harness({ job: { config: { fields: [] } } });
  assert.match((await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' })).error, /目标店铺/);
  assert.equal(h.job().status, 'queued'); assert.equal(h.created.length, 0);
});

test('填写不全、保存前风险变化或图片核查失败都不点击保存', async t => {
  for (const options of [{ partial: true }, { riskBeforeSave: true }, { verifyFailure: true }, { badImage: true }]) {
    await t.test(JSON.stringify(options), async () => {
      const h = harness(options);
      await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
      await h.until(() => h.data[protocol.LIBRARY_STORAGE_KEY]?.stage === 'finished');
      assert.equal(h.job().status, 'failed');
      assert.equal(h.messages.some(({ message }) => message.type === 'ERP_LIBRARY_SAVE'), false);
    });
  }
});

test('保存超时、没有明确回执或回执ID不符一律uncertain，不自动重试', async t => {
  for (const options of [{ timeoutSave: true }, { saveFailure: true }, { wrongId: true }]) {
    await t.test(JSON.stringify(options), async () => {
      const h = harness(options);
      await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
      await h.until(() => h.data[protocol.LIBRARY_STORAGE_KEY]?.stage === 'finished');
      assert.equal(h.job().status, 'uncertain');
      await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
      assert.equal(h.created.length, 1);
      assert.equal(h.messages.filter(({ message }) => message.type === 'ERP_LIBRARY_SAVE').length, 1);
    });
  }
});

test('插件重启只上报中断，不重开或重填半成品', async () => {
  const h = harness({ job: { status: 'running' }, seed: {
    jobId: 'job-fixture-1', backendUrl, token: 'previous-token', tabId: 99, stage: 'saving',
  } });
  await h.until(() => h.data[protocol.LIBRARY_STORAGE_KEY]?.stage === 'finished');
  assert.equal(h.job().status, 'uncertain');
  assert.equal(h.created.length, 0); assert.equal(h.messages.length, 0);
});

test('远端成功已入库但本机回执丢失，重启读取终态后解除本地中断标记', async () => {
  const h = harness({ job: { status: 'succeeded' }, seed: {
    jobId: 'job-fixture-1', backendUrl, token: 'previous-token', tabId: 99, stage: 'saving',
  } });
  await h.until(() => h.data[protocol.LIBRARY_STORAGE_KEY]?.stage === 'finished');
  assert.equal(h.job().status, 'succeeded');
  assert.equal(h.reports.length, 0); assert.equal(h.created.length, 0);
});

test('同一worker丢失成功回执后，下一次PING重读后端终态解除标记且不重建', async () => {
  const h = harness({ loseSuccessAck: true });
  await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
  await h.until(() => h.reports.some(report => report.status === 'uncertain'));
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(h.job().status, 'succeeded');
  assert.equal(h.data[protocol.LIBRARY_STORAGE_KEY].stage, 'saving');
  assert.equal((await h.send({ type: 'ERP_LIBRARY_PING' })).ok, true);
  assert.equal(h.data[protocol.LIBRARY_STORAGE_KEY].stage, 'finished');
  await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
  assert.equal(h.created.length, 1);
  assert.equal(h.messages.filter(({ message }) => message.type === 'ERP_LIBRARY_SAVE').length, 1);
});

test('中断恢复时服务离线会保留标记，服务恢复后下一次CREATE可完成核对', async () => {
  const options = { offline: true, job: { status: 'running' }, seed: {
    jobId: 'job-fixture-1', backendUrl, token: 'previous-token', tabId: 99, stage: 'saving',
  } };
  const h = harness(options);
  assert.equal((await h.send({ type: 'ERP_LIBRARY_PING' })).ok, true);
  assert.equal(h.data[protocol.LIBRARY_STORAGE_KEY].stage, 'saving');
  options.offline = false;
  assert.equal((await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' })).ok, true);
  assert.equal(h.data[protocol.LIBRARY_STORAGE_KEY].stage, 'finished');
  assert.equal(h.job().status, 'uncertain'); assert.equal(h.created.length, 0);
});

test('新建页被切到外站仍能上报failed，不向服务端提交非法编辑器URL', async () => {
  const h = harness({ switchToExternal: true });
  await h.send({ type: 'ERP_LIBRARY_CREATE', jobId: 'job-fixture-1' });
  await h.until(() => h.data[protocol.LIBRARY_STORAGE_KEY]?.stage === 'finished');
  assert.equal(h.job().status, 'failed');
  assert.equal(h.reports.at(-1).editorUrl, undefined);
  assert.equal(h.messages.some(({ message }) => message.type === 'ERP_LIBRARY_SAVE'), false);
});
