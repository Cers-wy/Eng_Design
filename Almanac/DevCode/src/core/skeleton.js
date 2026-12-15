export function skeleton() {
  return `<div class="loading-skeleton" role="status" aria-label="正在读取">
    <div aria-hidden="true"></div>${'<span aria-hidden="true"></span>'.repeat(6)}
  </div>`;
}
