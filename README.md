# shop_test

## Codex 后台浏览器

已接入项目专用 agent-browser：默认无头运行，登录资料单独保存在本机。入口为 `./auto_tools/browser/browser.sh`，首次登录、后台操作和验证方法见 [使用说明](auto_tools/browser/README.md)。

## 快速启动

### Windows

1. 在文件管理器中打开这个项目文件夹。
2. 双击 `启动工作台.bat`。
3. 每次双击会先尝试拉取当前分支所跟踪的远程分支最新代码，最多等待 15 秒；未安装 Git、网络不通或拉取失败时，会提示并继续用本地代码启动。自动更新仅允许快进，不会自动合并冲突、暂存或丢弃本地改动。
4. 随后检查依赖和网页版本；源码、共享代码或配置变化时自动重新构建网页，再打开浏览器。电脑需安装 Node.js 22 或更高版本，项目推荐 Node.js 24（见 `.nvmrc`）。启动器会核对锁文件与已安装版本，实际加载 SQLite 等原生依赖，发现不兼容时按锁文件重新安装。
5. 停止时回到启动窗口，按 `Ctrl + C`。

在 **订单 → 订单导出** 可以同步订单并导出 Excel。默认地址是 [本机订单导出页](http://localhost:8787/orders)。如果旧版启动后看不到这个入口，先在旧启动窗口按 `Ctrl + C`，再在项目目录的 PowerShell 中运行 `.\启动工作台.bat --build-web`。

### macOS

1. 在 Finder 中打开这个项目文件夹。
2. 双击 `启动工作台.command`。
3. 启动脚本会检查依赖、按源码变化自动构建网页；完成后会打开浏览器。需安装 Node.js 22 或更高版本，推荐 Node.js 24；使用 nvm 且已安装 24 时会自动选用项目版本。首次启动新版启动器或依赖环境变化时会按锁文件安装，需要联网。
4. 停止时回到启动窗口，按 `Control + C`，再按回车关闭窗口。

如果 macOS 首次拦截脚本，在 Finder 中右键 `启动工作台.command`，选择「打开」，并按提示确认。

## 原有终端启动方式

原有启动脚本仍可照常使用：

```bash
cd auto_tools
./start.sh
```

修改网页代码后，正常启动即可自动重建；也可强制构建：

```bash
cd auto_tools
./start.sh --build-web
```

只检查环境、不安装依赖或启动服务：macOS 运行 `./auto_tools/start.sh --doctor`，Windows 运行 `.\启动工作台.bat --doctor`。仅准备依赖和网页、不启动服务时使用 `--prepare`。

更多配置和故障排查见 [auto_tools/README.md](auto_tools/README.md)。

## 店铺经营知识库

Joom 广告、Joom 各店铺和美客多经营知识默认归档到 Notion，入口和操作约定见 [Notion 知识库接入](auto_tools/docs/notion-knowledge-base.md)。本地[知识库](知识库/README.md)保留历史备份和脚本必要数据；新增原始快照、日报及逐次调整记录仅留本机，不默认加入 Git。可提交的简明执行结论放在 `auto_tools/reports/summaries/`。首次历史数据的实际统计区间见知识库说明。

速卖通被处罚过的侵权品牌见 [速卖通侵权品牌清单](知识库/速卖通侵权品牌.md)，选品、改标题和做图前先对照。

Joom商品、广告、合规与履约优化前，先查 [Joom官方平台规则与优化清单](知识库/平台规则/Joom/README.md)；每条规则附官方来源与核查日期。
