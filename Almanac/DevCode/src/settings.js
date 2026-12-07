import { call } from './core/api.js';
import { appearanceIcon } from './appearance-icon.js';
import { button, esc, field, head, icon, openModal, problemText, say } from './core/ui.js';

export const modes = [['system', '跟随系统', 'system'], ['light', '浅色', 'sun'], ['dark', '深色', 'moon']];
export const getMode = preferences => modes.some(([id]) => id === preferences.mode) ? preferences.mode : 'dark';

const groups = [
  ['all', '全部设置', 'settings'],
  ['appearance', '主题设置', 'sun', '选择默认的明暗外观'],
  ['data', '数据管理', 'database', '本地数据库、同步与恢复'],
  ['about', '关于 Almanac', 'about', '软件介绍、作者和版本信息'],
];
const version = __ALMANAC_VERSION__;
const buildTime = __ALMANAC_BUILD_TIME__;
const localTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(buildTime));
const line = (label, description, value) => `<div class="setting-line"><div><b>${label}</b>${description ? '<p>'+description+'</p>' : ''}</div><div>${value}</div></div>`;

function aboutDetails() {
  return line('软件介绍', 'Almanac 是一个本地优先的个人工作台，可统一管理任务、需求和发票，并提供 JSON 格式化等实用工具。', '') +
    line('作者', '', 'Cers') + line('版本', '', '本地开发版 ' + esc(version)) +
    line('版本时间', '', `<time datetime="${esc(buildTime)}">${esc(localTime)}</time>`);
}

export const about = () => openModal('关于 Almanac', aboutDetails(), { compact: true });

export function settingsWorkspace(store, redraw, onRestore = () => {}) {
  let group = 'all';
  const appIcon = appearanceIcon();
  void appIcon.load();
  let gitOperation = { busy: false, message: '', error: false };
  let refreshGitControls = () => {};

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
    if (group === 'appearance') return line('外观模式', '设为默认外观。右上角的切换仅在本次使用时生效。', themeSwitch()) + appIcon.render();
    if (group === 'about') return aboutDetails();
    if (group === 'data') return line('本地数据库', '打开数据库和恢复前快照所在的文件夹。',
      button('settings-open-data', '打开本地数据库文件夹', 'folder-open', { quiet: true })) +
      renderGit(prefs);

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
    const form = root.querySelector('[data-git-config]');
    if (!form) return;
    const { remote, token } = form.elements;
    const submit = form.querySelector('button[type="submit"]');
    const cloud = form.querySelector('.git-cloud-actions');
    const commands = [...cloud.querySelectorAll('button[data-action]')];
    const operationStatus = form.querySelector('.git-operation-status');
    const status = form.querySelector('#git-config-status');
    let saving = false;
    const setStatus = (message, error = false) => {
      status.textContent = message;
      status.toggleAttribute('data-error', error);
    };
    const updateActions = () => {
      const ready = store.preferences.gitRemote && remote.value.trim() === store.preferences.gitRemote && !token.value.trim();
      submit.disabled = remote.disabled = token.disabled = saving || gitOperation.busy;
      for (const command of commands) command.disabled = saving || gitOperation.busy || !ready;
      cloud.setAttribute('aria-busy', String(gitOperation.busy));
    };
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
      if (saving || gitOperation.busy) return;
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
      saving = true;
      form.setAttribute('aria-busy', 'true');
      setStatus('正在保存配置…');
      updateActions();
      try {
        await call('configure_git', { remote: url.href, token: token.value.trim() });
        token.value = '';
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
      content.dataset.settingsGroup = group;
      content.innerHTML = head(label) + (group === 'all' ? renderIndex() : `<div class="panel">${renderGroup()}</div>`);
      mountedRemote = remote;
      connect(content);
    } else if (group === 'appearance') refreshThemeSwitch(content);
  }

  return {
    mount, refreshThemeSwitch,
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
      else if (key === 'settings-open-data') await call('open_data_directory');
      else if (key === 'settings-sync' || key === 'settings-cloud-restore') {
        if (!store.preferences.gitRemote || origin?.disabled || gitOperation.busy) return;
        const restore = key === 'settings-cloud-restore';
        const label = restore ? '恢复' : '同步';
        gitOperation = { busy: true, message: `正在${label}数据和附件…`, error: false };
        refreshGitControls();
        let applied = false;
        try {
          await call('git_sync', { restore });
          applied = true;
          if (restore) onRestore();
          await store.loadIfActive('settings');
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
