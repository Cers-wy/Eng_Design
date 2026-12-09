# Almanac 3.0.4 Markdown 全语法测试文档

> 用于验证即时预览、无外框表格编辑、`Ctrl + 左键` 链接打开、`Ctrl + /` 源码切换、代码高亮、Mermaid 图表与滚动性能。

## 1. 标题层级测试（验证无下划线）

### 三级标题 · 功能模块说明
#### 四级标题 · 子项配置
##### 五级标题 · 补充备注

###### 六级标题 · 极小标题

---

## 2. 行内样式与中文标点兼容

- 普通加粗：**核心关键词**，以及中文标点相邻加粗：这是**“重点内容”**测试、**（括号加粗）**、**关键词：**后接正文、达成率 **100%**。
- 斜体与粗斜体：这是 *斜体文字*，这是 ***粗斜体强调***。
- 删除线：~~已废弃的旧方案~~，改为新架构。
- 行内代码：调用 `createLiveMarkdownEditor()` 或按 `Ctrl + /` 切换源码视图，执行 `npm run build`。
- 转义字符：\*这里不应变成斜体\*，\`这里不应变成代码\`。

---

## 3. 链接点击测试（`Ctrl + 左键单击` / `Cmd + 左键单击`）

- Markdown 链接：[CodeMirror 6 官网](https://codemirror.net/)、[Mermaid 文档](https://mermaid.js.org/)、[GitHub](https://github.com/)
- 裸链接自动识别：https://tauri.app/
- 邮箱链接：[发送测试邮件](mailto:test@example.com)

---

## 4. 列表与可交互任务列表

### 4.1 无序列表（支持多级嵌套）

- 文档工作区能力
  - 即时渲染（Live Preview）
    - 光标离开行自动隐藏语法标记
    - 光标进入行展开原始 Markdown
  - 纯源码视图（按 `Ctrl + /` 随时切换）
- 性能与内存控制
  - 虚拟滚动按需渲染可视区域
  - 切换文档自动释放旧状态与缓存

### 4.2 有序列表

1. 点击「导入 Markdown」导入本文件
2. 测试滚动与光标移动流畅度
3. 点击下方表格单元格，直接修改内容并测试增删行列
4. 按 `Ctrl + /` 核对底层 Markdown 源码是否无损

### 4.3 任务列表（可直接点击复选框勾选）

- [x] 标题下不再展示下划线
- [x] 表格无外框、直接光标定位编辑
- [x] 表格悬停/聚焦显示增删行列操作栏
- [x] 支持 `Ctrl + 左键单击` 打开链接
- [x] 底部状态栏已移除
- [x] 支持 `Ctrl + /` 切换源码视图
- [ ] 待人工验收：在亮色与暗色主题下分别检查显示效果

---

## 5. 引用与 GFM 警示框

> 这是一段普通引用文本。
> 支持多行引用与 **行内加粗**、`行内代码`。

> [!NOTE]
> **提示（NOTE）**：点击表格内任意文字即可直接落光标修改，按 `Tab` 键可快速跳到下一格，最后一格按 `Tab` 会自动新增一行。

> [!TIP]
> **技巧（TIP）**：将图片直接粘贴（`Ctrl/Cmd + V`）或拖拽到编辑区，会自动保存为文档本地附件并渲染预览。

> [!IMPORTANT]
> **重要（IMPORTANT）**：使用 `Ctrl + /`（macOS 也支持 `Cmd + /`）可以在即时预览与纯源码模式之间零延迟切换。

> [!WARNING]
> **警告（WARNING）**：表格操作栏中的「删除表格」会移除整张表，误删后可按 `Ctrl/Cmd + Z` 撤销。

> [!CAUTION]
> **注意（CAUTION）**：修改 Mermaid 图表源码时，如果语法不完整会显示错误提示，点击卡片即可回到源码修正。

---

## 6. 表格编辑测试（无外框直接编辑 + 增删行列 + 单元格链接）

### 6.1 文档信息表（含多行 `<br>` 与对齐）

| 字段 | 内容 | 状态 |
| :--- | :--- | :---: |
| 文档名称 | Almanac 3.0.4 Markdown 语法测试 | 已就绪 |
| 负责人 | 吴炎 | 进行中 |
| 测试日期 | 2026-12-09 | 正常 |
| 多行内容测试 | 第一行：直接点击任意字中间落光标<br>第二行：按回车可继续换行<br>第三行：失焦后自动转为 `<br>` 保存 | 待验收 |
| 富文本单元格 | 支持 **加粗**、`行内代码` 与 [官网链接](https://codemirror.net/) | 待验收 |

### 6.2 版本变更记录表（建议在此测试 ＋行 / ＋列 / −行 / −列）

| 版本 | 日期 | 修改人 | 变更摘要 | 耗时 |
| :--- | :---: | :---: | :--- | ---: |
| V3.0.3 | 2026-12-08 | 吴炎 | 补充 Mermaid、警示框与公式解析 | 2h |
| V3.0.4 | 2026-12-09 | 吴炎 | 切换 CM6 Live Preview，大幅降低内存并支持原地表格编辑 | 4h |

---

## 7. 多语言代码高亮与复制测试

### JavaScript

```javascript
export function debounce(fn, delay = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}
```

### Python

```python
from dataclasses import dataclass

@dataclass
class DocumentMetric:
    name: str
    lines: int
    memory_mb: float

    def summary(self) -> str:
        return f"{self.name}: {self.lines} 行, 内存 {self.memory_mb:.1f} MB"
```

### SQL

```sql
SELECT d.id, d.name, d.updated_at
FROM documents AS d
WHERE d.project_id = 'almanac-core'
  AND d.deleted_at IS NULL
ORDER BY d.updated_at DESC
LIMIT 20;
```

### JSON

```json
{
  "productName": "Almanac",
  "version": "3.0.4",
  "editor": {
    "engine": "CodeMirror 6",
    "mode": "live-preview",
    "features": ["table-inline-edit", "mermaid", "syntax-highlight", "virtual-scroll"]
  }
}
```

### Bash

```bash
npm run build
node --test test/*.test.js
```

---

## 8. Mermaid 图表测试（点击图表可展开源码编辑）

### 8.1 流程图（Flowchart）

```mermaid
flowchart LR
  A[输入 Markdown] --> B{光标是否在当前块?}
  B -- 是 --> C[展开原始语法便于编辑]
  B -- 否 --> D[即时渲染为富文本/图表]
  D --> E[800ms 自动保存到本地]
```

### 8.2 时序图（Sequence Diagram）

```mermaid
sequenceDiagram
  participant U as 用户
  participant E as CM6 Live Preview
  participant T as Tauri 后端
  U->>E: 编辑单元格 / 输入正文
  E->>E: 防抖同步 Markdown 文本
  E->>T: save_document (自动保存)
  T-->>E: 保存成功（顶栏显示已保存）
```

---

## 9. 数学公式块

$$
E = mc^2, \quad \sum_{i=1}^{n} i = \frac{n(n + 1)}{2}
$$

---

## 10. 滚动与光标流畅度测试段落

在大型需求文档与评审稿场景中，编辑器需要同时兼顾阅读质感、低内存占用与高频修改的响应速度。基于 CodeMirror 6 的虚拟滚动机制，文档只有进入当前可视区域的行和组件才会参与 DOM 渲染；同时在普通移动光标时跳过整棵语法树的重复遍历，在表格原地编辑时采用快路径渲染与防抖落盘，从而保证在多份大文档之间频繁切换时依然保持轻量与顺滑。
