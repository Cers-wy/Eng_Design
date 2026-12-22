# 全元素 Markdown 回归用例

## 01 · 标题

# 一级标题甲

## 二级标题甲

### 三级标题甲

#### 四级标题甲

##### 五级标题甲

###### 六级标题甲

Setext 标题甲
------------

## 02 · 段落与行内排版

普通段落甲，正文使用中文标点、ABC 及 2026-12-20。

**粗体甲**、*普通斜写甲*、***粗斜体甲***、~~删除线甲~~、`行内代码甲`。

转义：\*不加粗甲\*。HTML：<mark>标记甲</mark>、H<sub>2</sub>O、x<sup>2</sup>。

硬换行上甲  
硬换行下甲

---

## 03 · 列表与待办

- 无序项目甲
  - 无序嵌套甲
- 平级无序项目

1. 有序项目甲
   1. 有序嵌套甲
2. 平级有序项目

- [ ] 待办项目甲
- [x] 已完成项目

## 04 · 引用与警示

> 普通引用甲
>
> > 二级引用甲

> [!NOTE]
> 提示正文甲

> [!TIP]
> 技巧正文甲

> [!IMPORTANT]
> 重要正文甲

> [!WARNING]
> 警告正文甲

> [!CAUTION]
> 注意正文甲

## 05 · 表格

| 左对齐 | 居中 | 右对齐 |
| :--- | :---: | ---: |
| 表格左栏甲 | 表格上行甲<br>表格下行甲 | 123 |
| **表格强调甲** | [表内锚点](#08--内部锚点与脚注) | 456 |

## 06 · 代码与图表

```javascript
const sample = '代码字符串甲';
console.log(sample);
```

```text
纯文本代码甲
```

```mermaid
flowchart LR
  A[图表节点甲] --> B[完成]
```

## 07 · 数学公式

行内公式 $x_1 + y_1 = z_1$。

$$
\Gamma(2) = \int_0^\infty t e^{-t}\,dt
$$

## 08 · 内部锚点与脚注

[跳转公式甲](#07--数学公式) · [外部链接甲](https://example.com/) · [引用式链接甲][reference-link]

[reference-link]: https://example.org/ "引用式链接标题"

脚注指针甲[^review]。

[^review]: 脚注正文甲。

## 09 · 折叠与图片

<details>
<summary>折叠标题甲</summary>

折叠正文甲。

</details>

![内嵌图片甲](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAYCAIAAACKi2/DAAAASklEQVR4nO3QMQ0AIAwAsIkhnFjiQw2ZK4TgBBV7SJMqaPR5SrVcpe4epUKQIEGCBAkSJEiQIEGCBAkSJEiQIEGCBAkSJEjQD0EP/4X3pt8SvJIAAAAASUVORK5CYII= "自带的三色 PNG")

![引用式图片甲][fixture-image]

[fixture-image]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAYCAIAAACKi2/DAAAASklEQVR4nO3QMQ0AIAwAsIkhnFjiQw2ZK4TgBBV7SJMqaPR5SrVcpe4epUKQIEGCBAkSJEiQIEGCBAkSJEiQIEGCBAkSJEjQD0EP/4X3pt8SvJIAAAAASUVORK5CYII= "同一张图的引用写法"

[![可点击图片甲](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAYCAIAAACKi2/DAAAASklEQVR4nO3QMQ0AIAwAsIkhnFjiQw2ZK4TgBBV7SJMqaPR5SrVcpe4epUKQIEGCBAkSJEiQIEGCBAkSJEiQIEGCBAkSJEjQD0EP/4X3pt8SvJIAAAAASUVORK5CYII=)](#07--数学公式)
