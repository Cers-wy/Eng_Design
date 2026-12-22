import { esc } from './core/ui.js';

// Authored design metadata follows the actual td-example styles, not the
// surrounding EngDesign theme. All measurements refer to unscaled CSS pixels.
const colors = {
  white: ['画布 / 控件背景', '#FFFFFF'],
  text: ['正文 / 主文字', '#303133'],
  secondary: ['次级文字', '#606266'],
  muted: ['辅助文字 / 禁用状态', '#909399'],
  border: ['边线 / 输入框', '#DCDFE6'],
  primary: ['主操作 / 激活色', '#0052D9'],
  selected: ['选中背景', '#E6F1FF'],
  readonly: ['只读 / 中性背景', '#F3F4F7'],
  success: ['已完成文字', '#34C759'],
  successBg: ['已完成背景', '#EBF9EE'],
  checkbox: ['复选框激活色', '#1989FA'],
  pagination: ['当前页码', '#006FFF'],
  more: ['行更多操作底色', '#F5F7FA'],
  chip: ['条件标签标题背景', '#0052D926'],
  chipValue: ['条件标签值背景', '#F3F3F3'],
  mutedButton: ['次要按钮背景', '#E7E9ED'],
  scrim: ['弹窗遮罩', 'rgba(48, 49, 51, 0.5)'],
};
const baseColors = ['white', 'text', 'secondary', 'muted', 'border', 'primary'];
const tableColors = ['selected', 'readonly', 'success', 'successBg', 'checkbox', 'pagination', 'more'];
const filterColors = ['chip', 'chipValue'];
const font = 'Microsoft YaHei UI、Microsoft YaHei、系统字体、PingFang SC；正文 13px / 20px，字重 400；线性 SVG 图标默认 14×14px、描边 1.6px、圆端与圆角。';
const tableLayout = '表格占满宽度，表头和数据行均为 32px；单元格左 16px、右 12px，复选框列 46px，复选框 14px。表头固定、内容可滚动，操作列为蓝色详情链接和 20px 圆形下拉按钮，间距 8px。底部分页高 34px，左右内边距 16px，页码/页容量控件高 24px，跳页输入宽 48px。';
const tableInteraction = '支持单行选择、全选本页、跨页保留选择、动态统计、页码切换、页容量和跳页；无匹配时显示空态，表头复选框支持半选。状态通过文本和颜色共同表达。';
const searchLayout = '一体式搜索框高 28px，圆角 4px，内边距左 8px / 右 4px，间距 8px；左侧搜索图标、条件标签及 +N、可自适应的输入区、右侧漏斗图标；标签高 22px、圆角 4px，关闭和漏斗图标 12px。';
const searchInteraction = '输入即时匹配名称与编号；条件可单独移除，超出首项以 +N 聚合；点击漏斗打开高级筛选，确定生效、取消保持原条件。';
const formLayout = '页头高 48px，水平内边距 16px；标题 18px/28px、字重 600。表单内边距 16px，三等宽列，列间距 24px、行间距 16px；分组标题 14px/19px、左侧 3×13px 蓝色标识，下方间距 12px。字段标签在上、值在下；字段高 32px、内边距 8px、圆角 2px；备注通栏。';
const designs = {
  list: {
    style: '浅色企业后台工单列表，低装饰、高信息密度，主操作蓝色强调。',
    colors: [...tableColors, ...filterColors],
    layout: ['顶部 48px 标题栏：左侧 18px/28px、600 字重标题，中间搜索自适应，右侧新建按钮 28px 高、4px 圆角。三者间距 16px，左右内边距 16px。', '页内标签栏高 40px，标签左右 20px；选中状态为蓝色粗体及底部 3px 蓝线。', searchLayout, tableLayout],
    behavior: [searchInteraction, tableInteraction, '新建和详情在示例内部切换，返回保留列表条件；不增加额外外层返回按钮。'],
  },
  form: {
    style: '浅色企业表单，紧凑三列栅格，清晰的标签—值层级。',
    colors: ['selected', 'readonly', 'checkbox'],
    layout: [formLayout, '工单名称、类型、负责人、计划起止日期、备注依次排列；新建不展示编号，附件独立占两列。页头右侧取消与保存，按钮高 28px、圆角 4px、间距 8px，保存为实心蓝色。', '下拉、搜索及日期图标靠控件右端；日期面板宽 240px，带月份切换与日期网格。'],
    behavior: ['支持必填校验、工单类型选择、人员搜索、两处日期选择、附件选择；保存后显示反馈，取消返回。日期和人员面板随控件定位。'],
  },
  detail: {
    style: '浅色企业只读详情，沿用表单栅格，避免将只读值伪装为可编辑控件。',
    colors: ['selected', 'readonly'],
    layout: [formLayout, '编号排首位、名称随后；其余字段包括类型、负责人、起止日期及通栏备注。只读值使用 32px 高淡灰底块，无边线。', '页头左侧返回、细分隔、标题及 28px 高状态标签；右侧编辑按钮高 28px。'],
    behavior: ['只读态不允许直接输入，通过编辑进入同布局表单；返回退出示例内详情。'],
  },
  table: {
    style: '浅色紧凑数据表格，弱分隔线、状态标签及清晰选中行。',
    colors: tableColors,
    layout: [tableLayout, '列顺序：选择、工单编号、工单名称、负责人、状态、操作。表头文字 600 字重；状态标签高 18px、圆角 4px、左右内边距 5px；选中行整行浅蓝。'],
    behavior: [tableInteraction, '点击详情进入只读详情，行更多操作展开就地菜单。'],
  },
  search: {
    style: '浅色紧凑组合式搜索，单一容器承载关键词与高级条件。',
    colors: [...filterColors, 'selected'],
    layout: [searchLayout, '独立组件最大宽 520px，输入区随容器剩余空间伸缩、长内容省略。'],
    behavior: [searchInteraction, '筛选结果实时显示匹配数量，键盘可操作输入和按钮。'],
  },
  filters: {
    style: '浅色双栏筛选面板，左侧分类、右侧选项；底部固定操作行。',
    colors: ['selected', 'checkbox', 'mutedButton'],
    layout: ['面板 600×404px，圆角 4px、1px 边框；内容与 56px 底栏分区。左侧固定 200px，分类标题高 40px、分类按钮高 32px、内边距 16px；激活项浅蓝底。', '右栏内边距 12px 16px；搜索框高 32px，组织树行高 36px、间距 8px，层级缩进 18px / 55px，复选框 14px。', '底栏左右内边距 16px，左侧蓝色重置链接；右侧取消和确定各 60×32px、间距 8px。'],
    behavior: ['切换分类后展示对应选项，关键词过滤当前分类，支持多选、重置；仅确定时提交暂存条件，取消不提交。'],
  },
  lookup: {
    style: '浅色组合式人员选择控件，以输入、匹配列表、已选值展示完整状态。',
    colors: ['selected'],
    layout: ['两列等宽，容器最大 550px，内边距 16px、列间距 20px；标签在上，输入高 32px、左右内边距 8px。', '控件圆角 4px、蓝色边线，右侧 14px 搜索或清除图标；匹配浮层距输入框 4px、圆角 4px、边框及 0 4px 12px 轻阴影；每项高 30px、水平内边距 10px。'],
    behavior: ['输入关键词即时过滤候选，点击人员回填选中值；已选状态可清除，选中项浅蓝高亮。'],
  },
  confirm: {
    style: '浅色标准确认对话框，居中遮罩，集中呈现确认问题与操作。',
    colors: ['scrim'],
    layout: ['遮罩 rgba(48,49,51,0.5)，内边距 16px；对话框最大宽 460px，圆角 8px，阴影 0 4px 10px rgba(0,0,0,0.3)。', '标题栏高 56px、内边距 14px 20px、标题 18px、右侧关闭图标 20px；正文 14px，内边距 16px 20px。', '底栏高 64px、内边距 16px 20px，按钮右对齐、间距 12px、高 32px、水平内边距 16px；确认实心蓝色、取消白底细边。'],
    behavior: ['关闭与取消不提交，确定执行示例确认并展示反馈；键盘可操作。'],
  },
};

export function designAnalysis(sample) {
  const detail = designs[sample.id];
  if (!detail) throw new Error('缺少灵感设计解析');
  const palette = [...new Set([...baseColors, ...detail.colors])].map(key => colors[key]);
  const sections = [
    ['设计风格', [detail.style]],
    ['字体与图标', [font]],
    ['布局与尺寸', [...detail.layout, ...(sample.kind === '页面' || sample.id === 'table' ? ['完整预览最小内容宽度 620px，窄窗允许横向滚动，保持栅格和表格列可读。'] : [])]],
    ['交互与状态', detail.behavior],
  ];
  const intro = `${sample.kind} · ${sample.description}`;
  const markdown = [
    `# ${sample.title} · 设计复现说明`,
    '请按以下设计规则实现这个示例；保留现有布局与交互，使用 CSS 像素，不包含 EngDesign 外层导航。示例自身为浅色风格。',
    ...sections.slice(0, 1).map(([heading, lines]) => `## ${heading}\n${lines.join('\n')}`),
    '## 配色\n' + palette.map(([label, value]) => `- ${label}：${value}`).join('\n'),
    ...sections.slice(1).map(([heading, lines]) => `## ${heading}\n${lines.map(line => '- ' + line).join('\n')}`),
  ].join('\n\n');
  const block = ([heading, lines]) => `<section><h3>${esc(heading)}</h3>${lines.map(line => `<p>${esc(line)}</p>`).join('')}</section>`;
  return {
    markdown,
    html: `<article class="inspiration-analysis"><header><h2>${esc(sample.title)}</h2><p>${esc(intro)}</p></header>
      ${block(sections[0])}
      <section><h3>配色</h3><dl class="inspiration-palette">${palette.map(([label, value]) =>
        `<div><dt><span class="inspiration-swatch" style="--swatch:${esc(value)}" aria-hidden="true"></span>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></section>
      ${sections.slice(1).map(block).join('')}</article>`,
  };
}

// WebKit can reject the async Clipboard API in some desktop contexts.
// Preserve the user's focus and fall back to a synchronous copy gesture.
export async function copyAnalysisText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const focus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    (document.querySelector('#modal[open]') || document.body).appendChild(field);
    try {
      field.select();
      if (!document.execCommand('copy')) throw new Error('复制失败');
    } finally {
      field.remove();
      focus?.focus({ preventScroll: true });
    }
  }
}
