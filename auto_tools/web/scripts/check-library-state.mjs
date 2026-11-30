import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

// Load the actual UI selector without a browser or additional test dependencies.
const sourceUrl = new URL('../src/pages/aliexpress/library-state.ts', import.meta.url);
const output = ts.transpileModule(await readFile(sourceUrl, 'utf8'), {
  fileName: sourceUrl.pathname,
  reportDiagnostics: true,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const errors = (output.diagnostics || []).filter(item => item.category === ts.DiagnosticCategory.Error);
assert.equal(errors.length, 0, errors.map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n')).join('\n'));
const {
  materialJobState, beijingDate, materialStage, stageGroup, setupBlocker, jobStepText, jobProgress, titleLimit, charCount,
} = await import(`data:text/javascript;base64,${Buffer.from(output.outputText).toString('base64')}`);

const material = { id: 'material-a', version: 3 };
function job(status, materialVersion = 3, createdAt = '2026-11-26T03:00:00Z', materialId = 'material-a') {
  return { id: `${status}-${materialVersion}`, status, materialVersion, materialId, createdAt };
}

test('无任务时可以发起创建', () => {
  const state = materialJobState(material, []);
  assert.equal(state.locked, false);
  assert.equal(state.pending, undefined);
});
test('当前版本已排队时继续原任务', () => {
  const queued = job('queued');
  const state = materialJobState(material, [queued]);
  assert.equal(state.pending, queued);
  assert.equal(state.inFlight, true);
});
for (const status of ['queued', 'running', 'uncertain']) {
  test(`旧版本 ${status} 仍阻止创建第二件商品`, () => {
    const state = materialJobState(material, [job(status, 2)]);
    assert.equal(state.locked, true);
    assert.equal(state.pending, undefined);
  });
}
for (const status of ['running', 'uncertain', 'succeeded']) {
  test(`当前版本 ${status} 阻止重复创建`, () => {
    assert.equal(materialJobState(material, [job(status)]).locked, true);
  });
}
test('旧版本已成功不阻止当前新版本创建', () => {
  assert.equal(materialJobState(material, [job('succeeded', 2)]).locked, false);
});
test('明确失败后允许再次发起', () => {
  assert.equal(materialJobState(material, [job('failed')]).locked, false);
});
test('较新的失败记录不能隐藏旧待核对任务', () => {
  const uncertain = job('uncertain', 2, '2026-11-26T01:00:00Z');
  const state = materialJobState(material, [uncertain, job('failed')]);
  assert.equal(state.job, uncertain);
  assert.equal(state.locked, true);
});
test('存在待核对结果时不提供继续排队入口', () => {
  const state = materialJobState(material, [job('queued'), job('uncertain', 2)]);
  assert.equal(state.pending, undefined);
  assert.equal(state.locked, true);
});
test('其他素材的运行任务不干扰当前素材', () => {
  const state = materialJobState(material, [job('running', 3, undefined, 'material-b')]);
  assert.equal(state.locked, false);
  assert.equal(state.job, undefined);
});
// 卡片「下一步」依据的环节判断
function stageItem({ images = ['a.webp'], matches = [], checks = {} } = {}) {
  return {
    id: 'material-a', version: 3, images,
    risk: { matches, checks: { brandsInitialized: true, hasImages: true, imagesStored: true, hasText: true, reviewed: true, ...checks } },
  };
}
const nikeMatch = { brandId: 'brand-nike', name: 'NIKE', term: 'nike', field: 'title', status: 'blocked' };
test('缺描述的素材处于待完善', () => {
  assert.equal(materialStage(stageItem({ checks: { hasText: false } }), [], 6).stage, 'incomplete');
});
test('图片超过 6 张时处于待完善', () => {
  assert.equal(materialStage(stageItem({ images: Array.from({ length: 7 }, (_, index) => `${index}.webp`) }), [], 6).stage, 'incomplete');
});
test('图片需重新上传时处于待完善', () => {
  assert.equal(materialStage(stageItem({ checks: { imagesStored: false } }), [], 6).stage, 'incomplete');
});
test('内容齐全但未核图时处于待核查', () => {
  assert.equal(materialStage(stageItem({ checks: { reviewed: false } }), [], 6).stage, 'review');
});
test('核查完成且没有任务时可以创建', () => {
  const state = materialStage(stageItem(), [], 6);
  assert.equal(state.stage, 'ready');
  assert.equal(stageGroup(state.stage), 'ready');
});
test('命中品牌优先于待核查，归到需处理', () => {
  const state = materialStage(stageItem({ matches: [nikeMatch], checks: { reviewed: false } }), [], 6);
  assert.equal(state.stage, 'attention');
  assert.equal(state.attention, 'brand');
});
test('当前版本创建失败归到需处理，并允许重新创建', () => {
  const state = materialStage(stageItem(), [job('failed')], 6);
  assert.equal(state.attention, 'failed');
  assert.equal(state.locked, false);
});
test('旧版本失败不影响当前版本创建', () => {
  assert.equal(materialStage(stageItem(), [job('failed', 2)], 6).stage, 'ready');
});
test('待核对任务优先于其他提示', () => {
  const state = materialStage(stageItem({ matches: [nikeMatch] }), [job('uncertain', 2)], 6);
  assert.equal(state.attention, 'uncertain');
  assert.equal(state.locked, true);
});
test('当前版本排队中显示为创建中，并可继续', () => {
  const state = materialStage(stageItem(), [job('queued')], 6);
  assert.equal(state.stage, 'creating');
  assert.ok(state.pending);
});
test('旧版本任务仍在排队时提示先取消', () => {
  const state = materialStage(stageItem(), [job('queued', 2)], 6);
  assert.equal(state.attention, 'stale_queue');
  assert.equal(state.pending, undefined);
});
test('执行中显示为创建中', () => {
  assert.equal(materialStage(stageItem(), [job('running')], 6).stage, 'creating');
});
test('当前版本已保存显示为已创建', () => {
  assert.equal(materialStage(stageItem(), [job('succeeded')], 6).stage, 'created');
});
test('修改后的新版本仍记得此前已创建过', () => {
  const state = materialStage(stageItem({ checks: { reviewed: false } }), [job('succeeded', 2)], 6);
  assert.equal(state.stage, 'review');
  assert.equal(state.createdJob?.materialVersion, 2);
});
test('准备中合并待完善与待核查', () => {
  assert.equal(stageGroup('incomplete'), 'preparing');
  assert.equal(stageGroup('review'), 'preparing');
  assert.equal(stageGroup('attention'), 'attention');
});
test('创建准备按品牌、店铺、插件的顺序提示', () => {
  assert.equal(setupBlocker({ brandsInitialized: false, targetShop: '', connection: 'disconnected' }), '先导入历史品牌');
  assert.equal(setupBlocker({ brandsInitialized: true, targetShop: '  ', connection: 'connected' }), '先设置目标店铺');
  assert.equal(setupBlocker({ brandsInitialized: true, targetShop: '店铺 A', connection: 'checking' }), '正在检测填表插件');
  assert.equal(setupBlocker({ brandsInitialized: true, targetShop: '店铺 A', connection: 'disconnected' }), '先连接填表插件');
  assert.equal(setupBlocker({ brandsInitialized: true, targetShop: '店铺 A', connection: 'connected' }), '');
});
test('插件回传的步骤代码显示为中文', () => {
  assert.equal(jobStepText({ status: 'running', step: 'filling' }), '正在填写商品信息');
  assert.equal(jobStepText({ status: 'running', step: '正在打开全球交易助手' }), '正在打开全球交易助手');
  assert.equal(jobStepText({ status: 'failed', step: 'opening' }), '打开新建页时停止');
  assert.equal(jobStepText({ status: 'uncertain', step: 'save_unconfirmed' }), '已点击保存，未收到保存确认');
  assert.equal(jobStepText({ status: 'succeeded', step: 'saved' }), '已保存到全球交易助手');
  assert.equal(jobStepText({ status: 'queued', step: '等待插件接收' }), '等待插件接收');
});
test('创建进度按步骤推进', () => {
  assert.equal(jobProgress({ status: 'queued', step: '等待插件接收' }), 0);
  assert.equal(jobProgress({ status: 'running', step: 'opening' }), 1);
  assert.equal(jobProgress({ status: 'running', step: 'filling' }), 2);
  assert.equal(jobProgress({ status: 'running', step: 'saving' }), 3);
});
test('标题上限与插件截短规则一致', () => {
  assert.equal(titleLimit([]), 128);
  assert.equal(titleLimit([{ id: 'titleMaxChars', value: '100', enabled: true }]), 100);
  assert.equal(titleLimit([{ id: 'titleMaxChars', value: '100', enabled: false }]), 128);
  assert.equal(titleLimit([{ id: 'titleMaxChars', value: '无效', enabled: true }]), 128);
  assert.equal(charCount('T恤👕'), 3);
});
test('北京时间跨日前保留当天日期', () => {
  assert.equal(beijingDate(new Date('2026-11-25T15:59:59Z')), '2026-11-25');
});
test('北京时间午夜切换到次日', () => {
  assert.equal(beijingDate(new Date('2026-11-25T16:00:00Z')), '2026-11-26');
});
test('北京时间跨年切换到新年', () => {
  assert.equal(beijingDate(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
});
