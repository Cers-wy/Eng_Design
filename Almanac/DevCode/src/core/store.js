import { call } from './api.js';

export function createStore(update) {
  let data = { records: [], preferences: {} };
  let recordsById = new Map();
  let recordsByKind = new Map();
  let read = 0;
  return {
    get currentUser() { return data.currentUser || ''; },
    get preferences() { return data.preferences; },
    get(id) { return recordsById.get(id); },
    all(kind) { return recordsByKind.get(kind)?.slice() ?? []; },
    async load() {
      const revision = ++read;
      const result = await call('snapshot');
      if (revision === read) {
        data = result;
        recordsById = new Map();
        recordsByKind = new Map();
        for (const record of result.records) {
          recordsById.set(record.id, record);
          let group = recordsByKind.get(record.kind);
          if (!group) recordsByKind.set(record.kind, group = []);
          group.push(record);
        }
        update();
      }
    },
    async save(kind, fields, id = null, addedFiles = [], removedFiles = []) {
      const next = await call('save_record', { save: { id, kind, fields, addedFiles, removedFiles } });
      await this.load();
      return next;
    },
    async remove(ids) {
      await call('remove_records', { ids });
      await this.load();
    },
    async preference(key, value, { refresh = true } = {}) {
      await call('save_preference', { key, value });
      if (refresh) await this.load();
      else data.preferences[key] = value;
    },
  };
}
