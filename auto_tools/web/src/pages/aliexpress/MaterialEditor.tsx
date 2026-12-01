import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { LIBRARY_CREATE_MAX_IMAGES, LIBRARY_MAX_IMAGES, findLibraryBrandMatches, type InfringementBrand, type LibraryBrandMatch, type LibraryMaterial } from '@shared/aliexpress-library';
import { PlannerIcon } from '../planner/PlannerIcon';
import { libraryApi, uploadLibraryImage, type MaterialInput } from './library-api';
import { LibraryModal, dateTime } from './LibraryUi';
import { charCount } from './library-state';
import { fieldName } from './LibraryCards';
import { brandMatchText } from './infringement-model';

type Busy = '' | 'upload' | 'save';

export function MaterialEditor({ material, brands, titleMax, onClose, onSaved }: {
  material: LibraryMaterial | null;
  brands: InfringementBrand[];
  titleMax: number;
  onClose: () => void;
  onSaved: (saved: LibraryMaterial, next: 'close' | 'review') => Promise<void>;
}) {
  const [initial] = useState<MaterialInput>(() => material
    ? { name: material.name, title: material.title, description: material.description, images: [...material.images] }
    : { name: '', title: '', description: '', images: [] });
  const [value, setValue] = useState<MaterialInput>(initial);
  const valueRef = useRef(value);
  valueRef.current = value;
  const [notices, setNotices] = useState<string[]>([]);
  const [busy, setBusy] = useState<Busy>('');
  const busyRef = useRef(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [active, setActive] = useState(0);
  const [dropActive, setDropActive] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const dragIndexRef = useRef<number | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const images = value.images;
  const activeIndex = Math.min(active, Math.max(images.length - 1, 0));
  const dirty = JSON.stringify(value) !== JSON.stringify(initial);
  const deferred = useDeferredValue(value);
  const matches = useMemo(
    () => findLibraryBrandMatches({ name: deferred.name, title: deferred.title, description: deferred.description }, brands),
    [deferred.name, deferred.title, deferred.description, brands],
  );
  const titleChars = charCount(value.title);
  const titleOver = titleChars - titleMax;

  function patch(change: Partial<MaterialInput>) {
    setValue(current => ({ ...current, ...change }));
    setDiscarding(false);
  }

  // 逐张上传：单张失败不影响其他图片，已成功的图片立即加入列表。
  async function addFiles(files: File[]) {
    if (!files.length || busyRef.current) return;
    const problems: string[] = [];
    const known = new Set(valueRef.current.images);
    const firstNew = known.size;
    const accepted = files.slice(0, Math.max(LIBRARY_MAX_IMAGES - known.size, 0));
    if (files.length > accepted.length) problems.push(`每款素材最多保存 ${LIBRARY_MAX_IMAGES} 张图片，有 ${files.length - accepted.length} 张没有添加。`);
    if (!accepted.length) { setNotices(problems); return; }
    busyRef.current = true; setBusy('upload'); setNotices([]); setProgress({ done: 0, total: accepted.length });
    let added = 0;
    for (const [index, file] of accepted.entries()) {
      try {
        const url = await uploadLibraryImage(file);
        if (known.has(url)) problems.push(`「${file.name || '粘贴的图片'}」与已有图片相同，已跳过。`);
        else {
          known.add(url); added++;
          setValue(current => ({ ...current, images: [...current.images, url] }));
        }
      } catch (reason) { problems.push((reason as Error).message); }
      setProgress({ done: index + 1, total: accepted.length });
    }
    busyRef.current = false; setBusy(''); setProgress(null); setNotices(problems);
    if (added) { setActive(firstNew); setDiscarding(false); }
    if (fileInput.current) fileInput.current.value = '';
  }
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;

  // 编辑器打开时，整个窗口都可以拖入或粘贴图片，避免浏览器直接打开图片而离开工作台。
  useEffect(() => {
    const isFileDrag = (event: DragEvent) => dragIndexRef.current === null && Array.from(event.dataTransfer?.types ?? []).includes('Files');
    const over = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      setDropActive(true);
    };
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDropActive(false); };
    const drop = (event: DragEvent) => {
      setDropActive(false);
      if (!isFileDrag(event)) return;
      event.preventDefault();
      void addFilesRef.current(Array.from(event.dataTransfer?.files ?? []));
    };
    const paste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
      if (!files.length) return;
      event.preventDefault();
      void addFilesRef.current(files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  }, []);

  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= images.length) return;
    setValue(current => {
      const next = [...current.images];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return { ...current, images: next };
    });
    setActive(to); setDiscarding(false);
  }
  function remove(index: number) {
    setValue(current => ({ ...current, images: current.images.filter((_, position) => position !== index) }));
    setActive(current => Math.max(0, current > index ? current - 1 : Math.min(current, images.length - 2)));
    setDiscarding(false);
  }
  function endDrag() {
    dragIndexRef.current = null; setDragIndex(null); setOverIndex(null);
  }

  function requestClose() {
    if (busyRef.current) return;
    if (dirty) setDiscarding(true); else onClose();
  }

  async function save(next: 'close' | 'review') {
    if (busyRef.current) return;
    const title = value.title.trim();
    const description = value.description.trim();
    const name = value.name.trim() || Array.from(title).slice(0, 40).join('').trim();
    if (!name && !images.length && !description) { setNotices(['请先上传图片或填写标题、描述。']); return; }
    if (next === 'review') {
      const missing = [!images.length && '商品图片', !title && '标题', !description && '描述'].filter(Boolean);
      if (missing.length) { setNotices([`核查前请补齐：${missing.join('、')}。也可以先点「保存」存为草稿，稍后再补。`]); return; }
    }
    busyRef.current = true; setBusy('save'); setNotices([]);
    try {
      const body: MaterialInput = { name: name || `未命名素材 ${dateTime(new Date().toISOString())}`, title, description, images };
      const saved = material ? await libraryApi.updateMaterial(material.id, material.version, body) : await libraryApi.createMaterial(body);
      busyRef.current = false; setBusy('');
      await onSaved(saved, next);
    } catch (reason) {
      busyRef.current = false; setBusy('');
      setNotices([(reason as Error).message]);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); void save('review'); }
  }

  const locked = busy !== '';
  return <LibraryModal title={material ? `编辑素材 · ${material.name}` : '新建商品素材'} busy={locked} onClose={requestClose} wide className="ax-modal-editor">
    <form className="ax-editor" onSubmit={event => event.preventDefault()} onKeyDown={onKeyDown}>
      {notices.length > 0 && <div className="ax-notice" data-tone="bad" role="alert"><span>{notices.map(text => <span key={text} className="ax-notice-line">{text}</span>)}</span></div>}
      <div className="ax-editor-grid">
        <section className="ax-editor-images" aria-label="商品图片">
          <div className="ax-editor-main-image">
            {images.length
              ? <img src={images[activeIndex]} alt={activeIndex === 0 ? '主图' : `第 ${activeIndex + 1} 张图片`} />
              : <button type="button" className="ax-drop-empty" disabled={locked} onClick={() => fileInput.current?.click()}>
                <PlannerIcon name="upload" size={28} />
                <strong>拖入、粘贴或点击上传图片</strong>
                <span>第一张为主图 · PNG、JPEG、WebP · 单张不超过 10 MB</span>
              </button>}
            {images.length > 0 && <span className={`ax-main-label${activeIndex >= LIBRARY_CREATE_MAX_IMAGES ? ' over' : ''}`}>{activeIndex === 0 ? '主图' : `第 ${activeIndex + 1} 张${activeIndex >= LIBRARY_CREATE_MAX_IMAGES ? ' · 超出' : ''}`}</span>}
            {dropActive && <div className="ax-drop-overlay"><PlannerIcon name="upload" size={26} />松开即可上传</div>}
          </div>
          <input ref={fileInput} type="file" hidden multiple accept="image/png,image/jpeg,image/webp" onChange={event => void addFiles(Array.from(event.target.files ?? []))} />
          <div className="ax-upload-row">
            <button type="button" className="ax-button subtle" disabled={locked || images.length >= LIBRARY_MAX_IMAGES} onClick={() => fileInput.current?.click()}>
              <PlannerIcon name="upload" size={15} />{progress ? `正在上传 ${progress.done}/${progress.total}…` : '上传图片'}
            </button>
            <span>{images.length}/{LIBRARY_MAX_IMAGES} 张 · 可拖入或 ⌘V / Ctrl+V 粘贴 · 拖动缩略图调整顺序</span>
          </div>
          {images.length > LIBRARY_CREATE_MAX_IMAGES && <p className="ax-editor-warn">创建时最多使用 {LIBRARY_CREATE_MAX_IMAGES} 张，当前 {images.length} 张。请删去标为「超出」的图片，或先把要用的图片拖到前面。</p>}
          {images.length > 0 && <ol className="ax-sort-grid" aria-label="图片顺序">
            {images.map((url, index) => <li
              key={url}
              className={[
                index === activeIndex ? 'active' : '',
                index >= LIBRARY_CREATE_MAX_IMAGES ? 'over' : '',
                dragIndex === index ? 'dragging' : '',
                dragIndex !== null && overIndex === index && dragIndex !== index ? 'drop-target' : '',
              ].filter(Boolean).join(' ')}
              draggable={!locked}
              onDragStart={event => { dragIndexRef.current = index; setDragIndex(index); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', `image-${index}`); }}
              onDragOver={event => { if (dragIndexRef.current === null) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setOverIndex(index); }}
              onDrop={event => { const from = dragIndexRef.current; if (from === null) return; event.preventDefault(); endDrag(); move(from, index); }}
              onDragEnd={endDrag}
            >
              <button type="button" className="ax-sort-thumb" aria-label={`查看第 ${index + 1} 张图片`} onClick={() => setActive(index)}><img src={url} alt="" draggable={false} /></button>
              <span className="ax-sort-label">{index === 0 ? '主图' : index >= LIBRARY_CREATE_MAX_IMAGES ? `${index + 1} · 超出` : index + 1}</span>
              <div className="ax-sort-actions">
                <button type="button" title="设为主图" aria-label={`把第 ${index + 1} 张设为主图`} disabled={locked || index === 0} onClick={() => move(index, 0)}>★</button>
                <button type="button" title="前移" aria-label={`第 ${index + 1} 张前移`} disabled={locked || index === 0} onClick={() => move(index, index - 1)}>‹</button>
                <button type="button" title="后移" aria-label={`第 ${index + 1} 张后移`} disabled={locked || index === images.length - 1} onClick={() => move(index, index + 1)}>›</button>
                <button type="button" className="danger" title="移除" aria-label={`移除第 ${index + 1} 张`} disabled={locked} onClick={() => remove(index)}>×</button>
              </div>
            </li>)}
          </ol>}
        </section>
        <section className="ax-fields ax-editor-fields">
          <label>速卖通商品标题 <span className={titleOver > 0 ? 'warn' : ''}>{titleChars}/{titleMax}</span>
            <textarea maxLength={500} rows={3} value={value.title} onChange={event => patch({ title: event.target.value })} placeholder="例如：Vintage Mountain Graphic Tee Men Cotton Short Sleeve T-Shirt" disabled={busy === 'save'} />
          </label>
          {titleOver > 0 && <p className="ax-field-warn">超出 {titleOver} 个字符。创建时只填写前 {titleMax} 个字符，结尾为「…{Array.from(value.title).slice(Math.max(0, titleMax - 24), titleMax).join('')}」。</p>}
          <label>商品描述 <span>{charCount(value.description)} 字符</span>
            <textarea maxLength={50000} rows={10} value={value.description} onChange={event => patch({ description: event.target.value })} placeholder="图案、款式、面料、尺码说明等商品描述" disabled={busy === 'save'} />
          </label>
          <label>素材名称 <span>仅本地管理用，留空时取标题开头</span>
            <input maxLength={200} value={value.name} onChange={event => patch({ name: event.target.value })} placeholder="例如：山野露营印花短袖" disabled={busy === 'save'} />
          </label>
          <BrandCheck matches={matches} brandCount={brands.length} />
          <div className="ax-inline-note">类目、属性、尺码、价格和物流使用「通用填写配置」。保存后内容有变化时，需要重新核查图片。</div>
        </section>
      </div>
      <footer className="ax-modal-actions">
        {discarding ? <>
          <span className="ax-discard-note">有未保存的修改，确定放弃吗？</span>
          <button type="button" className="ax-button subtle" onClick={() => setDiscarding(false)}>继续编辑</button>
          <button type="button" className="ax-button danger" onClick={onClose}>放弃修改</button>
        </> : <>
          <span className="ax-shortcut">⌘/Ctrl + Enter 保存并核查</span>
          <button type="button" className="ax-button subtle" disabled={locked} onClick={requestClose}>取消</button>
          <button type="button" className="ax-button subtle" disabled={locked} onClick={() => void save('close')}>{busy === 'save' ? '正在保存…' : '保存'}</button>
          <button type="button" className="ax-button" disabled={locked} onClick={() => void save('review')}>保存并核查<PlannerIcon name="arrow" size={15} /></button>
        </>}
      </footer>
    </form>
  </LibraryModal>;
}

function BrandCheck({ matches, brandCount }: { matches: LibraryBrandMatch[]; brandCount: number }) {
  if (!brandCount) return <div className="ax-brand-check" data-tone="muted">品牌库还是空的，暂时无法检查文字中的品牌。请先在侵权管理导入历史品牌。</div>;
  if (!matches.length) return <div className="ax-brand-check" data-tone="ok">✓ 文字未命中品牌库中的 {brandCount} 个品牌 / IP。图片里的 Logo、角色和水印仍需人工核查。</div>;
  const blocked = matches.some(match => match.status === 'blocked');
  return <div className="ax-brand-check" data-tone="bad" role="alert">
    <strong>{blocked ? '命中禁用品牌，这款素材不能创建' : '命中待确认品牌，需要先处理'}</strong>
    <ul>{matches.map(match => <li key={`${match.brandId}-${match.field}`}>{fieldName(match.field)}：{brandMatchText(match)} ·{match.status === 'blocked' ? '禁用' : '待确认'}</li>)}</ul>
    <span>请改掉相关文字；如果判断有误，可到侵权管理调整品牌记录。</span>
  </div>;
}
