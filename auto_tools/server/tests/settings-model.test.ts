import assert from 'node:assert/strict';
import test from 'node:test';
import type { AiConfigPublic, PresetsConfig, PresetTemplate, ShopsConfigPublic } from '@shared/types';
import {
  aiDraftDirty,
  aiDraftFrom,
  insertSize,
  legacyHashTarget,
  mergeShopStatus,
  nextAvailableName,
  nextCopyName,
  parseTargetSizes,
  presetChangeSummary,
  presetIssues,
  previewPrice,
  shopStatus,
  sortBySeverity,
  stableStringify,
  templateErrors,
  toggleSize,
} from '../../web/src/pages/settings/settings-model';

function template(id: string, patch: Partial<PresetTemplate['defaults']> = {}, name = id): PresetTemplate {
  return {
    id,
    name,
    defaults: { currency: 'USD', priceMode: 'fixed', priceMultiplier: 1, fixedPrice: 10, inventory: 999, targetSizes: ['S', 'M'], ...patch },
  };
}

test('尺码输入支持成人 / 童装范围、旧写法和自定义尺码，并按大小写去重', () => {
  assert.deepEqual(parseTargetSizes('2XS-3XL'), ['2XS', 'XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']);
  assert.deepEqual(parseTargetSizes('xxs, xs，m、XXXL'), ['2XS', 'XS', 'M', '3XL']);
  assert.deepEqual(parseTargetSizes('100-160'), ['100', '110', '120', '130', '140', '150', '160']);
  assert.deepEqual(parseTargetSizes('One Size, one size, 3-4Y'), ['One Size', '3-4Y'], '自定义尺码保留原大小写，不能被改成 ONE SIZE');
  assert.deepEqual(parseTargetSizes(' , '), []);
});

test('点选尺码时插到同一尺码表的相邻位置，不打乱已有顺序', () => {
  assert.deepEqual(insertSize(['S', 'L'], 'M'), ['S', 'M', 'L']);
  assert.deepEqual(insertSize(['S', 'M', 'One Size'], 'L'), ['S', 'M', 'L', 'One Size']);
  assert.deepEqual(insertSize(['M', 'L'], 'XS'), ['XS', 'M', 'L']);
  assert.deepEqual(insertSize(['100', '110', '130'], '120'), ['100', '110', '120', '130']);
  assert.deepEqual(insertSize(['S'], 'Free'), ['S', 'Free']);
  assert.deepEqual(toggleSize(['S', 'M', 'L'], 'm'), ['S', 'L'], '取消选择时忽略大小写');
  assert.deepEqual(toggleSize(['S', 'L'], 'M'), ['S', 'M', 'L']);
});

test('新建和复制时生成不重名的名称', () => {
  assert.equal(nextAvailableName('新模板', ['新模板', '新模板 2']), '新模板 3');
  assert.equal(nextAvailableName('新模板', ['T恤']), '新模板');
  assert.equal(nextCopyName('T恤 副本', ['T恤', 'T恤 副本']), 'T恤 副本 2');
});

test('改动检测不受键顺序和 undefined 字段影响', () => {
  assert.equal(stableStringify({ a: 1, b: { c: 2, d: undefined } }), stableStringify({ b: { c: 2 }, a: 1 }));
  assert.notEqual(stableStringify({ a: [1, 2] }), stableStringify({ a: [2, 1] }));
});

test('保存前按服务端规则校验模板，包括隐藏的定价字段', () => {
  assert.deepEqual(templateErrors(template('ok')), {});
  const broken = templateErrors(template('bad', { priceMultiplier: 0, committedFulfillmentDays: 8, inventory: 1.5 }, ' '));
  assert.ok(broken.name);
  assert.match(broken.priceMultiplier ?? '', /切换到「采集价 × 倍率」/, '固定价模式下倍率无效也要提示，否则服务端会拒绝');
  assert.ok(broken.committedFulfillmentDays);
  assert.ok(broken.inventory);
  const issues = presetIssues({ templates: [template('a'), template('b', { shippingWeight: -1 }, '童装')], activeId: 'a' });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].targetId, 'b');
  assert.match(issues[0].message, /^模板「童装」：毛重不能小于 0$/);
});

test('保存栏摘要区分修改、新建、删除和复用库变化', () => {
  const saved: PresetsConfig = { templates: [template('a'), template('b'), template('c')], activeId: 'a', sizeTemplates: [], categoryFavorites: [] };
  const draft: PresetsConfig = {
    templates: [template('a', { fixedPrice: 12 }), template('b'), template('d')],
    activeId: 'b',
    sizeTemplates: [{ id: 's', name: '男装', sizes: ['S'] }],
    categoryFavorites: [],
  };
  assert.deepEqual(presetChangeSummary(saved, draft), ['修改 1 个模板', '新建 1 个', '删除 1 个', '更换默认模板', '尺码模板库']);
  assert.deepEqual(presetChangeSummary(saved, structuredClone(saved)), []);
});

test('售价预览与服务端算法一致（四舍五入到分）', () => {
  assert.equal(previewPrice({ priceMode: 'multiply', priceMultiplier: 0.075, fixedPrice: 0 }, 100), 7.5);
  assert.equal(previewPrice({ priceMode: 'multiply', priceMultiplier: 0.0333, fixedPrice: 0 }, 100), 3.33);
  assert.equal(previewPrice({ priceMode: 'fixed', priceMultiplier: 1, fixedPrice: 9.999 }, 100), 10);
});

test('旧版锚点链接仍能打开对应标签和分区', () => {
  assert.deepEqual(legacyHashTarget('#settings-shop'), { tab: 'shops' });
  assert.deepEqual(legacyHashTarget('#settings-images'), { tab: 'ai' });
  assert.deepEqual(legacyHashTarget('#settings-size'), { tab: 'templates', section: 'jset-sec-sizes' });
  assert.deepEqual(legacyHashTarget('#settings-template'), { tab: 'templates', section: undefined });
  assert.equal(legacyHashTarget('#other'), null);
});

test('AI 草稿只在真正修改后才算未保存', () => {
  const config: AiConfigPublic = {
    configured: true,
    provider: 'deepseek',
    model: 'deepseek-chat',
    preview: true,
    material: 'cotton',
    materials: [
      { id: 'cotton', name: '棉', hint: '', prompt: 'A', factoryPrompt: 'A0' },
      { id: 'polyester', name: '聚酯纤维', hint: '', prompt: 'B', factoryPrompt: 'B0' },
    ],
  };
  const draft = aiDraftFrom(config);
  assert.equal(aiDraftDirty(config, draft), false);
  assert.equal(aiDraftDirty(config, { ...draft, apiKey: '  ' }), false, '只输入空格不算改动');
  assert.equal(aiDraftDirty(config, { ...draft, prompts: { ...draft.prompts, polyester: 'B2' } }), true);
  assert.equal(aiDraftDirty(config, { ...draft, preview: false }), true);
});

test('类目属性按必填、推荐、可选排序，同级保持原顺序', () => {
  const sorted = sortBySeverity([
    { id: 1, severity: 'optional' },
    { id: 2, severity: 'Required' },
    { id: 3, severity: 'recommended' },
    { id: 4, severity: 'required' },
  ]);
  assert.deepEqual(sorted.map((item) => item.id), [2, 4, 3, 1]);
});

test('店铺状态区分已授权、待授权和缺凭证；同步授权状态不覆盖正在编辑的字段', () => {
  const base = { id: 's1', name: '一店', clientId: 'cid', hasSecret: true, connected: false };
  assert.equal(shopStatus({ ...base, connected: true, expiresAt: '2026-12-20T10:00:00.000Z' }).label, '已授权');
  assert.equal(shopStatus(base).label, '待授权');
  assert.equal(shopStatus({ ...base, hasSecret: false }).label, '缺凭证');
  assert.equal(shopStatus({ ...base, hasSecret: false }, true).label, '待授权', '刚填写还没保存的 Secret 也算已填');

  const draft: ShopsConfigPublic = { activeId: 's1', profiles: [{ ...base, name: '正在改名' }] };
  const fresh: ShopsConfigPublic = { activeId: 's1', profiles: [{ ...base, connected: true, expiresAt: '2026-12-20T10:00:00.000Z' }] };
  const merged = mergeShopStatus(draft, fresh);
  assert.equal(merged.profiles[0].name, '正在改名');
  assert.equal(merged.profiles[0].connected, true);
});
