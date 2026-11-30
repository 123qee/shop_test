import type { LibraryCreateJob } from '@shared/aliexpress-library';

export const LIBRARY_STORAGE_KEY = 'aliexpressLibraryRunV1';
export const LIBRARY_NEW_URL = 'https://erp2.cnfth.com/#/product/aliexpress/add';

export interface LibraryImageFile { name: string; type: string; base64: string; }
export interface LibraryProof { title: string; description: string; shop: string; imageSources: string[]; }
export interface LibraryLocalRun {
  jobId: string;
  backendUrl: string;
  token: string;
  tabId?: number;
  stage: 'opening' | 'filling' | 'saving' | 'finished';
}

export type LibraryMessage =
  | { type: 'ERP_LIBRARY_PING' }
  | { type: 'ERP_LIBRARY_CREATE'; jobId: string }
  | { type: 'ERP_LIBRARY_READY' }
  | { type: 'ERP_LIBRARY_FILL'; token: string; job: LibraryCreateJob; images: LibraryImageFile[] }
  | { type: 'ERP_LIBRARY_VERIFY'; token: string }
  | { type: 'ERP_LIBRARY_SAVE'; token: string }
  | { type: 'ERP_LIBRARY_CANCEL'; token: string };

export function validLibraryJobId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
}

export function isLibraryNewUrl(value?: string): boolean {
  try {
    const url = new URL(value || '');
    const [route, query = ''] = url.hash.split('?');
    return url.origin === 'https://erp2.cnfth.com'
      && route === '#/product/aliexpress/add' && !new URLSearchParams(query).has('id');
  } catch { return false; }
}

/** Only the explicitly configured loopback workbench and its matching Vite origin can launch jobs. */
export function isLibraryWorkbenchOrigin(value: string | undefined, backendUrl: string): boolean {
  try {
    const backend = new URL(backendUrl);
    const source = new URL(value || '');
    const local = (url: URL) => url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
      && !url.username && !url.password;
    if (!local(backend) || !local(source)) return false;
    return source.origin === backend.origin
      || source.origin === `${backend.protocol}//${backend.hostname}:5173`;
  } catch { return false; }
}

export function targetLibraryShop(job: LibraryCreateJob): string {
  const field = job.config.fields.find(field => field.id === 'targetShop');
  const shop = field?.enabled ? field.value.trim() : '';
  if (!shop) throw new Error('请先在「自动填充字段」中配置素材新建的目标店铺名称');
  return shop;
}

export function savedLibraryIdentity(value: string): { remoteId: string; editorUrl: string } | null {
  try {
    const url = new URL(value);
    const [route, query = ''] = url.hash.split('?');
    const id = new URLSearchParams(query).get('id');
    return url.origin === 'https://erp2.cnfth.com' && route === '#/product/aliexpress/add' && /^\d+$/.test(id || '')
      ? { remoteId: id!, editorUrl: `${LIBRARY_NEW_URL}?id=${id}` } : null;
  } catch { return null; }
}
