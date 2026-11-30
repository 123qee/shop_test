/** Operator-side journal + browser-script preparation. No network or publication calls. */
import {readFile,writeFile,rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const assert=(value,message)=>{if(!value)throw Error(message);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function sameSavedAsset(expected,actual){
  if(expected===actual)return true;
  try{const a=new URL(expected),b=new URL(actual),name=a.pathname.split('/').at(-1);
    const company=url=>url.pathname.split('/image/')[0];
    return a.protocol==='https:'&&b.protocol==='https:'&&a.origin===b.origin&&company(a)===company(b)
      &&/^[a-f0-9]{24,}\.(?:jpe?g|png|webp)$/i.test(name)&&name===b.pathname.split('/').at(-1);
  }catch{return false;}
}
async function atomic(file,value){const tmp=file+'.next';await writeFile(tmp,JSON.stringify(value,null,2));await rename(tmp,file);}
async function readJournal(file){try{return JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;return {sourceProductId:'28574320',approvedGroups:16,draftOnly:true,groups:{}};}}

const [mode,preparedPath,journalPath,otherPath,planPath]=process.argv.slice(2);
assert(['stage','verify'].includes(mode)&&preparedPath&&journalPath&&otherPath,'Usage: stage PREPARED JOURNAL JS | verify PREPARED JOURNAL RECEIPT PLAN');
const prepared=JSON.parse(await readFile(preparedPath,'utf8'));
assert(prepared.readyToCreate===true&&prepared.readiness==='READY'&&prepared.group>=1&&prepared.group<=16,'Only READY approved groups may be submitted');
const journal=await readJournal(journalPath),group=String(prepared.group),payloadHash=hash(prepared.payload);
assert(journal.sourceProductId==='28574320'&&journal.draftOnly===true,'Wrong execution journal');

if(mode==='stage'){
  assert(!journal.groups[group],`Group ${group} already has a receipt or uncertain submission; inspect it before retrying`);
  const script=`async () => {
    if(!window.__erpSpecSplitNative)throw Error('Native adapter missing');
    const receipt=await window.__erpSpecSplitNative.create(${prepared.group},${JSON.stringify(prepared.payload)});
    try {const fresh=await window.__erpSpecSplitNative.read(receipt.id);return JSON.parse(JSON.stringify({receipt,fresh,payloadHash:${JSON.stringify(payloadHash)}}));}
    catch(error){return {receipt,payloadHash:${JSON.stringify(payloadHash)},verificationError:error.message};}
  }`;
  await writeFile(otherPath,script);
  journal.groups[group]={state:'submitting',payloadHash,preparedPath,scriptPath:otherPath,startedAt:new Date().toISOString()};
  await atomic(journalPath,journal);
  console.log(JSON.stringify({group:prepared.group,state:'submitting',script:otherPath,networkCalls:false}));
}else{
  assert(planPath,'A source plan is required for verification');
  const result=JSON.parse(await readFile(otherPath,'utf8'));
  assert(['submitting','saved-unverified'].includes(journal.groups[group]?.state)&&journal.groups[group].payloadHash===payloadHash&&result.payloadHash===payloadHash
    &&(!journal.groups[group].productId||journal.groups[group].productId===String(result.receipt?.id)),'Receipt/payload does not match the staged operation');
  const productId=String(result.receipt?.id);
  assert(result.receipt?.state==='saved'&&String(result.receipt.group)===group&&/^\d+$/.test(productId)&&productId!==journal.sourceProductId,'Missing independent saved draft receipt');
  assert(String(result.receipt.sourceProductId)===journal.sourceProductId,'Saved receipt belongs to a different source product');
  assert(!Object.entries(journal.groups).some(([otherGroup,entry])=>otherGroup!==group&&String(entry.productId)===productId),'Saved product identity is already assigned to another group');
  journal.groups[group]={...journal.groups[group],state:'saved-unverified',productId:String(result.receipt.id),receiptPath:otherPath};
  await atomic(journalPath,journal);
  assert(result.fresh&&!result.verificationError,'Draft exists but fresh verification failed; do not resubmit');
  assert(String(result.fresh.SeqID)===productId,'Fresh product identity does not match the saved receipt');
  const built=await build({entryPoints:[fileURLToPath(new URL('../src/erp/spec-split.ts',import.meta.url))],bundle:true,format:'esm',write:false});
  const {verifySavedSpecSplit}=await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
  const artifact=JSON.parse(await readFile(planPath,'utf8')),plan=artifact.plan||artifact;
  const expected=plan.groups.find(x=>x.design===prepared.group),fresh=result.fresh;
  const issues=verifySavedSpecSplit(plan,expected,{productId:fresh.SeqID,shopId:fresh.ShopID,categoryId:fresh.CategoryID,title:fresh.Subject,skus:fresh.SkuProperty});
  for(const sku of fresh.SkuProperty||[])for(const key of ['SkuPrice','CargoPrice','SkuStock','PackageWeight','PackageLength','PackageWidth','PackageHeight','OriginalBox']){
    const expectedSku=prepared.payload.SkuProperty.find(x=>x.SkuCode===sku.SkuCode);
    if(!expectedSku||String(sku[key])!==String(expectedSku[key]))issues.push(`Saved SKU field differs: ${sku.SkuCode}/${key}`);
  }
  if(!sameSavedAsset(prepared.payload.MarketImageS,fresh.MarketImageS)||!sameSavedAsset(prepared.payload.MarketImageL,fresh.MarketImageL))issues.push('Marketing image assets were not saved');
  // ERP gives unpublished newly-created items a negative internal ProductID.
  if(Number(fresh.ProductID)>0||!['CollectionBox','ReadyRelease'].includes(fresh.ProductStatusType))issues.push('Returned item is not an unpublished draft');
  journal.groups[group]={...journal.groups[group],state:issues.length?'saved-unverified':'verified',issues,verifiedAt:new Date().toISOString()};
  await atomic(journalPath,journal);
  assert(!issues.length,JSON.stringify(issues));
  console.log(JSON.stringify({group:prepared.group,productId:String(result.receipt.id),state:'verified',skuCount:fresh.SkuProperty.length,status:fresh.ProductStatusType}));
}
