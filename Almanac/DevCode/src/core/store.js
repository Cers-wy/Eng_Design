import { readBatches } from './batches.js';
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
  let columns = new Map();
  let invoiceTotals;
  let total = 0;
  let loaded = 0;
  const fetchScope = scope => offset => call('snapshot', { scope, offset });
  function index(result) {
    for (const source of result.relatedSources ?? []) recordsById.set(source.id, source);
    for (const record of result.records) {
      recordsById.set(record.id, record);
      if (record.kind === 'task' && record.source && !tasksBySource.has(record.source)) tasksBySource.set(record.source, record);
      let group = recordsByKind.get(record.kind);
      if (!group) recordsByKind.set(record.kind, group = []);
      group.push(record);
    }
  }
  return {
    get statusCounts() { return data.statusCounts; },
    get invoiceTotals() { return invoiceTotals; },
    columnTotal(id) { return columns.get(id)?.total; },
    async extendColumn(id, through) {
      const column = columns.get(id);
      if (!column || column.pending || column.loaded >= column.total) return;
      const request = read;
      const current = () => request === read && scopeFor() === 'task-board' && columns.get(id) === column;
      column.pending = true;
      try {
        const batch = await readBatches(fetchScope('task-column:' + id), current, Math.min(through, column.total), column.loaded);
        if (!batch || !current()) return;
        index(batch);
        loaded += batch.records.length;
        column.loaded += batch.records.length;
        if (batch.total !== undefined) {
          total += batch.total - column.total;
          column.total = batch.total;
        }
        revision++;
        update();
      } finally { column.pending = false; }
    },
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
      const current = () => request === read && wanted === scopeFor();
      const references = wanted === 'tasks' || wanted.startsWith('req-pool');
      const paged = references || wanted === 'invoices' || wanted.startsWith('basic-');
      const through = paged ? (scope === wanted ? Math.max(1, loaded) : 1) : Infinity;
      const result = await readBatches(fetchScope(wanted), current, through);
      if (!result || !current()) return;
      if (result.hasPlans) {
        const plans = await readBatches(fetchScope('iteration-plans'), current);
        if (!plans || !current()) return;
        result.preferences.projectIterationPlans = plans.records;
      }
      if (result.loadIterationCodes) {
        const codes = await readBatches(fetchScope('iteration-codes'), current);
        if (!codes || !current()) return;
        result.preferences.businessNumbers = Object.fromEntries(codes.records);
      }
      const dictionary = references && await readBatches(fetchScope('basic'), current);
      if (!current()) return;
      const lanes = new Map();
      for (const [id, count] of Object.entries(result.columns ?? {})) {
        const through = Math.min(count, columns.get(id)?.loaded || 1);
        const batch = await readBatches(fetchScope('task-column:' + id), current, through);
        if (!batch || !current()) return;
        lanes.set(id, { total: count, loaded: batch.records.length, batch });
      }
      if (!current()) return;
      columns = lanes;
      invoiceTotals = result.invoiceTotals;
      scope = wanted;
      if (result.overview) overview = result.overview;
      data = { preferences: result.preferences, currentUser: result.currentUser, statusCounts: result.statusCounts };
      revision++;
      recordsById = new Map();
      recordsByKind = new Map();
      tasksBySource = new Map();
      if (dictionary) index(dictionary);
      index(result);
      loaded = result.records.length;
      total = result.total ?? loaded;
      if (wanted === 'task-board') {
        loaded = total = 0;
        for (const lane of lanes.values()) {
          index(lane.batch);
          delete lane.batch;
          loaded += lane.loaded;
          total += lane.total;
        }
      }
      update();
    },
    get total() { return total; },
    get loaded() { return loaded; },
    get hasMore() { return loaded < total; },
    async extend(through = total) {
      const wanted = scope;
      if (wanted !== scopeFor()) return false;
      if (through <= loaded || loaded >= total) return true;
      const request = ++read;
      const current = () => request === read && wanted === scopeFor();
      if (wanted === 'task-board') {
        const batches = [];
        for (const [id, lane] of columns) {
          if (lane.loaded >= lane.total) continue;
          const batch = await readBatches(fetchScope('task-column:' + id), current, lane.total, lane.loaded);
          if (!batch || !current()) return false;
          batches.push(batch);
        }
        for (const batch of batches) index(batch);
        columns.clear();
        loaded = total;
        revision++;
        update();
        return true;
      }
      const result = await readBatches(fetchScope(wanted), current, Math.min(through, total), loaded);
      if (!result || !current()) return false;
      index(result);
      loaded += result.records.length;
      if (result.total !== undefined) total = result.total;
      revision++;
      update();
      return true;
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
