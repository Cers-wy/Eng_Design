# Markdown 渲染回归测试

## 01 · 行内排版与链接

**粗体测试**、*斜体测试*、~~删除线测试~~、`行内代码`。点按[跳到公式](#07--数学公式)检查内部链接。

---

## 02 · 多级列表与任务

1. 第一项
   - 子项甲
   - 子项乙
2. 第二项

- [ ] 可勾选任务
- [x] 已完成任务

## 03 · 表格

| 名称 | 内容 | 数量 |
| :--- | :---: | ---: |
| 对齐检查 | 第一行<br>第二行 | 12 |
| 格式检查 | **加粗**、`代码` | 2 |

## 04 · 引用与警示

> 普通引用内容。

> [!NOTE]
> 备注提示。

> [!WARNING]
> 警告提示。

## 05 · 代码块

```javascript
const title = "巡检";
console.log(title);
```

## 06 · Mermaid

```mermaid
flowchart LR
  A[提交] --> B{通过}
  B --> C[完成]
```

## 07 · 数学公式

行内公式：$x^2 + y^2 = z^2$。

$$
E = mc^2, \qquad \sum_{k=1}^{n}k = \frac{n(n+1)}{2}
$$

## 08 · 折叠与本地图像

<details>
<summary>点击展开详情</summary>

可见的折叠正文。

</details>

![蓝绿橙三色测试图](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAYCAIAAACKi2/DAAAASklEQVR4nO3QMQ0AIAwAsIkhnFjiQw2ZK4TgBBV7SJMqaPR5SrVcpe4epUKQIEGCBAkSJEiQIEGCBAkSJEiQIEGCBAkSJEjQD0EP/4X3pt8SvJIAAAAASUVORK5CYII=)
