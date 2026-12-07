import { call } from './api.js';

export function createStore(update, scopeFor = () => "home") {
  let data = { records: [], preferences: {} };
  let recordsById = new Map();
  let recordsByKind = new Map();
  let tasksBySource = new Map();
  let revision = 0;
  let scope;
  let overview;
  let read = 0;
  return {
    get revision() { return revision; },
    get scope() { return scope; },
    get requestedScope() { return scopeFor(); },
    get overview() { return overview; },
    taskFor(source) { return tasksBySource.get(source); },
    get currentUser() { return data.currentUser || ''; },
    get preferences() { return data.preferences; },
    get(id) { return recordsById.get(id); },
    async hydrate(id) {
      const existing = recordsById.get(id);
      if (!existing?.fields?._slimDescription) return existing;
      try {
        const full = await call('get_record', { id });
        if (full && recordsById.get(id) === existing) {
          existing.fields = full.fields;
          existing.files = full.files ?? existing.files;
        }
      } catch {}
      return existing;
    },
    all(kind) { return recordsByKind.get(kind)?.slice() ?? []; },
    async load() {
      const wanted = scopeFor();
      const request = ++read;
      if (scope !== undefined && scope !== wanted) {
        scope = undefined;
        data = { preferences: data.preferences, currentUser: data.currentUser };
        recordsById.clear();
        recordsByKind.clear();
        tasksBySource.clear();
      }
      const result = await call('snapshot', { scope: wanted });
      if (request === read && wanted === scopeFor()) {
        scope = wanted;
        if (result.overview) overview = result.overview;
        data = { preferences: result.preferences, currentUser: result.currentUser };
        revision++;
        recordsById = new Map();
        recordsByKind = new Map();
        tasksBySource = new Map();
        for (const source of result.relatedSources ?? []) recordsById.set(source.id, source);
        for (const record of result.records) {
          recordsById.set(record.id, record);
          if (record.kind === 'task' && record.source && !tasksBySource.has(record.source)) tasksBySource.set(record.source, record);
          let group = recordsByKind.get(record.kind);
          if (!group) recordsByKind.set(record.kind, group = []);
          group.push(record);
        }
        update();
      }
    },
    async loadIfActive(expected) {
      if (scopeFor() !== expected) return;
      await this.load();
    },
    async save(kind, fields, id = null, addedFiles = [], removedFiles = []) {
      const origin = scopeFor();
      const next = await call('save_record', { save: { id, kind, fields, addedFiles, removedFiles } });
      await this.loadIfActive(origin);
      return next;
    },
    async remove(ids) {
      const origin = scopeFor();
      await call('remove_records', { ids });
      await this.loadIfActive(origin);
    },
    async preference(key, value, { refresh = true } = {}) {
      const origin = scopeFor();
      await call('save_preference', { key, value });
      data.preferences[key] = value;
      if (refresh) await this.loadIfActive(origin);
    },
  };
}
