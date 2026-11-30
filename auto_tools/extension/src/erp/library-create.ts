import type { LibraryCreateJob } from '@shared/aliexpress-library';
import type { ErpRunReport } from './batch-types.js';
import { cancelLibraryFields, fillLibraryFields, verifyLibraryFieldState } from './aliexpress-form.js';
import { classifyDraftSaveNotice, truncateTitle } from './field-utils.js';
import { isLibraryNewUrl, savedLibraryIdentity, targetLibraryShop } from '../library/protocol.js';
import type { LibraryImageFile, LibraryMessage, LibraryProof } from '../library/protocol.js';

let token = '';
let cancelled = false;
let initialUrl = '';
let proof: LibraryProof | null = null;
let report: ErpRunReport | null = null;
let filling: Promise<unknown> | null = null;
let saving: Promise<{ ok: true; saved: true; remoteId: string; editorUrl: string }> | null = null;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

chrome.runtime.onMessage.addListener((message: LibraryMessage, sender, reply) => {
  if (!['ERP_LIBRARY_READY', 'ERP_LIBRARY_FILL', 'ERP_LIBRARY_VERIFY', 'ERP_LIBRARY_SAVE', 'ERP_LIBRARY_CANCEL'].includes(message?.type)
    || sender.id !== chrome.runtime.id || window.top !== window) return false;
  if (message.type === 'ERP_LIBRARY_READY') {
    const newPage = isLibraryNewUrl(location.href);
    reply({ ready: newPage && !!document.querySelector('#shopForm .error-Subject input')
      && !!document.querySelector('#descriptionForm iframe.cke_wysiwyg_frame')
      && !!document.querySelector('#priceForm table.light-table'),
      ...(!newPage ? { blocked: '当前不是空白新建页，未覆盖已有商品' } : {}) });
    return false;
  }
  if (message.type === 'ERP_LIBRARY_CANCEL') {
    if (token === message.token) { cancelled = true; cancelLibraryFields(); }
    reply({ ok: true }); return false;
  }
  if (message.type === 'ERP_LIBRARY_FILL') {
    if (filling && token === message.token) { void filling.then(reply, error => reply({ ok: false, error: (error as Error).message })); return true; }
    if (token) { reply({ ok: false, error: '本新建页已属于其他素材任务，未重复填写' }); return false; }
    token = message.token; cancelled = false; initialUrl = location.href;
    filling = fill(message.job, message.images).then(result => ({ ok: true, report: result }));
    void filling.then(reply, error => reply({ ok: false, error: (error as Error).message }));
    return true;
  }
  if (!('token' in message) || !token || token !== message.token) { reply({ ok: false, error: '素材任务身份不匹配' }); return false; }
  if (message.type === 'ERP_LIBRARY_VERIFY') {
    try { verify(); reply({ ok: true }); } catch (error) { reply({ ok: false, error: (error as Error).message }); }
    return false;
  }
  if (message.type === 'ERP_LIBRARY_SAVE') {
    // A repeated message can only read the same promise; it cannot click Save twice.
    saving ??= save();
    void saving.then(reply, error => reply({ ok: false, error: (error as Error).message }));
    return true;
  }
  return false;
});

function assertNew(): void {
  if (cancelled) throw new Error('素材任务已停止，未继续填写');
  if (!isLibraryNewUrl(location.href) || location.href !== initialUrl) throw new Error('商品页已切换，未覆盖已有商品');
}

function visible(element: HTMLElement): boolean {
  return element.isConnected && !element.hidden && element.getBoundingClientRect().height > 0
    && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden';
}

async function waitFor<T>(read: () => T | null | undefined | false, timeout = 10000, checkNew = true): Promise<T> {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (checkNew) assertNew();
    const result = read(); if (result) return result;
    await sleep(100);
  }
  throw new Error('全球交易助手未返回预期结果，请检查保留的新建页');
}

function setValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  assertNew();
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, value);
  for (const type of ['input', 'change', 'blur']) input.dispatchEvent(new Event(type, { bubbles: true }));
}

function clickExact(scope: ParentNode, text: string): void {
  assertNew();
  const matches = [...scope.querySelectorAll<HTMLElement>('button,.button,[role="button"]')]
    .filter(element => visible(element) && normalize(element.innerText) === text && !(element as HTMLButtonElement).disabled);
  if (matches.length !== 1) throw new Error(`未找到唯一可用的「${text}」按钮`);
  matches[0].click();
}

function productImages(): HTMLImageElement[] {
  return [...document.querySelectorAll<HTMLImageElement>('#shopForm .img-contain .hasImg-upload > img')]
    .filter(image => image.naturalWidth > 0 && !/upload-add/.test(image.src));
}

function descriptionText(): string {
  const frame = document.querySelector<HTMLIFrameElement>('#descriptionForm iframe.cke_wysiwyg_frame');
  return normalize(frame?.contentDocument?.body?.innerText || '');
}

async function selectShop(shop: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('#shopForm .error-ShopID input');
  if (!input) throw new Error('未找到新建商品的店铺名称字段');
  input.focus(); input.click();
  const option = await waitFor(() => {
    const options = [...document.querySelectorAll<HTMLElement>('.el-select-dropdown__item')]
      .filter(option => visible(option) && !option.classList.contains('is-disabled') && normalize(option.innerText) === shop);
    return options.length === 1 ? options[0] : null;
  });
  option.click();
  await waitFor(() => input.value.trim() === shop);
}

async function fillDescription(text: string): Promise<void> {
  const sourceButton = document.querySelector<HTMLElement>('#descriptionForm .cke_button__source');
  if (!sourceButton || !visible(sourceButton)) throw new Error('详情编辑器的源码入口未就绪，未填写');
  sourceButton.click();
  const textarea = await waitFor(() => document.querySelector<HTMLTextAreaElement>('#descriptionForm textarea.cke_source'));
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  setValue(textarea, `<p>${escape(text).replace(/\r?\n/g, '<br />')}</p>`);
  sourceButton.click();
  await waitFor(() => descriptionText() === normalize(text));
}

async function uploadImages(images: LibraryImageFile[]): Promise<void> {
  const trigger = document.querySelector<HTMLElement>('#shopForm .img-contain .imgUpload .upload-contain .canUpload');
  if (!trigger) throw new Error('未找到产品图片的原生上传入口');
  trigger.click();
  const dialog = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.imgUploadIng-dialog')].find(visible));
  const local = dialog.querySelector<HTMLElement>('#tab-local');
  if (!local) throw new Error('未找到产品图片的本地上传页签');
  if (!local.classList.contains('is-active')) local.click();
  const input = await waitFor(() => dialog.querySelector<HTMLInputElement>('input[type="file"][multiple]'));
  const transfer = new DataTransfer();
  for (const image of images) {
    const binary = atob(image.base64);
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    transfer.items.add(new File([bytes], image.name, { type: image.type }));
  }
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => {
    const previews = [...dialog.querySelectorAll<HTMLImageElement>('.upload-img-list-content img')].filter(image => image.naturalWidth > 0);
    return previews.length === images.length;
  }, 30000);
  clickExact(dialog, '确认上传');
  await waitFor(() => !visible(dialog) && productImages().length === images.length, 90000);
  if (new Set(productImages().map(image => image.src)).size !== images.length) throw new Error('产品主图数量或去重结果与素材不一致，未保存');
}

async function fill(job: LibraryCreateJob, images: LibraryImageFile[]): Promise<ErpRunReport> {
  assertNew();
  const title = document.querySelector<HTMLInputElement>('#shopForm .error-Subject input');
  if (!title || title.value.trim() || productImages().length || descriptionText()) throw new Error('新建页已有内容，未覆盖或追加素材');
  const shop = targetLibraryShop(job);
  if (job.status !== 'running' || !job.material.title.trim() || !job.material.description.trim()
    || images.length !== job.material.images.length || images.length < 1 || images.length > 6) throw new Error('素材快照不完整，未填写');
  await selectShop(shop);
  const maxField = job.config.fields.find(field => field.id === 'titleMaxChars');
  const maxChars = maxField?.enabled ? Number(maxField.value) || 128 : 128;
  const expectedTitle = truncateTitle(job.material.title, maxChars);
  setValue(title, expectedTitle);
  if (title.value !== expectedTitle) throw new Error('ERP 没有接受素材标题');
  await fillDescription(job.material.description);
  await uploadImages(images);
  proof = { shop, title: expectedTitle, description: normalize(job.material.description), imageSources: productImages().map(image => image.src) };
  report = await fillLibraryFields(job.config, `LIB${job.id.replace(/[^a-zA-Z0-9]/g, '').slice(0,16)}`);
  if (!report.complete || report.issues.length) return report;
  verify();
  return report;
}

function verify(): void {
  assertNew();
  if (!proof || !report?.complete || report.issues.length) throw new Error('必填字段核查未完成，未保存');
  verifyContents();
  if ([...document.querySelectorAll<HTMLElement>('.el-dialog')].some(visible)) throw new Error('商品页仍有待处理弹窗，未保存');
  const fieldIssues = verifyLibraryFieldState();
  if (fieldIssues.length) throw new Error(`保存前字段核查未通过：${fieldIssues.join('；')}`);
}

/** The saved editor gains an ID, but must still show this job's exact content. */
function verifyContents(): void {
  if (!proof || cancelled) throw new Error('素材任务内容未就绪或已停止');
  if (document.querySelector<HTMLInputElement>('#shopForm .error-Subject input')?.value !== proof.title
    || document.querySelector<HTMLInputElement>('#shopForm .error-ShopID input')?.value.trim() !== proof.shop
    || descriptionText() !== proof.description) throw new Error('店铺、标题或描述与素材快照不一致，未保存');
  const sources = productImages().map(image => image.src);
  if (!sources.length || JSON.stringify(sources) !== JSON.stringify(proof.imageSources)) throw new Error('主图顺序或数量已改变，未保存');
}

async function save(): Promise<{ ok: true; saved: true; remoteId: string; editorUrl: string }> {
  verify();
  const noticeSelector = '.el-message,.el-notification,.el-dialog.message-dialog';
  const text = (notice: HTMLElement) => notice.querySelector<HTMLElement>('.message-body,.el-message__content,.el-notification__content')?.innerText.trim() || notice.innerText.trim();
  const existing = new Map([...document.querySelectorAll<HTMLElement>(noticeSelector)].filter(visible).map(notice => [notice, text(notice)]));
  clickExact(document, '保存');
  const notice = await waitFor(() => {
    const notices = [...document.querySelectorAll<HTMLElement>(noticeSelector)].filter(candidate => visible(candidate) && existing.get(candidate) !== text(candidate));
    const failure = notices.find(candidate => classifyDraftSaveNotice(text(candidate), candidate.className) === 'failure');
    if (failure) throw new Error(`ERP 未确认保存：${text(failure)}`);
    return notices.find(candidate => classifyDraftSaveNotice(text(candidate), candidate.className) === 'success'
      || /^(?:您的)?产品创建成功[！!。，,.]*$/.test(text(candidate).replace(/\s/g, '')));
  }, 20000, false);
  if (notice.matches('.el-dialog.message-dialog')) {
    const keep = [...notice.querySelectorAll<HTMLElement>('button,.button')].find(button => visible(button) && normalize(button.innerText) === '继续编辑');
    keep?.click();
  }
  const identity = await waitFor(() => savedLibraryIdentity(location.href), 15000, false);
  verifyContents();
  return { ok: true, saved: true, ...identity };
}
