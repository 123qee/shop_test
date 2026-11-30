import { LIBRARY_BRIDGE_CHANNEL, type AliExpressLibrary, type InfringementBrand, type InfringementCase, type LibraryCreateJob, type LibraryMaterial } from '@shared/aliexpress-library';

const BASE = '/api/aliexpress/library';
async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method, headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = Array.isArray(result.details) ? result.details.map((item: { message?: string }) => item.message).filter(Boolean).join('；') : '';
    throw new Error([result.error || `请求失败（${response.status}）`, detail].filter(Boolean).join('：'));
  }
  return result as T;
}
export type MaterialInput = Pick<LibraryMaterial, 'name' | 'title' | 'description' | 'images'>;
export type BrandInput = Pick<InfringementBrand, 'name' | 'aliases' | 'status' | 'basis' | 'notes' | 'referenceImages'>;
export type CaseInput = Omit<InfringementCase, 'id' | 'createdAt'>;
export interface BrandImportResult { added: number; skipped: number; casesAdded: number; casesSkipped: number; casesUnresolved: number; warning: string }
export function brandImportMessage(result: BrandImportResult) {
  return `已导入 ${result.added} 个品牌档案、${result.casesAdded} 条处罚记录；已有 ${result.skipped} 个档案、${result.casesSkipped} 条记录已跳过。${result.warning ? ` ${result.warning}` : ''}`;
}
export const libraryApi = {
  get: () => request<AliExpressLibrary>(''),
  createMaterial: (value: MaterialInput) => request<LibraryMaterial>('/materials', 'POST', value),
  updateMaterial: (id: string, expectedVersion: number, value: MaterialInput) => request<LibraryMaterial>(`/materials/${encodeURIComponent(id)}`, 'PATCH', { ...value, expectedVersion }),
  deleteMaterial: (id: string) => request<void>(`/materials/${encodeURIComponent(id)}`, 'DELETE'),
  reviewMaterial: (id: string, expectedVersion: number) => request<LibraryMaterial>(`/materials/${encodeURIComponent(id)}/review`, 'POST', { expectedVersion }),
  createJob: (id: string, expectedVersion: number) => request<LibraryCreateJob>(`/materials/${encodeURIComponent(id)}/create`, 'POST', { expectedVersion }),
  reconcileJob: (id: string, value: { outcome: 'created'; editorUrl: string; remoteId: string } | { outcome: 'not_created'; confirmed: true }) => request<LibraryCreateJob>(`/jobs/${encodeURIComponent(id)}/reconcile`, 'POST', value),
  cancelQueuedJob: (id: string) => request<LibraryCreateJob>(`/jobs/${encodeURIComponent(id)}/report`, 'POST', { status: 'failed', step: '用户取消了尚未开始的任务', error: '已取消，未执行商品创建' }),
  upload: (dataUrl: string, name: string) => request<{ url: string }>('/images', 'POST', { dataUrl, name }),
  demo: () => request<{ added: number }>('/demo-materials', 'POST', {}),
  importBrands: () => request<BrandImportResult>('/import-brands', 'POST', {}),
  createBrand: (value: BrandInput) => request<InfringementBrand>('/brands', 'POST', value),
  updateBrand: (id: string, value: BrandInput) => request<InfringementBrand>(`/brands/${encodeURIComponent(id)}`, 'PATCH', value),
  deleteBrand: (id: string) => request<void>(`/brands/${encodeURIComponent(id)}`, 'DELETE'),
  createCase: (value: CaseInput) => request<InfringementCase>('/cases', 'POST', value),
  updateCase: (id: string, value: CaseInput) => request<InfringementCase>(`/cases/${encodeURIComponent(id)}`, 'PATCH', value),
  deleteCase: (id: string) => request<void>(`/cases/${encodeURIComponent(id)}`, 'DELETE'),
};

export const LIBRARY_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
/** 校验并上传一张素材图片，返回本机素材库地址。 */
export async function uploadLibraryImage(file: File): Promise<string> {
  const name = file.name || '粘贴的图片';
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error(`「${name}」不是 PNG、JPEG 或 WebP 图片`);
  if (file.size > LIBRARY_UPLOAD_MAX_BYTES) throw new Error(`「${name}」超过 10 MB，请先缩小图片`);
  return (await libraryApi.upload(await readImageFile(file), name)).url;
}

export function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片读取失败'));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

export interface LibraryBridgeReply { ok: boolean; error?: string; version?: string }
export function libraryBridge(type: 'PING' | 'CREATE', jobId?: string): Promise<LibraryBridgeReply> {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      window.removeEventListener('message', receive);
      reject(new Error(type === 'PING' ? '未连接填表插件，请重新加载扩展后刷新页面。' : '插件未及时响应。创建记录已保留，请查看任务状态后继续。'));
    }, type === 'PING' ? 1800 : 15000);
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data?.channel !== LIBRARY_BRIDGE_CHANNEL || data.direction !== 'response' || data.requestId !== requestId) return;
      window.clearTimeout(timer);
      window.removeEventListener('message', receive);
      if (data.ok !== true) reject(new Error(typeof data.error === 'string' ? data.error : '填表插件未能启动创建'));
      else resolve({ ok: true, version: typeof data.version === 'string' ? data.version : undefined });
    }
    window.addEventListener('message', receive);
    window.postMessage({ channel: LIBRARY_BRIDGE_CHANNEL, direction: 'request', requestId, type, ...(jobId ? { jobId } : {}) }, location.origin);
  });
}
