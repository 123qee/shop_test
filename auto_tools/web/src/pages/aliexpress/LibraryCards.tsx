import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { LIBRARY_CREATE_MAX_IMAGES, type LibraryCreateJob, type LibraryMaterial, type LibraryRisk } from '@shared/aliexpress-library';
import { PlannerIcon } from '../planner/PlannerIcon';
import { dateTime, safeEditorUrl } from './LibraryUi';
import { jobProgress, jobStepText, type MaterialStageInfo, type StageFilter } from './library-state';
import { ATTENTION_LABEL } from './library-view';
import { brandMatchText } from './infringement-model';

export type Material = LibraryMaterial & { risk: LibraryRisk };
type Connection = 'checking' | 'connected' | 'disconnected';

const FIELD_NAMES: Record<string, string> = { name: '素材名称', title: '标题', description: '描述' };
export const fieldName = (field: string) => FIELD_NAMES[field] ?? field;

/** 卡片上只放一句：第一处命中，再加总数。 */
export function matchSummary(matches: LibraryRisk['matches']): string {
  const [first] = matches;
  if (!first) return '';
  const text = `${fieldName(first.field)}命中${first.status === 'blocked' ? '禁用' : '待确认'}品牌 ${brandMatchText(first)}`;
  return matches.length > 1 ? `${text}等 ${matches.length} 处` : text;
}

/** 环节标签；tone 对应样式里的 data-tone。 */
export function stageBadge(info: MaterialStageInfo): { label: string; tone: string } {
  switch (info.stage) {
    case 'incomplete': return { label: '待完善', tone: 'muted' };
    case 'review': return { label: '待核查', tone: 'warn' };
    case 'ready': return { label: '可创建', tone: 'info' };
    case 'creating': return { label: info.pending ? '待继续' : '创建中', tone: 'busy' };
    case 'created': return { label: '已创建', tone: 'ok' };
    default: return { label: ATTENTION_LABEL[info.attention ?? 'failed'], tone: 'bad' };
  }
}

function missingItems(material: Material): string[] {
  const { checks } = material.risk;
  const items: string[] = [];
  if (!checks.hasImages) items.push('添加商品图片');
  else if (!checks.imagesStored) items.push('重新上传图片到本机素材库');
  if (material.images.length > LIBRARY_CREATE_MAX_IMAGES) items.push(`图片删减到 ${LIBRARY_CREATE_MAX_IMAGES} 张以内（现有 ${material.images.length} 张）`);
  if (!material.title.trim()) items.push('填写标题');
  if (!material.description.trim()) items.push('填写描述');
  return items;
}

const PROGRESS_STEPS = ['接收任务', '打开新建页', '填写信息', '保存'];
export function JobProgress({ job }: { job: LibraryCreateJob }) {
  const current = jobProgress(job);
  return <div className="ax-progress">
    <ol aria-hidden="true">{PROGRESS_STEPS.map((step, index) => <li key={step} title={step} data-state={index < current ? 'done' : index === current ? 'current' : undefined} />)}</ol>
    <span>{jobStepText(job)}</span>
  </div>;
}

/** 创建前的准备：没完成时展开成三步清单，完成后收成一行状态。 */
export function SetupPanel({ loading, brandsInitialized, brandCount, targetShop, connection, version, importing, disabled, onImportBrands, onReconnect }: {
  loading: boolean; brandsInitialized: boolean; brandCount: number; targetShop: string; connection: Connection; version: string;
  importing: boolean; disabled: boolean; onImportBrands: () => void; onReconnect: () => void;
}) {
  if (loading) return null;
  const connected = connection === 'connected';
  const pluginText = connected ? `已连接${version ? ` · v${version}` : ''}` : connection === 'checking' ? '正在检测…' : '未连接';
  if (!brandsInitialized || !targetShop) {
    const done = [brandsInitialized, Boolean(targetShop), connected].filter(Boolean).length;
    return <section className="ax-setup" aria-label="开始前的准备">
      <header>
        <div>
          <h3>开始前的准备</h3>
          <p>完成这 3 项后就能一键创建。整理和核查素材不受影响，可以先做。</p>
        </div>
        <span className="ax-setup-progress"><b>{done}</b>/3 已完成</span>
      </header>
      <ol>
        <li data-state={brandsInitialized ? 'done' : 'todo'}>
          <span className="ax-step-mark" aria-hidden="true">{brandsInitialized ? '✓' : 1}</span>
          <div>
            <strong>导入历史品牌</strong>
            <p>{brandsInitialized ? `品牌库已有 ${brandCount} 个品牌 / IP，创建前用来检查标题和描述。` : '从知识库导入速卖通处罚过的品牌 / IP，创建前用来检查标题和描述。'}</p>
          </div>
          {brandsInitialized
            ? <Link className="ax-link" to="/aliexpress/infringement">查看品牌库</Link>
            : <button type="button" className="ax-button" disabled={disabled} onClick={onImportBrands}>{importing ? '正在导入…' : '导入历史品牌'}</button>}
        </li>
        <li data-state={targetShop ? 'done' : 'todo'}>
          <span className="ax-step-mark" aria-hidden="true">{targetShop ? '✓' : 2}</span>
          <div>
            <strong>设置目标店铺</strong>
            <p>{targetShop ? `新商品将创建到「${targetShop}」。` : '在「自动填充字段」填写全球交易助手里显示的完整店铺名称，顺便核对类目、价格、库存和物流。'}</p>
          </div>
          <Link className={targetShop ? 'ax-link' : 'ax-button'} to="/aliexpress/auto-fill">{targetShop ? '修改' : '去设置'}</Link>
        </li>
        <li data-state={connected ? 'done' : 'todo'}>
          <span className="ax-step-mark" aria-hidden="true">{connected ? '✓' : 3}</span>
          <div>
            <strong>连接填表插件</strong>
            <p>{connected ? `填表插件${pluginText}。` : '在 Chrome 扩展管理页重新加载扩展，保持全球交易助手已登录，然后点「重新检测」。'}</p>
          </div>
          <button type="button" className="ax-button subtle" disabled={connection === 'checking'} onClick={onReconnect}>{connection === 'checking' ? '检测中…' : '重新检测'}</button>
        </li>
      </ol>
    </section>;
  }
  return <section className="ax-status-strip" aria-label="创建准备状态">
    <span className="ax-status-item" data-state="ok"><i aria-hidden="true" />品牌库 <b>{brandCount}</b> 个<Link className="ax-link" to="/aliexpress/infringement">管理</Link></span>
    <span className="ax-status-item" data-state="ok"><i aria-hidden="true" />目标店铺 <b title={targetShop}>{targetShop}</b><Link className="ax-link" to="/aliexpress/auto-fill">修改</Link></span>
    <span className="ax-status-item" data-state={connected ? 'ok' : connection === 'checking' ? 'busy' : 'warn'}>
      <i aria-hidden="true" />填表插件 <b>{pluginText}</b>
      {!connected && connection !== 'checking' && <span className="ax-status-hint">重新加载扩展后再检测</span>}
      <button type="button" className="ax-link" disabled={connection === 'checking'} onClick={onReconnect}>重新检测</button>
    </span>
  </section>;
}

export const STAGE_FILTERS: { key: StageFilter; label: string; hint?: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'preparing', label: '准备中', hint: '待完善或待核查' },
  { key: 'ready', label: '可创建' },
  { key: 'creating', label: '创建中' },
  { key: 'attention', label: '需处理', hint: '品牌风险、创建失败或结果待核对' },
  { key: 'created', label: '已创建' },
];
export function StageTabs({ value, counts, onChange }: { value: StageFilter; counts: Record<StageFilter, number>; onChange: (value: StageFilter) => void }) {
  return <div className="ax-stage-tabs" role="group" aria-label="按环节筛选素材">
    {STAGE_FILTERS.map(item => <button
      key={item.key}
      type="button"
      className="ax-stage-tab"
      data-alert={item.key === 'attention' && counts.attention > 0 ? '' : undefined}
      data-empty={item.key !== 'all' && !counts[item.key] ? '' : undefined}
      aria-pressed={value === item.key}
      title={item.hint}
      onClick={() => onChange(item.key)}
    >{item.label}<span>{counts[item.key]}</span></button>)}
  </div>;
}

export function MaterialCard({ material, info, setupBlock, targetShop, busy, error, onPreview, onEdit, onReview, onCreate, onContinue, onCancelQueued, onReconcile, onDuplicate, onDelete }: {
  material: Material; info: MaterialStageInfo; setupBlock: string; targetShop: string; busy: string; error?: string;
  onPreview: (index: number) => void; onEdit: () => void; onReview: () => void; onCreate: () => void;
  onContinue: (job: LibraryCreateJob) => void; onCancelQueued: (job: LibraryCreateJob) => void; onReconcile: (job: LibraryCreateJob) => void;
  onDuplicate: () => void; onDelete: () => void;
}) {
  const { checks, matches } = material.risk;
  const { job } = info;
  const count = material.images.length;
  const over = count - LIBRARY_CREATE_MAX_IMAGES;
  const badge = stageBadge(info);
  const anyBusy = Boolean(busy);
  const starting = busy === material.id;
  const createButton = (label: string) => <button type="button" className="ax-button ax-primary" disabled={anyBusy || Boolean(setupBlock)} title={setupBlock || undefined} onClick={onCreate}>
    {starting ? '正在发起…' : label}<PlannerIcon name="arrow" size={14} />
  </button>;

  let hint: ReactNode;
  let action: ReactNode = null;
  switch (info.stage) {
    case 'incomplete':
      hint = `还需：${missingItems(material).join('、')}`;
      action = <button type="button" className="ax-button ax-primary" disabled={anyBusy} onClick={onEdit}>完善素材<PlannerIcon name="edit" size={14} /></button>;
      break;
    case 'review':
      hint = '逐张核查图片和文案，确认没有品牌、角色或他人水印后即可创建。';
      action = <button type="button" className="ax-button ax-primary" disabled={anyBusy} onClick={onReview}>核查图片<PlannerIcon name="arrow" size={14} /></button>;
      break;
    case 'ready':
      hint = setupBlock ? `已完成核查，${setupBlock}后即可创建。` : `已完成核查，将创建到「${targetShop}」并保存为草稿。`;
      action = createButton('创建到全球交易助手');
      break;
    case 'creating':
      if (info.pending) {
        const pending = info.pending;
        hint = `任务已建立，还没交给插件。${setupBlock ? `${setupBlock}后` : ''}可以继续，也可以取消后修改素材。`;
        action = <div className="ax-primary-pair">
          <button type="button" className="ax-button ax-primary" disabled={anyBusy || Boolean(setupBlock)} title={setupBlock || undefined} onClick={() => onContinue(pending)}>{starting ? '正在发起…' : '继续此创建任务'}<PlannerIcon name="arrow" size={14} /></button>
          <button type="button" className="ax-button subtle" disabled={anyBusy} onClick={() => onCancelQueued(pending)}>取消</button>
        </div>;
      } else {
        hint = job ? <JobProgress job={job} /> : '插件正在处理';
        action = <button type="button" className="ax-button ax-primary" disabled><span className="ax-spinner" aria-hidden="true" />插件正在创建，可在新标签页查看</button>;
      }
      break;
    case 'created':
      hint = `已保存到全球交易助手${job?.remoteId ? ` · 商品 ID ${job.remoteId}` : ''}。`;
      action = job && safeEditorUrl(job.editorUrl)
        ? <a className="ax-button subtle ax-primary" href={job.editorUrl} target="_blank" rel="noreferrer">在全球交易助手打开<span aria-hidden="true">↗</span></a>
        : null;
      break;
    default:
      if (info.attention === 'uncertain' && job) {
        hint = <>{job.error || '保存结果不确定，请先到全球交易助手核对。'}{safeEditorUrl(job.editorUrl) && <> <a href={job.editorUrl} target="_blank" rel="noreferrer">打开已记录的页面 ↗</a></>}</>;
        action = <button type="button" className="ax-button ax-primary warn" disabled={anyBusy} onClick={() => onReconcile(job)}>核对创建结果<PlannerIcon name="arrow" size={14} /></button>;
      } else if (info.attention === 'stale_queue' && job) {
        hint = `素材修改后，旧版本 v${job.materialVersion} 的创建任务仍在排队。取消后才能用新内容创建。`;
        action = <button type="button" className="ax-button ax-primary warn" disabled={anyBusy} onClick={() => onCancelQueued(job)}>取消旧版本任务</button>;
      } else if (info.attention === 'brand') {
        hint = <>{matchSummary(matches)}。请修改文案，或<Link to={`/aliexpress/infringement?brand=${encodeURIComponent(matches[0].brandId)}`}>到侵权管理核实品牌记录</Link>。</>;
        action = <button type="button" className="ax-button ax-primary warn" disabled={anyBusy} onClick={onEdit}>修改素材<PlannerIcon name="edit" size={14} /></button>;
      } else {
        hint = `上次创建失败：${job?.error || (job ? jobStepText(job) : '原因未知')}`;
        action = createButton('重新创建');
      }
  }
  const repeatNote = info.createdJob && info.stage !== 'created'
    ? `此前版本已创建过商品${info.createdJob.remoteId ? `（ID ${info.createdJob.remoteId}）` : ''}，再次创建会新增一件。`
    : '';
  const imageOk = checks.hasImages && checks.imagesStored && count <= LIBRARY_CREATE_MAX_IMAGES;
  const checkItems = [
    { label: `图片 ${Math.min(count, 99)}/${LIBRARY_CREATE_MAX_IMAGES}`, state: imageOk ? 'ok' : 'todo', title: imageOk ? '图片已就绪' : '图片缺失、需重新上传或超过 6 张' },
    { label: '文案', state: checks.hasText ? 'ok' : 'todo', title: checks.hasText ? '标题和描述已填写' : '标题或描述未填写' },
    { label: '品牌', state: matches.length ? 'bad' : checks.brandsInitialized ? 'ok' : 'todo', title: matches.length ? matchSummary(matches) : checks.brandsInitialized ? '文字未命中品牌库' : '品牌库尚未导入，暂时无法检查' },
    { label: '核图', state: checks.reviewed ? 'ok' : 'todo', title: checks.reviewed ? `已于 ${material.reviewedAt ? dateTime(material.reviewedAt) : '此前'} 人工核查` : '图片尚未人工核查' },
  ];
  const deleteLocked = info.inFlight || info.attention === 'uncertain';
  const title = material.title.trim();

  return <article className="ax-card" data-stage={info.stage}>
    <div className="ax-card-media">
      <button type="button" className="ax-card-image" aria-label={count ? `查看「${material.name}」的 ${count} 张图片` : `「${material.name}」还没有图片`} disabled={!count} onClick={() => onPreview(0)}>
        {material.images[0] ? <img src={material.images[0]} alt="" loading="lazy" /> : <span className="ax-card-noimg"><PlannerIcon name="collection" size={28} />还没有图片</span>}
      </button>
      <span className="ax-badge ax-card-stage" data-tone={badge.tone}>{badge.label}</span>
      {material.demo && <span className="ax-card-tag">模拟素材</span>}
      {count > 0 && <span className="ax-card-count" data-over={over > 0 ? '' : undefined}>{count} 张{over > 0 ? ` · 超出 ${over}` : ''}</span>}
    </div>
    <div className="ax-card-body">
      <button type="button" className="ax-card-name" title={`${material.name}：查看图片与文案`} onClick={onReview}>{material.name}</button>
      <p className="ax-card-title" data-empty={title ? undefined : ''} title={title || undefined}>{title || '还没有填写标题'}</p>
      <ul className="ax-card-checks" aria-label="创建条件">
        {checkItems.map(item => <li key={item.label} data-state={item.state} title={item.title}>
          <i aria-hidden="true">{item.state === 'ok' ? '✓' : item.state === 'bad' ? '!' : ''}</i>{item.label}
        </li>)}
      </ul>
      <div className="ax-next" data-tone={badge.tone}>{hint}{repeatNote && <small>{repeatNote}</small>}</div>
      {error && <p className="ax-card-error" role="alert">{error}</p>}
      {action}
      <footer className="ax-card-foot">
        <button type="button" className="ax-link" disabled={anyBusy || info.inFlight} onClick={onEdit}>编辑</button>
        <button type="button" className="ax-link" onClick={onReview}>{checks.reviewed ? '核查记录' : '查看'}</button>
        <button type="button" className="ax-link" disabled={anyBusy} onClick={onDuplicate}>复制</button>
        <button type="button" className="ax-link danger" disabled={anyBusy || deleteLocked} title={deleteLocked ? '有进行中或待核对的任务，处理后才能删除' : undefined} onClick={onDelete}>删除</button>
        <time className="ax-card-updated" dateTime={material.updatedAt} title={`更新于 ${dateTime(material.updatedAt)}，创建于 ${dateTime(material.createdAt)}`}>{dateTime(material.updatedAt)}</time>
      </footer>
    </div>
  </article>;
}
