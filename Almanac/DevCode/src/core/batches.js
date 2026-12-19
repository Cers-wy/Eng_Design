// Stop reading as soon as navigation or a newer refresh supersedes this request.
export async function readBatches(fetchPage, current, through = Infinity, start = 0) {
  let result;
  let offset = start;
  do {
    const batch = await fetchPage(offset);
    if (!current()) return;
    if (!result) result = batch;
    else {
      result.records.push(...batch.records);
      if (batch.relatedSources) (result.relatedSources ??= []).push(...batch.relatedSources);
    }
    offset += batch.records.length;
    if (result.total == null && !Number.isFinite(through)) throw new Error('缺少分页总数');
    if (!batch.records.length) {
      result.total = Math.min(result.total ?? offset, offset);
      break;
    }
  } while (offset < Math.min(through, result.total ?? through));
  return result;
}
