import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRepository } from '../../server/src/repositories/product-repository.js';
import { auditService } from '../../server/src/services/audit-service.js';
import { getDb } from '../../server/src/db/index.js';
const root=path.dirname(fileURLToPath(import.meta.url));
const read=(n:string)=>JSON.parse(fs.readFileSync(path.join(root,n),'utf8'));
const plan=read('final-review-plan.json'),run=read('run.json');
const baseline=new Set(read('baseline-amazon.json').map((x:any)=>x.id));
const task='amazon-de-kids-cotton-hoodie-sets-150-20261130',dry=process.argv.includes('--dry-run');
if(plan.length!==218||plan.filter((x:any)=>x.status==='qualified').length!==150)throw Error('Unexpected counts');
const backupDir=path.join(root,'original-record-backups');if(!dry)fs.mkdirSync(backupDir,{recursive:true});
const result=getDb().transaction(()=>{
 let qualified=0,excluded=0,variants=0,materialPending=0;
 for(const item of plan){
  const before=productRepository.get(item.id);
  if(!before||baseline.has(before.id)||before.collected.source!=='amazon'||before.collected.sourceProductId!==item.asin||Date.parse(before.createdAt)<Date.parse(run.started_at)||before.edited||before.joomProductId||before.joomListings?.length||!['collected','discarded'].includes(before.status))throw Error('Outside own unpublished batch: '+item.asin);
  if(!item.variants.length||!item.composition)throw Error('Missing evidence');
  const good=item.status==='qualified',reviewedAt=new Date().toISOString();
  const collectionReview={task,status:item.status,reason:item.reason,...(good?{hood:true,pieces:2,solidBase:true,localizedPrint:true,topZipper:item.topZipper,topPockets:item.topPockets}:{}),materialComposition:item.composition,materialNeedsConfirmation:item.materialNeedsConfirmation,materialLabel:item.materialLabel,sizeNeedsConfirmation:item.sizeNeedsConfirmation,countingRule:'同图不同底色分别计款，尺码不重复计数',visualReviewImage:'visual-review/'+item.asin+'.jpg',sourceUrl:item.sourceUrl,reviewedAt};
  const note=good?'采集复核：童装连帽卫衣＋长裤套装；'+(item.topZipper?'拉链款上衣有袋':'套头款原图无上衣口袋')+'。面料原文：'+item.materialLabel+'。'+(item.materialNeedsConfirmation?'仅作印花参考，生产前核实成分比例。':'')+(item.sizeNeedsConfirmation?'尺码待核实。':''):'';
  const collected={...before.collected,
   ...(good?{description:[before.collected.description||'',note].filter(Boolean).join('\n\n'),attributes:{...before.collected.attributes,'Material composition':item.composition,'面料复核':item.materialLabel,'款式复核':item.topZipper?'连帽拉链上衣有袋＋长裤':'连帽套头上衣无袋＋长裤',...(item.sizeNeedsConfirmation?{'尺码复核':'尺码待核实'}:{})},variants:item.variants}:{}),
   raw:{...before.collected.raw,collectionTask:task,collectionReview,originalSourceTitle:before.collected.title,observedProductFacts:item.evidence.facts,observedProductDescription:item.evidence.description,observedDetailText:item.evidence.details,observedDetailUrl:item.sourceUrl,observedSelectedColor:item.evidence.selectedColor,observedSelectedSize:item.evidence.selectedSize,selectedStyleScope:item.scope,originalVariantCount:item.originalVariantCount,retainedVariantCount:good?item.variants.length:before.collected.variants.length,sourceSizeRecoveredFromObservedLabel:item.sizeRecoveredFromPublicSelection,sourceMaterialEvidence:{composition:item.composition,url:item.sourceUrl,reviewedAt}}};
  const grouping=good?{groupId:'kids-sweat',material:item.material,source:'manual' as const,reason:item.materialNeedsConfirmation?'童装印花连帽套装；棉含量待核实，仅印花参考':'童装印花连帽套装；保留原站棉含量比例'}:before.grouping;
  const status=good?'collected' as const:'discarded' as const;
  if(!dry){
   const file=path.join(backupDir,before.id+'.json');if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify(before,null,2));
   productRepository.update(before.id,{collected,grouping,status,templateId:null,templateConfirmed:false});
   auditService.record({productId:before.id,action:'collect.quality.review',summary:good?'德国站童装连帽套装：计入150款色清单':'德国站童装套装复核：'+item.reason,before:{status:before.status,grouping:before.grouping,variantCount:before.collected.variants.length,collectionReview:before.collected.raw?.collectionReview},after:{status,grouping,variantCount:collected.variants.length,collectionReview,templateConfirmed:false}});
   if(!good&&before.status!=='discarded')auditService.record({productId:before.id,action:'product.discard',summary:'采集复核后移入可恢复废弃箱：'+item.reason,before:{status:before.status},after:{status}});
  }
  if(good){qualified++;variants+=item.variants.length;materialPending+=Number(item.materialNeedsConfirmation);}else excluded++;
 }
 return {dryRun:dry,reviewed:plan.length,qualified,excluded,variants,materialPending};
}).immediate();
if(!dry)fs.writeFileSync(path.join(root,'finalize-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
