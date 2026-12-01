#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const API_VERSION = '2026-03-11';
export const SCHEMA = {
  名称: { title: {} }, 知识键: { rich_text: {} },
  类型: { select: { options: ['平台规则', '商品事实', '运营经验', '复盘结论', '使用约定'].map(name => ({ name })) } },
  平台: { select: { options: ['通用', 'Joom', '速卖通', '美客多'].map(name => ({ name })) } },
  商品ID: { rich_text: {} }, 标签: { multi_select: { options: [] } },
  确认状态: { select: { options: ['已确认', '待核实', '已失效'].map(name => ({ name })) } },
  来源: { rich_text: {} }, 更新日期: { date: {} }, 内容指纹: { rich_text: {} },
};
const TYPES = Object.fromEntries(Object.entries(SCHEMA).map(([name, value]) => [name, Object.keys(value)[0]]));
const DEFAULT_CONFIG = fileURLToPath(new URL('../notion-kb.config.json', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const richText = value => value ? [{ type: 'text', text: { content: String(value) } }] : [];
const plain = value => (value || []).map(item => item.plain_text ?? item.text?.content ?? '').join('');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const id = value => {
  const match = String(value || '').replaceAll('-', '').match(/[0-9a-f]{32}/i);
  if (!match) throw new Error('需要有效的 Notion 页面、数据库或数据源 ID。');
  return match[0];
};

export function schemaProblems(properties) {
  return Object.entries(TYPES).flatMap(([name, type]) => {
    const actual = properties[name];
    return actual?.type === type || (actual && Object.hasOwn(actual, type))
      ? [] : [`${name}: 需要 ${type}，当前 ${actual?.type || '缺失'}`];
  });
}

export function normalizeRecord(input) {
  const string = (name, fallback = '') => {
    const value = input[name] ?? fallback;
    if (typeof value !== 'string') throw new Error(`${name} 必须是字符串。`);
    return value.trim();
  };
  const record = {
    key: string('key'), title: string('title'), type: string('type'),
    platform: string('platform', '通用'), product_id: string('product_id'),
    tags: input.tags ?? [], status: string('status', '待核实'),
    source: string('source'), content: string('content'),
  };
  if (!record.key || !record.title || !record.type || !record.content || !record.source) {
    throw new Error('key、title、type、source、content 不得为空。');
  }
  if (!['平台规则', '商品事实', '运营经验', '复盘结论', '使用约定'].includes(record.type)) throw new Error('type 不在约定的知识类型中。');
  if (!['已确认', '待核实', '已失效'].includes(record.status)) throw new Error('status 必须为已确认、待核实或已失效。');
  if (!Array.isArray(record.tags) || record.tags.length > 20 || record.tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 100 || tag.includes(','))) {
    throw new Error('tags 必须是至多 20 个非空短字符串，且不能包含英文逗号。');
  }
  record.tags = [...new Set(record.tags.map(tag => tag.trim()))].sort();
  for (const [name, value] of Object.entries(record)) {
    if (typeof value === 'string' && name !== 'content' && value.length > (['platform', 'type', 'status'].includes(name) ? 100 : 1800)) throw new Error(`${name} 太长。`);
  }
  if (record.content.length > 100_000) throw new Error('单条知识正文最多 100000 字符，请拆成有独立知识键的条目。');
  return record;
}

export function fingerprint(record) { return sha(JSON.stringify(record)); }

function propertiesFor(record, hash, date) {
  return {
    名称: { title: richText(record.title) }, 知识键: { rich_text: richText(record.key) },
    类型: { select: { name: record.type } }, 平台: { select: { name: record.platform } },
    商品ID: { rich_text: richText(record.product_id) }, 标签: { multi_select: record.tags.map(name => ({ name })) },
    确认状态: { select: { name: record.status } }, 来源: { rich_text: richText(record.source) },
    更新日期: { date: { start: date } }, 内容指纹: { rich_text: richText(hash) },
  };
}

function contentChunks(content) {
  const chunks = [];
  // Keep the exact text, including newlines. Avoid splitting UTF-16 surrogate pairs.
  let chunk = '';
  for (const character of content) {
    if (chunk.length + character.length > 1800) { chunks.push(chunk); chunk = ''; }
    chunk += character;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export class NotionKnowledge {
  constructor({ token, dataSourceId, databaseId, fetchImpl = fetch, wait = pause }) {
    if (!token) throw new Error('尚未配置 NOTION_TOKEN；请通过环境变量或 Node --env-file 加载本地凭证。');
    this.token = token; this.dataSourceId = dataSourceId ? id(dataSourceId) : null;
    this.databaseId = databaseId ? id(databaseId) : null;
    this.fetch = fetchImpl; this.wait = wait;
  }

  async request(method, endpoint, body, { safe = method === 'GET' } = {}) {
    for (let attempt = 0; attempt < 5; attempt++) {
      let response;
      try {
        response = await this.fetch(`https://api.notion.com/v1${endpoint}`, {
          method, headers: { Authorization: `Bearer ${this.token}`, 'Notion-Version': API_VERSION, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000),
        });
      } catch {
        if (safe && attempt < 4) { await this.wait(500 * 2 ** attempt); continue; }
        throw new Error(`Notion ${method} ${endpoint} 请求结果不明；可重新运行同一知识键以读回核验。`);
      }
      if (response.ok) return response.json();
      const retryable = response.status === 429 || (safe && response.status >= 500);
      if (retryable && attempt < 4) {
        const seconds = Number(response.headers.get('retry-after'));
        const milliseconds = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 500 * 2 ** attempt;
        if (milliseconds > 60000) throw new Error('Notion 限流等待超过 60 秒，请稍后重新运行。');
        await this.wait(milliseconds); continue;
      }
      const error = await response.json().catch(() => ({}));
      // Deliberately omit response.message/body; they may echo sensitive page data.
      throw new Error(`Notion API ${response.status} (${error.code || 'unknown_error'})，操作 ${method} ${endpoint}。`);
    }
  }

  async resolveDataSource() {
    if (this.dataSourceId) return this.dataSourceId;
    if (!this.databaseId) throw new Error('请配置 NOTION_DATA_SOURCE_ID 或 NOTION_DATABASE_ID。');
    const database = await this.request('GET', `/databases/${this.databaseId}`);
    if (database.data_sources?.length !== 1) throw new Error('数据库不是单一数据源；请明确配置 NOTION_DATA_SOURCE_ID。');
    this.dataSourceId = id(database.data_sources[0].id);
    return this.dataSourceId;
  }

  async schema() { return this.request('GET', `/data_sources/${await this.resolveDataSource()}`); }

  async ensureSchema({ apply = false } = {}) {
    const current = await this.schema();
    const missing = Object.fromEntries(Object.entries(SCHEMA).filter(([name]) => !current.properties[name]));
    const conflicts = schemaProblems(current.properties).filter(problem => !problem.endsWith('当前 缺失'));
    if (conflicts.length) throw new Error(`字段类型不一致，未修改数据库：${conflicts.join('；')}`);
    if (Object.keys(missing).length && apply) {
      if (missing.名称 && Object.values(current.properties).some(property => property.type === 'title')) {
        throw new Error('现有标题列不是“名称”，请先在 Notion 将标题列重命名为“名称”。');
      }
      await this.request('PATCH', `/data_sources/${await this.resolveDataSource()}`, { properties: missing }, { safe: true });
    }
    const problems = apply ? schemaProblems((await this.schema()).properties) : schemaProblems(current.properties);
    return { ok: !problems.length, data_source_id: await this.resolveDataSource(), missing: Object.keys(missing), problems, applied: apply };
  }

  async createDatabase(parentPageId, title = '电商知识库') {
    const result = await this.request('POST', '/databases', {
      parent: { type: 'page_id', page_id: id(parentPageId) }, title: richText(title),
      initial_data_source: { properties: SCHEMA },
    });
    return { database_id: result.id, data_source_id: result.data_sources?.[0]?.id, url: result.url };
  }

  async all(endpoint, body, max = Infinity) {
    const results = []; let cursor;
    do {
      const requestBody = { ...body, page_size: Math.min(100, max - results.length), ...(cursor ? { start_cursor: cursor } : {}) };
      const result = await this.request('POST', endpoint, requestBody, { safe: true });
      results.push(...result.results); cursor = result.has_more ? result.next_cursor : null;
      if (result.has_more && !cursor) throw new Error('Notion 分页响应缺少游标。');
    } while (cursor && results.length < max);
    return results;
  }

  async query(filters = {}, { limit = 20, includeContent = false, includePending = false } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('limit 需要为 1 到 1000 的整数。');
    const clauses = [];
    if (!includePending) clauses.push({ property: '内容指纹', rich_text: { does_not_contain: 'pending:' } });
    for (const [key, name, type] of [['key', '知识键', 'rich_text'], ['platform', '平台', 'select'], ['product_id', '商品ID', 'rich_text'], ['type', '类型', 'select'], ['status', '确认状态', 'select']]) {
      if (filters[key]) clauses.push({ property: name, [type]: { equals: filters[key] } });
    }
    if (filters.title) clauses.push({ property: '名称', title: { contains: filters.title } });
    if (filters.tag) clauses.push({ property: '标签', multi_select: { contains: filters.tag } });
    const pages = await this.all(`/data_sources/${await this.resolveDataSource()}/query`, {
      ...(clauses.length ? { filter: { and: clauses } } : {}), sorts: [{ property: '更新日期', direction: 'descending' }],
    }, limit);
    const results = [];
    for (const page of pages) results.push(includeContent ? await this.get(page.id) : this.describe(page));
    return results;
  }

  describe(page) {
    const p = page.properties;
    return {
      id: page.id, url: page.url, key: plain(p.知识键?.rich_text), title: plain(p.名称?.title),
      type: p.类型?.select?.name, platform: p.平台?.select?.name, product_id: plain(p.商品ID?.rich_text),
      tags: p.标签?.multi_select?.map(option => option.name) || [], status: p.确认状态?.select?.name,
      source: plain(p.来源?.rich_text), updated_at: p.更新日期?.date?.start, fingerprint: plain(p.内容指纹?.rich_text),
    };
  }

  async children(blockId) {
    const blocks = []; let cursor;
    do {
      const query = new URLSearchParams({ page_size: '100', ...(cursor ? { start_cursor: cursor } : {}) });
      const result = await this.request('GET', `/blocks/${id(blockId)}/children?${query}`);
      blocks.push(...result.results); cursor = result.has_more ? result.next_cursor : null;
      if (result.has_more && !cursor) throw new Error('Notion 分页响应缺少游标。');
    } while (cursor);
    return blocks;
  }

  async managedRevision(pageId, hash) {
    return (await this.children(pageId)).find(block => block.type === 'toggle' && plain(block.toggle.rich_text) === `知识版本 sha256:${hash}`);
  }

  async get(pageId) {
    const page = await this.request('GET', `/pages/${id(pageId)}`);
    if (page.parent?.data_source_id && id(page.parent.data_source_id) !== await this.resolveDataSource()) throw new Error('该页面不属于配置的知识库。');
    const result = this.describe(page);
    if (result.fingerprint.startsWith('pending:')) throw new Error('该知识仍在同步中，尚未提交完整正文；请重跑原知识键恢复。');
    const revision = result.fingerprint ? await this.managedRevision(page.id, result.fingerprint) : null;
    if (revision) {
      result.content = (await this.children(revision.id)).map(block => plain(block[block.type]?.rich_text)).join('');
      result.managed = true;
      result.integrity = fingerprint(normalizeRecord(result)) === result.fingerprint ? 'verified' : 'modified_since_sync';
    } else {
      const walk = async (parentId, depth = 0) => {
        if (depth > 15) throw new Error('页面嵌套超过 15 层，请拆分知识。');
        const lines = [];
        for (const block of await this.children(parentId)) {
          lines.push(plain(block[block.type]?.rich_text));
          if (block.has_children && block.type !== 'child_page' && block.type !== 'child_database') lines.push(await walk(block.id, depth + 1));
        }
        return lines.filter(Boolean).join('\n');
      };
      result.content = await walk(page.id); result.managed = false; result.integrity = 'external_content';
      if (result.fingerprint) throw new Error('记录标记了内容指纹，但对应正文版本缺失；未将不完整记录当作已提交知识。');
    }
    return result;
  }

  async upsert(input, { dryRun = false } = {}) {
    const record = normalizeRecord(input), hash = fingerprint(record);
    const state = await this.ensureSchema();
    if (!state.ok) throw new Error(`知识库字段未准备好：${state.problems.join('；')}。请运行 schema --apply。`);
    const matches = await this.query({ key: record.key }, { limit: 2, includePending: true });
    if (matches.length > 1) throw new Error(`知识键 ${record.key} 存在多条记录，请先合并；未写入。`);
    let existing = matches[0];
    if (existing?.fingerprint === hash) {
      const verified = await this.get(existing.id);
      if (verified.content !== record.content) throw new Error('远端正文与内容指纹不一致，请人工核对。');
      if (fingerprint(normalizeRecord(verified)) === hash) return { action: 'unchanged', id: existing.id, url: existing.url, key: record.key };
    }
    if (dryRun) return { action: existing ? 'would_update' : 'would_create', key: record.key, title: record.title, fingerprint: hash, id: existing?.id };
    const date = new Date().toISOString();
    if (!existing) {
      try {
        const page = await this.request('POST', '/pages', { parent: { type: 'data_source_id', data_source_id: await this.resolveDataSource() }, properties: propertiesFor({ ...record, status: '待核实' }, `pending:${hash}`, date) });
        existing = this.describe(page);
      } catch (error) {
        const recovered = await this.query({ key: record.key }, { limit: 2, includePending: true });
        if (recovered.length !== 1) throw error;
        existing = recovered[0];
      }
    }
    let revision = await this.managedRevision(existing.id, hash);
    if (!revision) {
      const toggle = { object: 'block', type: 'toggle', toggle: {
        rich_text: richText(`知识版本 sha256:${hash}`),
        children: contentChunks(record.content).map(chunk => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: richText(chunk) } })),
      } };
      if (Buffer.byteLength(JSON.stringify(toggle)) > 450000) throw new Error('知识正文编码后超过 API 请求大小，请拆分条目。');
      try {
        await this.request('PATCH', `/blocks/${id(existing.id)}/children`, { children: [toggle] });
      } catch (error) {
        revision = await this.managedRevision(existing.id, hash);
        if (!revision) throw error;
      }
      revision ||= await this.managedRevision(existing.id, hash);
    }
    if (!revision) throw new Error('正文写入后无法读回；请重跑同一知识键核验。');
    const content = (await this.children(revision.id)).map(block => plain(block[block.type]?.rich_text)).join('');
    if (content !== record.content) throw new Error('正文读回校验失败，未提交内容指纹。');
    await this.request('PATCH', `/pages/${id(existing.id)}`, { properties: propertiesFor(record, hash, date) }, { safe: true });
    const verified = await this.get(existing.id);
    if (verified.fingerprint !== hash || verified.content !== record.content || verified.integrity !== 'verified') throw new Error('写入后的最终核验失败。');
    return { action: matches.length ? 'updated' : 'created', id: verified.id, url: verified.url, key: record.key, fingerprint: hash };
  }
}

function argumentsFor(argv) {
  const options = {}, positionals = [];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (!argument.startsWith('--')) { positionals.push(argument); continue; }
    const name = argument.slice(2);
    if (['dry-run', 'apply', 'content', 'help'].includes(name)) options[name] = true;
    else {
      if (!argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error(`--${name} 缺少值。`);
      options[name] = argv[++index];
    }
  }
  return { options, positionals };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { options, positionals } = argumentsFor(argv);
  const command = positionals[0];
  if (!command || command === 'help' || options.help) return { usage: [
    'doctor：检查凭证、数据源和字段', 'init --parent-page-id ID [--title 电商知识库]：在已授权页面内创建数据库',
    'schema [--apply]：检查字段，--apply 仅补缺失字段',
    'query [--platform Joom] [--product-id ID] [--type 商品事实] [--status 已确认] [--title 关键词] [--tag 标签] [--limit 20] [--content]',
    'get PAGE_ID：读取指定知识', 'upsert --file knowledge.json [--dry-run]：稳定知识键新增或追加版本',
    '通过 NOTION_TOKEN、NOTION_DATA_SOURCE_ID / NOTION_DATABASE_ID 或 --config 无密钥配置文件指定连接。',
  ] };
  const configPath = options.config ? path.resolve(options.config) : DEFAULT_CONFIG;
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
  if ('token' in config || 'NOTION_TOKEN' in config) throw new Error('配置文件不得包含访问凭证，请使用 NOTION_TOKEN 环境变量。');
  const client = new NotionKnowledge({ token: env.NOTION_TOKEN, dataSourceId: env.NOTION_DATA_SOURCE_ID || config.dataSourceId, databaseId: env.NOTION_DATABASE_ID || config.databaseId });
  if (command === 'init') return client.createDatabase(options['parent-page-id'], options.title);
  if (command === 'schema') return client.ensureSchema({ apply: !!options.apply });
  if (command === 'doctor') {
    await client.request('GET', '/users/me');
    return { ...(await client.ensureSchema()), api_version: API_VERSION, token_configured: true };
  }
  if (command === 'query') return client.query({ platform: options.platform, product_id: options['product-id'], type: options.type, status: options.status, title: options.title, tag: options.tag }, { limit: Number(options.limit ?? 20), includeContent: !!options.content });
  if (command === 'get') return client.get(positionals[1]);
  if (command === 'upsert') {
    if (!options.file) throw new Error('upsert 需要 --file knowledge.json。');
    return client.upsert(JSON.parse(fs.readFileSync(path.resolve(options.file), 'utf8')), { dryRun: !!options['dry-run'] });
  }
  throw new Error(`未知命令：${command}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(result => { console.log(JSON.stringify(result, null, 2)); if (result?.ok === false) process.exitCode = 1; }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
