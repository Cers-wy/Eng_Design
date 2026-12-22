import { invoke, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { compatibleExtensions, rawExtension, standardName } from './file-formats.js';
export { extension } from './file-formats.js';

export const native = isTauri();
export const call = (command, args) => invoke(command, args);
export const fileName = path => path.split(/[/\\]/).at(-1);
export const invoiceExtensions = ['pdf', 'png', 'jpg', 'jpeg'];
export const readAttachment = async id => new Uint8Array(await call('attachment_data', { id }));
export const readInput = async (path, printable = true) => new Uint8Array(await call('input_data', { path, printable }));

export async function chooseFiles(extensions, multiple = true, title = '选择文件') {
  const paths = await open({ title, multiple, filters: extensions ? [{ name: '文件', extensions: compatibleExtensions(extensions) }] : undefined });
  return Array.isArray(paths) ? paths : paths ? [paths] : [];
}

export function chooseOutput(name, title = '保存文件') {
  const standard = standardName(name);
  return save({ title, defaultPath: standard, filters: [{ name: '文件', extensions: [rawExtension(standard)] }] });
}

export async function saveBytes(bytes, name, protectedPaths = []) {
  const output = await chooseOutput(name);
  if (!output) return false;
  const path = btoa(String.fromCharCode(...new TextEncoder().encode(output)));
  const protectedInputs = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(protectedPaths))));
  await invoke('export_file', bytes, { headers: { 'x-almanac-output': path, 'x-almanac-sources': protectedInputs } });
  return true;
}
