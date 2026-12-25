import './styles/settings.css';
import { connectAI } from './ai-access.js';
import { open } from '@tauri-apps/plugin-dialog';
import { openModal, dialogButton } from './core/ui.js';
import { listen } from '@tauri-apps/api/event';
import { appIconUrl, development } from './branding.js';
import { call } from './core/api.js';
import { appearanceIcon } from './appearance-icon.js';
import { button, esc, field, icon, problemText, say } from './core/ui.js';

export const modes = [['system', '跟随系统', 'system'], ['light', '浅色', 'sun'], ['dark', '深色', 'moon']];
export const getMode = preferences => modes.some(([id]) => id === preferences.mode) ? preferences.mode : 'dark';
export const palettes = [
  ['obsidian', '流金曜石', '靛蓝微光与深邃层次', '#151821', '#6c72ee', '#f4c430'],
  ['warm-stone', '暖陶琥珀', '温润纸感与琥珀金光', '#1f1b18', '#d48942', '#f5bf36'],
  ['ocean-slate', '深海青岚', '清透海蓝与冷静版面', '#111b24', '#2da8e6', '#38c0d4'],
  ['emerald-ink', '松墨青碧', '沉静青绿与护眼低噪', '#121e1b', '#2ab885', '#42bd7d'],
];
export const getPalette = preferences => palettes.some(([id]) => id === preferences.palette) ? preferences.palette : 'obsidian';

const groups = [
  ['all', '常规', 'settings', '应用', '管理常用设置和客户端连接', '默认 启动 版本 资料库'],
  ['appearance', '外观', 'sun', '应用', '选择应用的默认外观、配色和图标', '主题 深色 浅色 配色 色彩 风格 曜石 琥珀 青岚 青碧 图标 系统 明暗'],
  ['data', '数据管理', 'database', '数据与隐私', '管理本地资料库、Git 备份和文档图床', '保存位置 迁移 资料库 数据库 git 同步 备份 恢复 令牌 token 图床'],
  ['ai', 'AI 接入', 'link', '集成', '管理客户端的访问范围和操作权限', 'codex antigravity mcp 智能 授权 连接 记录 读写'],
  ['about', '关于', 'about', '信息', '查看 EngDesign 的版本和构建信息', 'EngDesign 作者 版本 版权 更新'],
];
const version = __ALMANAC_VERSION__;
const buildTime = __ALMANAC_BUILD_TIME__;
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeZone: 'Asia/Shanghai' }).format(new Date(buildTime));


function aboutDetails() {
  return `<section class="eng-about">
    <img src="${esc(appIconUrl)}" width="84" height="84" alt="">
    <strong>EngDesign</strong>
    <div>由 Cers 开发<br>版本 ${esc(version)}${development ? '（开发版）' : ''}</div>
    <time datetime="${esc(buildTime)}">${development ? '构建于' : '发布于'} ${esc(date)}</time>
    <span>© Cers</span>
  </section>`;
}

// A separate dialog keeps unsaved edits in the shared task drawer intact.
export function about() {
  if (document.querySelector('#eng-about-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'eng-about-dialog';
  dialog.setAttribute('aria-labelledby', 'eng-about-title');
  dialog.innerHTML = `<header><b id="eng-about-title">关于 EngDesign</b>
    <button type="button" aria-label="关闭">×</button></header>${aboutDetails()}`;
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  document.body.append(dialog);
  dialog.showModal();
}

await listen('show-about', about);
call('data_folder').then(([,warning]) => { if (warning) say(warning); }).catch(e => say(problemText(e)));
await listen('library-error', ({payload}) => say('数据库已保存，文件同步未完成。' + payload));

export function settingsWorkspace(store, redraw, onRestore = () => {}) {
  let group = 'all';
  let aiClient = 'codex';
  const appIcon = appearanceIcon();
  if (!development) void appIcon.load();
  let gitOperation = { busy: false, message: '', error: false };
  let refreshGitControls = () => {};
  let hideToken = () => {};
  let hideImageToken = () => {};
  window.addEventListener('blur', () => { hideToken(); hideImageToken(); });

  function themeSwitch() {
    const mode = getMode(store.preferences);
    const preview = tone => `<span class="pref-window ${tone}"><i></i><i></i><i></i></span>`;
    return `<div class="theme-switch pref-modes" role="group" aria-label="默认外观" data-mode="${mode}">
      ${modes.map(([id, label, glyph]) => `<button type="button" data-action="settings-mode:${id}" aria-pressed="${id === mode}">
        ${group === 'appearance' ? `<span class="pref-sample" aria-hidden="true">${id === 'system' ? preview('light') + preview('dark') : preview(id)}</span>` : ''}
        <span>${icon(glyph)}${label}</span>
      </button>`).join('')}
    </div>`;
  }

  function paletteSwitch() {
    const active = getPalette(store.preferences);
    return `<div class="pref-palettes" role="group" aria-label="主题配色">
      ${palettes.map(([id, label, desc, base, accent, gold]) => `<button type="button" class="pref-palette-card" data-action="settings-palette:${id}" aria-pressed="${id === active}" style="--sw-base:${base};--sw-accent:${accent};--sw-gold:${gold}">
        <span class="pref-palette-swatches" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="pref-palette-meta"><strong>${label}</strong><span>${desc}</span></span>
      </button>`).join('')}
    </div>`;
  }

  function refreshThemeSwitch(root) {
    const control = root.querySelector('.theme-switch');
    if (control) {
      const mode = getMode(store.preferences);
      control.dataset.mode = mode;
      for (const option of control.querySelectorAll('button')) {
        option.setAttribute('aria-pressed', String(option.dataset.action === 'settings-mode:' + mode));
      }
    }
    const activePalette = getPalette(store.preferences);
    for (const option of root.querySelectorAll('.pref-palettes button')) {
      option.setAttribute('aria-pressed', String(option.dataset.action === 'settings-palette:' + activePalette));
    }
    const summary = root.querySelector('[data-palette-summary]');
    if (summary) {
      const entry = palettes.find(([id]) => id === activePalette) ?? palettes[0];
      summary.innerHTML = `<i class="pref-palette-dot" style="background:${entry[4]}" aria-hidden="true"></i>${entry[1]}`;
    }
  }

  const versionLabel = `${esc(version)}${development ? ' 开发版' : ''}`;
  const section = (title, body) => `<section class="pref-panel"><h2>${title}</h2>${body}</section>`;
  const row = (title, note, value, target = '', extra = '') => {
    const tag = target ? 'button' : 'div';
    const action = target ? `type="button" data-action="settings-group:${target}" ${extra}` : '';
    return `<${tag} class="pref-row" ${action}>
      <span class="pref-copy"><strong>${title}</strong>${note ? `<span>${note}</span>` : ''}</span>
      <span class="pref-value">${value}${target ? icon('right') : ''}</span>
    </${tag}>`;
  };
  const location = () => row('资料库位置', '数据库、文档和附件的保存目录',
    `<span data-library-path>正在读取…</span>${button('settings-open-data', '打开数据库文件夹', 'folder-open', { plain: true })}`);
  const theme = () => row('默认外观', '启动时使用的外观模式', themeSwitch());

  function renderGroup() {
    const prefs = store.preferences;
    const activePalette = palettes.find(([id]) => id === getPalette(prefs)) ?? palettes[0];
    if (group === 'appearance') return section('外观模式', themeSwitch() +
      '<p class="pref-help">上方选择会保存为默认外观。应用右上角的临时切换仅在本次使用时生效。</p>') +
      section('主题配色', paletteSwitch() +
      '<p class="pref-help">同时适配浅色与深色模式，切换后立即同步到全部工作区与文档视图。</p>') +
      section('应用图标', development
        ? row('开发版图标', '开发版固定使用橙红色拼图图标', `<img src="${esc(appIconUrl)}" width="32" height="32" alt="开发版">`)
        : appIcon.render());
    if (group === 'ai') return '<div class="ai-access" data-ai-access>正在读取授权…</div>';
    if (group === 'about') return section('版本信息',
      row('EngDesign', versionLabel, `<img src="${esc(appIconUrl)}" alt="" width="48" height="48">`) +
      row(development ? '构建日期' : '发布日期', '', `<time datetime="${esc(buildTime)}">${esc(date)}</time>`) +
      row('作者', '', 'Cers') + row('版权', '', '© Cers'));
    if (group === 'data') return section('本地存储', location() +
      row('迁移资料库', '迁移到空文件夹后，原目录会保留备份',
        `<button type="button" class="pref-text-action" data-action="settings-move-library">${icon('edit')}更改保存位置</button>`)) +
      section('私有 Git 仓库', renderGit(prefs)) + section('文档图床', renderImageHost(prefs));
    return section('应用偏好', theme() +
      row('主题配色', '选择全局色彩风格与氛围层次',
        `<span class="pref-palette-chip" data-palette-summary><i class="pref-palette-dot" style="background:${activePalette[4]}" aria-hidden="true"></i>${activePalette[1]}</span>`, 'appearance') +
      row('应用图标', '查看应用在系统中显示的图标', `<img src="${esc(appIconUrl)}" width="32" height="32" alt="">`, 'appearance')) +
      section('数据管理', location() +
      row('私有 Git 仓库', '配置仓库、同步或恢复数据', prefs.gitRemote ? '已设置地址' : '未配置', 'data')) +
      section('AI 接入', ['Codex','Antigravity'].map(name =>
        row(name, '管理 EngDesign 授权', `<span class="pref-state" data-ai-summary="${name.toLowerCase()}">读取中</span>`, 'ai', `data-pref-client="${name.toLowerCase()}"`)).join('')) +
      section('应用信息', row('关于 EngDesign', '查看版本和构建信息', versionLabel, 'about'));
  }

  function renderGit(prefs) {
    const disabled = gitOperation.busy || !prefs.gitRemote;
    return `<section class="git-config" aria-label="私有 Git 仓库">
      <form data-git-config novalidate>
        <div class="git-config-fields">
          ${field('仓库 HTTPS 地址', 'remote', prefs.gitRemote || '', 'url', 'required spellcheck="false" placeholder="https://…" aria-describedby="git-config-status"')}
          ${field('访问令牌（Token）', 'token', '', 'password', 'required autocomplete="new-password" spellcheck="false" aria-describedby="git-config-status" placeholder="填写访问令牌"')}
        </div>
        <div class="git-cloud-actions" role="group" aria-label="仓库配置和数据操作" aria-busy="${gitOperation.busy}">
          <button type="submit" class="icon-btn quiet-action git-action">${icon('save')}<span>保存配置</span></button>
          ${button('settings-sync', '数据同步', 'upload', { plain: true, quiet: true, text: true, className: 'git-action', disabled })}
          ${button('settings-cloud-restore', '数据恢复', 'download', { plain: true, quiet: true, text: true, className: 'git-action', disabled })}
        </div>
        <p id="git-config-status" class="git-config-status" role="status"></p>
        <p class="git-operation-status" role="status"${gitOperation.error ? ' data-error' : ''}>${esc(gitOperation.message)}</p>
      </form>
    </section>`;
  }

  function renderImageHost(prefs) {
    return `<section class="git-config" aria-label="文档图床">
      <p class="muted">粘贴图片会上传到此 GitHub 仓库。私有仓库图片需要收件人登录 GitHub 并具备仓库访问权限。</p>
      <form data-image-host>
        <div class="git-config-fields">
          ${field('GitHub 仓库地址', 'remote', prefs.imageHostRemote || '', 'url', 'spellcheck="false" placeholder="https://github.com/组织/仓库"')}
          ${field('访问令牌（Token）', 'token', '', 'password', 'autocomplete="new-password" placeholder="输入具备内容写权限的令牌"')}
        </div>
        <div class="git-cloud-actions">
          <button type="submit" class="icon-btn quiet-action git-action">${icon('save')}<span>保存图床配置</span></button>
          <button type="button" class="icon-btn quiet-action git-action" data-image-host-test aria-label="测试图片上传" data-tooltip="测试图片上传" disabled>${icon('upload')}</button>
        </div>
        <p class="git-config-status" role="status"></p>
      </form>
    </section>`;
  }

  function connectImageHost(form) {
    if (!form) return;
    const submit = form.querySelector('[type="submit"]');
    const test = form.querySelector('[data-image-host-test]');
    const status = form.querySelector('[role="status"]');
    const { remote, token } = form.elements;
    const wrapper = document.createElement('div');
    wrapper.className = 'git-token';
    token.replaceWith(wrapper);
    wrapper.append(token);
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'icon-btn quiet-action';
    eye.innerHTML = icon('doc-gg-eye');
    wrapper.append(eye);
    let savedMask = '', request = 0, loading = false, busy = false;
    const matchesRemote = () => Boolean(savedMask && remote.value.trim() === store.preferences.imageHostRemote);
    const hasDraft = () => !token.readOnly && token.value.length > 0;
    const setStatus = (message, error = false) => {
      status.toggleAttribute('data-error', error);
      status.textContent = message;
    };
    function updateActions() {
      const visible = token.type === 'text';
      token.placeholder = matchesRemote() ? savedMask : '输入具备内容写权限的令牌';
      eye.dataset.tooltip = visible ? '隐藏令牌' : '查看令牌';
      eye.setAttribute('aria-label', eye.dataset.tooltip);
      eye.setAttribute('aria-pressed', String(visible));
      eye.disabled = loading || busy || (!matchesRemote() && !hasDraft());
      submit.disabled = busy;
      test.disabled = busy || !matchesRemote() || hasDraft();
      remote.disabled = token.disabled = busy;
      form.setAttribute('aria-busy', String(busy));
    }
    function hide() {
      request++;
      loading = false;
      if (token.readOnly) token.value = '';
      token.readOnly = false;
      token.type = 'password';
      updateActions();
    }
    hideImageToken = hide;
    eye.addEventListener('click', async () => {
      if (token.type === 'text') return hide();
      if (hasDraft()) {
        token.type = 'text';
        updateActions();
        return;
      }
      if (!matchesRemote()) return;
      const ticket = ++request;
      loading = true;
      updateActions();
      try {
        const value = await call('image_host_token_preview', { remote: store.preferences.imageHostRemote, reveal: true });
        if (!form.isConnected || ticket !== request) return;
        if (!value) {
          savedMask = '';
          setStatus('请重新填写访问令牌', true);
          return;
        }
        token.readOnly = true;
        token.type = 'text';
        token.value = value;
      } catch (error) {
        if (ticket === request && form.isConnected) setStatus(problemText(error), true);
      } finally {
        if (ticket === request) { loading = false; updateActions(); }
      }
    });
    const configuredRemote = store.preferences.imageHostRemote;
    if (configuredRemote) call('image_host_token_preview', { remote: configuredRemote, reveal: false }).then(mask => {
      if (!form.isConnected || configuredRemote !== store.preferences.imageHostRemote || busy) return;
      savedMask = mask || '';
      updateActions();
    }).catch(error => { if (form.isConnected) setStatus(problemText(error), true); });
    form.addEventListener('input', event => {
      if (event.target === remote || loading) hide();
      setStatus('');
      updateActions();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      hide();
      busy = true;
      updateActions();
      setStatus('正在保存…');
      try {
        const configured = await call('configure_image_host', { remote: remote.value, token: token.value });
        token.value = '';
        remote.value = configured;
        savedMask = configured ? '********' : '';
        store.preferences.imageHostRemote = configured;
        setStatus(configured ? '已保存图床配置' : '已停用图床');
      } catch (error) {
        setStatus(problemText(error), true);
      } finally {
        busy = false;
        updateActions();
      }
    });
    test.addEventListener('click', async () => {
      if (test.disabled) return;
      hide();
      busy = true;
      updateActions();
      setStatus('正在上传并验证测试图片…');
      try {
        const url = await call('test_image_host');
        setStatus('测试上传成功，图片读取校验一致：' + url);
      } catch (error) {
        setStatus(problemText(error), true);
      } finally {
        busy = false;
        updateActions();
      }
    });
    updateActions();
  }

  function connect(root) {
    if (group === 'ai') return connectAI(root.querySelector('[data-ai-access]'), call, aiClient);
    for (const node of root.querySelectorAll('[data-ai-summary]')) {
      call('ai_connection', {client: node.dataset.aiSummary, action:'inspect'}).then(info => {
        node.dataset.active = String(info.active);
        node.textContent = info.active ? (info.grant.write ? '允许写入' : '只读') : info.problem || info.grant ? '需检查' : '未授权';
      }).catch(() => { node.textContent = '读取失败'; });
    }
    appIcon.connect(root);
    const path = root.querySelector('[data-library-path]');
    if (path) call('data_folder').then(([value, warning]) => {
      path.title = path.textContent = value;
      if (warning) say(warning);
    }).catch(e => path.textContent = problemText(e));
    connectImageHost(root.querySelector('[data-image-host]'));
    const form = root.querySelector('[data-git-config]');
    if (!form) return;
    const { remote, token } = form.elements;
    const submit = form.querySelector('button[type="submit"]');
    const cloud = form.querySelector('.git-cloud-actions');
    const commands = [...cloud.querySelectorAll('button[data-action]')];
    const operationStatus = form.querySelector('.git-operation-status');
    const status = form.querySelector('#git-config-status');
    let saving = false;
    let savedMask = '';
    let loading = false;
    let request = 0;
    const wrapper = document.createElement('div');
    wrapper.className = 'git-token';
    token.replaceWith(wrapper);
    wrapper.append(token);
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'icon-btn quiet-action';
    eye.innerHTML = icon('doc-gg-eye');
    wrapper.append(eye);
    const matchesRemote = () => savedMask && remote.value.trim() === store.preferences.gitRemote;
    const hasDraft = () => !token.readOnly && token.value.length > 0;
    const setStatus = (message, error = false) => {
      status.textContent = message;
      status.toggleAttribute('data-error', error);
    };
    const updateActions = () => {
      const ready = matchesRemote() && !hasDraft();
      token.placeholder = matchesRemote() ? savedMask : '填写访问令牌';
      const visible = token.type === 'text';
      eye.dataset.tooltip = visible ? '隐藏令牌' : '预览令牌';
      eye.setAttribute('aria-label', eye.dataset.tooltip);
      eye.setAttribute('aria-pressed', String(visible));
      eye.disabled = loading || saving || gitOperation.busy || (!ready && !hasDraft());
      submit.disabled = saving || gitOperation.busy || Boolean(ready);
      remote.disabled = token.disabled = saving || gitOperation.busy;
      for (const command of commands) command.disabled = saving || gitOperation.busy || !ready;
      cloud.setAttribute('aria-busy', String(gitOperation.busy));
    };
    hideToken = () => {
      request++;
      loading = false;
      if (token.readOnly) token.value = '';
      token.readOnly = false;
      if (token.type !== 'password') token.type = 'password';
      updateActions();
    };
    eye.addEventListener('click', async () => {
      if (token.type === 'text') return hideToken();
      if (hasDraft()) {
        token.type = 'text';
        updateActions();
        return;
      }
      if (!matchesRemote()) return;
      const ticket = ++request;
      loading = true;
      updateActions();
      try {
        const value = await call('git_token_preview', { remote: store.preferences.gitRemote, reveal: true });
        if (ticket !== request || !form.isConnected) return;
        if (!value) {
          savedMask = '';
          setStatus('请重新填写访问令牌', true);
          return;
        }
        token.readOnly = true;
        token.type = 'text';
        token.value = value;
      } catch (error) {
        if (ticket === request) setStatus(problemText(error), true);
      } finally {
        if (ticket === request) { loading = false; updateActions(); }
      }
    });
    if (store.preferences.gitRemote) {
      const configured = store.preferences.gitRemote;
      call('git_token_preview', { remote: configured, reveal: false }).then(mask => {
        if (!form.isConnected || configured !== store.preferences.gitRemote || saving) return;
        savedMask = mask || '';
        updateActions();
      }).catch(error => setStatus(problemText(error), true));
    }
    refreshGitControls = () => {
      if (!form.isConnected) return;
      updateActions();
      operationStatus.toggleAttribute('data-error', gitOperation.error);
      if (operationStatus.textContent !== gitOperation.message) operationStatus.textContent = gitOperation.message;
    };
    const invalid = (input, message) => {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      setStatus(message, true);
    };

    form.addEventListener('input', event => {
      if (event.target === remote || loading) hideToken();
      event.target.removeAttribute('aria-invalid');
      if (!gitOperation.busy) {
        gitOperation = { busy: false, message: '', error: false };
        refreshGitControls();
      }
      setStatus('');
      updateActions();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (saving || gitOperation.busy || submit.disabled) return;
      let url;
      try { url = new URL(remote.value.trim()); } catch {}
      if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        invalid(remote, '请输入不含登录信息的 HTTPS 仓库地址');
        return;
      }
      if (!token.value.trim()) {
        invalid(token, '请输入 Git 访问令牌');
        return;
      }
      hideToken();
      saving = true;
      form.setAttribute('aria-busy', 'true');
      setStatus('正在保存配置…');
      updateActions();
      try {
        await call('configure_git', { remote: url.href, token: token.value.trim() });
        token.value = '';
        savedMask = '********';
        setStatus('');
        await store.loadIfActive('settings');
        const currentStatus = root.querySelector('#git-config-status');
        if (currentStatus?.isConnected) currentStatus.textContent = '已保存仓库配置';
        else say('已保存仓库配置');
        if (!form.isConnected) root.querySelector('[data-git-config] button[type="submit"]')?.focus();
      } catch (error) {
        setStatus(problemText(error), true);
      } finally {
        saving = false;
        form.removeAttribute('aria-busy');
        updateActions();
      }
    });
    updateActions();
  }

  let mountedRemote;
  function mount(canvas) {
    let shell = canvas.querySelector(':scope > [data-settings-workspace]');
    if (!shell) {
      shell = document.createElement('div');
      shell.className = 'slot-page settings-page-shell';
      shell.dataset.settingsWorkspace = '';
      shell.innerHTML = `<aside class="pref-rail">
        <button type="button" class="pref-back" aria-label="返回应用" data-tooltip="返回应用" data-tooltip-pos="right" data-action="settings-return">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 12H4m7-7-7 7 7 7"/></svg><span>返回应用</span>
        </button>
        <label class="pref-search">${icon('search')}<input type="search" placeholder="搜索" aria-label="搜索设置"></label>
        <nav aria-label="设置分类" class="pref-tabs">
        ${groups.map(([id,name,glyph,category],i) => `
          ${groups[i-1]?.[3] === category ? '' : `<h2>${category}</h2>`}
          <button type="button" aria-label="${name}" data-tooltip="${name}" data-tooltip-pos="right" data-action="settings-group:${id}">${icon(glyph)}<span>${name}</span></button>`).join('')}</nav>
        <p role="status" hidden>没有匹配的设置</p></aside>
        <section class="settings-content" aria-labelledby="pref-title"></section>`;
      const search = shell.querySelector('input[type=search]');
      const nav = shell.querySelector('.pref-tabs');
      const entries = [...nav.querySelectorAll('button')];
      const filter = () => {
        const query = search.value.trim().toLowerCase();
        entries.forEach((item, i) => { item.hidden = !groups[i].slice(1).join(' ').toLowerCase().includes(query); });
        nav.querySelectorAll('h2').forEach(title => {
          title.hidden = !entries.some((el,i) => !el.hidden && groups[i][3] === title.textContent);
        });
        shell.querySelector('[role=status]').hidden = entries.some(el => !el.hidden);
      };
      search.oninput = filter;
      search.onkeydown = event => {
        if (event.isComposing) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          const first = entries.find(el => !el.hidden);
          if (first) first.click();
        } else if (event.key === 'Escape') {
          event.stopPropagation(); search.value = ''; filter();
          if (shell.closest('.sidebar-collapsed')) search.blur();
        }
      };
      nav.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        const term = search.value.trim().toLowerCase();
        delete button.dataset.prefClient;
        if (button.dataset.action === 'settings-group:ai' && term) {
          const client = ['antigravity', 'codex'].find(name => name.startsWith(term));
          if (client) button.dataset.prefClient = client;
        }
        search.value = '';
        filter();
      });
      canvas.replaceChildren(shell);
    }
    const content = shell.querySelector('.settings-content');
    const remote = store.preferences.gitRemote || '';
    if (content.dataset.settingsGroup !== group || (group === 'data' && mountedRemote !== remote)) {

      for (const item of shell.querySelectorAll('.pref-tabs button')) {
        const active = item.dataset.action === 'settings-group:' + group;
        item.classList.toggle('active', active);
        if (active) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
      }
      hideToken();
      hideImageToken();
      hideImageToken = () => {};
      content.dataset.settingsGroup = group;
      const [,title,,,description] = groups.find(([id]) => id === group);
      content.innerHTML = `<div class="pref-sheet"><header class="pref-title"><h1 id="pref-title">${title}</h1><p>${description}</p></header>${renderGroup()}</div>`;
      content.scrollTop = 0;
      canvas.scrollTop = 0;
      mountedRemote = remote;
      connect(content);
    } else refreshThemeSwitch(content);
  }

  return {
    mount, refreshThemeSwitch,
    unmount() {
      hideToken();
      hideImageToken();
      hideImageToken = hideToken = refreshGitControls = () => {};
    },
    async action(key, value, origin, { refresh = true } = {}) {
      if (key === 'settings-return') {
        const back = document.querySelector('.shell-topbar [data-action="nav-back"]');
        if (back && !back.disabled) back.click();
        else document.querySelector('#sidebar [data-nav="home"]')?.click();
        return;
      }
      if (key === 'settings-group' && groups.some(([id]) => id === value)) {
        if (group === value) {
          if (group === 'ai' && origin?.dataset.prefClient) {
            origin.closest('[data-settings-workspace]')?.querySelector(`[data-client="${origin.dataset.prefClient}"]`)?.click();
          }
          return;
        }
        const root = origin?.closest('[data-settings-workspace]');
        if (value === 'ai') aiClient = origin?.dataset.prefClient || 'codex';
        group = value;
        redraw();
        root?.querySelector('.pref-tabs [aria-current]')?.focus({ preventScroll: true });
      }
      else if (key === 'settings-icon-choose') appIcon.choose(origin);
      else if (key === 'settings-icon-default') await appIcon.reset();
      else if (key === 'settings-mode' && modes.some(([id]) => id === value)) await store.preference('mode', value, { refresh });
      else if (key === 'settings-palette' && palettes.some(([id]) => id === value)) await store.preference('palette', value, { refresh });
      else if (key === 'settings-move-library') {
        const folder = await open({ directory: true, multiple: false, title: '选择空文件夹存放 EngDesign 资料' });
        if (!folder) return;
        openModal('更改保存位置', `<p>将数据库、附件、文档和原型迁移到以下文件夹。校验成功后立即切换，旧目录保留为备份。</p>
          <p style="overflow-wrap:anywhere">${esc(folder)}</p>`, {
          compact: true, origin, actions: dialogButton('submit-modal', '确认迁移', {primary: true}),
          async onSubmit(form, close) {
            const next = await call('move_library', {folder});
            const label = document.querySelector('[data-library-path]');
            if (label) label.title = label.textContent = next;
            close();
            say('资料已迁移，保存位置已更新');
          },
        });
      }
      else if (key === 'settings-open-data') await call('open_data_directory');
      else if (key === 'settings-sync' || key === 'settings-cloud-restore') {
        if (!store.preferences.gitRemote || origin?.disabled || gitOperation.busy) return;
        hideToken();
        const restore = key === 'settings-cloud-restore';
        const label = restore ? '恢复' : '同步';
        gitOperation = { busy: true, message: `正在${label}数据和附件…`, error: false };
        const status = origin?.closest('form')?.querySelector('#git-config-status');
        if (status) status.textContent = '';
        refreshGitControls();
        let applied = false;
        try {
          await call('git_sync', { restore });
          applied = true;
          if (restore) onRestore();
          if (restore) await store.load(); else await store.loadIfActive('settings');
          gitOperation.message = restore ? '已从云端恢复数据和附件' : '已同步数据和附件';
          if (!document.querySelector('[data-git-config]')) say(gitOperation.message);
        } catch (error) {
          gitOperation.error = true;
          gitOperation.message = applied ? `数据已${label}，但界面刷新失败：${problemText(error)}` :
            `${label}失败：${problemText(error)}`;
        } finally {
          gitOperation.busy = false;
          refreshGitControls();
        }
      }
    },
  };
}
