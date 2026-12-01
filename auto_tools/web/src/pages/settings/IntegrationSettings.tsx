import { useId, useState } from 'react';
import type { AiConfigPublic, AiTitleMaterial, PicuiConfigPublic } from '@shared/types';
import { AI_PROMPT_MAX, type AiDraft } from './settings-model';
import { Card, Field, LoadState, Pill, Segmented, Switch } from './settings-ui';

export function IntegrationSettings({
  ai, aiDraft, aiError, onRetryAi, onAiDraftChange,
  picui, picuiToken, picuiError, onRetryPicui, onPicuiTokenChange,
}: {
  ai: AiConfigPublic | null;
  aiDraft: AiDraft | null;
  aiError?: string;
  onRetryAi: () => void;
  onAiDraftChange: (updater: (draft: AiDraft) => AiDraft) => void;
  picui: PicuiConfigPublic | null;
  picuiToken: string;
  picuiError?: string;
  onRetryPicui: () => void;
  onPicuiTokenChange: (token: string) => void;
}) {
  const id = useId();
  return (
    <div className="jset-stack">
      {ai && aiDraft ? (
        <AiCard ai={ai} draft={aiDraft} onChange={onAiDraftChange} />
      ) : (
        <LoadState label="AI 配置" error={aiError} onRetry={onRetryAi} />
      )}

      {picui ? (
        <Card
          title="图片图床（PICUI）"
          description="本地图片上传到 PICUI 后用作 Joom 变体图；所有采集模板共用"
          actions={<Pill tone={picui.configured ? 'ok' : 'muted'}>{picui.configured ? `已配置 ${picui.tokenHint ?? ''}` : '未配置 · 游客上传'}</Pill>}
        >
          <Field
            label="PICUI Token"
            htmlFor={`${id}-picui`}
            help="从 PICUI 个人中心获取，只保存在本地服务端。不填时使用游客上传，可能被限流；建议配置个人 Token，方便管理图片。"
          >
            <input
              id={`${id}-picui`}
              className="jset-input jset-mono"
              type="password"
              autoComplete="new-password"
              value={picuiToken}
              placeholder={picui.configured ? '已保存，填写新 Token 可替换' : '粘贴 PICUI Token'}
              onChange={(e) => onPicuiTokenChange(e.target.value)}
            />
          </Field>
        </Card>
      ) : (
        <LoadState label="图床配置" error={picuiError} onRetry={onRetryPicui} />
      )}
    </div>
  );
}

function AiCard({ ai, draft, onChange }: { ai: AiConfigPublic; draft: AiDraft; onChange: (updater: (draft: AiDraft) => AiDraft) => void }) {
  const id = useId();
  const [material, setMaterial] = useState<AiTitleMaterial>(ai.materials.some((m) => m.id === ai.material) ? ai.material : ai.materials[0]?.id ?? 'cotton');
  const current = ai.materials.find((m) => m.id === material) ?? ai.materials[0];
  const prompt = current ? draft.prompts[current.id] ?? '' : '';
  const customized = (m: AiConfigPublic['materials'][number]) => (draft.prompts[m.id] ?? '') !== m.factoryPrompt;
  const tooLong = prompt.length > AI_PROMPT_MAX;

  return (
    <Card
      title="AI 标题优化"
      description="DeepSeek · 商品列表的「批量 AI 改标题」使用这里的配置"
      actions={<Pill tone={ai.configured ? 'ok' : 'warn'}>{ai.configured ? `已配置 ${ai.apiKeyHint ?? ''}` : '未配置 API Key'}</Pill>}
    >
      <div className="jset-grid">
        <Field label="DeepSeek API Key" htmlFor={`${id}-key`} help="也可以写在 server/.env 的 DEEPSEEK_API_KEY">
          <input
            id={`${id}-key`}
            className="jset-input jset-mono"
            type="password"
            autoComplete="new-password"
            value={draft.apiKey}
            placeholder={ai.configured ? `已保存${ai.apiKeyHint ? `（${ai.apiKeyHint}）` : ''}，留空则不修改` : 'sk-...'}
            onChange={(e) => onChange((d) => ({ ...d, apiKey: e.target.value }))}
          />
        </Field>
        <Field label="模型" htmlFor={`${id}-model`} help="留空时使用 deepseek-chat">
          <input
            id={`${id}-model`}
            className="jset-input jset-mono"
            autoComplete="off"
            value={draft.model}
            placeholder="deepseek-chat"
            onChange={(e) => onChange((d) => ({ ...d, model: e.target.value }))}
          />
        </Field>
      </div>

      <div className="jset-switch-row">
        <Switch
          checked={draft.preview}
          onChange={(preview) => onChange((d) => ({ ...d, preview }))}
          label="生成后先预览，确认再写入"
          description="列表页也可以临时切换"
        />
      </div>

      {current && (
        <>
          <div className="jset-divider" />
          <div className="jset-subhead">
            <div>
              <strong>标题提示词</strong>
              <small>按面料分别设置；列表页改标题时只需选择面料</small>
            </div>
            <Segmented
              label="面料"
              value={current.id}
              onChange={setMaterial}
              options={ai.materials.map((m) => ({
                value: m.id,
                label: (
                  <>
                    {m.name}
                    {customized(m) && <i className="jset-dot jset-dot-inline" title="已自定义" />}
                  </>
                ),
              }))}
            />
          </div>
          <p className="jset-help jset-prompt-hint">{current.hint}</p>
          <textarea
            className={`jset-textarea jset-prompt${tooLong ? ' invalid' : ''}`}
            rows={12}
            value={prompt}
            aria-label={`${current.name}提示词`}
            onChange={(e) => {
              const value = e.target.value;
              onChange((d) => ({ ...d, prompts: { ...d.prompts, [current.id]: value } }));
            }}
          />
          <div className="jset-prompt-foot">
            <span className={tooLong ? 'jset-error-text' : 'jset-help'}>
              {prompt.length} / {AI_PROMPT_MAX} 字 · {customized(current) ? '已自定义' : '默认提示词'}
            </span>
            <button
              type="button"
              className="ghost jset-btn-sm"
              disabled={prompt === current.factoryPrompt}
              onClick={() => onChange((d) => ({ ...d, prompts: { ...d.prompts, [current.id]: current.factoryPrompt } }))}
            >
              恢复默认提示词
            </button>
          </div>
        </>
      )}
    </Card>
  );
}
