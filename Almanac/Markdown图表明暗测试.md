# 图表明暗切换

在正文中打开此文档，切换浅色和深色。检查图中节点、连线、箭头、图例和文字。切换后无需重新打开文档。

## 流程图

```mermaid
flowchart LR
  A[提交] --> B{审核}
  B -->|通过| C[归档]
  B -->|退回| A
```

## 时序图

```mermaid
sequenceDiagram
  autonumber
  用户->>编辑器: 编辑文档
  编辑器->>数据层: 保存草稿
  数据层-->>编辑器: 保存成功
```

## 类图

```mermaid
classDiagram
  Project "1" --> "*" Document : 包含
  class Document {
    +String name
    +save()
  }
```

## 状态图

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> Saved : 保存成功
  Saved --> Draft : 继续编辑
```

## 实体关系图

```mermaid
erDiagram
  PROJECT ||--o{ DOCUMENT : contains
  DOCUMENT {
    string title
    date updated
  }
```

## 甘特图

```mermaid
gantt
  title 交付计划
  dateFormat YYYY-MM-DD
  section 开发
  排版适配 :done, a, 2026-12-22, 2d
  section 验证
  明暗切换 :active, b, after a, 2d
```

## 饼图

```mermaid
pie title 任务分布
  "已完成" : 60
  "进行中" : 25
  "待处理" : 15
```
