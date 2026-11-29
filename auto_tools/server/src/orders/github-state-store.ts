import { execFile } from 'node:child_process';
import { OrderInputError } from './errors.js';
import { emptyCloudState, parseCloudState, type CloudExportState } from './cloud-state.js';

export interface CloudSnapshot { state: CloudExportState; revision?: string }
export interface OrderCloudStore {
  read(): Promise<CloudSnapshot>;
  /** false 表示 SHA 已改变，需要重新读取、合并并检查订单。 */
  write(snapshot: CloudSnapshot): Promise<boolean>;
}

async function githubToken(repository: string): Promise<string> {
  if (process.env.ORDER_EXPORT_GITHUB_TOKEN?.trim()) return process.env.ORDER_EXPORT_GITHUB_TOKEN.trim();
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['credential', 'fill'], {
      timeout: 10000, maxBuffer: 65536,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    }, (error, stdout) => {
      const password = stdout.split('\n').find((line) => line.startsWith('password='))?.slice(9);
      if (error || !password) reject(new OrderInputError('未找到 GitHub 凭证。请在这台电脑配置可访问私有标记仓库的 Git HTTPS 登录，或在 server/.env 设置 ORDER_EXPORT_GITHUB_TOKEN（Contents 读写权限）。', 503));
      else resolve(password);
    });
    child.stdin?.end(`protocol=https\nhost=github.com\npath=${repository}.git\n\n`);
  });
}

/** 凭证仅在服务端读取；不记录响应正文或认证头，不进入 API 响应。 */
export class GitHubOrderCloudStore implements OrderCloudStore {
  constructor(private readonly repository: string, private readonly branch: string) {
    if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repository)) throw new Error('ORDER_EXPORT_CLOUD_REPOSITORY 应为 owner/repo');
  }

  private async request(route: string, init: RequestInit = {}): Promise<Response> {
    const token = await githubToken(this.repository);
    try {
      return await fetch(`https://api.github.com/repos/${this.repository}${route}`, {
        ...init, redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: {
          Accept: 'application/vnd.github.object+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'shop-test-order-sync',
          'Content-Type': 'application/json', ...init.headers,
        },
      });
    } catch {
      throw new OrderInputError('无法连接云端导出标记，请检查网络后点击「同步云端标记」。同步成功前不能导出。', 503);
    }
  }

  private check(response: Response): void {
    if (!response.ok) {
      const hint = [401, 403, 404].includes(response.status)
        ? '请确认这台电脑的 GitHub 凭证可以读写私有标记仓库。' : '请稍后重试。';
      throw new OrderInputError(`云端标记同步失败（GitHub ${response.status}）。${hint}`, 503);
    }
  }

  async read(): Promise<CloudSnapshot> {
    const metadata = await this.request('');
    this.check(metadata);
    const repo = await metadata.json() as { private?: boolean; permissions?: { push?: boolean } };
    if (repo.private !== true) throw new OrderInputError('导出标记仓库必须为私有仓库，已停止同步。', 503);
    const response = await this.request(`/contents/exports.json?ref=${encodeURIComponent(this.branch)}`);
    // 只有确认仓库存在、私有且可读后，文件 404 才能视为第一次初始化。
    if (response.status === 404) {
      const branch = await this.request(`/branches/${encodeURIComponent(this.branch)}`);
      this.check(branch);
      return { state: emptyCloudState() };
    }
    this.check(response);
    const file = await response.json() as { type?: string; sha?: string; encoding?: string; content?: string; size?: number };
    if (file.type !== 'file' || !file.sha || (file.size ?? 0) > 50 * 1024 * 1024) throw new OrderInputError('云端标记文件异常或超过 50 MB，请检查后重试。', 503);
    let content = file.content;
    if (file.encoding === 'none') {
      // 大于 1 MB 的 Contents API 不内嵌内容；按同一个不可变 blob SHA 读取，避免版本错配。
      const blob = await this.request(`/git/blobs/${file.sha}`, { headers: { Accept: 'application/vnd.github+json' } });
      this.check(blob);
      content = (await blob.json() as { content?: string }).content;
    }
    try {
      return { revision: file.sha, state: parseCloudState(JSON.parse(Buffer.from(content ?? '', 'base64').toString('utf8'))) };
    } catch (error) {
      if (error instanceof OrderInputError) throw error;
      throw new OrderInputError('无法读取云端标记文件，请检查 exports.json。', 503);
    }
  }

  async write(snapshot: CloudSnapshot): Promise<boolean> {
    const response = await this.request('/contents/exports.json', {
      method: 'PUT', body: JSON.stringify({
        message: 'Sync order export markers', branch: this.branch,
        ...(snapshot.revision ? { sha: snapshot.revision } : {}),
        content: Buffer.from(`${JSON.stringify(snapshot.state)}\n`).toString('base64'),
      }),
    });
    if (response.status === 409 || response.status === 422) return false;
    this.check(response);
    return true;
  }
}
