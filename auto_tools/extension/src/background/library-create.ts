import type { LibraryCreateJob } from '@shared/aliexpress-library';
import { getConfig } from '../common/config.js';
import {
  LIBRARY_NEW_URL, LIBRARY_STORAGE_KEY, isLibraryNewUrl, isLibraryWorkbenchOrigin,
  savedLibraryIdentity, targetLibraryShop, validLibraryJobId,
} from '../library/protocol.js';
import type { LibraryImageFile, LibraryLocalRun, LibraryMessage } from '../library/protocol.js';

let localRun: LibraryLocalRun | null = null;
let accepting = false;
let working = false;
let recovering: Promise<void> | null = null;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function api<T>(backendUrl: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${backendUrl.replace(/\/$/, '')}/api/aliexpress/library${path}`, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error || detail?.message || `素材库服务请求失败 (${response.status})`);
  }
  return response.json() as Promise<T>;
}

async function persist(): Promise<void> {
  await chrome.storage.local.set({ [LIBRARY_STORAGE_KEY]: localRun });
}

// Recovery only reads/reports the prior job. It never repeats any remote-page action.
async function recoverInterrupted(): Promise<void> {
  if (!localRun || localRun.stage === 'finished' || working || accepting) return;
  recovering ??= (async () => {
    const previous = localRun!;
    const current = await api<LibraryCreateJob>(previous.backendUrl, `/jobs/${previous.jobId}`);
    if (current.status === 'queued' || current.status === 'running') {
      await api(previous.backendUrl, `/jobs/${previous.jobId}/report`, {
        status: current.status === 'queued' ? 'failed' : 'uncertain', step: 'interrupted',
        error: '插件运行中断；请核对保留的全球交易助手页面及草稿，确认前不会重新创建商品',
      });
    }
    previous.stage = 'finished';
    await persist();
  })().finally(() => { recovering = null; });
  await recovering;
}

// An interrupted new-product job is never replayed: the remote save may already have completed.
const initialized = (async () => {
  localRun = (await chrome.storage.local.get(LIBRARY_STORAGE_KEY))[LIBRARY_STORAGE_KEY] || null;
  await recoverInterrupted().catch(() => undefined);
})();

chrome.runtime.onMessage.addListener((message: LibraryMessage, sender, reply) => {
  if (!['ERP_LIBRARY_PING', 'ERP_LIBRARY_CREATE'].includes(message?.type)) return false;
  void (async () => {
    await initialized;
    const { backendUrl } = await getConfig();
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id == null
      || !isLibraryWorkbenchOrigin(sender.url, backendUrl)
      || !isLibraryWorkbenchOrigin(sender.tab.url, backendUrl)) throw new Error('只能从已配置的本机工作台发起素材建品');
    await recoverInterrupted().catch(() => undefined);
    if (message.type === 'ERP_LIBRARY_PING') return { ok: true, version: chrome.runtime.getManifest().version_name || chrome.runtime.getManifest().version };
    if (message.type !== 'ERP_LIBRARY_CREATE' || !validLibraryJobId(message.jobId)) throw new Error('建品任务编号无效');
    if (working && localRun?.jobId === message.jobId) return { ok: true };
    if (working || accepting) throw new Error('已有素材建品任务正在处理，请等待结束');
    if (localRun && localRun.stage !== 'finished') throw new Error('上次任务已中断且回执未同步，请核对全球交易助手草稿后刷新工作台');
    accepting = true;
    try {
      const job = await api<LibraryCreateJob>(backendUrl, `/jobs/${message.jobId}`);
      if (job.status !== 'queued') return { ok: true };
      targetLibraryShop(job);
      const claimed = await api<LibraryCreateJob>(backendUrl, `/jobs/${job.id}/claim`, {});
      localRun = { jobId: claimed.id, backendUrl, token: crypto.randomUUID(), stage: 'opening' };
      await persist();
      working = true;
      void run(claimed, localRun).finally(() => { working = false; });
      return { ok: true };
    } finally { accepting = false; }
  })().then(reply, error => reply({ ok: false, error: (error as Error).message }));
  return true;
});

async function report(run: LibraryLocalRun, status: LibraryCreateJob['status'], step: string, extra: Record<string, unknown> = {}): Promise<void> {
  await api(run.backendUrl, `/jobs/${run.jobId}/report`, { status, step, ...extra });
}

async function bounded<T>(promise: Promise<T>, ms: number, text: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(text)), ms); })]);
  } finally { clearTimeout(timer); }
}

async function imageFile(path: string, index: number, backendUrl: string): Promise<LibraryImageFile> {
  const url = new URL(path, `${backendUrl.replace(/\/$/, '')}/`);
  const backend = new URL(backendUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || (url.protocol === 'http:' && url.origin !== backend.origin)) throw new Error('素材图片地址无效，请重新上传到本机素材库');
  // Library uploads are normalized to WebP; the server performs a real JPEG conversion for ERP.
  if (url.origin === backend.origin && /^\/api\/aliexpress\/library\/images\/[a-f0-9]+\.webp$/.test(url.pathname)) {
    url.searchParams.set('format', 'jpeg');
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!response.ok) throw new Error(`第 ${index + 1} 张素材图片读取失败 (${response.status})`);
  const blob = await response.blob();
  if (!['image/jpeg', 'image/png'].includes(blob.type) || !blob.size || blob.size >= 5 * 1024 * 1024) {
    throw new Error(`第 ${index + 1} 张图片必须为小于 5MB 的 JPG/PNG，请在图库中更换`);
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return { name: `library-${index + 1}.${blob.type === 'image/png' ? 'png' : 'jpg'}`, type: blob.type, base64: btoa(binary) };
}

async function run(job: LibraryCreateJob, runState: LibraryLocalRun): Promise<void> {
  const heartbeat = setInterval(() => { void chrome.storage.local.get(LIBRARY_STORAGE_KEY); }, 15000);
  let saveAttempted = false;
  try {
    await api(runState.backendUrl, `/jobs/${job.id}/validate`, {});
    if (!job.material.images.length || job.material.images.length > 6) throw new Error('全球交易助手主图需为 1–6 张');
    const images: LibraryImageFile[] = [];
    for (const [index, path] of job.material.images.entries()) images.push(await imageFile(path, index, runState.backendUrl));
    const tab = await chrome.tabs.create({ url: LIBRARY_NEW_URL, active: true });
    if (tab.id == null) throw new Error('全球交易助手新建页未能打开');
    runState.tabId = tab.id;
    await persist();
    await report(runState, 'running', 'opening', { editorUrl: LIBRARY_NEW_URL });
    const until = Date.now() + 45000;
    let ready = false;
    while (Date.now() < until) {
      const current = await chrome.tabs.get(tab.id);
      if (current.url?.startsWith('https://erp2.cnfth.com/portal')) throw new Error('请先登录全球交易助手，再从素材库重新操作');
      if (current.url && !isLibraryNewUrl(current.url)) throw new Error('新建页被切换，未填写或覆盖已有商品');
      try {
        const result = await chrome.tabs.sendMessage(tab.id, { type: 'ERP_LIBRARY_READY' } satisfies LibraryMessage);
        if (result?.ready === true) { ready = true; break; }
        if (result?.blocked) throw new Error(result.blocked);
      } catch (error) {
        if (!/Receiving end|Could not establish|message port/i.test((error as Error).message)) throw error;
      }
      await sleep(500);
    }
    if (!ready) throw new Error('全球交易助手新建页未就绪，请检查登录或重新加载扩展');
    runState.stage = 'filling'; await persist();
    await report(runState, 'running', 'filling');
    const result = await bounded(chrome.tabs.sendMessage(tab.id, {
      type: 'ERP_LIBRARY_FILL', token: runState.token, job, images,
    } satisfies LibraryMessage), 480000, '素材填写超时，已保留新建页，请检查内容');
    if (!result?.ok || result.report?.complete !== true || result.report?.issues?.length) {
      throw new Error(result?.error || result?.report?.issues?.join('；') || '必填字段尚未全部完成，未点击保存');
    }
    await api(runState.backendUrl, `/jobs/${job.id}/validate`, {});
    const verified = await chrome.tabs.sendMessage(tab.id, { type: 'ERP_LIBRARY_VERIFY', token: runState.token } satisfies LibraryMessage);
    if (!verified?.ok) throw new Error(verified?.error || '图片和文案未通过保存前核查');
    runState.stage = 'saving'; await persist();
    await report(runState, 'running', 'saving');
    saveAttempted = true;
    const saved = await bounded(chrome.tabs.sendMessage(tab.id, { type: 'ERP_LIBRARY_SAVE', token: runState.token } satisfies LibraryMessage),
      45000, '已尝试保存，但未收到确认；请核对全球交易助手草稿，勿重复创建');
    const identity = saved?.editorUrl && savedLibraryIdentity(saved.editorUrl);
    if (!saved?.ok || saved.saved !== true || !identity || identity.remoteId !== saved.remoteId) {
      throw new Error(saved?.error || '保存结果没有可核对的商品编号，请检查全球交易助手草稿');
    }
    await report(runState, 'succeeded', 'saved', identity);
    runState.stage = 'finished'; await persist();
  } catch (error) {
    if (runState.tabId != null && !saveAttempted) {
      await chrome.tabs.sendMessage(runState.tabId, { type: 'ERP_LIBRARY_CANCEL', token: runState.token } satisfies LibraryMessage).catch(() => undefined);
    }
    try {
      const tabUrl = runState.tabId != null ? (await chrome.tabs.get(runState.tabId).catch(() => null))?.url : undefined;
      const editorUrl = tabUrl && new URL(tabUrl).origin === 'https://erp2.cnfth.com' ? tabUrl : undefined;
      await report(runState, saveAttempted ? 'uncertain' : 'failed', saveAttempted ? 'save_unconfirmed' : runState.stage, {
        error: (error as Error).message,
        ...(editorUrl ? { editorUrl } : {}),
      });
      runState.stage = 'finished'; await persist();
    } catch { /* Persisted nonterminal marker prevents automatic retry after a lost report. */ }
  } finally { clearInterval(heartbeat); }
}
