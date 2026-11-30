# ICharlie 编号组拆分保存验收

结论：VERIFIED。原商品28574320保留，16个新草稿保存并独立回读，合计256 SKU；4592项保存字段断言通过。未发布。

## 扩展构建与适用范围

最新扩展构建`0.4.0+20261126-180252`已重载，并确认ERP页面加载该版本。主要代码测试202项通过、0失败，详见[代码验证摘要](verification-summary.json)。本报告新增独立全字段断言与原商品比较校验器，另有4项补充回归通过。

本复杂编号源通过用户批准的专项拆分工具执行；通用“批量填充”按钮仍停止未经确认的复杂规格，不宣称能自动拆分任意复杂规格。实现和适用范围见[说明文档](../../docs/erp-spec-split-and-marketing.md)。[16条待发布列表截图](drafts-16-ui.jpg)与[最后一组截图](group16-ui.jpg)保留了最终UI证据。

## 原始款式与尺码

保留原Black N / White N编号组和全部32个原颜色标签与图，不宣称同编号为同一印花。White 5 / White 6的来源重复图按原记录保留。每组2色×8原尺码：S、M、L、XL、XXL、XXXL、4XL、5XL。原256条编码为空，新草稿生成256个唯一追溯码。仅新草稿移除全部原SKU同一固定发货地“美国”；原商品仍保留。

## 新草稿

| 编号组 | 原标签 | 新草稿ID | SKU数 | 服务端状态 | 验收 |
|---|---|---|---:|---|---|
| 01 | Black  1 / White  1 | 28655161 | 16 | ReadyRelease | verified |
| 02 | Black  2 / White  2 | 28655162 | 16 | ReadyRelease | verified |
| 03 | Black  3 / White  3 | 28655163 | 16 | ReadyRelease | verified |
| 04 | Black  4 / White  4 | 28655164 | 16 | ReadyRelease | verified |
| 05 | Black  5 / White  5 | 28655165 | 16 | ReadyRelease | verified |
| 06 | Black  6 / White  6 | 28655166 | 16 | ReadyRelease | verified |
| 07 | Black  7 / White  7 | 28655167 | 16 | ReadyRelease | verified |
| 08 | Black  8 / White  8 | 28655168 | 16 | ReadyRelease | verified |
| 09 | Black  9 / White  9 | 28655169 | 16 | ReadyRelease | verified |
| 10 | Black  10 / White  10 | 28655170 | 16 | ReadyRelease | verified |
| 11 | Black  11 / White  11 | 28655171 | 16 | ReadyRelease | verified |
| 12 | Black  12 / White  12 | 28655172 | 16 | ReadyRelease | verified |
| 13 | Black  13 / White  13 | 28655173 | 16 | ReadyRelease | verified |
| 14 | Black  14 / White  14 | 28655174 | 16 | ReadyRelease | verified |
| 15 | Black  15 / White  15 | 28655175 | 16 | ReadyRelease | verified |
| 16 | Black  16 / White  16 | 28655176 | 16 | ReadyRelease | verified |

## 保存核验

主图5张且顺序一致；PC和无线详情各7张图，内容JSON与准备DTO相同。逐一核对类目属性、100%棉材质百分比、HS编码、EU责任人与制造商、运费模板、税、常规字段、全部SKU图片/自定义名/尺码/价格85/货值45/库存999/0.22kg及20×20×2cm SKU包装。商品级包装按底稿15×15×2cm，亦已与回读相同。两种营销图和纺织标签图只允许同HTTPS公司目录、同内容hash文件名的原生迁移。原生回读不返回的空字段逐项列入fullfields证据，不将其声称已填写。尺码表模板按用户许可跳过。

## 原商品保持不变

仅定点剔除以下已确认客户端派生差异，且要求初始值、路径和最终缺失形状精确匹配：

- `$.CategoryProperty.CarModels`
- `$.Multimedia.FileName`
- `$.Multimedia.CoverImageUrl`
- `$.from`
- `$.EnableEuQualification`

剩余42个顶层字段、7808个节点深比较完全相同，包含GmtModified、256 SKU、原价格库存、32图、详情和MultimediaUrl。规范化双方SHA256：`8c0ff412df9b21eacb03227d652f72117bc8bbc8b7b160084cab93551b2773ba`。剩余差异0。

## 证据与复验

- [完整JSON报告](split-final-report.json)
- [256行映射JSON](split-sku-mapping.json)、[CSV](split-sku-mapping.csv)
- [原商品比较证据](source-comparison.json)
- evidence/保存原始快照、计划、最终journal、16份原始payload、16份fresh回执及逐字段断言，原始文件字节SHA256记录在完整报告provenance。

异常：0。
