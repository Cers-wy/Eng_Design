import { call } from './core/api.js';
import { dialogButton, esc, openModal, problemText, say } from './core/ui.js';
import './styles/ai-access.css';

const clients = { codex: 'Codex', antigravity: 'Antigravity' };
const labels = {
  list_inspirations: '查询灵感', read_inspiration: '读取灵感', create_inspiration: '新建灵感',
  update_inspiration: '编辑灵感', delete_inspiration: '删除灵感', restore_inspiration: '恢复灵感',
  undone_append: '已撤销续写', list_projects: '查询项目', list_documents: '查询文档', read_document: '读取文档',
  create_document: '新建文档', append_document: '续写文档', replace_text: '修改文档',
  delivery_report: '检查进度', analyze_requirement: '分析需求', read_requirement: '读取需求',
  create_requirement: '新建需求', update_requirement: '编辑需求', assign_iteration: '调整排期', convert_requirement: '转为任务',
  create_iteration: '新建迭代', update_task_status: '更新任务', update_requirement_status: '更新需求',
  update_iteration_stage: '更新迭代',
};
const checked = enabled => enabled ? 'checked' : '';
const check = (key, value, label, selected) => `<label><input type="checkbox" name="${key}" value="${esc(value)}" ${checked(selected)}>${esc(label)}</label>`;

export function connectAI(root, invoke = call, client = 'codex') {
  let sequence = 0;
  const request = (action, selection = null, event = null, target = client) => invoke('ai_connection', { client: target, action, selection, event });
  root.innerHTML = `
      <div class="pref-panel ai-controls"><header><div role="group" aria-label="AI 客户端">${Object.entries(clients).map(([key, name]) =>
        `<button type="button" data-client="${key}" aria-pressed="${key === client}">${name}</button>`).join('')}</div>
        <span class="ai-state" role="status">正在读取授权…</span></header>
        <div data-panel></div>
      </div>
      <section class="pref-panel ai-history"><header><h3>最近操作</h3><button type="button" data-refresh>刷新记录</button></header>
      <div data-log></div></section>`;
  const panel = root.querySelector('[data-panel]');
  const history = root.querySelector('.ai-history');
  const state = root.querySelector('.ai-state');
  const tabs = root.querySelectorAll('[data-client]');
  tabs.forEach(button => button.onclick = () => {
    if (client === button.dataset.client) return;
    client = button.dataset.client;
    tabs.forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)));
    load();
  });
  async function load() {
    const id = ++sequence;
    panel.inert = history.inert = true;
    root.setAttribute('aria-busy', 'true');
    // Keep the previous layout during fast local reads, without showing a stale grant.
    state.textContent = '';
    state.classList.remove('enabled');
    const timer = setTimeout(() => {
      if (id !== sequence) return;
      state.textContent = '正在读取授权…';
      root.classList.add('ai-loading');
    }, 150);
    try {
      const info = await request('inspect');
      if (root.isConnected && id === sequence) render(info);
    } catch (error) {
      if (id !== sequence) return;
      panel.innerHTML = `<p role="alert">${esc(problemText(error))}</p><button type="button">重新加载</button>`;
      panel.querySelector('button').onclick = load;
      state.textContent = '读取失败';
      history.hidden = true;
    } finally {
      clearTimeout(timer);
      if (id === sequence) {
        panel.inert = history.inert = false;
        root.removeAttribute('aria-busy');
        root.classList.remove('ai-loading');
      }
    }
  }
  function render(info) {
    const g = info.active ? info.grant : null;
    const kinds = g?.kinds.split(',') ?? ['DO'];
    const status = g ? (g.write ? '已授权读写' : '已授权只读') : info.grant ? '需重新授权' : '未授权';
    state.textContent = status;
    state.classList.toggle('enabled', !!g);
    history.hidden = false;
    const connection = { command: info.command, args: info.args };
    const config = client === 'codex'
      ? `[mcp_servers.${info.entry}]\ncommand = ${JSON.stringify(info.command)}\nargs = ${JSON.stringify(info.args, null, 2)}`
      : JSON.stringify({ mcpServers: { [info.entry]: connection } }, null, 2);
    const expanded = panel.querySelector('details')?.open;
    panel.innerHTML = `
      ${info.problem ? `<p role="alert">${esc(info.problem)}</p>` : ''}
      <form>
        <p class="ai-summary">${g && !g.all_projects ? '当前仅授权部分项目。确认更新后将覆盖全部启用项目。' : '项目范围自动包含新增的启用项目。灵感按整个资料库授权。'}</p>
        <section><h3>访问范围</h3><div class="ai-options">
          ${check('kinds', 'DO', '需求文档', kinds.includes('DO'))}
          ${check('kinds', 'ME', '会议纪要', kinds.includes('ME'))}
          ${check('inspirations', 'yes', '灵感与设计解析（全库）', g?.inspirations)}
          ${check('workflow', 'yes', '需求、任务与迭代', g?.workflow)}
        </div></section>
        <section><h3>操作权限</h3><div class="ai-options">
          <label><input type="radio" name="mode" value="read" ${checked(!g?.write)}>只读</label>
          <label><input type="radio" name="mode" value="write" ${checked(g?.write)}>允许写入</label>
        </div><p data-note></p></section>
        <div class="ai-guide">
          <h3>接入步骤</h3>
          <ol>
            <li>选择访问范围和操作权限，点击「${info.grant ? '更新授权' : '授权并接入'}」并确认。</li>
            <li>EngDesign 会自动写入所选客户端的 MCP 配置，无需手动编辑。</li>
            <li>刷新客户端的 MCP 服务或重启客户端，确认 ${esc(info.entry)} 已启用。</li>
          </ol>
          <details ${expanded ? 'open' : ''}><summary>查看连接配置（${client === 'codex' ? 'TOML' : 'JSON'}）</summary>
            <p>配置文件 <code>${esc(info.config)}</code></p>
            <pre tabindex="0" aria-label="${clients[client]} 连接配置"><code>${esc(config)}</code></pre>
            <p>仅管理 ${esc(info.entry)} 连接，保留其他配置。</p>
          </details>
        </div>
        <footer>${info.grant ? '<button class="dialog-button is-destructive" type="button" data-revoke>撤销授权</button>' : ''}
          <button type="submit" class="dialog-button is-primary">${info.grant ? '更新授权' : '授权并接入'}</button></footer>
      </form>`;
    const version = sequence;
    const targetClient = client;
    const events = items => {
      if (version !== sequence) return;
      root.querySelector('[data-log]').innerHTML = items.map(e => `<div class="ai-event"><small>${esc(e.time)}</small><span>${esc(labels[e.action] || '其他操作')}</span><small>${esc(e.target || e.project)}</small><span>${e.ok ? '成功' : '失败'}</span>${e.undo ? `<button type="button" data-undo="${esc(e.undo)}">撤销续写</button>` : ''}</div>`).join('') || '<p>暂无记录。这里会显示最近 20 次调用。</p>';
    };
    events(info.events);
    root.querySelector('[data-log]').onclick = event => {
      const origin = event.target.closest('[data-undo]');
      if (!origin) return;
      openModal('撤销本次续写', '<p>将移除本次追加的文字。若文档已被修改，撤销会停止。</p>', {
        compact: true, origin, actions: dialogButton('submit-modal', '撤销续写', { danger: true }),
        async onSubmit(_, close) {
          const data = await request('undo', null, Number(origin.dataset.undo), targetClient);
          close();
          if (root.isConnected) events(data.events);
          say('已撤销本次续写');
        },
      });
    };
    const form = root.querySelector('form');
    const selection = () => {
      const data = new FormData(form);
      return { kinds: data.getAll('kinds').join(','), workflow: data.has('workflow'), inspirations: data.has('inspirations'), write: data.get('mode') === 'write' };
    };
    const update = () => {
      const s = selection();
      form.querySelector('[type=submit]').disabled = (!s.kinds && !s.workflow && !s.inspirations) || !!info.problem;
      form.querySelector('[data-note]').textContent = s.write ?
        '客户端可新建和修改所选内容。' + (s.inspirations ? '灵感可移入回收站或恢复。' : '') :
        '客户端可读取所选内容，不能保存更改。';
    };
    form.onchange = update;
    update();
    root.querySelector('[data-refresh]').onclick = async () => {
      try {
        const data = await request('inspect');
        if (root.isConnected) events(data.events);
      } catch (e) { say(problemText(e)); }
    };
    function confirm(action, origin) {
      const revoke = action === 'revoke';
      const s = selection();
      const scope = [s.kinds.includes('DO') && '需求文档', s.kinds.includes('ME') && '会议纪要', s.workflow && '需求、任务与迭代'].filter(Boolean).join('、');
      const range = [scope && `全部启用项目中的${scope}（含以后新增项目）`, s.inspirations && '全库灵感与设计解析'].filter(Boolean).join('、');
      const title = revoke ? '撤销授权' : '确认授权';
      const body = revoke ? `移除 ${clients[client]} 中的 ${esc(info.entry)} 连接。下一次调用将被拒绝，已保存的内容保持不变。` :
        `允许 ${clients[client]} ${s.write ? '读写' : '只读访问'}当前资料库的${range}。${s.write && s.inspirations ? '允许新建、编辑、删除及恢复灵感。' : ''}`;
      openModal(title, `<div style="overflow-wrap:anywhere"><p>${body}</p><p>${esc(info.root)}</p><p>将更新 ${esc(info.config)}</p></div>`, {
        compact: true, origin, actions: dialogButton('submit-modal', title, { primary: !revoke, danger: revoke }),
        async onSubmit(_, close) {
          const result = await request(action, revoke ? null : s, null, targetClient);
          close();
          if (root.isConnected && version === sequence) render(result);
          say(revoke ? '授权已撤销' : '授权已保存，请刷新客户端的 MCP 服务或重启客户端');
        },
      });
    }
    form.onsubmit = event => { event.preventDefault(); if (!form.querySelector('[type=submit]').disabled) confirm('save', event.submitter); };
    const revoke = form.querySelector('[data-revoke]');
    if (revoke) revoke.onclick = () => confirm('revoke', revoke);
  }
  load();
}
