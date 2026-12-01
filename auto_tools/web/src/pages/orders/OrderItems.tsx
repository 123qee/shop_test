import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatChinaDateTime, POLYESTER_TYPES, POLYESTER_TYPE_LABELS, type OrderPreviewLine, type OrderSortOrder, type PolyesterType } from '@shared/orders';
import type { ProductMaterial } from '@shared/types';
import { MATERIAL_OPTIONS, shortChinaDateTime } from './order-ui';
import { lineTooltip, type OrderItem } from './order-view';

export type { OrderItem } from './order-view';

const SIZE_RULE = '平台尺码 → 拿货尺码。聚酯纤维拿货尺码保留原值；其他童装拿货尺码增大一码，160 不变；成人棉质尺码按原规则换算。';

interface Props {
  items: OrderItem[];
  view: 'list' | 'cards';
  onlyNew: boolean;
  sortOrder: OrderSortOrder;
  excludedLineUids: Set<string>;
  selectedImages: Record<string, string[]>;
  onChangeExport: (lines: OrderPreviewLine[], checked: boolean) => void;
  onChangeMaterial: (lines: OrderPreviewLine[], material: ProductMaterial) => void;
  onChangePolyesterType: (lines: OrderPreviewLine[], type: PolyesterType | null) => void;
  onChangeImages: (lines: OrderPreviewLine[], images: string[]) => void;
  disabled: boolean;
}

export function OrderItems({ items, view, onlyNew, sortOrder, excludedLineUids, selectedImages, onChangeExport, onChangeMaterial, onChangePolyesterType, onChangeImages, disabled }: Props) {
  const [limit, setLimit] = useState(50);
  const [zoom, setZoom] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (zoom && !dialog.current?.open) dialog.current?.showModal();
    if (!zoom && dialog.current?.open) dialog.current?.close();
  }, [zoom]);

  function selection({ line, bucket }: OrderItem) {
    const exported = onlyNew && Boolean(line.exportedAt);
    return <label className="orders-check" title={exported ? '已经导出，自动跳过；可在导出记录下载原文件' : bucket.excluded ? '确认材质并在方案中启用后才能导出' : '取消勾选只跳过本次导出'}>
      <input type="checkbox" aria-label={`导出订单 ${line.orderId} ${line.variantSku || line.title || '商品'}`} checked={!exported && !bucket.excluded && !excludedLineUids.has(line.uid)} disabled={disabled || exported || bucket.excluded} onChange={(event) => onChangeExport([line], event.target.checked)} />
      {view === 'cards' && '本次导出'}
    </label>;
  }

  function material({ line, bucket }: OrderItem) {
    const known = MATERIAL_OPTIONS.some((option) => option.id === line.material);
    const locked = disabled || (onlyNew && Boolean(line.exportedAt));
    const needsType = !bucket.excluded && (!onlyNew || !line.exportedAt) && !excludedLineUids.has(line.uid);
    return <div className="orders-item-material">
      <select className="orders-select" aria-label={`订单 ${line.orderId} ${line.variantSku || line.title || '商品'}的材质`} value={known ? line.material : 'unknown'} disabled={locked} onChange={(event) => onChangeMaterial([line], event.target.value as ProductMaterial)}>
        <option value="unknown">待确认 · 不导出</option>
        {MATERIAL_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
      {line.material === 'polyester' && <>
        <select className="orders-select" aria-label={`订单 ${line.orderId} ${line.variantSku || line.title || '商品'}的聚酯类型`} value={line.polyesterType ?? ''} disabled={locked} required={needsType} onChange={(event) => onChangePolyesterType([line], event.target.value as PolyesterType || null)}>
          <option value="">选平板 / 针眼</option>
          {POLYESTER_TYPES.map((type) => <option key={type} value={type}>{POLYESTER_TYPE_LABELS[type]}</option>)}
        </select>
        {needsType && !line.polyesterType && <small className="orders-pending-note">请选择类型后再导出</small>}
      </>}
      {bucket.excluded && <small className="orders-pending-note">{known ? '请在高级设置中启用此材质' : '确认材质后才能导出'}</small>}
    </div>;
  }

  function images(line: OrderPreviewLine, expanded: boolean) {
    const selected = selectedImages[line.uid] ?? line.selectedImages;
    if (!line.imageUrls.length) return expanded ? <span className="orders-sub">暂无图片，请重新同步</span> : null;
    // 列表里只有一张图时没有可选的，不显示选图入口
    if (!expanded && line.imageUrls.length < 2) return null;
    const choices = <ImageChoices line={line} selected={selected} disabled={disabled} onZoom={setZoom} onChange={(urls) => onChangeImages([line], urls)} />;
    return expanded ? choices : <details className="orders-row-images">
      <summary title="默认只导出订单图；可多选，点图放大">选图 {selected.length}/{line.imageUrls.length}</summary>
      {choices}
    </details>;
  }

  function thumbnail(line: OrderPreviewLine) {
    const url = (selectedImages[line.uid] ?? line.selectedImages)[0] || line.imageUrl;
    return url ? <button type="button" className="orders-image-button orders-list-thumbnail" aria-label={`放大订单 ${line.orderId} 的商品图片`} onClick={() => setZoom(url)}>
      <img src={url} alt={line.title || '商品图片'} loading="lazy" referrerPolicy="no-referrer" />
    </button> : <span className="orders-noimg" title="暂无图片，请重新同步">无图</span>;
  }

  function sizes(line: OrderPreviewLine) {
    return <div className="orders-item-size" title={SIZE_RULE}>
      <span className="sr-only">平台尺码</span>{line.size || '未标'}
      <span aria-hidden="true"> → </span>
      <span className="sr-only">，拿货尺码</span><strong>{line.purchaseSize || '未标'}</strong>
    </div>;
  }

  function product(line: OrderPreviewLine) {
    return <div className="orders-item-product">
      <span className="orders-item-title" title={line.title}>{line.title || '未命名商品'}{line.isGift ? '（赠品）' : ''}</span>
      {line.productSku && <small>SKU：{line.productSku}</small>}
      {line.variantSku && <small>变体：{line.variantSku}</small>}
    </div>;
  }

  // 未导出是默认状态，只给已导出的行加标记
  function exportStatus(line: OrderPreviewLine) {
    if (!line.exportedAt) return null;
    return <div className="orders-line-export-status">
      <span className="orders-export-badge exported" title={`导出时间 ${formatChinaDateTime(line.exportedAt)}`}>已导出</span>
      {line.exportRecordLocal === false ? <small title="文件在导出时使用的电脑上">其他设备导出</small>
        : <Link to={line.exportId ? `/orders?tab=history&exportId=${encodeURIComponent(line.exportId)}` : '/orders?tab=history'}>导出记录</Link>}
    </div>;
  }

  function orderTime(line: OrderPreviewLine) {
    const approved = sortOrder === 'platform' && line.platform === 'joom' && line.approvedAt;
    const shown = approved || line.orderedAt;
    const title = approved
      ? `批准时间 ${formatChinaDateTime(approved)}\n下单时间 ${formatChinaDateTime(line.orderedAt)}`
      : `下单时间 ${formatChinaDateTime(line.orderedAt)}`;
    return <time dateTime={shown} title={title}>{shortChinaDateTime(shown)}</time>;
  }

  const visible = items.slice(0, limit);
  return <>
    {view === 'list' ? <div className="orders-items-scroll">
      <table className="orders-items-table">
        <thead><tr>
          <th scope="col" title="取消勾选只跳过本次导出，以后仍可导出">导出</th>
          <th scope="col">商品</th>
          <th scope="col" title={SIZE_RULE}>颜色 / 尺码<small>平台 → 拿货</small></th>
          <th scope="col">数量</th>
          <th scope="col">材质</th>
          <th scope="col" title={sortOrder === 'platform' ? 'Joom 显示批准时间，其他平台显示下单时间；悬停时间可看完整日期' : '悬停时间可看完整日期'}>{sortOrder === 'platform' ? '平台时间' : '下单时间'}</th>
        </tr></thead>
        <tbody>{visible.map((item) => {
          const { line, bucket } = item;
          const exported = onlyNew && Boolean(line.exportedAt);
          const skipped = !exported && !bucket.excluded && excludedLineUids.has(line.uid);
          return <tr key={line.uid} className={exported ? 'exported' : bucket.excluded ? 'pending' : skipped ? 'skipped' : ''}>
            <td>{selection(item)}{exportStatus(line)}{skipped && <small className="orders-skip-note">本次跳过</small>}</td>
            <td><div className="orders-item-main">
              <div className="orders-item-thumb">{thumbnail(line)}{images(line, false)}</div>
              <div className="orders-item-info">
                <span className="orders-item-title" title={lineTooltip(line)}>{line.title || '未命名商品'}{line.isGift ? '（赠品）' : ''}</span>
                <small className="orders-item-order"><span className="orders-item-shop">{line.shopName}</span> · {line.orderId}</small>
              </div>
            </div></td>
            <td><div className="orders-item-color">{line.color || '未标颜色'}</div>{sizes(line)}</td>
            <td className="orders-item-quantity">{line.quantity}</td>
            <td>{material(item)}</td>
            <td className="orders-item-date">{orderTime(line)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <div className="orders-garments">
      {visible.map((item) => {
        const { line, bucket } = item;
        const selected = selectedImages[line.uid] ?? line.selectedImages;
        const exported = onlyNew && Boolean(line.exportedAt);
        const skipped = !exported && !bucket.excluded && excludedLineUids.has(line.uid);
        return <article className={`orders-garment${exported ? ' exported' : bucket.excluded ? ' pending' : skipped ? ' skipped' : ''}`} key={line.uid}>
          <div className="orders-garment-info">
            <div className="orders-garment-header">{selection(item)}<span className="orders-garment-shop">{line.shopName}</span></div>
            <div className="orders-item-date">{orderTime(line)} · {line.orderId}</div>
            {exportStatus(line)}
            {product(line)}
            {material(item)}
            {images(line, true)}
            <div className="orders-garment-sizes" title={SIZE_RULE}><span className="orders-size-chip">{line.color || '未标颜色'}</span><span className="orders-size-chip">平台 {line.size || '未标'}</span><span className="orders-size-chip">拿货 <strong>{line.purchaseSize || '未标'}</strong></span></div>
            <div className="orders-garment-footer"><span>{exported ? '已导出，自动跳过' : skipped ? '本次跳过' : `已选 ${selected.length} 张图片`}</span><strong>共 {line.quantity} 件</strong></div>
          </div>
        </article>;
      })}
    </div>}
    {items.length > limit && <button type="button" className="ghost orders-more" onClick={() => setLimit((value) => value + 50)}>继续查看订单商品（还有 {items.length - limit} 行）</button>}
    <dialog ref={dialog} className="orders-image-dialog" onClose={() => setZoom('')} onClick={(event) => { if (event.target === event.currentTarget) setZoom(''); }} aria-label="查看商品大图">
      <button type="button" onClick={() => setZoom('')} autoFocus>关闭大图</button>
      {zoom && <img src={zoom} alt="商品大图" referrerPolicy="no-referrer" />}
    </dialog>
  </>;
}

function ImageChoices({ line, selected, disabled, onZoom, onChange }: {
  line: OrderPreviewLine;
  selected: string[];
  disabled: boolean;
  onZoom: (url: string) => void;
  onChange: (urls: string[]) => void;
}) {
  return <div className="orders-image-choices">
    {line.imageUrls.map((url, index) => <div className={`orders-image-choice${selected.includes(url) ? ' selected' : ''}`} key={url}>
      <button type="button" className="orders-image-button" aria-label={`放大订单 ${line.orderId} 图片 ${index + 1}`} onClick={() => onZoom(url)}><img src={url} alt={`图片 ${index + 1}`} loading="lazy" referrerPolicy="no-referrer" /></button>
      <label><input type="checkbox" aria-label={`订单 ${line.orderId} 导出图片 ${index + 1}`} checked={selected.includes(url)} disabled={disabled || (selected.length === 1 && selected.includes(url)) || (selected.length >= 21 && !selected.includes(url))} onChange={(event) => onChange(event.target.checked ? [...selected, url] : selected.filter((item) => item !== url))} /><span>{index + 1}</span></label>
    </div>)}
  </div>;
}
