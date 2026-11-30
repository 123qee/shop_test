import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import ts from 'typescript';
import { build } from 'esbuild';

const extensionRoot = fileURLToPath(new URL('..', import.meta.url));
const sourcePath = path.join(extensionRoot, 'src/erp/aliexpress-form.ts');
const VERSION = 'spec-split-assets-v1';
const reusedNames = [
  'fillMarketingImages', 'makeMarketingImageFile', 'uploadReplacementImage', 'waitForExistingImage',
  'isVisible', 'visibleDialog', 'visibleMarketingEditor', 'marketingSlot', 'marketingImage',
  'firstUploadedImage', 'validMarketingImage', 'waitFor', 'delay', 'setInput', 'clickText',
];

function extractFunctions(source) {
  const parsed = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true);
  const functions = new Map();
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && reusedNames.includes(node.name?.text)) functions.set(node.name.text, node);
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  const printer = ts.createPrinter();
  return reusedNames.map(name => {
    const original = functions.get(name);
    if (!original) throw new Error(`未找到需要复用的真实函数 ${name}`);
    let node = original;
    if (name === 'fillMarketingImages') {
      // 独立素材流程必须首错停止，不继续下一比例或下一编号。
      const transformed = ts.transform(node, [context => root => {
        const rewrite = current => {
          if (ts.isCatchClause(current)) return ts.factory.updateCatchClause(current, current.variableDeclaration,
            ts.factory.createBlock([ts.factory.createThrowStatement(ts.factory.createIdentifier(current.variableDeclaration?.name.getText(parsed) || 'error'))], true));
          return ts.visitEachChild(current, rewrite, context);
        };
        return ts.visitNode(root, rewrite);
      }]);
      node = transformed.transformed[0];
      const result = printer.printNode(ts.EmitHint.Unspecified, node, parsed);
      transformed.dispose();
      return result;
    }
    const rename = name === 'validMarketingImage' ? 'actualValidMarketingImage'
      : name === 'uploadReplacementImage' ? 'actualUploadReplacementImage' : null;
    if (rename) node = ts.factory.updateFunctionDeclaration(node, node.modifiers, node.asteriskToken,
      ts.factory.createIdentifier(rename), node.typeParameters, node.parameters, node.type, node.body);
    return printer.printNode(ts.EmitHint.Unspecified, node, parsed);
  }).join('\n');
}

/** 返回可直接传给 browser_evaluate 的函数字符串；不使用 eval、新权限或持久化桥。 */
export async function buildSpecSplitAssetHelper(options = {}) {
  const extracted = extractFunctions(await readFile(sourcePath, 'utf8'));
  const contents = `
import { marketingImageLayout, marketingImageSources } from './src/erp/field-utils.ts';
export function install(config = {}) {
  const VERSION = ${JSON.stringify(VERSION)};
  if (window.__erpSpecSplitAssets?.getStatus?.().busy) throw new Error('已有编号素材正在上传，不能重新注入');
  const completedDialogs = new WeakSet();
  const panel = { classList: { add() {}, remove() {} } };
  const refresh = () => {};
  let editor = null;
  let expectedHref = location.href;
  let expectedShop = config.expectedShopId ?? config.expectedShop;
  let expectedCategory = config.expectedCategoryId ?? config.expectedCategory;
  let currentGroup = null;
  let busy = false;
  let stopped = null;
  const completed = new Map();

  function emptyId(value) { return value == null || value === '' || value === 0 || value === '0'; }
  function nativeEditor() {
    const candidates = new Set();
    const inspect = element => {
      let instance = element?.__vue__;
      for (let depth = 0; instance && depth < 6; depth++, instance = instance.$parent) {
        if (typeof instance.getAllFormData === 'function' && instance.$refs?.baseInfoForm?.formData && (instance.form1 || instance.$data?.form1)) candidates.add(instance);
      }
    };
    for (const element of [...document.querySelectorAll('div.erp-flex.aliexpress,.new-product')].slice(0, 20)) inspect(element);
    if (!candidates.size) for (const element of [...document.querySelectorAll('div')].slice(0, 5000)) inspect(element);
    if (candidates.size !== 1) throw new Error('未找到唯一原生速卖通编辑组件');
    return [...candidates][0];
  }
  function assertSameProduct() {
    const url = new URL(location.href);
    const [route, query = ''] = url.hash.split('?');
    if (url.origin !== 'https://erp2.cnfth.com' || route !== '#/product/aliexpress/add'
      || url.searchParams.has('id') || new URLSearchParams(query).has('id') || location.href !== expectedHref) throw new Error('素材助手只允许在无商品ID的全新原生编辑页运行');
    const instance = nativeEditor();
    const form = instance.form1 || instance.$data.form1;
    const data = instance.$data || {};
    const ids = [form.SeqID, data.form1?.SeqID, instance.SeqID, instance.resetData?.SeqID, instance.infoData?.SeqID,
      data.resetData?.SeqID, data.infoData?.SeqID];
    if (ids.some(value => !emptyId(value))) throw new Error('原生编辑组件仍关联已有商品，拒绝上传');
    if ([instance.from, data.from].some(from => from != null && !['', 'new', 'add'].includes(from))) throw new Error('原生编辑组件不是全新创建状态，请强制刷新新建页');
    if (editor && instance !== editor) throw new Error('原生编辑组件已切换，素材上传已停止');
    if (expectedShop != null && String(form.ShopID) !== String(expectedShop)) throw new Error('店铺与素材助手预期不一致');
    if (expectedCategory != null && String(form.CategoryID) !== String(expectedCategory)) throw new Error('类目与素材助手预期不一致');
    return instance;
  }
  function imageUrl(portrait) {
    const image = marketingImage(portrait);
    return image?.currentSrc || image?.src || '';
  }
  function absoluteUrl(value) {
    if (typeof value !== 'string' || !value) return '';
    try { const url = new URL(value, location.href); return /^https?:$/.test(url.protocol) ? url.href : ''; } catch { return ''; }
  }
  function firstProductPhoto() {
    assertSameProduct();
    if (!currentGroup) throw new Error('尚未指定本组黑色主图');
    return { src: currentGroup.blackImageUrl, sources: [currentGroup.blackImageUrl] };
  }
  function validMarketingImage(portrait) {
    assertSameProduct();
    return !!currentGroup && !!imageUrl(portrait)
      && absoluteUrl(imageUrl(portrait)) !== currentGroup.previous[Number(portrait)].imageUrl
      && actualValidMarketingImage(portrait);
  }
  async function uploadReplacementImage(scope, file) {
    assertSameProduct();
    return actualUploadReplacementImage(scope, file);
  }
  ${extracted}

  editor = assertSameProduct();
  const initialForm = editor.form1 || editor.$data.form1;
  expectedShop ??= initialForm.ShopID;
  expectedCategory ??= initialForm.CategoryID;
  assertSameProduct();
  const api = {
    getStatus() { return { version: VERSION, busy, stopped, completedKeys: [...completed.keys()], currentKey: currentGroup?.key ?? null }; },
    async uploadGroup(input) {
      assertSameProduct();
      if (busy) throw new Error('上一组素材仍在上传');
      if (stopped) throw new Error('上一组上传失败，已停止后续编号：' + stopped);
      if (!input || typeof input.key !== 'string' || !input.key.trim() || input.key.length > 120) throw new Error('编号key无效');
      if (completed.has(input.key)) throw new Error('该编号已经生成素材，不能重复上传');
      if (typeof input.blackImageUrl !== 'string' || !input.blackImageUrl.startsWith('https://')) throw new Error('请提供本组明确的HTTPS黑色主图地址');
      const source = absoluteUrl(input.blackImageUrl);
      if (!source || !source.startsWith('https://')) throw new Error('请提供本组明确的HTTPS黑色主图地址');
      if (visibleDialog()) throw new Error('新建页已有待处理弹窗，未开始上传');
      const base = editor.$refs.baseInfoForm.formData;
      currentGroup = { key: input.key, blackImageUrl: source, previous: [false, true].map(portrait => ({
        imageUrl: absoluteUrl(imageUrl(portrait)), fieldUrl: absoluteUrl(base[portrait ? 'MarketImageL' : 'MarketImageS']),
      })) };
      busy = true;
      try {
        const log = await fillMarketingImages();
        assertSameProduct();
        const result = await waitFor(() => {
          const currentBase = editor.$refs.baseInfoForm.formData;
          const images = [false, true].map(portrait => {
            const image = marketingImage(portrait);
            const field = portrait ? 'MarketImageL' : 'MarketImageS';
            const url = absoluteUrl(currentBase[field]);
            if (!image || !validMarketingImage(portrait) || !url || url !== absoluteUrl(imageUrl(portrait))
              || url === currentGroup.previous[Number(portrait)].fieldUrl) return null;
            return { field, url: currentBase[field], width: image.naturalWidth, height: image.naturalHeight };
          });
          return images.every(Boolean) && !visibleDialog() ? {
            key: input.key, blackImageUrl: source, MarketImageS: currentBase.MarketImageS, MarketImageL: currentBase.MarketImageL,
            dimensions: { square: { width: images[0].width, height: images[0].height }, portrait: { width: images[1].width, height: images[1].height } },
            previous: currentGroup.previous, log,
          } : null;
        }, 20000);
        if (!result) throw new Error('两比例新图片尚未同步到原生保存字段，已停止后续编号');
        completed.set(input.key, result);
        return result;
      } catch (error) {
        stopped = error?.message || String(error);
        throw error;
      } finally { busy = false; currentGroup = null; }
    },
  };
  window.__erpSpecSplitAssets = api;
  return { installed: true, version: VERSION, expectedShop, expectedCategory, reusedFunctions: ${JSON.stringify(reusedNames)}, savesOrPublishes: false };
}
`;
  const result = await build({ stdin: { contents, resolveDir: extensionRoot, sourcefile: 'spec-split-assets.ts', loader: 'ts' },
    bundle: true, write: false, format: 'iife', globalName: '__erpSpecSplitAssetBundle', platform: 'browser', target: 'chrome110', legalComments: 'none' });
  return `() => {\n${result.outputFiles[0].text}\nreturn __erpSpecSplitAssetBundle.install(${JSON.stringify(options)});\n}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const readArg = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const output = readArg('--out') || '/tmp/erp-spec-asset-helper.js';
  const expectedShop = readArg('--shop');
  const expectedCategory = readArg('--category');
  await writeFile(output, await buildSpecSplitAssetHelper({ expectedShop, expectedCategory }), 'utf8');
  console.log(JSON.stringify({ output, expectedShop, expectedCategory, savesOrPublishes: false }));
}
