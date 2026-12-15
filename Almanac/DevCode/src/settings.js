import { open } from '@tauri-apps/plugin-dialog';
import { openModal, dialogButton } from './core/ui.js';
import { listen } from '@tauri-apps/api/event';
import { appIconUrl, development } from './branding.js';
import { call } from './core/api.js';
import { appearanceIcon } from './appearance-icon.js';
import { button, esc, field, head, icon, problemText, say } from './core/ui.js';

export const modes = [['system', '跟随系统', 'system'], ['light', '浅色', 'sun'], ['dark', '深色', 'moon']];
export const getMode = preferences => modes.some(([id]) => id === preferences.mode) ? preferences.mode : 'dark';

const groups = [
  ['all', '全部设置', 'settings'],
  ['appearance', '主题设置', 'sun', '选择默认的明暗外观'],
  ['data', '数据管理', 'database', '本地数据库、同步与恢复'],
  ['about', '关于 EngDesign', 'about', '版本、构建日期和作者信息'],
];
const version = __ALMANAC_VERSION__;
const buildTime = __ALMANAC_BUILD_TIME__;
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long', timeZone: 'Asia/Shanghai' }).format(new Date(buildTime));
const line = (label, description, value) => `<div class="setting-line"><div><b>${label}</b>${description ? '<p>'+description+'</p>' : ''}</div><div>${value}</div></div>`;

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
  const appIcon = appearanceIcon();
  if (!development) void appIcon.load();
  let gitOperation = { busy: false, message: '', error: false };
  let refreshGitControls = () => {};
  let hideToken = () => {};
  window.addEventListener('blur', () => hideToken());

  function themeSwitch() {
    const mode = getMode(store.preferences);
    return `<div class="theme-switch" role="group" aria-label="外观模式" data-mode="${mode}">
      ${modes.map(([id, label, glyph]) => button('settings-mode:' + id, label, glyph, {
        text: true, plain: true, pressed: mode === id,
      })).join('')}
    </div>`;
  }

  function refreshThemeSwitch(root) {
    const control = root.querySelector('.theme-switch');
    if (!control) return;
    const mode = getMode(store.preferences);
    control.dataset.mode = mode;
    for (const option of control.querySelectorAll('button')) {
      option.setAttribute('aria-pressed', String(option.dataset.action === 'settings-mode:' + mode));
    }
  }

  function renderGroup() {
    const prefs = store.preferences;
    if (group === 'appearance') return line('外观模式', '设为默认外观。右上角的切换仅在本次使用时生效。', themeSwitch()) + (development
      ? line('应用图标', '开发版固定使用橙红色图标。', `<img src="${esc(appIconUrl)}" width="40" height="40" alt="开发版">`)
      : appIcon.render());
    if (group === 'about') return aboutDetails();
    if (group === 'data') return `<div class="storage-location">
      <b>保存位置</b>
      <span data-library-path>正在读取…</span>
      <div class="storage-actions">
        ${button('settings-open-data', '打开数据库文件夹', 'folder-open', { quiet: true })}
        ${button('settings-move-library', '更改保存位置', 'edit', { quiet: true })}
      </div>
    </div>` + renderGit(prefs);

  }

  function renderIndex() {
    return `<nav class="settings-index" aria-label="设置分类">
      ${groups.slice(1).map(([id, label, glyph, description]) => `
        <button type="button" class="settings-card" data-section="${id}" data-action="settings-group:${id}">
          <span class="settings-card-icon">${icon(glyph)}</span>
          <span class="settings-card-content"><strong>${label}</strong><span>${description}</span></span>
          <span class="settings-card-arrow">${icon('right')}</span>
        </button>`).join('')}
    </nav>`;
  }

  function renderGit(prefs) {
    const disabled = gitOperation.busy || !prefs.gitRemote;
    return `<section class="git-config" aria-labelledby="git-config-title">
      <h3 id="git-config-title">私有 Git 仓库</h3>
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

  function connect(root) {
    appIcon.connect(root);
    const path = root.querySelector('[data-library-path]');
    if (path) call('data_folder').then(([value, warning]) => {
      path.title = path.textContent = value;
      if (warning) say(warning);
    }).catch(e => path.textContent = problemText(e));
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
        say('已保存仓库配置');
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
      shell.innerHTML = `<div class="settings-layout"><nav aria-label="偏好设置" class="settings-nav"><h2>偏好设置</h2>
        ${groups.map(([id, name, glyph]) => `<button type="button" data-action="settings-group:${id}">${icon(glyph)}${name}</button>`).join('')}</nav>
        <section class="settings-content"></section></div>`;
      canvas.replaceChildren(shell);
    }
    const content = shell.querySelector('.settings-content');
    const remote = store.preferences.gitRemote || '';
    if (content.dataset.settingsGroup !== group || (group === 'data' && mountedRemote !== remote)) {
      const label = groups.find(([id]) => id === group)[1];
      for (const item of shell.querySelectorAll('.settings-nav button')) {
        const active = item.dataset.action === 'settings-group:' + group;
        item.classList.toggle('active', active);
        if (active) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
      }
      hideToken();
      content.dataset.settingsGroup = group;
      content.innerHTML = head(label) + (group === 'all' ? renderIndex() : `<div class="panel">${renderGroup()}</div>`);
      mountedRemote = remote;
      connect(content);
    } else if (group === 'appearance') refreshThemeSwitch(content);
  }

  return {
    mount, refreshThemeSwitch,
    unmount() {
      hideToken();
      hideToken = refreshGitControls = () => {};
    },
    async action(key, value, origin, { refresh = true } = {}) {
      if (key === 'settings-group' && groups.some(([id]) => id === value)) {
        if (group === value) return;
        const root = origin?.closest('.settings-card') ? origin.closest('.settings-layout')?.parentElement : null;
        group = value;
        redraw();
        const heading = root?.querySelector('.settings-content .page-head h1');
        if (heading) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
        }
      }
      else if (key === 'settings-icon-choose') appIcon.choose(origin);
      else if (key === 'settings-icon-default') await appIcon.reset();
      else if (key === 'settings-mode' && modes.some(([id]) => id === value)) await store.preference('mode', value, { refresh });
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
        refreshGitControls();
        let applied = false;
        try {
          await call('git_sync', { restore });
          applied = true;
          if (restore) onRestore();
          if (restore) await store.load(); else await store.loadIfActive('settings');
          gitOperation.message = '';
          say(restore ? '已从云端恢复数据和附件' : '已同步数据和附件');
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
