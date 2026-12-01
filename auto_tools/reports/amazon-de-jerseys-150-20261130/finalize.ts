import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRepository } from '../../server/src/repositories/product-repository.js';
import { auditService } from '../../server/src/services/audit-service.js';
import { getDb } from '../../server/src/db/index.js';
const root=path.dirname(fileURLToPath(import.meta.url));
const read=(name:string)=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
const plan=read('final-review-plan.json'),run=read('run.json');
const baseline=new Set(read('baseline-amazon.json').map((x:any)=>x.id));
const task='amazon-de-jerseys-150-20261130';
const dry=process.argv.includes('--dry-run');
if(plan.length!==175||plan.filter((x:any)=>x.status==='qualified').length!==150)throw Error('Unexpected decision counts');
const backupDir=path.join(root,'original-record-backups');
if(!dry)fs.mkdirSync(backupDir,{recursive:true});
const output=getDb().transaction(()=>{
 let qualified=0,excluded=0,variants=0;
 for(const item of plan){
  const before=productRepository.get(item.id);
  if(!before||baseline.has(before.id)||before.collected.source!=='amazon'||before.collected.sourceProductId!==item.asin||Date.parse(before.createdAt)<Date.parse(run.started_at)||before.edited||before.joomProductId||before.joomListings?.length||before.status==='published')throw Error('Outside authorized unpublished batch: '+item.asin);
  if(!item.variants.length||/cotton|baumwoll|cotone|algod/i.test(item.composition))throw Error('Invalid material or variants');
  const reviewedAt=new Date().toISOString();
  const collectionReview={task,status:item.status,reason:item.reason,shortSleeve:true,cottonExcluded:true,materialComposition:item.composition,sport:item.sport,visualReviewImage:'visual-review/'+item.asin+'.jpg',sourceUrl:item.sourceUrl,sizeNeedsConfirmation:item.sizeNeedsConfirmation,reviewedAt};
  const collected={...before.collected,
   attributes:{...before.collected.attributes,'Material composition':item.composition,'Sleeve length':'Short Sleeve'},
   variants:item.status==='qualified'?item.variants:before.collected.variants,
   raw:{...before.collected.raw,collectionTask:task,collectionReview,observedProductFacts:item.evidence.facts,observedProductDescription:item.evidence.description,observedDetailText:item.evidence.details,observedDetailUrl:item.sourceUrl,observedSelectedColor:item.evidence.selectedColor,observedSelectedSize:item.evidence.selectedSize,selectedStyleScope:item.scope,originalVariantCount:item.originalVariantCount,retainedVariantCount:item.status==='qualified'?item.retainedVariantCount:before.collected.variants.length,sourceSizeRecoveredFromObservedLabel:item.sizeRecoveredFromPublicSelection,sourceMaterialEvidence:{composition:item.composition,url:item.sourceUrl,reviewedAt}}};
  const grouping={groupId:item.groupId,material:item.material,source:'manual' as const,reason:'公开成分及主图复核：非棉短袖球服；人群不明确时保留待判断'};
  const needsUpdate=before.collected.raw?.collectionTask!==task||before.collected.raw?.collectionReview?.status!==item.status||before.collected.raw?.collectionReview?.materialComposition!==item.composition||JSON.stringify(before.collected.variants)!==JSON.stringify(collected.variants)||before.grouping?.groupId!==item.groupId||before.grouping?.material!==item.material;
  if(!dry&&needsUpdate){
   const file=path.join(backupDir,before.id+'.json');if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify(before,null,2));
   productRepository.update(before.id,{collected,grouping,templateId:null,templateConfirmed:false});
   auditService.record({productId:before.id,action:'collect.quality.review',summary:item.status==='qualified'?'德国站非棉短袖球服：计入150款有效清单':'德国站球服复核：相近/重复/备选款不计入150款',before:{grouping:before.grouping,variantCount:before.collected.variants.length,collectionReview:before.collected.raw?.collectionReview,templateId:before.templateId,templateConfirmed:before.templateConfirmed},after:{grouping,variantCount:collected.variants.length,collectionReview,templateConfirmed:false}});
  }
  if(item.status==='qualified'){qualified++;variants+=item.variants.length;}else excluded++;
 }
 return {dryRun:dry,reviewed:plan.length,qualified,excluded,variants};
}).immediate();
if(!dry)fs.writeFileSync(path.join(root,'finalize-result.json'),JSON.stringify(output,null,2));
console.log(JSON.stringify(output));
