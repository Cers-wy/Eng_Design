import { convertFileSrc } from '@tauri-apps/api/core';
import { select } from './core/ui.js';
import { iterationPreference } from './work/iteration-model.js';

const sortNames = new Intl.Collator('zh-CN', { numeric: true }).compare;
export const ungrouped = { project: null, iteration: null };
export const projectTitle = (store, id) => id ? store.get(id)?.fields.title || '项目已移除' : '未分组';

export function prototypeUrl({ token, entry }) {
  return convertFileSrc(token, 'almanac-preview') + '/' + entry.split('/').map(encodeURIComponent).join('/');
}

export function groupFields(store, entries, current = ungrouped) {
  const options = store.all('project').filter(item => item.fields.enabled !== false || item.id === current.project)
    .map(item => [item.id, item.fields.title]);
  if (current.project && !options.some(([id]) => id === current.project)) {
    options.push([current.project, projectTitle(store, current.project)]);
  }
  options.sort((a, b) => sortNames(a[1], b[1]));
  const plans = store.preferences[iterationPreference];
  function iterationField(project, value = '') {
    const names = !project ? [] : [
      ...store.all('requirement').filter(item => item.fields.project === project).map(item => item.fields.version),
      ...entries.filter(item => item.group?.project === project).map(item => item.group.iteration),
      ...(Array.isArray(plans) ? plans : []).filter(item => item.project === project).map(item => item.version),
      ...(current.project === project ? [current.iteration] : []),
    ];
    return select('迭代', 'document-iteration', value, [['', '未分配迭代'],
      ...[...new Set(names.filter(Boolean))].sort(sortNames).map(name => [name, name])], project ? '' : 'disabled');
  }

  return {
    html: select('项目', 'document-project', current.project || '', [['', '未分组'], ...options]) +
      iterationField(current.project || '', current.iteration || ''),
    onChange(event, form) {
      if (event.target.name !== 'document-project') return;
      form.elements['document-iteration'].closest('.select-field').outerHTML = iterationField(event.target.value);
    },
    read(form) {
      const project = form.elements['document-project'].value || null;
      return { project, iteration: project ? form.elements['document-iteration'].value || null : null };
    },
  };
}
