/** Build a temporary, narrowly scoped adapter for the ERP's existing authenticated save API.
 * It never publishes, edits the source item, or changes the blank editor's product identity.
 */
export function buildSpecSplitNativeApiAdapter({sourceProductId,shopId,categoryId,groups}) {
  if(!Array.isArray(groups)||groups.length!==16)throw new Error('The approved sixteen-group source plan is required');
  const approvedGroups=groups.map(group=>({group:Number(group.design),title:group.title,
    codes:group.skuProperty.map(sku=>sku.SkuCode),sizeIds:group.sizes.map(size=>String(size.id)),
    bindings:group.skuProperty.map(sku=>{const size=sku.SkuPropertyList.find(p=>String(p.SkuPropertyID)==='5');const color=sku.SkuPropertyList.find(p=>String(p.SkuPropertyID)==='14');return {code:sku.SkuCode,skuId:sku.SkuID,sizeId:String(size.SkuPropertyValueID),sizeName:size.SkuPropertyValueName,colorId:String(color.SkuPropertyValueID),colorName:color.SkuPropertyValueName,colorDefinition:color.PropertyValueDefinitionName||''};}),
    images:Object.fromEntries(group.skuProperty.map(sku=>{const color=sku.SkuPropertyList.find(p=>String(p.SkuPropertyID)==='14');return [String(color.SkuPropertyValueID),color.SkuImage];}))}));
  const scope={sourceProductId:String(sourceProductId),shopId:String(shopId),categoryId:String(categoryId),groupCount:16,approvedGroups};
  return `() => {
    const scope=${JSON.stringify(scope)};
    const assertBlank=()=>{
      const route=new URL(location.href);
      const hash=route.hash.split('?');
      if(route.origin!=='https://erp2.cnfth.com'||hash[0]!=='#/product/aliexpress/add'||new URLSearchParams(hash[1]||'').get('id'))throw Error('Split adapter requires a fresh blank editor');
      const vm=[...document.querySelectorAll('div.erp-flex.aliexpress')].map(e=>e.__vue__).find(v=>v?.$refs?.baseInfoForm&&typeof v.getAllFormData==='function');
      if(!vm)throw Error('Blank editor not ready');
      const exists=x=>x!==undefined&&x!==null&&x!==''&&x!==0&&x!=='0';
      for(const value of [vm.form1?.SeqID,vm.SeqID,vm.resetData?.SeqID,vm.infoData?.SeqID])if(exists(value))throw Error('An existing product is attached; no create operation allowed');
      return vm;
    };
    assertBlank();
    if(window.__erpSpecSplitNative){
      if(JSON.stringify(window.__erpSpecSplitNative.scope)!==JSON.stringify(scope))throw Error('A different split job is already attached');
      return {installed:true,reused:true,sourceProductId:scope.sourceProductId};
    }
    let api;
    const moduleId='__erp_spec_split_'+Date.now();
    if(typeof window.webpackJsonp!=='function')throw Error('Native ERP module loader unavailable');
    window.webpackJsonp([], {[moduleId]:function(module,exports,require){api=require('6FtA').a;}}, [moduleId]);
    if(typeof api?.AddOrSetProduct!=='function'||typeof api?.GetProductDetailById!=='function')throw Error('Native ERP draft service unavailable');
    const receipts=new Map();
    const validate=(group,payload)=>{
      if(!Number.isInteger(group)||group<1||group>scope.groupCount)throw Error('Unapproved split group');
      const approved=scope.approvedGroups.find(item=>item.group===group);
      if(!approved)throw Error('Group missing from approved source plan');
      if(String(payload.ShopID)!==scope.shopId||String(payload.CategoryID)!==scope.categoryId)throw Error('Unexpected shop/category');
      for(const key of ['SeqID','ProductID','PublishStatus','InstallVideoPublishStatus','ProductStatusType','IsAutoGenerateImageAndDetail'])if(payload[key]!==undefined&&payload[key]!==null&&payload[key]!=='')throw Error('Create payload includes an existing identity or publish instruction: '+key);
      if(payload.Subject!==approved.title||!payload.Subject?.includes('Style Group '+String(group).padStart(2,'0'))||Array.from(payload.Subject).length>128)throw Error('Split group title mismatch');
      if(!Array.isArray(payload.SkuProperty)||payload.SkuProperty.length!==16)throw Error('Every group must retain 16 SKUs');
      const ids=new Set(),codes=new Set(),combinations=new Set(),sizes=new Map(),colors=new Map();
      for(const sku of payload.SkuProperty){
        if(!sku.SkuID||ids.has(sku.SkuID)||!sku.SkuCode||codes.has(sku.SkuCode))throw Error('Duplicate or empty SKU identity');
        ids.add(sku.SkuID);codes.add(sku.SkuCode);
        if(!approved.codes.includes(sku.SkuCode))throw Error('SKU code is outside the approved source mapping');
        if(!String(sku.SkuCode).startsWith('IC'+scope.sourceProductId+'-D'+String(group).padStart(2,'0')+'-'))throw Error('Untraceable SKU code');
        if(sku.SeqID||sku.ProductID||sku.PairProductId)throw Error('Source/warehouse SKU reference cannot be reused');
        if(Number(sku.SkuPrice)!==85||Number(sku.CargoPrice)!==45||Number(sku.SkuStock)!==999||Number(sku.PackageWeight)!==0.22||Number(sku.PackageLength)!==20||Number(sku.PackageWidth)!==20||Number(sku.PackageHeight)!==2||sku.OriginalBox!==true)throw Error('SKU values do not match configured fields');
        const props=sku.SkuPropertyList||[];
        if(props.length!==2)throw Error('Only the preserved size and mapped color are allowed');
        const size=props.find(p=>String(p.SkuPropertyID)==='5'),color=props.find(p=>String(p.SkuPropertyID)==='14');
        if(!size||!color||!['193','29'].includes(String(color.SkuPropertyValueID))||!color.SkuImage)throw Error('Missing legal size/color/image');
        const binding=approved.bindings.find(item=>item.code===sku.SkuCode);
        if(!binding||sku.SkuID!==binding.skuId||String(size.SkuPropertyValueID)!==binding.sizeId||size.SkuPropertyValueName!==binding.sizeName||String(color.SkuPropertyValueID)!==binding.colorId||color.SkuPropertyValueName!==binding.colorName||(color.PropertyValueDefinitionName||'')!==binding.colorDefinition)throw Error('SKU code/size/color binding differs from the approved source');
        if(!approved.sizeIds.includes(String(size.SkuPropertyValueID))||approved.images[String(color.SkuPropertyValueID)]!==color.SkuImage)throw Error('Size or color image differs from the approved source');
        const combination=String(size.SkuPropertyValueID)+'|'+String(color.SkuPropertyValueID);
        if(combinations.has(combination))throw Error('Duplicate size/color combination');
        combinations.add(combination);
        sizes.set(String(size.SkuPropertyValueID),size.SkuPropertyValueName);
        colors.set(String(color.SkuPropertyValueID),color.SkuImage);
      }
      if(sizes.size!==8||colors.size!==2)throw Error('Source variant matrix is incomplete');
      if(!payload.MarketImageS||!payload.MarketImageL||payload.MarketImageS===payload.MarketImageL)throw Error('Both generated marketing images are required');
      if(!Array.isArray(payload.ImageUrls)||payload.ImageUrls.length<2)throw Error('Both source color images are required');
      for(const image of colors.values())if(!payload.ImageUrls.includes(image))throw Error('Color image missing from product photos');
    };
    window.__erpSpecSplitNative={
      scope,
      async create(group,payload){
        assertBlank();validate(group,payload);
        if(receipts.has(group))throw Error('Group already submitted; check its existing receipt before retrying');
        receipts.set(group,{state:'submitted'});
        const response=await api.AddOrSetProduct(payload);
        const result=response?.data;
        if(result?.Status!==true){receipts.set(group,{state:'rejected',error:result?.ErrorMessage});throw Error(result?.ErrorMessage||'Native ERP rejected the draft');}
        const id=String(result.Data);
        if(!/^\\d+$/.test(id)||id===scope.sourceProductId||id==='28574315'||[...receipts.values()].some(r=>r.id===id))throw Error('Unexpected returned product identity; stop and inspect');
        const receipt={state:'saved',id,group,sourceProductId:scope.sourceProductId};receipts.set(group,receipt);
        return receipt;
      },
      async read(id){
        if(!/^\\d+$/.test(String(id)))throw Error('Invalid draft ID');
        const response=await api.GetProductDetailById(String(id));
        if(response?.data?.Status!==true)throw Error(response?.data?.ErrorMessage||'Cannot verify draft');
        return response.data.Data;
      },
      receipts(){return [...receipts.entries()].map(([group,receipt])=>({group,...receipt}));}
    };
    return {installed:true,sourceProductId:scope.sourceProductId,groupCount:scope.groupCount};
  }`;
}
