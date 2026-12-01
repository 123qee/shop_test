import { JoomAdapter } from '../../server/src/marketplaces/joom/adapter.ts';
import { shopService } from '../../server/src/services/shop-service.ts';
const adapter=new JoomAdapter();
console.log(JSON.stringify({shops:shopService.getPublic().profiles.map(p=>({id:p.id,name:p.name,storeId:p.storeId,connected:p.connected}))}));
const p=await adapter.getProduct({id:'6aa9fbaf37b38d01195a3a42'});
console.log(JSON.stringify({keys:Object.keys(p),product:p},(key,value)=>/access.?token|refresh.?token|secret/i.test(key)?undefined:value));

