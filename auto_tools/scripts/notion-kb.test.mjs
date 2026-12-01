import assert from 'node:assert/strict';
import test from 'node:test';
import { NotionKnowledge, SCHEMA, normalizeRecord, fingerprint } from './notion-kb.mjs';

const sourceId = '11111111111111111111111111111111';
const pageId = '22222222222222222222222222222222';
const toggleId = '33333333333333333333333333333333';
const record = { key: 'example:rule', title: '测试知识', type: '平台规则', platform: 'Joom', source: '测试夹具，不上传真实资料', content: '第一行\n第二行😀', tags: ['示例'], status: '待核实' };
const response = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers });

function fixture({ failCreate = false, failAppend = false, rejectAppend = false } = {}) {
  let page = null, toggle = null; const children = new Map(); const calls = [];
  const fetchImpl = async (url, options) => {
    const endpoint = new URL(url).pathname.replace('/v1', '');
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ method: options.method, endpoint, body });
    if (endpoint === `/data_sources/${sourceId}`) return response({ properties: SCHEMA });
    if (endpoint === `/data_sources/${sourceId}/query`) {
      const excludesPending = body.filter?.and?.some(filter => filter.property === '内容指纹' && filter.rich_text?.does_not_contain === 'pending:');
      const pending = page?.properties.内容指纹.rich_text[0]?.text.content.startsWith('pending:');
      return response({ results: page && !(pending && excludesPending) ? [page] : [], has_more: false });
    }
    if (endpoint === '/pages' && options.method === 'POST') {
      page = { id: pageId, url: 'https://www.notion.so/example', parent: { data_source_id: sourceId }, properties: body.properties };
      if (failCreate) throw new Error('simulated lost create response');
      return response(page);
    }
    if (endpoint === `/pages/${pageId}`) {
      if (options.method === 'PATCH') page.properties = body.properties;
      return response(page);
    }
    if (endpoint === `/blocks/${pageId}/children`) {
      if (options.method === 'PATCH') {
        if (rejectAppend) return response({ code: 'validation_error' }, 400);
        toggle = structuredClone(body.children[0]); toggle.id = toggleId;
        children.set(toggleId, toggle.toggle.children);
        if (failAppend) throw new Error('simulated lost append response');
      }
      return response({ results: toggle ? [toggle] : [], has_more: false });
    }
    if (endpoint === `/blocks/${toggleId}/children`) return response({ results: children.get(toggleId), has_more: false });
    throw new Error(`unexpected endpoint ${endpoint}`);
  };
  return { client: new NotionKnowledge({ token: 'test-token', dataSourceId: sourceId, fetchImpl, wait: async () => {} }), calls, page: () => page };
}

test('dry run never creates pages, appends blocks or patches properties', async () => {
  const { client, calls } = fixture();
  assert.equal((await client.upsert(record, { dryRun: true })).action, 'would_create');
  assert.ok(calls.every(call => call.method === 'GET' || call.endpoint.endsWith('/query')));
});

test('stable key writes once and identical rerun does not append another revision', async () => {
  const { client, calls } = fixture();
  assert.equal((await client.upsert(record)).action, 'created');
  assert.equal((await client.get(pageId)).content, record.content);
  assert.equal((await client.upsert(record)).action, 'unchanged');
  assert.equal(calls.filter(call => call.method === 'POST' && call.endpoint === '/pages').length, 1);
  assert.equal(calls.filter(call => call.method === 'PATCH' && call.endpoint.includes('/blocks/')).length, 1);
});

test('ambiguous create and append responses are reconciled without repeating mutation', async () => {
  const { client, calls } = fixture({ failCreate: true, failAppend: true });
  assert.equal((await client.upsert(record)).action, 'created');
  assert.equal(calls.filter(call => call.method === 'POST' && call.endpoint === '/pages').length, 1);
  assert.equal(calls.filter(call => call.method === 'PATCH' && call.endpoint.includes('/blocks/')).length, 1);
});

test('failed initial body upload remains pending and cannot be read as confirmed knowledge', async () => {
  const { client, page } = fixture({ rejectAppend: true });
  await assert.rejects(client.upsert({ ...record, status: '已确认' }), /Notion API 400/);
  assert.equal(page().properties.确认状态.select.name, '待核实');
  assert.ok(page().properties.内容指纹.rich_text[0].text.content.startsWith('pending:'));
  assert.deepEqual(await client.query(), []);
  await assert.rejects(client.get(pageId), /仍在同步中/);
});

test('metadata drift can be repaired while preserving existing body revision', async () => {
  const { client, calls, page } = fixture();
  await client.upsert(record);
  page().properties.名称.title[0].text.content = '被手动调整的名称';
  assert.equal((await client.get(pageId)).integrity, 'modified_since_sync');
  assert.equal((await client.upsert(record)).action, 'updated');
  assert.equal((await client.get(pageId)).title, record.title);
  assert.equal(calls.filter(call => call.method === 'PATCH' && call.endpoint.includes('/blocks/')).length, 1);
});

test('ordinary MCP page is read without creating, changing, or deleting content', async () => {
  const methods = [];
  const client = new NotionKnowledge({ token: 'test-token', dataSourceId: sourceId, fetchImpl: async (url, options) => {
    methods.push(options.method);
    if (new URL(url).pathname.includes('/pages/')) return response({ id: pageId, parent: { data_source_id: sourceId }, properties: { 名称: { title: [{ plain_text: 'MCP 普通知识' }] }, 知识键: { rich_text: [{ plain_text: 'manual-example' }] }, 内容指纹: { rich_text: [] } } });
    return response({ results: [{ id: toggleId, type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'MCP 写入的普通正文' }] } }], has_more: false });
  } });
  const result = await client.get(pageId);
  assert.equal(result.content, 'MCP 写入的普通正文');
  assert.equal(result.managed, false);
  assert.equal(result.integrity, 'external_content');
  assert.ok(methods.every(method => method === 'GET'));
});

test('pagination preserves filters and follows cursor', async () => {
  const calls = [];
  const client = new NotionKnowledge({ token: 'test-token', dataSourceId: sourceId, fetchImpl: async (url, options) => {
    const body = JSON.parse(options.body); calls.push(body);
    return response({ results: [], has_more: !body.start_cursor, next_cursor: body.start_cursor ? null : 'next-page' });
  } });
  assert.deepEqual(await client.query({ platform: 'Joom', product_id: 'example' }), []);
  assert.equal(calls[1].start_cursor, 'next-page');
  assert.deepEqual(calls[0].filter, calls[1].filter);
  assert.ok(calls[0].filter.and.some(filter => filter.property === '商品ID' && filter.rich_text.equals === 'example'));
});

test('rate limit respects Retry-After; unsafe network errors do not retry mutations', async () => {
  let attempts = 0; const waits = [];
  const client = new NotionKnowledge({ token: 'test-token', dataSourceId: sourceId, wait: async ms => waits.push(ms), fetchImpl: async () => {
    attempts++;
    return attempts === 1 ? response({ code: 'rate_limited' }, 429, { 'Retry-After': '2' }) : response({ ok: true });
  } });
  assert.deepEqual(await client.request('GET', '/users/me'), { ok: true });
  assert.deepEqual(waits, [2000]);
  attempts = 0;
  client.fetch = async () => { attempts++; throw new Error('network failed'); };
  await assert.rejects(client.request('POST', '/pages', {}), /结果不明/);
  assert.equal(attempts, 1);
});

test('normalization rejects unsupported facts and yields stable tag fingerprints', () => {
  assert.throws(() => normalizeRecord({ ...record, source: '' }), /不得为空/);
  assert.throws(() => normalizeRecord({ ...record, status: '猜测' }), /status/);
  assert.equal(fingerprint(normalizeRecord({ ...record, tags: ['b', 'a'] })), fingerprint(normalizeRecord({ ...record, tags: ['a', 'b', 'a'] })));
});
