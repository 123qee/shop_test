import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';

// 执行产品代码中的真实函数，避免测试自行复写另一套上传逻辑。
const source = await readFile(new URL('../src/erp/aliexpress-form.ts', import.meta.url), 'utf8');
const sourceFile = ts.createSourceFile('aliexpress-form.ts', source, ts.ScriptTarget.Latest, true);
const functions = [
  'firstUploadedImage', 'waitForExistingImage', 'uploadReplacementImage',
  'physicalLabelUploaded', 'uploadPhysicalLabel', 'fillMaterialComposition',
].map(name => {
  const node = sourceFile.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === name);
  assert.ok(node, `未找到真实上传函数 ${name}`);
  return node.getText(sourceFile);
});
const code = ts.transpileModule(functions.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function uploadHarness({ previewGate, loadPreview = true, hasTrigger = true, hasInnerInput = true } = {}) {
  const events = [];
  const file = { name: 'marketing-3-4.png', type: 'image/png' };
  const image = { src: 'https://images.example.test/portrait.png', naturalWidth: 750, naturalHeight: 1000 };
  const stalePreview = { src: 'https://images.example.test/appended-preview.png', naturalWidth: 750, naturalHeight: 1000 };
  let firstImage = null, previewLoaded = false, outerWrites = 0, files = null, confirmed = false;
  let signalChanged;
  const changed = new Promise(resolve => { signalChanged = resolve; });
  const outerInput = {
    set files(_value) { outerWrites++; assert.fail('不能写入字段外层的追加上传 input'); },
    dispatchEvent() { assert.fail('不能触发字段外层的追加上传事件'); },
  };
  const firstItem = {
    querySelector(selector) {
      if (selector === '.hasImg-upload > img') return firstImage;
      if (selector === '.upload-contain .canUpload') return hasTrigger ? trigger : null;
      return null;
    },
  };
  const localTab = {
    classList: { contains: () => false },
    click() { events.push('local'); },
  };
  const innerInput = {
    set files(value) { files = value; events.push('files'); },
    get files() { return files; },
    dispatchEvent(event) {
      assert.equal(event.type, 'change');
      assert.equal(event.bubbles, true);
      assert.equal(files.length, 1);
      assert.equal(files[0], file);
      events.push('change');
      previewLoaded = loadPreview && !previewGate;
      signalChanged();
      return true;
    },
  };
  const dialog = {
    classList: { contains: name => name === 'imgUploadIng-dialog' },
    querySelector(selector) {
      if (selector === '#tab-local') return localTab;
      if (selector === 'input[type="file"][multiple]') return hasInnerInput ? innerInput : null;
      return null;
    },
    querySelectorAll(selector) {
      return selector === '.upload-img-list-content img' && previewLoaded ? [image] : [];
    },
  };
  const trigger = { click() { events.push('open'); } };
  const scope = {
    querySelector(selector) {
      if (selector === '.imgUpload') return firstItem;
      if (selector === '.imgUpload .upload-contain .canUpload') return hasTrigger ? trigger : null;
      // 旧实现会看到第二项预览，或者拿到外层 input；这两条通道都不是替换成功。
      if (selector === '.hasImg-upload > img') return firstImage || stalePreview;
      if (selector.startsWith('input')) return outerInput;
      return null;
    },
    querySelectorAll(selector) {
      return selector.includes('img') ? [stalePreview] : selector.includes('input') ? [outerInput] : [];
    },
  };
  const context = vm.createContext({
    DataTransfer: class {
      constructor() {
        this.files = [];
        this.items = { add: item => { this.files.push(item); } };
      }
    },
    Event: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    isVisible: () => true,
    visibleDialog: predicate => predicate(dialog) ? dialog : null,
    waitFor: async read => {
      let result = read();
      if (!result && previewGate && events.includes('change')) {
        await previewGate;
        previewLoaded = loadPreview;
        result = read();
      }
      return result;
    },
    clickText: (target, text) => {
      assert.equal(target, dialog);
      assert.equal(text, '确认上传');
      assert.equal(previewLoaded, true, '待上传图片加载前不能确认上传');
      assert.equal(context.firstUploadedImage(scope), null, '点击确认前只有后续预览，首项仍未绑定');
      events.push('confirm');
      confirmed = true;
      // 模拟 ERP goChange 的 isOnly 回调：替换首项后，父级保存字段才有值。
      firstImage = image;
    },
  });
  vm.runInContext(code, context);
  return {
    context, scope, file, image, stalePreview, events, changed,
    run: () => context.uploadReplacementImage(scope, file),
    setFirstImage: value => { firstImage = value; },
    outerWrites: () => outerWrites,
    confirmed: () => confirmed,
  };
}

test('首项为空时，后续追加的图片预览不能算字段已上传', () => {
  const h = uploadHarness();
  assert.equal(h.context.firstUploadedImage(h.scope), null);
  assert.equal(h.context.firstUploadedImage(null), null);
});

test('真正绑定到图片数组第一项的上传图片可识别', () => {
  const h = uploadHarness();
  h.setFirstImage(h.image);
  assert.equal(h.context.firstUploadedImage(h.scope), h.image);
  assert.notEqual(h.context.firstUploadedImage(h.scope), h.stalePreview);
});

test('走原生替换入口与弹窗本地上传，确认后首项有图且不触碰外层 input', async () => {
  const h = uploadHarness();
  await h.run();
  assert.deepEqual(h.events, ['open', 'local', 'files', 'change', 'confirm']);
  assert.equal(h.outerWrites(), 0);
  assert.equal(h.confirmed(), true);
  assert.equal(h.context.firstUploadedImage(h.scope), h.image);
});

test('本地待上传图片尚未加载时，不能提前返回成功或点击确认', async () => {
  let release;
  const previewGate = new Promise(resolve => { release = resolve; });
  const h = uploadHarness({ previewGate });
  let finished = false;
  const running = h.run().then(() => { finished = true; });
  await h.changed;
  try {
    assert.equal(finished, false);
    assert.equal(h.confirmed(), false);
    assert.equal(h.context.firstUploadedImage(h.scope), null);
  } finally {
    release();
  }
  await running;
  assert.equal(h.confirmed(), true);
});

test('待上传图片加载失败时不确认、不把后续预览算作成功', async () => {
  const h = uploadHarness({ loadPreview: false });
  await assert.rejects(h.run(), /上传窗口未加载待上传图片/);
  assert.equal(h.confirmed(), false);
  assert.equal(h.context.firstUploadedImage(h.scope), null);
  assert.equal(h.outerWrites(), 0);
});

test('原生替换入口缺失时不回退到外层追加上传', async () => {
  const h = uploadHarness({ hasTrigger: false });
  await assert.rejects(h.run(), /原生替换入口/);
  assert.deepEqual(h.events, []);
  assert.equal(h.outerWrites(), 0);
});

test('弹窗文件控件缺失时不借用字段外层 input', async () => {
  const h = uploadHarness({ hasInnerInput: false });
  await assert.rejects(h.run(), /上传窗口中的图片文件控件/);
  assert.equal(h.outerWrites(), 0);
  assert.equal(h.confirmed(), false);
});

function materialHarness({ writtenBack = true, fieldError = false } = {}) {
  let confirmed = false;
  const completedDialogs = new WeakSet();
  const ratio = { value: '' };
  const cotton = {
    checked: true, value: 'COTTON|棉',
    closest: selector => selector === '.checked-tr' ? {
      querySelector: selector => selector === 'input[type="number"]' ? ratio : null,
    } : null,
  };
  // 复现后台停帧：确认后旧弹窗仍 connected，没有 leave 类，也仍被可见性函数视为显示。
  const dialog = {
    isConnected: true, className: 'el-dialog selectArea-dialog', innerText: '设置材质比例',
    classList: { contains: name => name === 'selectArea-dialog' },
    querySelector: selector => selector === '.checked-tr input[type="checkbox"]' ? cotton : null,
    querySelectorAll: selector => selector === '.checked-tr input[type="checkbox"]' ? [cotton] : [],
  };
  const committedItem = {
    innerText: writtenBack ? '材质 COTTON 100%' : '材质 COTTON',
    classList: { contains: name => name === 'is-error' && fieldError },
  };
  const initialItem = {
    innerText: '材质 COTTON',
    querySelector: selector => selector === '.other-plate' ? { click() {} } : null,
  };
  const context = vm.createContext({
    completedDialogs,
    enabled: () => true,
    value: () => '100',
    findItem: label => { assert.equal(label, '材质'); return confirmed ? committedItem : initialItem; },
    visibleDialog: predicate => predicate(dialog) ? dialog : null,
    isVisible: () => true,
    aliasesMatch: (actual, aliases) => aliases.some(alias => actual === alias),
    setCheckboxChecked: async () => assert.fail('只有 COTTON，无需变更材质选项'),
    setInput: (input, nextValue) => { input.value = nextValue; },
    delay: async () => {},
    waitFor: async read => read(),
    clickText: (target, text) => {
      assert.equal(target, dialog);
      assert.equal(text, '确定');
      confirmed = true;
    },
  });
  vm.runInContext(code, context);
  return { run: () => context.fillMaterialComposition(), dialog, completedDialogs };
}

test('材质字段已确认回写时，旧弹窗 DOM 尚未移除也成功并标记完成', async () => {
  const h = materialHarness();
  assert.equal(await h.run(), '材质比例：已确认 COTTON 100%');
  assert.equal(h.dialog.isConnected, true);
  assert.equal(h.dialog.className.includes('leave'), false);
  assert.equal(h.completedDialogs.has(h.dialog), true);
});

test('材质字段未回写或仍有校验错误时，不能报告成功或标记旧弹窗完成', async () => {
  for (const options of [{ writtenBack: false }, { fieldError: true }]) {
    const h = materialHarness(options);
    const result = await h.run();
    assert.match(result, /ERP 仍报错，请检查/);
    assert.doesNotMatch(result, /已确认 COTTON/);
    assert.equal(h.completedDialogs.has(h.dialog), false);
  }
});

function existingImageHarness({ hasImage = true, loaded = false, delayed = false, broken = false } = {}) {
  const image = {
    src: 'https://images.example.test/already-saved-label.png',
    complete: loaded || broken, naturalWidth: loaded ? 750 : 0, naturalHeight: loaded ? 1000 : 0,
  };
  let waits = 0, replacements = 0, fetches = 0, release, signalWaiting;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { signalWaiting = resolve; });
  const scope = {
    querySelector: selector => {
      if (selector === '.imgUpload') return {
        querySelector: selector => selector === '.hasImg-upload > img' && hasImage ? image : null,
      };
      assert.fail('已有图片加载检查不能查找或点击替换入口');
    },
  };
  const context = vm.createContext({
    enabled: () => true,
    findItem: () => scope,
    isVisible: () => true,
    value: () => 'assets/physical-label.png',
    chrome: { runtime: { getURL: path => path } },
    fetch: async () => { fetches++; return { ok: true, blob: async () => ({ type: 'image/png', size: 1200 }) }; },
    File: class {},
    waitFor: async (read, timeout) => {
      waits++;
      assert.equal(timeout, 20000, '已有图片加载应保留20秒等待窗口');
      let result = read();
      if (!result) {
        signalWaiting();
        if (delayed) {
          await gate;
          result = read();
        }
      }
      return result;
    },
  });
  vm.runInContext(code, context);
  // 本组验证真实 label 调用链在加载检查失败时不会继续替换；替换本身由前面的测试验证。
  context.uploadReplacementImage = async () => { replacements++; };
  return {
    waiting,
    run: () => context.waitForExistingImage(scope),
    runLabel: () => context.uploadPhysicalLabel('材质比例：已确认 COTTON 100%'),
    load: () => { image.complete = true; image.naturalWidth = 750; image.naturalHeight = 1000; release(); },
    counts: () => ({ waits, replacements, fetches }),
  };
}

test('已绑定首图延迟下载时等待加载完成，再复用原图且不重复上传实物标签', async () => {
  const h = existingImageHarness({ delayed: true });
  let finished = false;
  const running = h.runLabel().then(result => { finished = true; return result; });
  await h.waiting;
  try {
    assert.equal(finished, false);
    assert.deepEqual(h.counts(), { waits: 1, replacements: 0, fetches: 0 });
  } finally {
    h.load();
  }
  assert.equal(await running, '纺织品实物标签：已有图片，未重复上传');
  assert.deepEqual(h.counts(), { waits: 1, replacements: 0, fetches: 0 });
});

test('已有首图已加载或字段没有首图时直接结束加载检查', async () => {
  for (const options of [{ loaded: true }, { hasImage: false }]) {
    const h = existingImageHarness(options);
    await h.run();
    assert.deepEqual(h.counts(), { waits: 0, replacements: 0, fetches: 0 });
  }
});

test('已有图片下载超时或加载损坏时拒绝继续，不获取新文件或触发替换', async () => {
  for (const options of [{}, { broken: true }]) {
    const h = existingImageHarness(options);
    await assert.rejects(h.runLabel(), /已有字段图片未加载完成，请检查网络后重试/);
    assert.deepEqual(h.counts(), { waits: 1, replacements: 0, fetches: 0 });
  }
});
