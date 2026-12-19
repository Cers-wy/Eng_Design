export const iterationStages = [['plan','策划'],['review','评审'],['develop','开发'],['release','上线']];
export const iterationKey = (project, version) => JSON.stringify([project || '', version]);
export const iterationPreference = 'projectIterationPlans';
const stageIds = new Set(iterationStages.map(([key]) => key));
const titleOrder = new Intl.Collator('zh-CN', {numeric:true});

export function collectIterations(requirements, plans = []) {
  const groups = new Map();
  const put = (project, version) => {
    const key = iterationKey(project, version);
    if (!groups.has(key)) groups.set(key, { key, project:project || '', version, stage:'plan', goal:'', start:'', end:'', members:[] });
    return groups.get(key);
  };
  for (const plan of Array.isArray(plans) ? plans : []) {
    if (typeof plan?.version !== 'string' || !plan.version.trim()) continue;
    const item = put(plan.project, plan.version);
    for (const key of ['goal','start','end']) if (typeof plan[key] === 'string') item[key] = plan[key];
    if (stageIds.has(plan.stage)) item.stage = plan.stage;
  }
  for (const requirement of requirements) {
    const fields = requirement.fields;
    if (fields.version) put(fields.project, fields.version).members.push(requirement);
  }
  return [...groups.values()].sort((a,b) => titleOrder.compare(b.version,a.version));
}

export function scopeIncludes(record, scope) {
  return scope === 'all' || Boolean(record.fields.version) === (scope === 'assigned');
}

export function updateMembership(current, project, version) {
  if (current?.kind !== 'requirement' || (current.fields.project || '') !== (project || '')) {
    throw new Error('只能调整同一项目中的需求');
  }
  return { ...current.fields, version };
}

export async function iterationDocumentId(project, version) {
  const input = new TextEncoder().encode('almanac:iteration-requirements:' + iterationKey(project, version));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input)).slice(0,16);
  digest[6]=(digest[6]&15)|0x50; digest[8]=(digest[8]&63)|0x80;
  const h=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}


export function iterationDocuments(entries, {project, version}, legacyId) {
  const linked = entries.filter(entry => !entry.meeting && entry.group?.project === project &&
    entry.group.iteration === version);
  if (linked.length) return linked;
  // A converted meeting or a document moved to another version no longer belongs here.
  return entries.filter(entry => entry.id === legacyId && !entry.meeting && !entry.group?.project);
}
