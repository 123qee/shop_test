import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

async function loadModule(path) {
  const result = await build({ entryPoints: [fileURLToPath(new URL(path, import.meta.url))], bundle: true, format: 'esm', write: false });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
const { isLibraryNewUrl, savedLibraryIdentity, LIBRARY_NEW_URL } = await loadModule('../src/library/protocol.ts');
const { classifyDraftSaveNotice } = await loadModule('../src/erp/field-utils.ts');
const source = await readFile(new URL('../src/erp/library-create.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('library-create.ts', source, ts.ScriptTarget.Latest, true);
const declaration = name => {
  const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node, `未找到真实函数 ${name}`);
  return ts.transpileModule(node.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
};
const listenerNode = ast.statements.find(node => ts.isExpressionStatement(node) && node.getText(ast).startsWith('chrome.runtime.onMessage.addListener'));
assert.ok(listenerNode);
const listenerCode = ts.transpileModule(listenerNode.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function harness(options = {}) {
  let saves = 0, continues = 0, shown = !!options.oldNotice;
  const title = { value: 'Ocean Test Tee' }, shop = { value: 'Fixture shop' };
  const images = [{ naturalWidth: 1200, src: 'https://erp.test/image-a.jpg' }, { naturalWidth: 1200, src: 'https://erp.test/image-b.jpg' }];
  if (options.reorder) images.reverse();
  const location = { href: options.existingProduct ? `${LIBRARY_NEW_URL}?id=1234` : LIBRARY_NEW_URL };
  const noticeText = options.noticeText || '您的产品创建成功';
  const notice = {
    innerText: noticeText, className: options.errorClass ? 'el-message--error' : 'el-dialog message-dialog',
    querySelector: () => ({ innerText: noticeText }),
    matches: () => true,
    querySelectorAll: () => [{ innerText: '继续编辑', click: () => {
      continues++;
      if (!options.noId) location.href = `${LIBRARY_NEW_URL}?id=5678`;
      if (options.navigateToOtherProduct) { location.href = `${LIBRARY_NEW_URL}?id=9999`; title.value = 'Another existing product'; }
    } }],
  };
  const saveButton = { innerText: '保存', disabled: false, click: () => { saves++; shown = true; } };
  const listeners = [];
  const window = {}; window.top = window;
  const context = vm.createContext({
    window, location, token: 'job-token', cancelled: false, initialUrl: LIBRARY_NEW_URL, saving: null, filling: null,
    proof: { title: 'Ocean Test Tee', shop: 'Fixture shop', description: 'Local fixture only', imageSources: ['https://erp.test/image-a.jpg', 'https://erp.test/image-b.jpg'] },
    report: { complete: !options.partial, issues: options.partial ? ['字段缺失'] : [] },
    isLibraryNewUrl, savedLibraryIdentity, classifyDraftSaveNotice,
    normalize: text => text.replace(/\s+/g, ' ').trim(),
    visible: element => element !== notice || shown,
    verifyLibraryFieldState: () => options.fieldIssues || [],
    waitFor: async read => { const result = read(); if (!result) throw new Error('超时未确认'); return result; },
    document: {
      querySelector: selector => selector.includes('error-Subject') ? title : selector.includes('error-ShopID') ? shop
        : selector.includes('iframe') ? { contentDocument: { body: { innerText: options.changedDescription ? 'Changed text' : 'Local fixture only' } } } : null,
      querySelectorAll: selector => selector.includes('.hasImg-upload') ? images
        : selector === '.el-dialog' ? options.blockedDialog ? [{}] : []
        : selector === 'button,.button,[role="button"]' ? [saveButton] : [notice],
    },
    chrome: { runtime: { id: 'extension-id', onMessage: { addListener: fn => listeners.push(fn) } } },
  });
  for (const name of ['assertNew', 'clickExact', 'productImages', 'descriptionText', 'verifyContents', 'verify', 'save']) vm.runInContext(declaration(name), context);
  vm.runInContext(listenerCode, context);
  return {
    run: () => context.save(), saves: () => saves, continues: () => continues, location,
    send: message => new Promise(resolve => listeners[0](message, { id: 'extension-id' }, resolve)),
  };
}

test('真实页面保存函数核查图文与店铺，再接受新回执和新商品ID', async () => {
  const h = harness();
  const result = await h.run();
  assert.equal(result.saved, true); assert.equal(result.remoteId, '5678');
  assert.equal(h.saves(), 1); assert.equal(h.continues(), 1);
});

test('重复SAVE消息共用同一保存promise，不再次点击保存', async () => {
  const h = harness();
  const results = await Promise.all([
    h.send({ type: 'ERP_LIBRARY_SAVE', token: 'job-token' }),
    h.send({ type: 'ERP_LIBRARY_SAVE', token: 'job-token' }),
  ]);
  assert.ok(results.every(result => result.saved === true)); assert.equal(h.saves(), 1);
});

test('图片顺序、描述、字段或页面身份改变时，真实保存函数不点击按钮', async t => {
  for (const options of [{ reorder: true }, { changedDescription: true }, { fieldIssues: ['SKU价格已改变'] }, { existingProduct: true }, { partial: true }, { blockedDialog: true }]) {
    await t.test(JSON.stringify(options), async () => {
      const h = harness(options); await assert.rejects(h.run()); assert.equal(h.saves(), 0);
    });
  }
});

test('旧提示、图片上传成功、错误提示及没有新商品ID不能确认为已创建', async t => {
  for (const options of [{ oldNotice: true }, { noticeText: '图片上传成功' }, { errorClass: true }, { noId: true }, { navigateToOtherProduct: true }]) {
    await t.test(JSON.stringify(options), async () => {
      const h = harness(options); await assert.rejects(h.run()); assert.equal(h.saves(), 1);
    });
  }
});

test('不匹配的任务token不能保存页面', async () => {
  const h = harness();
  assert.equal((await h.send({ type: 'ERP_LIBRARY_SAVE', token: 'other-job' })).ok, false);
  assert.equal(h.saves(), 0);
});
