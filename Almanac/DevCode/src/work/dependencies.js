// Rebuild incident edges for the edited record before testing reachability.
export function dependencyProblem(records, id, before, after) {
  const graph = new Map(records.map(item => [item.id, item.fields.dependencies || []]));
  const pending = [...before], downstream = new Set(after);
  const seen = new Set();
  if (after.some(key => key === id || !graph.has(key))) return ['successors', '后置记录无效'];
  while (pending.length) {
    const key = pending.pop();
    if (key === id) continue; // existing outgoing links will be replaced
    if (seen.has(key)) continue;
    if (!graph.has(key)) return ['dependencies', '前置记录无效'];
    if (downstream.has(key)) return ['successors', '后置记录会形成环形依赖'];
    seen.add(key);
    pending.push(...graph.get(key));
  }
  if (before.includes(id)) return ['dependencies', '不能依赖自身'];
}
