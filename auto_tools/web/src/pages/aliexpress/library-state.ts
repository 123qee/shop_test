import type { LibraryCreateJob, LibraryMaterial, LibraryRisk } from '@shared/aliexpress-library';

// 本文件只放纯函数，并且只引用类型：scripts/check-library-state.mjs 会单独加载它做回归检查。

/** 未完成的旧版本任务同样占用这款素材；人工核对前不可创建第二件商品。 */
export function materialJobState(material: Pick<LibraryMaterial, 'id' | 'version'>, jobs: LibraryCreateJob[]) {
  const relevant = jobs.filter(job => job.materialId === material.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const blockers = relevant.filter(job => ['queued', 'running', 'uncertain'].includes(job.status));
  const saved = relevant.find(job => job.materialVersion === material.version && job.status === 'succeeded');
  const job = blockers.find(job => job.status === 'uncertain') || blockers.find(job => job.status === 'running') || blockers[0] || saved || relevant[0];
  const sameVersion = job?.materialVersion === material.version;
  const locked = Boolean(saved || blockers.some(item => item.status !== 'queued' || item.materialVersion !== material.version));
  return {
    job, sameVersion, locked,
    pending: !locked && sameVersion && job?.status === 'queued' ? job : undefined,
    inFlight: blockers.some(item => item.status === 'queued' || item.status === 'running'),
  };
}

/** 素材所处环节：待完善 → 待核查 → 可创建 → 创建中 → 已创建；异常统一归到「需处理」。 */
export type MaterialStage = 'incomplete' | 'review' | 'ready' | 'creating' | 'attention' | 'created';
export type AttentionKind = 'uncertain' | 'stale_queue' | 'brand' | 'failed';
export type StageFilter = 'all' | 'preparing' | 'ready' | 'creating' | 'attention' | 'created';
type StageMaterial = Pick<LibraryMaterial, 'id' | 'version' | 'images'> & { risk: Pick<LibraryRisk, 'matches' | 'checks'> };
export type MaterialStageInfo = ReturnType<typeof materialJobState> & {
  stage: MaterialStage;
  attention?: AttentionKind;
  /** 最近一次成功保存的任务（任意版本），用于提醒「再次创建会新增一件商品」。 */
  createdJob?: LibraryCreateJob;
};

/** 任务状态优先于素材内容：待核对、执行中的任务必须先处理，避免重复创建。 */
export function materialStage(material: StageMaterial, jobs: LibraryCreateJob[], maxImages: number): MaterialStageInfo {
  const state = materialJobState(material, jobs);
  const createdJob = jobs
    .filter(item => item.materialId === material.id && item.status === 'succeeded')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const result = (stage: MaterialStage, attention?: AttentionKind): MaterialStageInfo => ({ ...state, stage, attention, createdJob });
  const { job, sameVersion } = state;
  if (job?.status === 'uncertain') return result('attention', 'uncertain');
  if (job?.status === 'running') return result('creating');
  if (job?.status === 'queued') return sameVersion ? result('creating') : result('attention', 'stale_queue');
  if (job?.status === 'succeeded' && sameVersion) return result('created');
  if (material.risk.matches.length) return result('attention', 'brand');
  const { checks } = material.risk;
  if (!checks.hasImages || !checks.imagesStored || !checks.hasText || material.images.length > maxImages) return result('incomplete');
  if (!checks.reviewed) return result('review');
  if (job?.status === 'failed' && sameVersion) return result('attention', 'failed');
  return result('ready');
}

export function stageGroup(stage: MaterialStage): Exclude<StageFilter, 'all'> {
  return stage === 'incomplete' || stage === 'review' ? 'preparing' : stage;
}

export interface CreateSetup {
  brandsInitialized: boolean;
  targetShop: string;
  connection: 'checking' | 'connected' | 'disconnected';
}
/** 创建前的全局准备；返回空字符串表示都已就绪。 */
export function setupBlocker(setup: CreateSetup): string {
  if (!setup.brandsInitialized) return '先导入历史品牌';
  if (!setup.targetShop.trim()) return '先设置目标店铺';
  if (setup.connection === 'checking') return '正在检测填表插件';
  if (setup.connection !== 'connected') return '先连接填表插件';
  return '';
}

const RUNNING_STEPS: Record<string, string> = { opening: '正在打开全球交易助手新建页', filling: '正在填写商品信息', saving: '正在保存商品' };
const STOPPED_STEPS: Record<string, string> = {
  opening: '打开新建页时停止', filling: '填写商品信息时停止', saving: '保存时停止',
  interrupted: '插件运行中断', save_unconfirmed: '已点击保存，未收到保存确认',
};
/** 插件回传的步骤是内部代码，这里统一换成可读说明；服务端写入的中文步骤原样显示。 */
export function jobStepText(job: Pick<LibraryCreateJob, 'status' | 'step'>): string {
  if (job.status === 'succeeded') return job.step === 'saved' ? '已保存到全球交易助手' : job.step;
  if (job.status === 'running') return RUNNING_STEPS[job.step] ?? job.step;
  if (job.status === 'failed' || job.status === 'uncertain') return STOPPED_STEPS[job.step] ?? job.step;
  return job.step;
}
/** 创建进度：0 等待插件接收，1 打开新建页，2 填写信息，3 保存。 */
export function jobProgress(job: Pick<LibraryCreateJob, 'status' | 'step'>): number {
  if (job.status === 'queued') return 0;
  if (job.step === 'filling') return 2;
  if (job.step === 'saving') return 3;
  return 1;
}

/** 与插件一致：「标题上限」启用时按其数值截短，否则按 128 个字符。 */
export function titleLimit(fields: { id: string; value: string; enabled: boolean }[]): number {
  const field = fields.find(item => item.id === 'titleMaxChars');
  return field?.enabled ? Number(field.value) || 128 : 128;
}
/** 按字符（码点）计数，与插件截短标题的方式一致。 */
export function charCount(value: string): number {
  return Array.from(value).length;
}

export function beijingDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-');
}
