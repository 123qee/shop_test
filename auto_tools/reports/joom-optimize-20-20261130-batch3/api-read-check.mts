import { JoomAdapter } from '../../server/src/marketplaces/joom/adapter.ts';
import { shopService } from '../../server/src/services/shop-service.ts';
import { writeFile } from 'node:fs/promises';
const adapter=new JoomAdapter();
console.log(JSON.stringify({shops:shopService.getPublic().profiles.map(p=>({id:p.id,name:p.name,storeId:p.storeId,connected:p.connected}))}));
const p=await adapter.getProduct({id:'6aa9fbaf37b38d01195a3a42'});
await writeFile(new URL('./api-read-product.json',import.meta.url),JSON.stringify(p,null,2));
const raw=p.raw as any;
console.log(JSON.stringify({id:p.id,shopId:p.shopId,state:p.state,name:p.name,description:raw.description,keys:Object.keys(raw),variantCount:raw.variants?.length,variantKeys:Object.keys(raw.variants?.[0]||{}),richContent:raw.richContent}));

