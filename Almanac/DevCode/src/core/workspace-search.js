import { icon } from './icons.js';
import '../styles/workspace-search.css';

export function workspaceSearch(name, label) {
  const element = document.createElement('div');
  element.className = 'workspace-search';
  element.innerHTML = `<div class="workspace-search-input">${icon('search')}<input type="search" data-tauri-drag-region="false"></div>`;
  const input = element.querySelector('input');
  input.name = name;
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  return { element, input };
}
