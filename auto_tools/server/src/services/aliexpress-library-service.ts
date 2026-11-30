import type Database from 'better-sqlite3';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { config } from '../config/index.js';
import { AliExpressAutoFillService } from './aliexpress-auto-fill-service.js';
import {
  findLibraryBrandMatches, libraryTermMatches, normalizeLibraryText as normalized,
  type AliExpressLibrary, type InfringementBrand, type InfringementCase, type LibraryCreateJob, type LibraryJobStatus, type LibraryMaterial, type LibraryRisk,
} from '../../../shared/aliexpress-library.js';
import type { AliExpressAutoFillConfig } from '../../../shared/aliexpress-auto-fill.js';

export { libraryTermMatches };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const TABLES = { materials: 'ae_library_materials', brands: 'ae_library_brands', cases: 'ae_library_cases', jobs: 'ae_library_jobs' } as const;
const STALE_MS = 10 * 60 * 1000;
export const LIBRARY_IMAGE_NAME = /^[a-f0-9]{64}\.webp$/;
const LOCAL_IMAGE_URL = /^\/api\/aliexpress\/library\/images\/([a-f0-9]{64}\.webp)$/;
export class LibraryError extends Error { constructor(message: string, public status = 400) { super(message); } }
type MaterialInput = Pick<LibraryMaterial, 'name' | 'title' | 'description' | 'images'>;
type BrandInput = Pick<InfringementBrand, 'name' | 'aliases' | 'status' | 'basis' | 'notes' | 'referenceImages'>;
type CaseInput = Omit<InfringementCase, 'id' | 'createdAt'>;
export type JobReport = { status: LibraryJobStatus; step: string; error?: string | null; editorUrl?: string | null; remoteId?: string | null };

function editorIdentity(editorUrl: string | null | undefined, remoteId: string | null | undefined): boolean {
  if (!editorUrl || !remoteId || !/^\d+$/.test(remoteId)) return false;
  try {
    const url = new URL(editorUrl);
    return url.origin === 'https://erp2.cnfth.com' && url.hash.split('?')[0] === '#/product/aliexpress/add'
      && new URLSearchParams(url.hash.split('?')[1] || '').get('id') === remoteId;
  } catch { return false; }
}

export class AliExpressLibraryService {
  private initialized = false;
  readonly imageDir: string;
  constructor(private database: () => Database.Database = getDb, private options: { imageDir?: string; seedDir?: string; brandFile?: string } = {}) {
    this.imageDir = options.imageDir ?? path.join(path.dirname(config.dbPath), 'aliexpress-library-images');
  }
  private db() {
    const db = this.database();
    if (!this.initialized) {
      this.initialized = true;
      for (const row of db.prepare("SELECT data FROM ae_library_jobs WHERE status = 'running'").all() as { data: string }[]) {
        const job = JSON.parse(row.data) as LibraryCreateJob;
        this.saveJob({ ...job, status: 'uncertain', step: '需要核对', error: '服务重启时任务尚未结束，请在全球交易助手核对是否已创建，避免重复。', updatedAt: new Date().toISOString() }, db);
      }
    }
    const threshold = new Date(Date.now() - STALE_MS).toISOString();
    for (const row of db.prepare("SELECT data FROM ae_library_jobs WHERE status = 'running' AND updated_at < ?").all(threshold) as { data: string }[]) {
      const job = JSON.parse(row.data) as LibraryCreateJob;
      this.saveJob({ ...job, status: 'uncertain', step: '需要核对', error: '插件超过 10 分钟未回传进度，请核对远端结果。', updatedAt: new Date().toISOString() }, db);
    }
    return db;
  }
  private rows<T>(table: keyof typeof TABLES): T[] { return (this.db().prepare(`SELECT data FROM ${TABLES[table]} ORDER BY rowid DESC`).all() as { data: string }[]).map(row => JSON.parse(row.data) as T); }
  private entity<T>(table: keyof typeof TABLES, id: string): T {
    const row = this.db().prepare(`SELECT data FROM ${TABLES[table]} WHERE id = ?`).get(id) as { data: string } | undefined;
    if (!row) throw new LibraryError('记录不存在或已删除', 404);
    return JSON.parse(row.data) as T;
  }
  private saveJob(job: LibraryCreateJob, database?: Database.Database): LibraryCreateJob {
    (database ?? this.db()).prepare('INSERT INTO ae_library_jobs (id, material_id, material_version, status, updated_at, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at, data=excluded.data')
      .run(job.id, job.materialId, job.materialVersion, job.status, job.updatedAt, JSON.stringify(job));
    return job;
  }
  material(id: string) { return this.entity<LibraryMaterial>('materials', id); }
  private imageProblems(images: string[]): string[] {
    const reasons: string[] = [];
    if (images.some(image => !LOCAL_IMAGE_URL.test(image))) reasons.push('创建商品前请先将所有图片上传到本机素材库；远程地址仅可作参考，图片审核需要绑定固定内容');
    if (images.some(image => {
      const match = LOCAL_IMAGE_URL.exec(image);
      if (!match) return false;
      try { return !statSync(path.join(this.imageDir, match[1])).isFile(); } catch { return true; }
    })) reasons.push('本机素材图片文件缺失，请重新上传并复核后再创建');
    return reasons;
  }
  private brandsInitialized(): boolean {
    return Boolean(this.db().prepare("SELECT 1 FROM ae_library_meta WHERE key='brands_initialized'").get());
  }
  risk(material: LibraryMaterial, brands = this.rows<InfringementBrand>('brands'), autoFillConfig = new AliExpressAutoFillService(this.database).get(), brandsInitialized = this.brandsInitialized()): LibraryRisk {
    const fields = { name: material.name, title: material.title, description: material.description } as Record<string, string>;
    for (const field of autoFillConfig.fields) {
      if (field.enabled && field.kind === 'text' && !['targetShop', 'physicalLabel'].includes(field.id)) fields[`通用模板：${field.label}`] = field.value;
    }
    const matches = findLibraryBrandMatches(fields, brands);
    const reasons = matches.map(match => `${match.field === 'title' ? '标题' : match.field === 'description' ? '描述' : match.field === 'name' ? '素材名称' : match.field}命中${match.status === 'blocked' ? '禁用' : '待核查'}品牌/IP：${match.name}（${match.term}）`);
    if (!brandsInitialized) reasons.push('请先在侵权管理导入已有速卖通品牌清单');
    const imageProblems = this.imageProblems(material.images);
    reasons.push(...imageProblems);
    const hasImages = material.images.length > 0;
    if (!hasImages) reasons.push('请先添加商品图片');
    const hasText = Boolean(material.title.trim() && material.description.trim());
    if (!hasText) reasons.push('请补齐商品标题和描述');
    const reviewed = material.imageReview === 'approved';
    if (!reviewed) reasons.push('图片尚未人工复核；文字未命中不代表图片没有风险');
    return {
      state: matches.some(item => item.status === 'blocked') ? 'blocked' : reasons.length ? 'review_required' : 'ready',
      matches, reasons,
      checks: { brandsInitialized, hasImages, imagesStored: imageProblems.length === 0, hasText, reviewed },
    };
  }
  list(): AliExpressLibrary {
    const brands = this.rows<InfringementBrand>('brands');
    const autoFillConfig = new AliExpressAutoFillService(this.database).get();
    const brandsInitialized = this.brandsInitialized();
    return {
      materials: this.rows<LibraryMaterial>('materials').map(material => ({ ...material, risk: this.risk(material, brands, autoFillConfig, brandsInitialized) })),
      brands, cases: this.rows<InfringementCase>('cases'), jobs: this.rows<LibraryCreateJob>('jobs'), brandsInitialized,
    };
  }
  createMaterial(input: MaterialInput, demo = false, stableId?: string) {
    const now = new Date().toISOString();
    const material: LibraryMaterial = { ...input, images: [...new Set(input.images)], id: stableId ?? randomUUID(), demo, imageReview: 'pending', reviewedAt: null, version: 1, createdAt: now, updatedAt: now };
    this.db().prepare('INSERT INTO ae_library_materials (id, data, version, updated_at) VALUES (?, ?, ?, ?)').run(material.id, JSON.stringify(material), material.version, now);
    return material;
  }
  updateMaterial(id: string, expectedVersion: number, input: Partial<MaterialInput>) {
    return this.db().transaction(() => {
      const current = this.material(id);
      if (current.version !== expectedVersion) throw new LibraryError('素材已更新，请刷新后重试', 409);
      const changed = Object.entries(input).some(([key, value]) => JSON.stringify(value) !== JSON.stringify(current[key as keyof MaterialInput]));
      if (!changed) return current;
      const next: LibraryMaterial = { ...current, ...input, images: input.images ? [...new Set(input.images)] : current.images, version: current.version + 1, imageReview: 'pending', reviewedAt: null, updatedAt: new Date().toISOString() };
      this.db().prepare('UPDATE ae_library_materials SET data=?, version=?, updated_at=? WHERE id=? AND version=?').run(JSON.stringify(next), next.version, next.updatedAt, id, expectedVersion);
      return next;
    })();
  }
  deleteMaterial(id: string) {
    this.material(id);
    if ((this.db().prepare("SELECT 1 FROM ae_library_jobs WHERE material_id=? AND status IN ('queued','running','uncertain')").get(id))) throw new LibraryError('素材存在进行中或待核对任务，请先处理任务', 409);
    this.db().prepare('DELETE FROM ae_library_materials WHERE id=?').run(id);
  }
  reviewMaterial(id: string, expectedVersion: number) {
    return this.db().transaction(() => {
      const material = this.material(id);
      if (material.version !== expectedVersion) throw new LibraryError('素材已更新，请刷新后复核', 409);
      if (!material.images.length || !material.title.trim() || !material.description.trim()) throw new LibraryError('请补齐图片、标题和描述');
      const imageProblems = this.imageProblems(material.images);
      if (imageProblems.length) throw new LibraryError(imageProblems.join('；'), 409);
      if (this.risk(material).matches.length) throw new LibraryError('命中品牌/IP风险，请先修改素材或核实侵权管理记录', 409);
      const next = { ...material, imageReview: 'approved' as const, reviewedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      this.db().prepare('UPDATE ae_library_materials SET data=?, updated_at=? WHERE id=?').run(JSON.stringify(next), next.updatedAt, id);
      return next;
    })();
  }
  createBrand(input: BrandInput, stableId?: string) {
    if (this.rows<InfringementBrand>('brands').some(brand => normalized(brand.name) === normalized(input.name))) throw new LibraryError('该品牌/IP已存在', 409);
    const now = new Date().toISOString();
    const brand: InfringementBrand = { ...input, aliases: [...new Set(input.aliases.map(alias => alias.trim()).filter(Boolean))], id: stableId ?? randomUUID(), createdAt: now, updatedAt: now };
    this.db().prepare('INSERT INTO ae_library_brands (id,data) VALUES (?,?)').run(brand.id, JSON.stringify(brand));
    return brand;
  }
  updateBrand(id: string, input: Partial<BrandInput>) {
    const current = this.entity<InfringementBrand>('brands', id);
    if (input.name && this.rows<InfringementBrand>('brands').some(brand => brand.id !== id && normalized(brand.name) === normalized(input.name!))) throw new LibraryError('该品牌/IP已存在', 409);
    const next = { ...current, ...input, updatedAt: new Date().toISOString() };
    this.db().prepare('UPDATE ae_library_brands SET data=? WHERE id=?').run(JSON.stringify(next), id);
    return next;
  }
  deleteBrand(id: string) {
    this.entity<InfringementBrand>('brands', id);
    if (this.db().prepare('SELECT 1 FROM ae_library_cases WHERE brand_id=?').get(id)) throw new LibraryError('品牌存在处罚历史，请先处理关联记录', 409);
    this.db().prepare('DELETE FROM ae_library_brands WHERE id=?').run(id);
  }
  createCase(input: CaseInput) {
    this.entity<InfringementBrand>('brands', input.brandId);
    if (this.db().prepare('SELECT 1 FROM ae_library_cases WHERE shop_id=? AND case_id=?').get(input.shopId, input.caseId)) throw new LibraryError('此店铺的该处罚编号已存在', 409);
    const record: InfringementCase = { ...input, id: randomUUID(), createdAt: new Date().toISOString() };
    this.db().prepare('INSERT INTO ae_library_cases (id,brand_id,shop_id,case_id,data) VALUES (?,?,?,?,?)').run(record.id, record.brandId, record.shopId, record.caseId, JSON.stringify(record));
    return record;
  }
  updateCase(id: string, input: Partial<CaseInput>) {
    const next = { ...this.entity<InfringementCase>('cases', id), ...input };
    this.entity<InfringementBrand>('brands', next.brandId);
    if (this.db().prepare('SELECT 1 FROM ae_library_cases WHERE shop_id=? AND case_id=? AND id<>?').get(next.shopId, next.caseId, id)) throw new LibraryError('此店铺的该处罚编号已存在', 409);
    this.db().prepare('UPDATE ae_library_cases SET brand_id=?,shop_id=?,case_id=?,data=? WHERE id=?').run(next.brandId, next.shopId, next.caseId, JSON.stringify(next), id);
    return next;
  }
  deleteCase(id: string) { this.entity<InfringementCase>('cases', id); this.db().prepare('DELETE FROM ae_library_cases WHERE id=?').run(id); }
  createJob(id: string, expectedVersion: number) {
    return this.db().transaction(() => {
      const material = this.material(id);
      if (material.version !== expectedVersion) throw new LibraryError('素材已更新，请刷新后重试', 409);
      if (material.images.length > 6) throw new LibraryError('全球交易助手当前新建商品最多支持 6 张图片，请选择 1–6 张后再创建', 422);
      if (!this.brandsInitialized()) throw new LibraryError('请先在侵权管理导入已有速卖通品牌清单', 422);
      const autoFillConfig = new AliExpressAutoFillService(this.database).get();
      this.requireReady(material, autoFillConfig);
      const duplicate = this.db().prepare("SELECT 1 FROM ae_library_jobs WHERE material_id=? AND (status IN ('queued','running','uncertain') OR (material_version=? AND status='succeeded'))").get(id, expectedVersion);
      if (duplicate) throw new LibraryError('这款素材已有创建任务或已保存商品，请先查看任务结果；待核对任务不能直接重试', 409);
      const now = new Date().toISOString();
      const targetShop = autoFillConfig.fields.find(field => field.id === 'targetShop');
      if (!targetShop?.enabled || !targetShop.value.trim()) throw new LibraryError('请先在自动填充字段设置新建商品的目标店铺', 422);
      return this.saveJob({ id: randomUUID(), materialId: id, materialVersion: material.version, material, config: autoFillConfig, status: 'queued', step: '等待插件接收', error: null, editorUrl: null, remoteId: null, createdAt: now, updatedAt: now });
    })();
  }
  getJob(id: string) { return this.entity<LibraryCreateJob>('jobs', id); }
  private requireReady(material: LibraryMaterial, autoFillConfig?: AliExpressAutoFillConfig) {
    const risk = this.risk(material, undefined, autoFillConfig);
    if (risk.state !== 'ready') throw new LibraryError(risk.reasons.join('；') || '素材尚未通过复核', 409);
  }
  validateJob(id: string) {
    const job = this.getJob(id);
    if (job.status !== 'running') throw new LibraryError('任务不在执行状态，未允许保存', 409);
    const material = this.material(job.materialId);
    if (material.version !== job.materialVersion) throw new LibraryError('任务开始后素材已修改，请停止并核对当前商品', 409);
    this.requireReady(material, job.config);
    this.requireReady(job.material, job.config);
    return job;
  }
  claimJob(id: string) {
    return this.db().transaction(() => {
      const job = this.getJob(id);
      if (job.status !== 'queued') throw new LibraryError('任务已被接收或已结束，不能重复执行', 409);
      const material = this.material(job.materialId);
      if (material.version !== job.materialVersion) throw new LibraryError('任务素材版本已变化，请取消旧任务后重新创建', 409);
      this.requireReady(material, job.config);
      return this.saveJob({ ...job, status: 'running', step: '正在打开全球交易助手', updatedAt: new Date().toISOString() });
    })();
  }
  reportJob(id: string, report: JobReport) {
    return this.db().transaction(() => {
      const job = this.getJob(id);
      if (job.status !== 'running' && !(job.status === 'queued' && report.status === 'failed')) throw new LibraryError('任务已结束或未开始，不能回退或重复上报', 409);
      if (report.status === 'queued') throw new LibraryError('运行中的任务不能回到排队状态', 409);
      if (report.editorUrl) {
        try { const url = new URL(report.editorUrl); if (url.origin !== 'https://erp2.cnfth.com' || url.username || url.password) throw new Error(); }
        catch { throw new LibraryError('商品地址必须属于全球交易助手 Web 端'); }
      }
      if (report.remoteId && !/^\d+$/.test(report.remoteId)) throw new LibraryError('商品 ID 必须为数字');
      const next = { ...job, ...report, updatedAt: new Date().toISOString() };
      if (report.status === 'succeeded') {
        if (!editorIdentity(next.editorUrl, next.remoteId)) throw new LibraryError('缺少已保存商品的编辑地址和一致的商品 ID，结果应标记为待核对');
        this.validateJob(id);
      }
      return this.saveJob(next);
    })();
  }
  reconcileJob(id: string, outcome: { outcome: 'created'; editorUrl: string; remoteId: string } | { outcome: 'not_created'; confirmed: true }) {
    return this.db().transaction(() => {
      const job = this.getJob(id);
      if (job.status !== 'uncertain') throw new LibraryError('只有待核对任务可以人工核对', 409);
      if (outcome.outcome === 'created') {
        if (!editorIdentity(outcome.editorUrl, outcome.remoteId)) throw new LibraryError('请填写有效的全球交易助手商品编辑地址及对应 ID');
        return this.saveJob({ ...job, status: 'succeeded', step: '人工核对已创建', error: null, editorUrl: outcome.editorUrl, remoteId: outcome.remoteId, updatedAt: new Date().toISOString() });
      }
      return this.saveJob({ ...job, status: 'failed', step: '人工核对未创建，可重试', error: '用户已确认远端没有创建商品', updatedAt: new Date().toISOString() });
    })();
  }
  async upload(dataUrl: string) {
    const match = /^data:image\/(?:png|jpe?g|webp);base64,([a-zA-Z0-9+/=\r\n]+)$/.exec(dataUrl);
    if (!match) throw new LibraryError('仅支持 PNG、JPEG、WebP 图片');
    const buffer = Buffer.from(match[1], 'base64');
    if (!buffer.length || buffer.length > 20 * 1024 * 1024) throw new LibraryError('图片不能为空且不能超过 20 MB');
    let clean: Buffer;
    try { clean = await sharp(buffer, { limitInputPixels: 40_000_000, animated: false }).rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 92 }).toBuffer(); }
    catch { throw new LibraryError('图片无法解码或尺寸过大'); }
    const filename = `${createHash('sha256').update(clean).digest('hex')}.webp`;
    await fs.mkdir(this.imageDir, { recursive: true });
    await fs.writeFile(path.join(this.imageDir, filename), clean, { flag: 'w' });
    return { url: `/api/aliexpress/library/images/${filename}` };
  }
  async demoMaterials() {
    const seedDir = this.options.seedDir ?? path.join(ROOT, 'server/seed/gallery-demo');
    let raw: unknown;
    try { raw = JSON.parse(await fs.readFile(path.join(seedDir, 'manifest.json'), 'utf8')); }
    catch { throw new LibraryError('模拟图片尚未准备好，请稍后再试', 404); }
    const manifest = z.array(z.object({ id: z.string().max(200).optional(), name: z.string().min(1).max(200), title: z.string().max(500), description: z.string().max(50000), images: z.array(z.string().min(1)).max(20) }).passthrough()).max(20).parse(raw);
    const added: LibraryMaterial[] = [];
    for (const [index, entry] of manifest.entries()) {
      const id = `demo-${createHash('sha256').update(entry.id ?? String(index)).digest('hex').slice(0, 24)}`;
      if (this.db().prepare('SELECT 1 FROM ae_library_materials WHERE id=?').get(id)) continue;
      const images: string[] = [];
      for (const filename of entry.images) {
        const absolute = path.resolve(seedDir, filename);
        if (!absolute.startsWith(`${path.resolve(seedDir)}${path.sep}`)) throw new LibraryError('模拟图片路径无效');
        const buffer = await fs.readFile(absolute);
        const image = await this.upload(`data:image/png;base64,${buffer.toString('base64')}`);
        images.push(image.url);
      }
      added.push(this.createMaterial({ name: entry.name, title: entry.title, description: entry.description, images }, true, id));
    }
    return { added: added.length, materials: added };
  }
  async importBrands() {
    const brandFile = this.options.brandFile ?? path.resolve(ROOT, '../知识库/速卖通侵权品牌.md');
    const markdown = await fs.readFile(brandFile, 'utf8');
    return this.db().transaction(() => {
    const section = markdown.split('## 品牌速查')[1]?.split('## 使用前必看')[0] ?? '';
    const aliases: Record<string, string[]> = {
      'AC/DC': ['ACDC'], 'Lord of the Rings': ['The Lord of the Rings', '指环王', 'The Journey'],
      'RESIDENT EVIL': ['Resident Evil Requiem', '生化危机'], 'NARUTO': ['火影忍者', 'Hidden Leaf Village', 'Nine-Tails Seal'],
      'Crunchyroll': ['Jujutsu Kaisen', 'Gojo Satoru', '咒术回战'], 'One Piece': ['海贼王', 'Yamato'],
      'Dragon Ball': ['龙珠', 'Goku', 'Super Saiyan'], 'STRANGER THINGS': ['怪奇物语'],
      'HELLFIRE CLUB': ['Eddie Munson', 'Demogorgon'], 'SLAM DUNK': ['灌篮高手', 'Sakuragi Hanamichi', 'Rukawa Kaede'],
      'Demon Slayer': ['鬼灭之刃', 'Kimetsu No Yaiba'], 'NEON GENESIS EVANGELION': ['新世纪福音战士', 'End of Eva'],
      'WWE': ['Rey Mysterio', 'Tiffany Stratton'], 'BTS': ['防弹少年团', 'ARIRANG'],
      'CASABLANCA': ['CASA BLANCA'], 'YoungBoy Never Broke Again': ['YoungBoy'],
      'OFF-WHITE': ['OFF WHITE'], 'Linkin Park': ['林肯公园'],
    };
    let added = 0, skipped = 0;
    const sourceNames = new Set<string>();
    for (const row of section.split('\n').filter(line => line.startsWith('|'))) {
      const columns = row.split('|').slice(1, -1).map(value => value.trim());
      if (columns.length !== 5 || columns[0] === '类别' || columns[0].startsWith('---')) continue;
      const [, rawName, shops, basisText, feature] = columns;
      const name = rawName.replace(/（[^）]*）/g, '').trim();
      sourceNames.add(normalized(name));
      if (this.rows<InfringementBrand>('brands').some(brand => normalized(brand.name) === normalized(name))) { skipped++; continue; }
      const basis = basisText.includes('通知') ? 'platform_notice' : basisText.includes('主图') ? 'image_review' : 'inferred';
      this.createBrand({ name, aliases: aliases[name] ?? [], status: basis === 'inferred' ? 'review' : 'blocked', basis, referenceImages: [], notes: `来源：知识库/速卖通侵权品牌.md「品牌速查」；涉及店铺：${shops}；依据：${basisText}。\n${feature}\n处罚统计来自已关联案件明细；未知品牌案件需另行核对，档案本身不计作处罚。` });
      added++;
    }
    if (!added && !skipped) throw new LibraryError('知识库品牌清单格式无法识别，未完成初始化');
    const brands = this.rows<InfringementBrand>('brands').filter(brand => sourceNames.has(normalized(brand.name)));
    const complaintEvidence = new Map<string, string>();
    let shopId = '', subsection = '';
    for (const line of markdown.split('\n')) {
      const shop = /^## 店铺 (\d+)/.exec(line);
      if (shop) { shopId = shop[1]; subsection = ''; }
      else if (line.startsWith('## ')) { shopId = ''; subsection = ''; }
      if (line.startsWith('### ')) subsection = line.slice(4).trim();
      if (!shopId || !subsection.startsWith('权利人投诉') || !line.startsWith('|')) continue;
      const cols = line.split('|').slice(1, -1).map(value => value.trim());
      if (cols.length === 6 && /^\d{4}-\d{2}-\d{2}$/.test(cols[0]) && /^\d+$/.test(cols[1])) complaintEvidence.set(`${shopId}:${cols[1]}`, cols[5]);
    }
    let casesAdded = 0, casesSkipped = 0;
    const unresolvedCases: { shopId: string; caseId: string; reason: string }[] = [];
    shopId = ''; subsection = '';
    for (const line of markdown.split('\n')) {
      const shop = /^## 店铺 (\d+)/.exec(line);
      if (shop) { shopId = shop[1]; subsection = ''; }
      else if (line.startsWith('## ')) { shopId = ''; subsection = ''; }
      if (line.startsWith('### ')) subsection = line.slice(4).trim();
      if (!shopId || subsection !== '侵权处罚明细' || !line.startsWith('|')) continue;
      const cols = line.split('|').slice(1, -1).map(value => value.trim());
      if (cols.length !== 7 || !/^\d{4}-\d{2}-\d{2}$/.test(cols[0]) || !/^\d+$/.test(cols[1])) continue;
      const [occurredAt, caseId, reason, brandLabel, rawStatus, productId, title] = cols;
      const brand = brands.flatMap(item => [item.name, ...item.aliases].filter(alias => libraryTermMatches(brandLabel, alias)).map(alias => ({ brand: item, length: normalized(alias).length })))
        .sort((a, b) => b.length - a.length)[0]?.brand;
      if (!brand) { unresolvedCases.push({ shopId, caseId, reason: `原文品牌字段：${brandLabel}` }); continue; }
      if (this.db().prepare('SELECT 1 FROM ae_library_cases WHERE shop_id=? AND case_id=?').get(shopId, caseId)) { casesSkipped++; continue; }
      const status = rawStatus.includes('撤销') ? 'revoked' : rawStatus.includes('生效') || rawStatus.includes('申诉失败') ? 'active' : 'unknown';
      const evidence = [`来源：知识库/速卖通侵权品牌.md；店铺 ${shopId}「侵权处罚明细」。`, `品牌字段原文：${brandLabel}；状态原文：${rawStatus}。`, `商品标题原文：${title}`, complaintEvidence.has(`${shopId}:${caseId}`) ? `权利人投诉品牌判断原文：${complaintEvidence.get(`${shopId}:${caseId}`)}` : '', '此处为历史案件记录，记录数不等同于平台正式计分或计次。'].filter(Boolean).join('\n');
      this.createCase({ brandId: brand.id, shopId, caseId, productId: productId === '-' ? '' : productId, occurredAt, status, reason, evidence });
      casesAdded++;
    }
    this.db().prepare("INSERT INTO ae_library_meta(key,value) VALUES ('brands_initialized',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(new Date().toISOString());
    return { added, skipped, casesAdded, casesSkipped, casesUnresolved: unresolvedCases.length, unresolvedCases, warning: unresolvedCases.length ? `${unresolvedCases.length} 条侵权案件的品牌未能确定，未导入品牌处罚历史；非侵权及计分计次记录不纳入本模块。` : '' };
    })();
  }
}
export const aliexpressLibraryService = new AliExpressLibraryService();
