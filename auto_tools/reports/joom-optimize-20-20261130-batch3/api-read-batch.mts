import { JoomAdapter } from '../../server/src/marketplaces/joom/adapter.ts';
import { readFile, writeFile } from 'node:fs/promises';
const plans=JSON.parse(await readFile(new URL('./plans.json',import.meta.url),'utf8'));
const adapter=new JoomAdapter();
const norm=(s:any)=>(s||'').replace(/\s+/g,' ').trim();
let queue=[...plans];
async function run(){while(queue.length){const plan=queue.shift();try{const p=await adapter.getProduct({id:plan.id});await writeFile(new URL('./'+plan.id+'-api-before.json',import.meta.url),JSON.stringify(p,null,2));const r=p.raw as any;console.log(JSON.stringify({index:plan.index,id:p.id,shopId:p.shopId,name:p.name,state:p.state,variants:r.variants?.length,titleMatch:p.name===plan.title,descriptionMatch:norm(r.description)===norm(plan.description),originalDescriptionMatch:plan.oldDescription?norm(r.description)===norm(plan.oldDescription):null,images:[r.mainImage,...r.extraImages||[]],richContent:r.richContent,attributes:r.attributes}));}catch(e){console.log(JSON.stringify({id:plan.id,error:String(e)}));}}}
await Promise.all([run(),run(),run()]);

