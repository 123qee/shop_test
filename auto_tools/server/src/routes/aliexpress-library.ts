import { Router } from 'express';
import { z } from 'zod';
import path from 'node:path';
import sharp from 'sharp';
import { asyncHandler } from '../middleware/error.js';
import { isLocalRequest } from '../middleware/local-only.js';
import { config } from '../config/index.js';
import { aliexpressLibraryService as service, LIBRARY_IMAGE_NAME, LibraryError } from '../services/aliexpress-library-service.js';

const prefix = '/aliexpress/library';
const imageUrl = z.string().max(4000).refine(value => {
  if (/^\/api\/aliexpress\/library\/images\/[a-f0-9]{64}\.webp$/.test(value)) return true;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
}, '请上传本地图片或填写 HTTPS 图片地址');
const material = z.object({ name: z.string().trim().min(1).max(200), title: z.string().max(500), description: z.string().max(50000), images: z.array(imageUrl).max(20) }).strict();
const brand = z.object({ name: z.string().trim().min(1).max(200), aliases: z.array(z.string().trim().min(1).max(200)).max(100).default([]), status: z.enum(['blocked', 'review']).default('blocked'), basis: z.enum(['platform_notice', 'image_review', 'inferred', 'manual']).default('manual'), notes: z.string().max(20000).default(''), referenceImages: z.array(imageUrl).max(20).default([]) }).strict();
const record = z.object({ brandId: z.string().min(1).max(200), shopId: z.string().trim().min(1).max(100), caseId: z.string().trim().min(1).max(100), productId: z.string().max(100).default(''), occurredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, '日期无效'), status: z.enum(['active', 'revoked', 'unknown']).default('unknown'), reason: z.string().max(5000).default(''), evidence: z.string().max(30000).default('') }).strict();
const version = z.object({ expectedVersion: z.number().int().positive() }).strict();
export const aliexpressLibraryRouter = Router();
aliexpressLibraryRouter.use(prefix, (req, res, next) => {
  if (!isLocalRequest(req)) { res.status(403).json({ error: '商品图库与速卖通侵权管理仅允许本机访问' }); return; }
  const origin = req.headers.origin;
  if (origin && origin !== config.webOrigin && origin !== `http://${req.headers.host}` && !/^chrome-extension:\/\/[a-z]+$/.test(origin)) {
    res.status(403).json({ error: '请求来源不受信任，请从本机工作台或插件操作' }); return;
  }
  next();
});
aliexpressLibraryRouter.get(prefix, asyncHandler(async (_req, res) => res.json(service.list())));
aliexpressLibraryRouter.post(`${prefix}/materials`, asyncHandler(async (req, res) => res.status(201).json(service.createMaterial(material.parse(req.body)))));
aliexpressLibraryRouter.patch(`${prefix}/materials/:id`, asyncHandler(async (req, res) => {
  const { expectedVersion, ...patch } = material.partial().extend(version.shape).strict().parse(req.body);
  res.json(service.updateMaterial(req.params.id, expectedVersion, patch));
}));
aliexpressLibraryRouter.delete(`${prefix}/materials/:id`, asyncHandler(async (req, res) => { service.deleteMaterial(req.params.id); res.status(204).end(); }));
aliexpressLibraryRouter.post(`${prefix}/materials/:id/review`, asyncHandler(async (req, res) => res.json(service.reviewMaterial(req.params.id, version.parse(req.body).expectedVersion))));
aliexpressLibraryRouter.post(`${prefix}/materials/:id/create`, asyncHandler(async (req, res) => res.status(201).json(service.createJob(req.params.id, version.parse(req.body).expectedVersion))));
aliexpressLibraryRouter.post(`${prefix}/brands`, asyncHandler(async (req, res) => res.status(201).json(service.createBrand(brand.parse(req.body)))));
aliexpressLibraryRouter.patch(`${prefix}/brands/:id`, asyncHandler(async (req, res) => res.json(service.updateBrand(req.params.id, brand.partial().parse(req.body)))));
aliexpressLibraryRouter.delete(`${prefix}/brands/:id`, asyncHandler(async (req, res) => { service.deleteBrand(req.params.id); res.status(204).end(); }));
aliexpressLibraryRouter.post(`${prefix}/cases`, asyncHandler(async (req, res) => res.status(201).json(service.createCase(record.parse(req.body)))));
aliexpressLibraryRouter.patch(`${prefix}/cases/:id`, asyncHandler(async (req, res) => res.json(service.updateCase(req.params.id, record.partial().parse(req.body)))));
aliexpressLibraryRouter.delete(`${prefix}/cases/:id`, asyncHandler(async (req, res) => { service.deleteCase(req.params.id); res.status(204).end(); }));
aliexpressLibraryRouter.get(`${prefix}/jobs/:id`, asyncHandler(async (req, res) => res.json(service.getJob(req.params.id))));
aliexpressLibraryRouter.post(`${prefix}/jobs/:id/claim`, asyncHandler(async (req, res) => res.json(service.claimJob(req.params.id))));
aliexpressLibraryRouter.post(`${prefix}/jobs/:id/validate`, asyncHandler(async (req, res) => res.json(service.validateJob(req.params.id))));
aliexpressLibraryRouter.post(`${prefix}/jobs/:id/report`, asyncHandler(async (req, res) => {
  const report = z.object({ status: z.enum(['queued', 'running', 'succeeded', 'failed', 'uncertain']), step: z.string().min(1).max(300), error: z.string().max(5000).nullable().optional(), editorUrl: z.string().max(4000).nullable().optional(), remoteId: z.string().max(100).nullable().optional() }).strict().parse(req.body);
  res.json(service.reportJob(req.params.id, report));
}));
aliexpressLibraryRouter.post(`${prefix}/jobs/:id/reconcile`, asyncHandler(async (req, res) => {
  const outcome = z.discriminatedUnion('outcome', [z.object({ outcome: z.literal('created'), editorUrl: z.string().max(4000), remoteId: z.string().regex(/^\d+$/).max(100) }).strict(), z.object({ outcome: z.literal('not_created'), confirmed: z.literal(true) }).strict()]).parse(req.body);
  res.json(service.reconcileJob(req.params.id, outcome));
}));
aliexpressLibraryRouter.post(`${prefix}/images`, asyncHandler(async (req, res) => {
  const body = z.object({ dataUrl: z.string().max(29_000_000), name: z.string().max(500).optional() }).strict().parse(req.body);
  res.status(201).json(await service.upload(body.dataUrl));
}));
aliexpressLibraryRouter.get(`${prefix}/images/:filename`, asyncHandler(async (req, res, next) => {
  if (!LIBRARY_IMAGE_NAME.test(req.params.filename)) { res.status(404).json({ error: '图片不存在' }); return; }
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.query.format === 'jpeg') {
    try { res.type('jpeg').send(await sharp(path.join(service.imageDir, req.params.filename)).flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer()); }
    catch { throw new LibraryError('图片不存在或无法转换', 404); }
    return;
  }
  res.sendFile(path.join(service.imageDir, req.params.filename), error => { if (error) next(new LibraryError('图片不存在', 404)); });
}));
aliexpressLibraryRouter.post(`${prefix}/demo-materials`, asyncHandler(async (_req, res) => res.json(await service.demoMaterials())));
aliexpressLibraryRouter.post(`${prefix}/import-brands`, asyncHandler(async (_req, res) => res.json(await service.importBrands())));
aliexpressLibraryRouter.use((error: unknown, _req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => {
  if (error instanceof LibraryError) { res.status(error.status).json({ error: error.message }); return; }
  next(error);
});
