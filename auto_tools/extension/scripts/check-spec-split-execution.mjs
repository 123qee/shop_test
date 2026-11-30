import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const script=fileURLToPath(new URL('./spec-split-execution.mjs',import.meta.url));
const sourceProductId='28574320',productId='9000001';
function fixture(){
  const skus=[],mapping=[];
  for(const color of ['193','29'])for(let i=0;i<8;i++){
    const code=`IC28574320-D01-${color}-${100+i}`,image=`https://images.example.test/source-${color}.png`;
    const sku={SkuID:`14:${color};5:${100+i}`,SkuCode:code,SkuPrice:85,CargoPrice:45,SkuStock:999,PackageWeight:0.22,PackageLength:20,PackageWidth:20,PackageHeight:2,OriginalBox:true,
      SkuPropertyList:[{SkuPropertyID:'14',SkuPropertyValueID:color,SkuImage:image},{SkuPropertyID:'5',SkuPropertyValueID:String(100+i)}]};
    skus.push(sku);mapping.push({skuCode:code,targetColorId:color,sizeId:String(100+i),imageUrl:image});
  }
  const filenameS='a'.repeat(32)+'.jpg',filenameL='b'.repeat(32)+'.jpg';
  const temp=name=>`https://erp2-product.cnfth.com/file/company/image/ErpProductImageTemp/temporary/${name}`;
  const saved=name=>`https://erp2-product.cnfth.com/file/company/image/17649/00/${productId}/${name}`;
  const payload={ShopID:'400',CategoryID:'100',Subject:'Cotton T-shirt Style Group 01',SkuProperty:skus,MarketImageS:temp(filenameS),MarketImageL:temp(filenameL)};
  const prepared={readyToCreate:true,readiness:'READY',group:1,payload};
  const plan={sourceProductId,shopId:'400',categoryId:'100',colorPropertyId:'14',sizePropertyId:'5',removedFixedProperties:[],groups:[{design:1,title:payload.Subject,mapping}]};
  const payloadHash=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const result={receipt:{state:'saved',group:1,id:productId,sourceProductId},payloadHash,
    fresh:{...structuredClone(payload),SeqID:productId,ProductID:-1,ProductStatusType:'ReadyRelease',MarketImageS:saved(filenameS),MarketImageL:saved(filenameL)}};
  return {prepared,plan,result};
}
async function harness(t){
  const dir=await mkdtemp(path.join(tmpdir(),'erp-spec-execution-check-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const data=fixture(),files=Object.fromEntries(['prepared','plan','result','journal','browser'].map(key=>[key,path.join(dir,key+(key==='browser'?'.js':'.json'))]));
  const save=async key=>writeFile(files[key],JSON.stringify(data[key],null,2));
  await Promise.all(['prepared','plan','result'].map(save));
  const run=mode=>spawnSync(process.execPath,[script,mode,files.prepared,files.journal,mode==='stage'?files.browser:files.result,...(mode==='verify'?[files.plan]:[])],{encoding:'utf8'});
  const journal=async()=>JSON.parse(await readFile(files.journal,'utf8'));
  return {data,files,save,run,journal};
}
const passed=result=>assert.equal(result.status,0,result.stderr||result.stdout);
const failed=(result,pattern)=>{assert.notEqual(result.status,0);assert.match(result.stderr,pattern);};

test('stage只准备脚本并先持久化不确定提交，重复stage不能重复发起',async t=>{
  const h=await harness(t);passed(h.run('stage'));
  assert.equal(JSON.parse(h.run('verify').stdout).state,'verified');
  const before=await readFile(h.files.journal,'utf8');
  failed(h.run('stage'),/already has a receipt or uncertain submission/);
  assert.equal(await readFile(h.files.journal,'utf8'),before);
});

test('ReadyRelease及CollectionBox负ProductID草稿可验证，营销图搬迁同hash不误报',async t=>{
  for(const status of ['ReadyRelease','CollectionBox'])await t.test(status,async t=>{
    const h=await harness(t);h.data.result.fresh.ProductStatusType=status;await h.save('result');
    passed(h.run('stage'));passed(h.run('verify'));
    const record=(await h.journal()).groups['1'];assert.equal(record.state,'verified');assert.deepEqual(record.issues,[]);
  });
});

test('fresh商品ID必须与已保存回执绑定，不符时保留saved-unverified且禁止重提',async t=>{
  const h=await harness(t);passed(h.run('stage'));
  h.data.result.fresh.SeqID='9000002';await h.save('result');
  failed(h.run('verify'),/Fresh product identity does not match/);
  const record=(await h.journal()).groups['1'];assert.equal(record.state,'saved-unverified');assert.equal(record.productId,productId);
  failed(h.run('stage'),/already has a receipt or uncertain submission/);
  h.data.result.fresh.SeqID=productId;await h.save('result');passed(h.run('verify'));
});

test('不同源商品回执不能写入执行journal',async t=>{
  const h=await harness(t);passed(h.run('stage'));
  h.data.result.receipt.sourceProductId='other-source';await h.save('result');
  failed(h.run('verify'),/different source product/);assert.equal((await h.journal()).groups['1'].state,'submitting');
});

test('不同组不能复用同一个已保存商品ID，包括尚未核验的回执',async t=>{
  for(const state of ['verified','saved-unverified'])await t.test(state,async t=>{
    const h=await harness(t);passed(h.run('stage'));
    const journal=await h.journal();journal.groups['2']={state,productId};await writeFile(h.files.journal,JSON.stringify(journal));
    failed(h.run('verify'),/already assigned to another group/);assert.equal((await h.journal()).groups['1'].state,'submitting');
  });
});

test('篡改payload或回执hash不能核验别的提交',async t=>{
  for(const target of ['prepared','result'])await t.test(target,async t=>{
    const h=await harness(t);passed(h.run('stage'));
    if(target==='prepared')h.data.prepared.payload.Subject+=' changed';else h.data.result.payloadHash='wrong';
    await h.save(target);failed(h.run('verify'),/Receipt\/payload does not match/);
    assert.equal((await h.journal()).groups['1'].state,'submitting');
  });
});

test('发布状态或正ProductID不能当未发布草稿通过',async t=>{
  for(const [key,value]of[['ProductID',123456],['ProductStatusType','Online']])await t.test(key,async t=>{
    const h=await harness(t);passed(h.run('stage'));h.data.result.fresh[key]=value;await h.save('result');
    failed(h.run('verify'),/not an unpublished draft/);assert.equal((await h.journal()).groups['1'].state,'saved-unverified');
  });
});

test('资产hash、公司目录或域名变化不会被目录搬迁兼容误放行',async t=>{
  const mutations=[url=>url.replace('a'.repeat(32),'c'.repeat(32)),url=>url.replace('/company/','/other-company/'),url=>url.replace('erp2-product.cnfth.com','other.example.test')];
  for(const [i,mutate]of mutations.entries())await t.test(String(i),async t=>{
    const h=await harness(t);passed(h.run('stage'));h.data.result.fresh.MarketImageS=mutate(h.data.result.fresh.MarketImageS);await h.save('result');
    failed(h.run('verify'),/Marketing image assets were not saved/);assert.equal((await h.journal()).groups['1'].state,'saved-unverified');
  });
});
