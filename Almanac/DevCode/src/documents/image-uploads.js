import { call } from '../core/api.js';
import { imageFolder } from './markdown.js';

export const IMAGE_RETRY_DELAY = 5000;
export const IMAGE_MAX_AUTO_RETRIES = 3;

export function documentImageUploads(active, apply, paint, request = call, clock = globalThis) {
  // Store only identifiers and retry metadata, not image bytes or old drafts.
  const tasks = new Map();
  let job;
  const key = (id, name) => id + '/' + name;
  const reference = (record, name) => imageFolder(record.id) + '/' + name;
  const used = (record, name, url) => record.markdown.includes(reference(record, name)) ||
    Boolean(url && record.markdown.includes(url));
  const eligible = (record, name, url) => record.images.has(name) && (url !== null || used(record, name, url));

  function status(record) {
    if (!record) return '';
    let found = false, waiting = false;
    for (const [name, url] of record.uploads) {
      if (!used(record, name, url)) continue;
      if (record.uploadFailures.has(name)) return 'retry';
      found = true;
      waiting ||= url === null || record.images.has(name);
    }
    return waiting ? 'uploading' : found ? 'complete' : '';
  }

  function cancelTimer(task) {
    if (task.timer !== undefined) clock.clearTimeout(task.timer);
    task.timer = undefined;
  }

  function remove(task) {
    cancelTimer(task);
    tasks.delete(key(task.id, task.name));
  }

  function ready(task, reset = false) {
    if (task === job) return;
    cancelTimer(task);
    if (reset) task.retries = 0;
    task.state = 'ready';
    const record = active();
    if (record?.id === task.id) record.uploadFailures.delete(task.name);
  }

  function schedule(task) {
    task.state = 'waiting';
    if (task.retries >= IMAGE_MAX_AUTO_RETRIES) return;
    task.timer = clock.setTimeout(() => {
      task.timer = undefined;
      task.retries++;
      ready(task);
      pump();
    }, IMAGE_RETRY_DELAY);
    task.timer?.unref?.();
  }

  function start(retry = false) {
    const record = active();
    if (record) {
      for (const task of tasks.values()) {
        if (task.id === record.id && task !== job &&
            (!record.uploads.has(task.name) || !eligible(record, task.name, record.uploads.get(task.name)))) remove(task);
      }
      for (const [name, url] of record.uploads) {
        if (!eligible(record, name, url)) continue;
        const id = record.id;
        let task = tasks.get(key(id, name));
        if (!task) {
          task = { id, name, retries: 0, state: 'ready' };
          tasks.set(key(id, name), task);
          if (!retry && record.uploadFailures.has(name)) schedule(task);
        }
        if (retry) ready(task, true);
        else if (task.state === 'waiting') record.uploadFailures.add(name);
        else record.uploadFailures.delete(name);
      }
    }
    pump();
  }

  function retryOnline() {
    // A fresh network recovery starts a new bounded retry cycle.
    for (const task of tasks.values()) if (task.state === 'waiting') ready(task, true);
    start();
  }

  function forget(id) {
    for (const task of tasks.values()) {
      if (task.id !== id) continue;
      if (task === job) task.cancelled = true;
      remove(task);
    }
    pump();
  }

  function pump() {
    if (!job) {
      for (const task of tasks.values()) {
        if (task.state !== 'ready') continue;
        const record = active();
        if (record?.id === task.id &&
            (!record.uploads.has(task.name) || !eligible(record, task.name, record.uploads.get(task.name)))) {
          remove(task);
          continue;
        }
        job = task;
        task.state = 'running';
        void upload(task);
        break;
      }
    }
    paint();
  }

  async function upload(task) {
    const { id, name } = task;
    try {
      const url = await request('upload_document_image', { id, name });
      if (task.cancelled) return;
      const record = active();
      if (record?.id === id && record.uploads.has(name)) {
        record.uploads.set(name, url);
        task.finalizing = apply(record, name, reference(record, name), url);
        await task.finalizing;
      }
      if (active()?.id !== id) {
        task.finalizing = request('finalize_document_image', { id, name });
        await task.finalizing;
      }
      remove(task);
    } catch {
      if (task.cancelled) return;
      const record = active();
      if (record?.id === id) record.uploadFailures.add(name);
      schedule(task);
    } finally {
      task.finalizing = undefined;
      job = undefined;
      start();
    }
  }

  return { status, start, retryOnline, forget, finalizing: id => job?.id === id ? job.finalizing : undefined };
}
