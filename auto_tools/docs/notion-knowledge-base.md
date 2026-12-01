# Notion 知识库接入

Notion 已通过 MCP 连接，当前 Codex 电商任务可直接读写云端知识库。后续任务按项目 `AGENTS.md` 和商品优化技能，在开始时检索、结束时保存有证据的知识增量。无需为了已连接的 MCP 再配置 API Token。

- [电商知识库](https://app.notion.com/p/4289cbb6d8d680bab757d1c9c1f1d5b3)
- 数据库「知识条目」：`4289cbb6-d8d6-8108-978f-cdff22dc9ddc`
- 数据源：`collection://4289cbb6-d8d6-813a-908b-000b4c30ae05`
- 首条使用约定的知识键：`shop-knowledge-workflow`
- 无密钥资源 ID：`auto_tools/notion-kb.config.json`

2026-11-30 已完成本地知识库迁移：2604 份原文件保存为 17 个原始归档，1546 份知识源文件整理为 176 个可检索页面。默认先读[知识库首页](https://app.notion.com/p/4289cbb6d8d6810c810cc051a471fa91?pvs=204)、[经营规则](https://app.notion.com/p/4289cbb6d8d6817d86b1e661b46e6d41?pvs=204)、[分析方法](https://app.notion.com/p/4289cbb6d8d6811b96c6c9ee00a111bf?pvs=204)；原始快照和图片按需从[迁移归档](https://app.notion.com/p/4289cbb6d8d68108ac13cc4ba3f3bfc4)追溯。资源位置保存在配置文件，完整映射见 `auto_tools/notion-migration/2026-11-30/final-payloads.json`。

历史导入记录统一保留“待核实”，表示未在迁移日重新核查业务状态；仍应阅读原文来源、用户确认、执行状态和数据窗口，不能把历史事实全部忽略，也不能把迁移日期当作事实核查日。本地原件作为备份及既有脚本必要数据保留；新知识正文默认写入 Notion，本地仅按需保存索引或执行证据。

完整云端定位索引 `cloud-migration-index.json` 附在迁移归档页，逐文件记录原始路径、校验值、归档包和正文页面。三份 CSV 展示副本的数字型 SKU 列因本机 PII 误报采用掩码，完整原始 CSV 保存在归档中；索引以 `display_redacted` 标明这些展示页。没有修改安全白名单。

批量报告的“商品ID”字段可能留空；未命中单品字段时，应进一步用 Notion 内容搜索定位，或按平台和报告标题读取相关分段，不能据此认定没有历史知识。

## 当前主流程：MCP 读写

1. 先读取配置中的三个知识入口，再获取数据源当前字段与 `collection://` 地址，按实际 schema 查询。按平台查时同时检索“通用”和目标平台；按商品 ID、类型、状态、标签缩小范围，随后读取少量命中页面正文。
2. 写入前按“知识键”精确查询。MCP 条目使用稳定连字符键，例如 `joom-productID-material`，避免富文本转义造成冒号匹配歧义；同一事实沿用原知识键，复盘可在键中带统计区间。
3. 没有同键记录时，在「知识条目」数据源创建页面，填写名称、知识键、类型、平台、商品 ID、标签、确认状态、来源、更新日期及正文。有一条时定点更新事实或新增复盘章节，保留历史证据；多条时先解决冲突，不继续新建。
4. 正文写明结论、适用范围、原始来源、核查日期、数据区间与未解决问题。MCP 普通正文记录的“内容指纹”留空。写后重新读取页面，核对正文和字段，验证成功后才报告已同步。

MCP 编辑前应遵循 Notion 工具提供的 Markdown 格式说明，读取当前页面再定点修改，避免整页替换损失旧内容。有明确用户确认或可靠来源的事实标记“已确认”；推断、假设、缺失证据保留“待核实”。

需要整页替换时，当前 MCP 的 `replace_content` 命令使用 `new_str` 参数。若写入成功后读取暂时没有返回正文，先重试读取并核对，不重复覆盖已经写好的页面。

CLI 托管记录带有“内容指纹”和版本折叠块。MCP 如需修改它，优先通过 CLI 写新版本；若直接维护为普通正文，需要保留历史、清空失效指纹，并按普通正文流程读回核验，不能让指纹继续指向过期版本。

## 可选通道：独立 CLI

`scripts/notion-kb.mjs` 供独立脚本或未使用 MCP 的执行环境调用，支持按字段查询和稳定键更新。已连接的 MCP OAuth 授权不会自动成为本地进程的 `NOTION_TOKEN`。当前无密钥 ID 已配置；只有需要运行独立 CLI 时才另外设置 Token。未配置 Token 的 `doctor` 会如实报错，这不代表当前 MCP 未连接。

## 一次性配置

需要 Node.js 22 或更高版本，无额外 npm 依赖。命令在 `shop_test/auto_tools` 目录运行。

1. 在 Notion 创建内部连接，开启读取、插入和更新内容能力。
2. 在知识库父页面的 `••• → 添加连接` 中授权该连接。
3. 把凭证配置为 `NOTION_TOKEN` 环境变量；也可写入仅本机使用的 `auto_tools/.env`，再用 Node 的 `--env-file=.env` 选项加载。这个 `.env` 已被 Git 忽略，访问凭证不得写入源码、聊天或公开配置文件。
4. 本项目数据库已创建，直接使用已有配置。仅为其他新知识库初始化时，才在已授权父页面下创建数据库：

```bash
node --env-file=.env scripts/notion-kb.mjs init --parent-page-id 父页面ID
```

创建操作仅执行一次。若返回“请求结果不明”，先到父页检查是否已经创建数据库，避免重复创建。

将返回的 ID 写入无密钥配置文件 `auto_tools/notion-kb.config.json`：

```json
{
  "databaseId": "数据库ID",
  "dataSourceId": "数据源ID"
}
```

也可以使用 `NOTION_DATABASE_ID` / `NOTION_DATA_SOURCE_ID` 环境变量覆盖配置；`--config /绝对路径/config.json` 可选取其他配置文件。只配置数据库 ID 时，仅在数据库只有一个数据源的情况下自动选择它。

```bash
node --env-file=.env scripts/notion-kb.mjs doctor
node --env-file=.env scripts/notion-kb.mjs schema
```

若已有空数据库，标题列需命名为“名称”，然后运行 `schema --apply`，只补缺失字段，不删除或转换已有字段。字段类型冲突时停止并报告。

## 字段

| 字段 | 类型 | 用途 |
| --- | --- | --- |
| 名称 | 标题 | 人可读标题 |
| 知识键 | 文本 | 稳定键，例如 `joom:商品ID:material`，不要每次附加当前日期 |
| 类型 | 单选 | 平台规则、商品事实、运营经验、复盘结论、使用约定 |
| 平台 | 单选 | Joom、速卖通、美客多、通用等 |
| 商品ID | 文本 | 无关联商品时留空 |
| 标签 | 多选 | 补充主题 |
| 确认状态 | 单选 | 已确认、待核实、已失效 |
| 来源 | 文本 | 原始链接、任务记录或用户确认的可追溯来源 |
| 更新日期 | 日期 | 实际成功提交时间 |
| 内容指纹 | 文本 | 脚本验证的最新完整版本指纹 |

## 任务开始时读取

先查相关条目摘要，再给少量命中项读取正文；不要全量加载全部历史版本。查询历史导入资料时同时考虑“待核实”记录，并按原文来源判断适用性。Notion 标准 Search API 按标题搜索，本工具使用数据库字段筛选，不提供正文语义检索。

```bash
node --env-file=.env scripts/notion-kb.mjs query --platform Joom --limit 20
node --env-file=.env scripts/notion-kb.mjs query --platform Joom --product-id 商品ID --content
node --env-file=.env scripts/notion-kb.mjs get 知识页面ID
```

可用筛选项：`--platform`、`--product-id`、`--type`、`--status`、`--title`（标题包含）、`--tag`。`--content` 读取正文，默认仅返回属性及页面链接。

## 任务结束时写回

把已提炼的知识写成 JSON 文件。以下仅是格式示例，不代表已确认的商品事实：

```json
{
  "key": "example:knowledge:format",
  "title": "知识条目格式示例",
  "type": "运营经验",
  "platform": "通用",
  "product_id": "",
  "tags": ["示例"],
  "status": "待核实",
  "source": "格式演示，非真实业务事实",
  "content": "在此填写结论、适用条件、证据、核查日期和未解决的问题。"
}
```

```bash
node --env-file=.env scripts/notion-kb.mjs upsert --file /绝对路径/knowledge.json --dry-run
node --env-file=.env scripts/notion-kb.mjs upsert --file /绝对路径/knowledge.json
```

相同知识键更新同一页面，相同内容与属性指纹跳过写入。新正文追加为独立的“知识版本”折叠块，保留手动内容和历史版本；`get` / `query --content` 默认读取内容指纹对应的最新完整版本。初次创建但正文尚未完成的记录标记 `pending:` 指纹和“待核实”状态，不出现在正常查询中，也不能当作已提交知识读取；重跑同一知识键可恢复。正文和属性均读回校验后才报告成功。一次写入最多 100000 字符，长资料应拆成可独立检索的知识。

无指纹的 MCP/人工记录由 `get` 递归读取普通正文，不做任何修改。CLI `upsert` 不删除普通正文，但会把新写入的版本设为脚本默认读取版本；同一条记录应保持一致的维护方式。脚本版本的字段或正文被手动改动后，`get` 会标记 `integrity: modified_since_sync`，不能当成已核验版本；普通正文标记 `external_content`。

已确认事实需有用户确认或可靠来源；推断和缺口保留“待核实”，不能把模型猜测升级为事实。实时价格、库存、广告状态应保留统计区间与核查时间，后续需要时重新核实。任务失败或写入失败时保留原始材料，不报告“已同步”。

Notion 没有知识键唯一约束和跨请求事务；同一个知识键的任务要串行写入。本工具发现重复键会停止，创建/追加遇到不明确结果先读回核验，不盲目重放。429 按 `Retry-After` 等待，读取及同值属性更新允许有限重试。

## 验证与官方资料

```bash
node --test scripts/notion-kb.test.mjs
```

Mock API 测试覆盖稳定键去重、只读预览、丢失回执恢复、半成品隔离、分页、限流及属性漂移修复，不接触真实 Notion。

- [Notion 授权](https://developers.notion.com/guides/authorization/overview)
- [创建数据库](https://developers.notion.com/reference/create-a-database)
- [查询数据源](https://developers.notion.com/reference/query-a-data-source)
- [追加正文块](https://developers.notion.com/reference/patch-block-children)
- [请求限制](https://developers.notion.com/reference/request-limits)

CLI API 版本固定为 `2026-03-11`。项目任务指令已经接入 MCP 主流程；独立 CLI 仅在执行环境配置凭证后使用。
