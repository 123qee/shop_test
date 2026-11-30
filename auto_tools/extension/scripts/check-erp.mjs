import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

const result = await build({
  entryPoints: [fileURLToPath(new URL('../src/erp/field-utils.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
});
const { aliasesMatch, cellAt, classifyDraftSaveNotice, marketingCrop, shippingTemplateMatches, skuInputs, specAliases, truncateTitle, uniqueAliasMatch } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

test('草稿保存仅接受明确保存成功和 ERP 的操作成功回执', () => {
  for (const text of ['保存成功', '草稿保存成功！', '商品保存成功，共8个SKU', '操作成功', '\ue79c 操作成功 \ue6db', '您的产品编辑成功']) {
    assert.equal(classifyDraftSaveNotice(text, 'el-message--success'), 'success', text);
  }
  for (const text of ['同步成功', '上传成功', '图片处理成功', '成功', '正在保存', '同步操作成功']) {
    assert.equal(classifyDraftSaveNotice(text, 'el-message--success'), null, text);
  }
});

// 执行真实保存函数，复现 ERP 使用消息弹窗而非普通 toast 的返回方式。
const formSource = await readFile(new URL('../src/erp/aliexpress-form.ts', import.meta.url), 'utf8');
const sourceFile = ts.createSourceFile('aliexpress-form.ts', formSource, ts.ScriptTarget.Latest, true);
const waitNode = sourceFile.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'waitFor');
assert.ok(waitNode, '未找到实际字段等待函数');
const waitCode = ts.transpileModule(waitNode.getText(sourceFile), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
function waitHarness({ jump = 100, onDelay = () => {}, onCheck = () => {} } = {}) {
  let now = 0, checks = 0, delays = 0, reads = 0;
  const context = vm.createContext({
    Date: { now: () => now },
    assertSameProduct: () => { checks++; onCheck(checks); },
    delay: async () => { delays++; now += jump; onDelay(); },
  });
  vm.runInContext(waitCode, context);
  return {
    run: (read, timeout = 3000) => context.waitFor(() => { reads++; return read(); }, timeout),
    stats: () => ({ checks, delays, reads }),
  };
}

test('后台计时器延迟越过期限后仍读取本次字段结果', async () => {
  let ready = false;
  const h = waitHarness({ jump: 5000, onDelay: () => { ready = true; } });
  assert.equal(await h.run(() => ready ? '已选中目标字段' : null), '已选中目标字段');
  assert.deepEqual(h.stats(), { checks: 2, delays: 1, reads: 2 });
});

test('字段超时仍无值时结束，最后重读不延长轮询', async () => {
  const h = waitHarness({ jump: 5000 });
  assert.equal(await h.run(() => null), null);
  assert.deepEqual(h.stats(), { checks: 2, delays: 1, reads: 2 });
});

test('字段每次重读前核对商品身份，不能接受切换后的值', async () => {
  let ready = false;
  const h = waitHarness({ jump: 5000, onDelay: () => { ready = true; },
    onCheck: count => { if (count === 2) throw new Error('商品页已切换'); } });
  await assert.rejects(h.run(() => ready ? '其他商品的值' : null), /商品页已切换/);
  assert.deepEqual(h.stats(), { checks: 2, delays: 1, reads: 1 });
});

test('字段已有即时值时不等待，即使等待期限为零', async () => {
  const h = waitHarness();
  assert.equal(await h.run(() => '已有值', 0), '已有值');
  assert.deepEqual(h.stats(), { checks: 1, delays: 0, reads: 1 });
});

const saveNode = sourceFile.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'saveDraft');
assert.ok(saveNode, '未找到实际草稿保存函数');
const saveCode = ts.transpileModule(saveNode.getText(sourceFile), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const visibilityNode = sourceFile.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'isVisible');
assert.ok(visibilityNode, '未找到实际控件可用性函数');
const completedDialogs = new WeakSet();
const visibilityContext = vm.createContext({ getComputedStyle: node => node.style, completedDialogs });
vm.runInContext(ts.transpileModule(visibilityNode.getText(sourceFile), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, visibilityContext);
test('后台弹层停在进入动画时仍可填写，退出及真正隐藏的控件不参与匹配', () => {
  const element = (className, parentElement = null) => ({
    className, parentElement, isConnected: true, hidden: false, getAttribute: () => null,
    style: { display: 'block', visibility: 'visible', opacity: '0' },
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  });
  assert.equal(visibilityContext.isVisible(element('el-select-dropdown el-zoom-in-top-enter')), true);
  assert.equal(visibilityContext.isVisible(element('el-select-dropdown el-zoom-in-top-leave-active')), false);
  assert.equal(visibilityContext.isVisible(element('el-dialog', element('dialog-fade-leave-to'))), false);
  const hidden = element('el-select-dropdown'); hidden.style.display = 'none';
  assert.equal(visibilityContext.isVisible(hidden), false);
  const detached = element('el-select-dropdown'); detached.isConnected = false;
  assert.equal(visibilityContext.isVisible(detached), false);
  const submitted = element('el-dialog'); completedDialogs.add(submitted);
  assert.equal(visibilityContext.isVisible(element('button', submitted)), false);
});
function saveHarness({ text = '您的产品编辑成功', alreadyVisible = false, withFailure = false, renderHidden = false, noReceipt = false, appearAtMs = 0 } = {}) {
  let saves = 0, continues = 0, elapsed = 0, closed = false;
  const opened = () => !closed && (alreadyVisible || !noReceipt && saves > 0 && elapsed >= appearAtMs);
  const wrapper = { className: 'el-dialog__wrapper', hidden: false, style: { get display() { return opened() ? 'block' : 'none'; } } };
  const dialog = {
    isConnected: true, hidden: false, closest: () => wrapper,
    className: 'el-dialog message-dialog', innerText: `消息提示 ${text} 创建产品 继续编辑`,
    textContent: `消息提示 ${text} 创建产品 继续编辑`,
    querySelector: () => ({ innerText: text, textContent: text }), matches: selector => selector === '.el-dialog.message-dialog',
    querySelectorAll: () => [{ innerText: '创建产品', click: () => assert.fail('不能点击创建产品') }, { innerText: '继续编辑', click: () => { continues++; closed = true; } }],
  };
  const failure = { className: 'el-message--error', innerText: '保存失败', textContent: '保存失败', matches: () => false, querySelector: () => ({ innerText: '保存失败', textContent: '保存失败' }) };
  const save = { innerText: '保存', disabled: false, click: () => { saves++; closed = false; } };
  const context = vm.createContext({
    URLSearchParams, location: { href: 'https://erp2.cnfth.com/#/product/aliexpress/add?id=123', hash: '#/product/aliexpress/add?id=123' },
    productTitle: () => 'Cotton tee', isErpEditorUrl: () => true,
    lastCompletedReport: { productId: '123', complete: true }, classifyDraftSaveNotice,
    isVisible: element => element === dialog ? opened() && !renderHidden : element === failure ? saves > 0 : true,
    document: { querySelectorAll: selector => selector === 'button' ? [save] : [
      ...(selector.includes('.el-dialog.message-dialog') ? [dialog] : []), ...(withFailure ? [failure] : []),
    ] },
    waitFor: async (read, timeout) => {
      for (const at of [0, 15000, 20000, 30000, timeout].filter(at => at <= timeout).sort((a,b) => a-b)) {
        elapsed = at; const result = read(); if (result) return result;
      }
      return null;
    },
  });
  vm.runInContext(saveCode, context);
  return { run: () => context.saveDraft('123', 'Cotton tee'), saves: () => saves, continues: () => continues };
}

test('ERP 的编辑成功弹窗确认草稿保存，继续编辑且不创建新产品', async () => {
  const h = saveHarness();
  await h.run();
  assert.equal(h.saves(), 1);
  assert.equal(h.continues(), 1);
});

test('旧成功弹窗和同步成功不算本次保存成功，失败回执优先', async () => {
  await assert.rejects(saveHarness({ alreadyVisible: true }).run(), /保存状态无法确认/);
  await assert.rejects(saveHarness({ text: '同步成功' }).run(), /保存状态无法确认/);
  await assert.rejects(saveHarness({ withFailure: true }).run(), /ERP 未保存草稿：保存失败/);
});

test('保存前隐藏的成功文案不能误算回执，实际打开后不依赖后台动画', async () => {
  await assert.rejects(saveHarness({ noReceipt: true, renderHidden: true }).run(), /保存状态无法确认/);
  const h = saveHarness({ renderHidden: true });
  await h.run();
  assert.equal(h.saves(), 1);
});

test('保存回执超过15秒到达仍可确认，且只点击保存一次', async () => {
  const h = saveHarness({ appearAtMs: 20000 });
  await h.run();
  assert.equal(h.saves(), 1);
  assert.equal(h.continues(), 1);
});

test('保存错误或警告优先，不能把未保存成功误判为成功', () => {
  for (const text of ['未保存成功', '未能保存成功', '保存不成功', '没有保存成功', '保存失败', '保存成功，但同步失败', '字段必填', '标题不能为空']) {
    assert.equal(classifyDraftSaveNotice(text, 'el-message--success'), 'failure', text);
  }
  assert.equal(classifyDraftSaveNotice('保存成功', 'el-message el-message--error'), 'failure');
  assert.equal(classifyDraftSaveNotice('操作成功', 'el-notification warning'), 'failure');
});

test('运费模板按稳定名称匹配，忽略ERP重复数量变化的copy前缀', () => {
  const configured = 'copy copy copy copy copy copy 人民币20.9预算模板';
  assert.equal(shippingTemplateMatches('copy copy copy copy copy 人民币20.9预算模板', [configured]), true);
  assert.equal(shippingTemplateMatches(configured, ['人民币20.9预算模板']), true);
  assert.equal(shippingTemplateMatches('copy copy copy copy copy 86.9卫衣运费模板', [configured]), false);
});

test('原箱下拉框前的隐藏校验值不参与结果检查', () => {
  const inputs = [
    { value: 'true', type: 'text', style: { display: 'none' } },
    { value: '是', type: 'text', style: { display: '' } },
  ];
  const visible = skuInputs({ querySelectorAll: () => inputs });
  assert.deepEqual(visible.map(input => input.value), ['是']);
  inputs[1].value = '否';
  assert.deepEqual(skuInputs({ querySelectorAll: () => inputs }).map(input => input.value), ['否']);
});

test('规格迁移匹配已知中英颜色，不猜其他规格或删除规格', () => {
  assert.equal(aliasesMatch('黑色', specAliases('Black')), true);
  assert.equal(aliasesMatch('白色', specAliases('White')), true);
  assert.equal(specAliases('Black')[0], '黑色');
  assert.equal(specAliases('White')[0], '白色');
  assert.equal(aliasesMatch('深灰色', specAliases('Black')), false);
  assert.equal(aliasesMatch('删除规格属性值', specAliases('Black')), false);
  assert.deepEqual(specAliases('Unknown print'), ['Unknown print']);
});

test('标题只保留前128个字符，不会切开emoji代理对', () => {
  assert.equal(truncateTitle('a'.repeat(184)).length, 128);
  assert.equal(truncateTitle(`${'a'.repeat(127)}😀tail`), `${'a'.repeat(127)}😀`);
  assert.equal(truncateTitle('short title'), 'short title');
});

test('夏季不能命中春夏或四季，休闲不能命中商务休闲', () => {
  assert.equal(aliasesMatch('春夏(Spring And Summer)', ['夏季', 'summer']), false);
  assert.equal(aliasesMatch('四季(Four Seasons)', ['夏季', 'summer']), false);
  assert.equal(aliasesMatch('夏季(summer)', ['夏季', 'summer']), true);
  assert.equal(aliasesMatch('商务休闲(Smart Casual)', ['休闲', 'Casual']), false);
  assert.equal(aliasesMatch('女性(Women)', ['男性', 'Men']), false);
});

test('保留中英文和嵌套括号选项的正确匹配', () => {
  for (const [value, aliases] of [
    ['中国大陆(Origin)(Mainland China)', ['中国大陆', 'Mainland China']],
    ['江西(Jiangxi)', ['江西', 'Jiangxi']],
    ['短款（4-16inch）(Short (4 - 16 Inch))', ['短款（4-16inch）', 'Short (4 - 16 Inch)']],
    ['NONE(NONE)', ['NONE']],
    ['COTTON ', ['COTTON']],
    ['是', ['是']],
  ]) assert.equal(aliasesMatch(value, aliases), true, value);
});

test('同名圆领选项由配置的 O-Neck 别名唯一消歧，不依赖排列顺序', () => {
  const options = [{ text: '圆领(round neck)' }, { text: '圆领(O-Neck)' }];
  assert.equal(uniqueAliasMatch(options, ['圆领', 'O-Neck'], option => option.text), options[1]);
  assert.equal(uniqueAliasMatch([...options].reverse(), ['圆领', 'O-Neck'], option => option.text), options[1]);
});

test('仅中文同名或重复精确选项仍拒绝选择，不靠重复配置别名增加权重', () => {
  const text = option => option;
  assert.equal(uniqueAliasMatch(['圆领(O-Neck)', '圆领(round neck)'], ['圆领'], text), null);
  assert.equal(uniqueAliasMatch(['圆领(O-Neck)', '圆领(O-Neck)'], ['圆领', 'O-Neck'], text), null);
  assert.equal(uniqueAliasMatch(['圆领(O-Neck)', '圆领(round neck)'], ['圆领', ' 圆领 '], text), null);
});

test('完整目标选项可消除同别名数量的歧义，但重复完整目标仍拒绝', () => {
  const options = ['圆领(O-Neck)(Other)', '圆领(O-Neck)'];
  assert.equal(uniqueAliasMatch(options, ['圆领(O-Neck)'], option => option), options[1]);
  assert.equal(uniqueAliasMatch([options[1], options[1]], ['圆领(O-Neck)'], option => option), null);
});

test('普通唯一选项保持匹配，无匹配或空目标不选择', () => {
  const options = ['春夏(Spring And Summer)', '夏季(summer)', '四季(Four Seasons)'];
  assert.equal(uniqueAliasMatch(options, ['夏季', 'summer'], option => option), options[1]);
  assert.equal(uniqueAliasMatch(options, ['冬季', 'winter'], option => option), null);
  assert.equal(uniqueAliasMatch(options, ['', ' '], option => option), null);
  assert.equal(uniqueAliasMatch([], ['夏季'], option => option), null);
});

// 复现 ERP 实测结构：黑色行有 index=0 的尺码格且 rowspan=2，白色行省略此格。
function rowFixture(indices) {
  const cells = indices.map(index => ({
    column: index,
    hasAttribute: key => key === 'index',
    getAttribute: key => key === 'index' ? String(index) : null,
  }));
  return { querySelectorAll: selector => {
    assert.equal(selector, ':scope > td');
    return cells;
  } };
}

test('合并尺码列后，两种颜色的价格、货值、重量、尺寸、编码仍定位同一逻辑列', () => {
  const black = rowFixture(Array.from({ length: 15 }, (_, i) => i));
  const white = rowFixture(Array.from({ length: 14 }, (_, i) => i + 1));
  for (const index of [2, 3, 5, 6, 7, 8, 10]) {
    assert.equal(cellAt(black, index).column, index);
    assert.equal(cellAt(white, index).column, index);
  }
  assert.equal(cellAt(white, 0), null);
});

test('营销图输出使用 ERP 接受的目标尺寸，分辨率不足时不做大幅放大', () => {
  assert.deepEqual(marketingCrop(1799, 1799), { portrait: false, width: 1799, height: 1799 });
  assert.deepEqual(marketingCrop(1000, 1000), { portrait: false, width: 1000, height: 1000 });
  assert.deepEqual(marketingCrop(800, 1066), { portrait: true, width: 750, height: 1000 });
  assert.deepEqual(marketingCrop(800, 800, true), { portrait: true, width: 750, height: 1000 });
  assert.equal(marketingCrop(500, 500, true), null);
  assert.equal(marketingCrop(700, 700), null);
});

test('同一首图分别生成两个营销图比例，不再按原图比例二选一', () => {
  assert.deepEqual(marketingCrop(1799, 1799, false), { portrait: false, width: 1799, height: 1799 });
  assert.deepEqual(marketingCrop(1799, 1799, true), { portrait: true, width: 750, height: 1000 });
  assert.deepEqual(marketingCrop(800, 1066, false), { portrait: false, width: 800, height: 800 });
  assert.deepEqual(marketingCrop(800, 1066, true), { portrait: true, width: 750, height: 1000 });
  assert.deepEqual(marketingCrop(800, 800, true), { portrait: true, width: 750, height: 1000 }, '方图裁切后允许轻度放大到 ERP 最低尺寸');
});
