# EngDesign 3.0.8

从项目根目录启动 macOS 开发窗口。需要 Node.js 22.12+ 或 24、Rust stable 和 Xcode 命令行工具。手动 Git 同步另外使用系统的 Git。

```sh
cd DevCode
npm ci
npm run tauri -- dev
```

每次迭代使用上面的启动命令。macOS 独立开发包使用 `npm run tauri -- build --debug --bundles app`。开发版固定橙红拼图图标，使用独立资料库。正式版保留蓝绿图标和自定义图标。

默认保存到系统文稿目录下的 `文档/EngDesign 开发版` 或 `文档/EngDesign`。首次升级通过 SQLite 备份接口读取旧库，保留旧文件。设置 → 数据管理 → 更改保存位置可选择空文件夹。应用校验新库后切换，旧目录保留为副本。配置文件 `library.json` 记录当前路径，macOS 开发版配置目录是 `~/Library/Application Support/app.engdesign.development`。自定义环境变量 `ALMANAC_DATA_DIR` 将配置与默认资料库隔离到指定目录，资料库位于其“资料”子目录。

“数据库/业务数据.engsqlite”保存完整本地数据。首次升级会复制旧库，校验内容、关联和附件，生成“迁移核对.engjson”，成功后把同目录下的 almanac.sqlite 保留为“升级前备份.engsqlite”。新旧主库同时存在时会停止升级。升级前请退出旧版，升级后不要再用旧版打开这个目录。已有业务数据.sqlite 在关闭旧版、数据库完整性校验与 WAL 检查点完成后迁移为业务数据.engsqlite。

本地资料库对任意非空扩展名统一动态添加 eng 前缀（如 .engmd、.engpng、.engpdf、.engdwg），无需预先配置格式清单；eng 加非空后缀为保留的专用格式命名空间，复合扩展名只映射最后一段。不编码、不压缩、不改附件原始字节。界面内保持标准格式识别，外部导出及 Git 快照协议仍使用标准扩展名。没有扩展名的文件保留原名；Markdown 正文图片保留标准图片扩展名和相对引用，避免分享文档后无法显示图片；原型运行缓存遵循浏览器所需的标准资源文件名。

编号由模块前缀、年月和四位流水号组成。旧库缺少统一创建时间，历史记录使用迁移月份。项目、任务、需求、迭代、发票、原型、文档、会议纪要、字典和工具分别使用 PR、TA、RE、IT、IN、YX、DO、ME、ZD 和 GJ。业务编号与数据库内部关联键分开保存。

“任务”“需求”“发票”“附件”“原型”“文档”包含可直接使用的文件副本。PRD 按首次关联时的项目名建目录，会议纪要在“文档/会议纪要”下按项目归档，未分组纪要保留在原目录。外部编辑不会自动回写数据库。若提示冲突，将改动文件移到库外再重新打开软件，按需重新导入。

### 开发版只使用一个测试库

日常开发、重启、更新开发包和验包时都沿用开发版 `library.json` 指向的资料库。当前默认数据库为 `~/Documents/文档/EngDesign 开发版/数据库/业务数据.engsqlite`。启动时不设置 `ALMANAC_DATA_DIR`，不为每次验包创建临时库、基线或副本，也不重新生成示例数据。手动增删改的内容随库保留。

验包前先核对配置和数据库路径。开发版已运行时，复用当前窗口，不再启动第二个写入实例。验证用只读查询和现有记录，禁止对这份库执行清空、重置或批量造数操作。数据库、附件和本机配置不随开发包或源码发布。

## 文档、迭代、发票和原型

拖动 PRD 到会议纪要标题可保留项目并转换为纪要。跨类型拖动会保留原来的项目。转为纪要时解除迭代关联，原型副本保留。可拖回 PRD 重新关联迭代。迭代文档图标直接打开最近更新的关联 PRD。

迭代页可切换看板、列表和甘特图。双击甘特图行标题或条形打开详情，拖动条形或用左右方向键调整日期。日期不全的迭代只显示未排期。

发票页勾选记录后，点击工具栏的“导出”。勾选字段，拖动左侧把手或聚焦后按上下键调整顺序。导出前可查看记录数。勾选与排序会自动保存，关闭后再次打开仍然有效。切换筛选会清空选择。发票号码按文本保存，金额按数值保存。

原型上传和替换预览使用 1440 × 810 的隔离视口。旧卡片沿用已存图片，可在编辑中选择“重建缩略图”并保存。

## 使用发票合并打印

在「发票」页勾选记录，点击底部的「合并打印」。也可直接打开弹窗添加本地 PDF、PNG 或 JPEG，或从单张发票详情打印。

弹窗提供来源排序、A4 纵横方向、每页 1 至 4 张、四边页边距、自动或手动票间距、裁剪线、一式两份、附件独立整页和逐页预览。设置和预览使用同一份合并 PDF，默认纵向每页两张，边距及自动间距基准为 10 mm。使用弹窗底部按钮保存合并 PDF 或交给系统打印。

发票先读取 PDF 文字层。macOS 对图片、扫描件或字段缺失的 PDF 使用系统 Vision 本地识别。文字层最多同时读取两张。macOS 系统文字识别逐张启动包内的 almanac-ocr 子进程，识别结束时自动退出并释放 Vision 内存。Windows 用随安装包分发的离线中英文模型处理图片和扫描 PDF。读到有效票面字段时标为「已识别」，读不到则标为「失败」；识别结果可编辑，已手工填写的字段会保留。

## 页面数据加载

所有新增页面都应在数据源分页或按需查询。默认每批 20 条。只有当前请求仍然有效时，页面才接收结果并继续读取。列表翻页、看板各列和文档树分别控制后续批次。附件内容、文档正文和原型缩略图按需读取。

总条数、看板列数、发票金额和已识别数量由 SQLite 统计。日历先限定日期范围。迭代汇总、甘特图、全范围筛选及依赖编辑等需要跨页计算的功能会分批读取相关范围，可能在内存中保留该范围的全部记录。验收时应使用超过两页的数据，核对首屏请求量、末页、跨页搜索与选择、汇总值和切换页面时旧请求的处理。

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `src/core/` | Tauri 调用、通用表单、弹窗、附件和高级搜索 |
| `src/work/` | 任务和需求共用的编辑器、看板与甘特图，以及任务日历 |
| `src/icons/` | 随主题换色的独立 SVG 图标 |
| `src/invoices/` | 发票台账、文本识别、打印弹窗、排版与 PDF 预览 |
| `src/styles/` | 主题变量、公共控件和各模块样式 |
| `src-tauri/src/` | SQLite 持久化、事务、文件、备份、Git 同步、系统打印 |

## 资料与原型

项目、任务分类和任务状态支持启用与停用。停用后，已有记录保留原值，新建和编辑不再提供该选项。编辑原型时可选择新的 HTML 文件，在预览后保存，原型记录和归属保留。

## 自检

```sh
npm run build
node --test test/*.test.js
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

数据管理中已保存的 Token 默认显示为星号，点击眼睛可预览，切换窗口或离开设置后自动遮挡。Git 同步由用户在设置中主动执行，写入所配置的私有 Git 仓库的 `main` 分支，目录为 `EngDesign-data/`。同一次提交包含 `数据库/业务数据.sqlite`、可读业务文件和 `文件校验.json`。二进制附件单独存放，恢复时应用按摘要重组完整数据库。请保留整个目录并使用应用内恢复，不能单独拿远端 SQLite 替换本地主库。仍能读取旧的 `almanac/almanac.sqlite`。首次成功同步后，新快照替代旧快照，旧版客户端无法读取新格式。仓库地址保存在本机偏好里；Token 以明文 JSON 存在独立配置目录的本地配置文件 `git-credentials.json`，只保留当前仓库的一条，不使用 macOS 钥匙串或 Windows 凭据管理器，也不进入数据库、快照或安装包。macOS 上文件权限为 600；Windows 便携版位于软件目录的 `data\git-credentials.json`，复制或分享 data 目录时请先删除该文件。旧版存在钥匙串／凭据管理器中的 Token 不再读取，升级后需在数据管理中重新填写一次。需要系统可用的 Git。远端有更新时不会覆盖；恢复前自动保留本机快照。单个文件上限 95 MB。

## 本地打包

打包前从 `DevCode` 运行 `npm ci`、前端和 Rust 测试。不要把数据库、密钥、本机配置、或整个工作目录作为源码发布。

- macOS Apple 芯片正式构建：`npm run tauri -- build --target aarch64-apple-darwin --bundles app,dmg`。正式应用的 Bundle ID 为 `app.almanac.desktop.dev`，兼容 3.0.6 的应用资料位置。临时签名的本地构建未经 Apple 公证。
- Windows：需要 MSVC C++ 工具、Windows SDK、Rust 原生目标和 WebView2。x64 用 `npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis`；ARM64 可用 `aarch64-pc-windows-msvc`。在目标系统验证安装、运行及升级后再发布。

## 文档编辑

文档模块按需加载本地 Vditor，即时渲染使用 IR 模式。新建会议纪要直接打开模板，保存时按日期和当日流水号命名。右键文档可在 PRD 与会议纪要之间转换。转为会议纪要前请确认解除项目、迭代及原型关联，原型库记录仍保留。直接输入 Markdown 语法即可就地排版，也可编辑已排版的正文。标题栏只显示一个切换按钮。即时预览时点击源码图标进入 Markdown 源码，源码中点击眼睛图标返回即时预览。按住 Shift 点击该按钮可进入或退出只读预览，方便复制代码。三种视图共用草稿。正文随窗口变宽，宽表格可在窄窗内单独横向滚动。单击链接或按住 ⌘ 或 Ctrl 单击可打开网页、邮件、页内标题、文档库里文件名唯一匹配的 Markdown 或当前关联的 HTML 原型。按住 Alt / Option 点击链接文字可编辑。任务清单在即时编辑模式下可勾选。

文档列表右键「在文件夹中打开」会生成最近一次保存版本的标准 Markdown 临时副本，并在同级文件夹保留正文引用的本地图片及标准图片后缀。库内 .engmd 原文件不变；每次生成独立副本，不覆盖此前导出。分享本地图片时请将 Markdown 和图片文件夹一并复制到目标位置；远程图片链接不变，接收方需要链接的读取权限。

## AI 会话试用

开发版与正式版的可执行文件均支持 MCP stdio。安装正式版后，可在「设置 → AI 接入」配置。手动配置时，客户端的 command 填写应用内 Contents/MacOS/almanac-desktop 的绝对路径。以下为只读参数示例，项目编号取自项目列表。

```json
["--mcp", "/绝对路径/EngDesign 开发版", "PR2026120003", "DO"]
```

单项目单类型模式兼容上一版。DO 对应 PRD，ME 对应会议纪要。list_documents 返回项目名、编号及稳定 ID，read_document 接受业务编号或 ID。停用项目会阻止后续调用。移除配置并终止服务即可撤回该客户端的访问。

仅在测试库且关闭桌面编辑窗口后，才建议在参数末尾增加 "--write"。create_document 接收 name、markdown、requestId。append_document 接收 id、revision、markdown、requestId，按原样追加，换行需自行包含。每个明确的写入请求生成唯一 requestId，重试沿用原参数。修订冲突时重新读取并让用户确认。warning 意味着数据库已保存但文件同步未完成，处理外部文件冲突后可用同一请求重试。

### Codex 与 Antigravity 适配

以下为只读示例，不自动安装。将 command 替换为开发包可执行文件的绝对路径。项目用英文逗号分隔，支持业务编号和内部 ID。长期授权建议使用内部 ID，避免切换资料库后项目编号重用。

Codex TOML 示例

```toml
[mcp_servers.engdesign]
command = "/绝对路径/EngDesign 3.0.8 开发版.app/Contents/MacOS/almanac-desktop"
args = ["--mcp", "/绝对路径/EngDesign 开发版", "PR2026120001,PR2026120003", "DO,ME"]
```

Antigravity JSON 示例

```json
{
  "mcpServers": {
    "engdesign": {
      "command": "/绝对路径/EngDesign 3.0.8 开发版.app/Contents/MacOS/almanac-desktop",
      "args": ["--mcp", "/绝对路径/EngDesign 开发版", "PR2026120001,PR2026120003", "DO,ME"]
    }
  }
}
```

多项目或多类型模式先调用 list_projects。其余工具都需传 project（返回的项目编号）和 kind（DO 或 ME）。list_documents 返回已有文档和 iterations 列表。用户指定版本时先检查已有 PRD，多份候选需确认。新建 PRD 可传 iteration 绑定该项目已有的版本，会议纪要不可绑定。

用户明确要求修改时，read_document 取得最新 revision。replace_text 需要 id、revision、before、markdown 和 requestId。before 必须精确匹配唯一一段原文，markdown 为替换内容。冲突后重新读取，向用户说明差异。不要对普通讨论自动写入。

在 DevCode/src-tauri 运行 `cargo build && cargo test client_interop -- --ignored --nocapture`。测试使用临时库和临时 CODEX_HOME，调用本机 Codex app-server 与独立 stdio 进程，不启动模型会话。用户已确认 Antigravity 应用内验证通过。尚未检测桌面未保存内容，建议仅在隔离库试用，避免与桌面同时编辑。

原型预览缓存使用“原型 YX年月流水号-短校验码”，校验码区分不同库中的同号原型。启动时迁移可匹配的旧 UUID 目录，遇到目标已存在则保留两份。

### AI 标准文件格式读取

内部保存继续使用 `.engmd`、`.engpdf`、`.engdocx`、`.engxlsx` 等 ENG 后缀。MCP 自动去掉最后一个扩展名的 ENG 前缀，按标准文件名及 MIME 类型交付原始文件；不加密、不解码重编码，不把 Office 或 PDF 强行转成 Markdown。未知类型保留原始扩展名，MIME 回退为 application/octet-stream。

- `read_document` 继续直接返回 Markdown 正文、标准文件名和 revision。
- `list_document_files` / `read_document_file`：按文档编号列出及读取 Markdown、文档图片和关联原型资源。使用返回的 fileId；Markdown 快照携带引用的本地图片及标准扩展名。
- `list_record_files` / `read_record_file`：启用 workflow 后按 RE/TA 编号列出及读取需求、任务附件。需要 project 和 record，读取时另传 fileId。不会开放发票或未授权项目。
- 读取结果提供标准 name、mimeType、size、sha256、path 和 file URI。仅本机 stdio 客户端可直接使用这些路径，解析能力由客户端决定。列表不复制文件；读取时生成独立临时副本，正常退出服务时清理，不改动原库。单个附件上限 32 MB，每个会话累计 256 MB、128 次副本；关闭并刷新连接可释放副本。撤销授权阻止后续读取，已交付的副本不能追溯撤销。

### 需求、任务与迭代闭环

在 MCP 参数中单独加入 `--workflow` 才开放需求、关联任务和迭代查询。与 `--write` 同时启用时，可写入授权项目的文档和工作记录。未配置客户端时不会自动开启。业务工具传 project 项目编号，无需 kind。各次写入使用最新项目 revision 和独立 requestId，重试原操作沿用原参数。

1. 用户只要求分析时，由客户端模型从对话、PRD 或纪要中提炼目标、范围、验收条件与待确认问题。analyze_requirement 在本地检查标题、验收条件缺失和标题包含关系。read_requirement 可读取已有需求正文。这个阶段不写入。
2. delivery_report 查询项目的需求编号、任务编号、迭代阶段、可用任务状态和未完成项。create_iteration 创建版本。create_requirement 可单独存入需求池，或传入已有 version 与 convert=true，在一个事务中完成建需求、排期和转任务。
3. 对已有需求调用 assign_iteration，version 为空字符串表示移回待排期。convert_requirement 按来源需求生成或复用任务。跨项目操作、未分配迭代转任务、同名新建和旧修订写入会被拒绝。
4. 按真实反馈分别调用 update_task_status、update_requirement_status 和 update_iteration_stage。迭代上线时如有未完成项，先列出并由用户确认后才可传 confirmIncomplete=true。提前上线不会批量完成任务或需求。
5. 用 delivery_report 回查。已分配迭代、已有来源任务、任务和需求均为 done 或 closed 且迭代为 release 时，报告的 closed 才为 true。它表示流程结束，包含关闭的记录，不能作为验收通过的证明。重新打开任务后再次查询会显示缺口。

macOS arm64 压缩包内的“一键测试需求闭环.command”需本机 Codex CLI、Python 3、SQLite。脚本校验同包程序和测试文件，使用模拟数据、临时客户端目录和临时资料库，退出后清理。

### 设置页管理 AI 授权

在「设置 → AI 接入」中分别选择 Codex 或 Antigravity，再勾选访问范围。默认只读，覆盖当前资料库全部启用项目，含以后新增的项目。无需选择项目，即使没有项目也可以先配置连接。需求文档、会议纪要、需求任务与迭代可独立选择。允许写入会同时作用于所选范围。界面会展示客户端配置路径，确认后才更新本机配置。保存后刷新 MCP 服务或重启对应客户端。

开发版使用 engdesign_dev，正式版使用 engdesign。仅处理用户主目录下 .codex/config.toml 和 .gemini/config/mcp_config.json 的对应条目。遇到同名且参数不同的连接会停止写入。手动添加的 engdesign_test、其他名称的服务以及自定义配置目录不受管理。权限显示反映本机授权状态，客户端是否连接请看实际工具调用。

受管连接在每次调用时读取当前启用项目。旧版指定项目授权在确认更新前仍按原范围生效，手动配置的服务不受影响。切换资料库、更新或撤销授权后，旧服务从下一次工具调用开始拒绝访问。已在执行的操作不会被强制中断。该控制仅覆盖应用管理的 MCP 连接，不能限制其他拥有本地文件访问权限的程序。

本地操作记录保留最近 200 次受管调用，页面按客户端显示最近 20 次。记录不保存会话和文档正文。成功的文档续写可按版本校验撤销，文档发生变更后停止撤销。局部替换、新建、任务和迭代操作尚不支持一键撤销。未保存的桌面草稿无法被外部服务检测，写入前请保存草稿。
