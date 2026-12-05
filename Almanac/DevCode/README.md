# Almanac 本地开发版

从项目根目录启动 macOS 开发窗口。需要 Node.js 22.12+ 或 24、Rust stable 和 Xcode 命令行工具。手动 Git 同步另外使用系统的 Git。

```sh
cd DevCode
npm ci
npm run tauri -- dev
```

首次启动会创建 Almanac 自己的 SQLite 数据库，包含默认任务状态和分类。项目、任务、需求和发票从空数据开始。可通过 `ALMANAC_DATA_DIR` 指定独立数据目录，例如：

```sh
ALMANAC_DATA_DIR="$PWD/.local/preview" npm run tauri -- dev
```

## 使用发票合并打印

在「发票」页勾选记录，点击打印图标。也可直接打开弹窗添加本地 PDF、PNG 或 JPEG，或从单张发票详情打印。

弹窗提供来源排序、A4 纵横方向、每页 1 至 4 张、四边页边距、自动或手动票间距、裁剪线、一式两份、附件独立整页和逐页预览。设置和预览使用同一份合并 PDF，默认纵向每页两张，边距及自动间距基准为 10 mm。使用弹窗底部按钮保存合并 PDF 或交给系统打印。

发票先读取 PDF 文字层。macOS 对图片、扫描件或字段缺失的 PDF 使用系统 Vision 本地识别。文字层最多同时读取两张。macOS 系统文字识别逐张启动包内的 almanac-ocr 子进程，识别结束时自动退出并释放 Vision 内存。Windows 用随安装包分发的离线中英文模型处理图片和扫描 PDF。读到有效票面字段时标为「已识别」，读不到则标为「失败」；识别结果可编辑，已手工填写的字段会保留。

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `src/core/` | Tauri 调用、通用表单、弹窗、附件和高级搜索 |
| `src/work/` | 任务和需求共用的编辑器、看板与甘特图，以及任务日历 |
| `src/icons/` | 随主题换色的独立 SVG 图标 |
| `src/invoices/` | 发票台账、文本识别、打印弹窗、排版与 PDF 预览 |
| `src/styles/` | 主题变量、公共控件和各模块样式 |
| `src-tauri/src/` | SQLite 持久化、事务、文件、备份、Git 同步、系统打印 |

原型及其预览保存在项目根目录。Space 的 PDF 预览和票面字段解析经适配后复用，A4 几何按 Space 的排版规则实现。

## 自检

```sh
npm run build
node --test test/*.test.js
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Git 同步由用户在设置中主动执行，写入所配置的私有 Git 仓库的 `main` 分支，快照路径为 `almanac/almanac.sqlite`，含附件。仓库地址保存在本机配置里；Token 存在 macOS 钥匙串或 Windows 凭据管理器，不进入数据库或快照。需要系统可用的 Git。远端有更新时不会覆盖；恢复前自动保留本机快照。单个快照上限 95 MB。

## 本地打包

打包前从 `DevCode` 运行 `npm ci`、前端和 Rust 测试。不要把数据库、密钥、本机配置、或整个工作目录作为源码发布。

- macOS：`npm run tauri -- build --bundles app,dmg`。调试或临时本地签名不是 Developer ID 签名/公证。
- Windows：需要 MSVC C++ 工具、Windows SDK、Rust 原生目标和 WebView2。x64 用 `npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis`；ARM64 可用 `aarch64-pc-windows-msvc`。在目标系统验证安装、运行及升级后再发布。
