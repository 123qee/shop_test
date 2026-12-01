import { JoomAdapter } from '../../server/src/marketplaces/joom/adapter.ts';
import { readFile, writeFile } from 'node:fs/promises';
const plans=JSON.parse(await readFile(new URL('./plans.json',import.meta.url),'utf8'));
const adapter=new JoomAdapter();
const norm=(s:any)=>(s||'').replace(/\s+/g,' ').trim();
const variants=(p:any)=>(p.variants||[]).map((v:any)=>Object.fromEntries(['id','sku','mainImage','price','msrPrice','currency','colors','size','shippingWeight','shippingLength','shippingWidth','shippingHeight','committedFulfillmentDays','enabled','inventory','shippingPrice'].map(k=>[k,v[k]]))).sort((a:any,b:any)=>a.id.localeCompare(b.id));
const results=[];
for(const plan of plans){
 const snapshot=JSON.parse(await readFile(new URL('./'+plan.id+'-api-before.json',import.meta.url),'utf8'));
 const client=adapter.clientForShop(snapshot.shopId);
 const path='/products?id='+encodeURIComponent(plan.id);
 try{
 const before:any=await client.request('GET',path);
 if(before.id!==plan.id||before.storeId!==snapshot.raw.storeId)throw new Error('Product/store changed');
 let changed=false;
 if(before.name!==plan.title||norm(before.description)!==norm(plan.description)){
  if(!plan.oldDescription||norm(before.description)!==norm(plan.oldDescription))throw new Error('Content changed since review');
  await writeFile(new URL('./'+plan.id+'-api-preupdate.json',import.meta.url),JSON.stringify(before,null,2));
  await client.request('POST','/products/update?id='+encodeURIComponent(plan.id),{name:plan.title,description:plan.description});
  changed=true;
 }
 let after:any;
 for(let i=0;i<5;i++){after=await client.request('GET',path);if(after.name===plan.title&&norm(after.description)===norm(plan.description))break;await new Promise(r=>setTimeout(r,1000));}
 const result={id:plan.id,index:plan.index,shopId:snapshot.shopId,changed,saved:after.name===plan.title&&norm(after.description)===norm(plan.description),state:after.state,hasActiveVersion:after.hasActiveVersion,variantCount:after.variants?.length,variantsUnchanged:JSON.stringify(variants(before))===JSON.stringify(variants(after)),imagesUnchanged:JSON.stringify([before.mainImage,...before.extraImages||[]])===JSON.stringify([after.mainImage,...after.extraImages||[]]),enabledUnchanged:before.enabled===after.enabled,storeUnchanged:before.storeId===after.storeId,at:new Date().toISOString()};
 await writeFile(new URL('./'+plan.id+'-api-after.json',import.meta.url),JSON.stringify(after,null,2));
 results.push(result);console.log(JSON.stringify(result));
 await writeFile(new URL('./api-verification.json',import.meta.url),JSON.stringify(results,null,2));
 if(!result.saved||!result.variantsUnchanged||!result.imagesUnchanged)break;
 }catch(e){const failure={id:plan.id,error:String(e)};results.push(failure);console.log(JSON.stringify(failure));await writeFile(new URL('./api-verification.json',import.meta.url),JSON.stringify(results,null,2));break;}
}

