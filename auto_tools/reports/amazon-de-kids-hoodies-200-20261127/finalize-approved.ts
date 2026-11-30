import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRepository } from '../../server/src/repositories/product-repository.js';
import { auditService } from '../../server/src/services/audit-service.js';
import { getDb } from '../../server/src/db/index.js';
const root=path.dirname(fileURLToPath(import.meta.url));
const results=JSON.parse(fs.readFileSync(path.join(root,'ingest-results.json'),'utf8'));
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8'));
const decisions=JSON.parse(fs.readFileSync(path.join(root,'visual-decisions.json'),'utf8'));
const old=new Set(JSON.parse(fs.readFileSync(path.join(root,'baseline-amazon.json'),'utf8')).map((x:any)=>x.id));
const dry=process.argv.includes('--dry-run');
const output=getDb().transaction(()=>{let reviewed=0,corrected=0;
  for(const [asin,r]of Object.entries(results)as Array<[string,any]>){
    if(r.state!=='saved')continue;
    const before=productRepository.get(r.id);
    if(!before||old.has(before.id)||before.collected.sourceProductId!==asin||Date.parse(before.createdAt)<Date.parse(run.started_at)||before.edited||before.joomProductId||before.collected.raw?.collectionTask!=='amazon-de-kids-hoodies-200-20261127')throw Error('Outside this unpublished unedited batch');
    reviewed++;
    const decision=decisions[asin];
    if(decision?.status==='excluded'&&before.collected.raw?.collectionReview?.status!=='excluded'){
      corrected++;
      const collected={...before.collected,raw:{...before.collected.raw,collectionReview:{...before.collected.raw?.collectionReview,status:'excluded',reason:decision.reason,reviewedAt:new Date().toISOString()}}};
      if(!dry){const dir=path.join(root,'group-review-backups');fs.mkdirSync(dir,{recursive:true});const f=path.join(dir,before.id+'.json');if(!fs.existsSync(f))fs.writeFileSync(f,JSON.stringify(before,null,2));productRepository.update(before.id,{collected});auditService.record({productId:before.id,action:'collect.quality.review',summary:'德国童装连帽卫衣：同款排除，不计入合格200款',before:{collectionReview:before.collected.raw?.collectionReview},after:{collectionReview:collected.raw.collectionReview}});}
    }
    if(before.grouping?.groupId==='kids-sweat')continue;corrected++;
    const grouping={...before.grouping,groupId:'kids-sweat' as const,material:before.grouping?.material??'unknown',source:'manual' as const,reason:'童装连帽卫衣复核：儿童尺码、连帽及拉链/口袋生产规则已核对'};
    if(!dry){const dir=path.join(root,'group-review-backups');fs.mkdirSync(dir,{recursive:true});const f=path.join(dir,before.id+'.json');if(!fs.existsSync(f))fs.writeFileSync(f,JSON.stringify(before,null,2));productRepository.update(before.id,{grouping});auditService.record({productId:before.id,action:'collect.group.review',summary:'德国童装连帽卫衣：已复核分组',before:{grouping:before.grouping},after:{grouping}});}
  }return{dryRun:dry,reviewed,corrected};
}).immediate();console.log(JSON.stringify(output));
