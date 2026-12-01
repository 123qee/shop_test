import { JoomAdapter } from '../../server/src/marketplaces/joom/adapter.ts';
import {readFile,writeFile}from'node:fs/promises';
const adapter=new JoomAdapter();
const ids=['6aa277bc33883401e843f38d','6aa9fdb534c05f0151de5d98'];
const results=[];
for(const id of ids){
const snap=JSON.parse(await readFile(new URL('./'+id+'-api-before.json',import.meta.url),'utf8'));
const client=adapter.clientForShop(snap.shopId);const path='/products?id='+id;const b:any=await client.request('GET',path);const last=b.extraImages.at(-1);
const expected=id==='6aa277bc33883401e843f38d'?'d474428767f4ee9e63f01277c3aa466f1beaa4c1':'f690c37e375422aa0d4e38b58e370b60520efcfc';
if(!last.processed.some((x:any)=>x.url.includes(expected)))throw Error('Gallery changed');
const kept=b.extraImages.slice(0,-1).map((x:any)=>x.origUrl);
await client.request('POST','/products/update?id='+id,{extraImages:kept});
const a:any=await client.request('GET',path);
const stable=(x:any)=>(x.variants||[]).map((v:any)=>[v.id,v.sku,v.price,v.currency,v.inventory,v.shippingPrice,v.size,v.colors,v.enabled]);
const r={id,removedImage:last,keptImageCount:1+a.extraImages.length,expectedGallery:JSON.stringify(a.extraImages.map((x:any)=>x.origUrl))===JSON.stringify(kept),mainUnchanged:a.mainImage.origUrl===b.mainImage.origUrl,variantsUnchanged:JSON.stringify(stable(a))===JSON.stringify(stable(b)),contentUnchanged:a.name===b.name&&a.description===b.description,state:a.state,at:new Date().toISOString()};
await writeFile(new URL('./'+id+'-api-final-images.json',import.meta.url),JSON.stringify(a,null,2));results.push(r);console.log(JSON.stringify({...r,removedImage:last.origUrl}));
}
await writeFile(new URL('./image-cleanup-verification.json',import.meta.url),JSON.stringify(results,null,2));

