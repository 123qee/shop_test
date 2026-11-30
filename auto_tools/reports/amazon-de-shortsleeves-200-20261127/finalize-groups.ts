// Correct catalog groups using the reviewed age/garment evidence; no template changes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRepository } from '../../server/src/repositories/product-repository.js';
import { auditService } from '../../server/src/services/audit-service.js';
import { getDb } from '../../server/src/db/index.js';
const root=path.dirname(fileURLToPath(import.meta.url));
const rows=JSON.parse(fs.readFileSync(path.join(root,'selected-200-source-records.json'),'utf8'));
const results=JSON.parse(fs.readFileSync(path.join(root,'ingest-results.json'),'utf8'));
const run=JSON.parse(fs.readFileSync(path.join(root,'run.json'),'utf8'));
const old=new Set(JSON.parse(fs.readFileSync(path.join(root,'baseline-amazon.json'),'utf8')).map((x:any)=>x.id));
if(rows.length!==200||Object.values(results).some((x:any)=>x.state!=='saved')||Object.keys(results).length!==200)throw Error('All 200 items must be newly saved first');
const dry=process.argv.includes('--dry-run');
const output=getDb().transaction(()=>{
  let corrected=0;
  for(const r of rows){
    const before=productRepository.get(results[r.asin].id);
    if(!before||old.has(before.id)||before.collected.sourceProductId!==r.asin||Date.parse(before.createdAt)<Date.parse(run.started_at)||before.edited||before.joomProductId)throw Error('Outside this unedited unpublished collection');
    let wanted=before.grouping?.groupId;
    if(r.category==='kids-short')wanted='kids-short';
    else if(!wanted||wanted.startsWith('kids-')||!wanted.endsWith('short')){
      const fits=[...new Set(before.collected.variants.map(v=>v.options?.['Fit Type']).filter(Boolean))];
      wanted=fits.length===1&&fits[0]==='Women'?'women-short':fits.length===1&&fits[0]==='Men'?'men-short':'short';
    }
    if(wanted===before.grouping?.groupId)continue;
    corrected++;
    const grouping={...before.grouping,groupId:wanted as any,material:before.grouping?.material??'unknown',source:'manual' as const,reason:'采集复核：按来源实际成人/儿童尺码版型及短袖主图归类'};
    if(!dry){
      const dir=path.join(root,'group-review-backups');fs.mkdirSync(dir,{recursive:true});
      const target=path.join(dir,before.id+'.json');if(!fs.existsSync(target))fs.writeFileSync(target,JSON.stringify(before,null,2));
      productRepository.update(before.id,{grouping});
      auditService.record({productId:before.id,action:'collect.group.review',summary:'德国短袖100成人+100童装：复核分类',before:{grouping:before.grouping},after:{grouping}});
    }
  }
  return {dryRun:dry,reviewed:200,correctedGroups:corrected};
}).immediate();
console.log(JSON.stringify(output));
