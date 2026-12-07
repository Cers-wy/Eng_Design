import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
// Pin icon output for the pure markup comparison without booting Vite.
registerHooks({load(url, context, next) {
  if (url.endsWith('/src/core/icons.js')) return {
    format:'module', shortCircuit:true,
    source:`export const icon=key=>'<svg data-key="'+key+'"></svg>';`,
  };
  return next(url, context);
}});
globalThis.matchMedia ||= () => ({ matches: false });
const { createCalendar } = await import('../src/work/calendar.js');

test('one calendar-day pass preserves timed lanes and all-day entries', () => {
  const calendar = createCalendar(() => {});
  calendar.action('cal-date', '2026-12-05');
  calendar.action('cal-mode', 'day');
  const rows = [
    { id:'t1', kind:'task', fields:{ title:'Timed-A', start:'2026-12-05' } },
    { id:'t2', kind:'task', fields:{ title:'Timed-B', end:'2026-12-05' } },
    { id:'r1', kind:'requirement',fields:{ title:'All-day',start:'2026-12-04',end:'2026-12-06' } },
    { id:'r2', kind:'requirement',fields:{ title:'Out-of-range',start:'2026-12-06' } },
  ];
  const html = calendar.render(rows);
  const dayHeader = html.slice(html.indexOf('class="time-head"'), html.indexOf('class="time-scroll"'));
  assert.match(dayHeader, /All-day/);
  assert.doesNotMatch(dayHeader, /Timed-[AB]|Out-of-range/);
  assert.match(html, /data-lane="0" data-lanes="2"\s+data-calendar-task="t1"/);
  assert.match(html, /data-lane="1" data-lanes="2"\s+data-calendar-task="t2"/);
  assert.doesNotMatch(html, /Out-of-range/);

  // Dense all-day requirements are bounded in the time header with a link to the paginated agenda.
  const manyAllDay = Array.from({ length: 12 }, (_, i) => ({
    id: 'req-' + i, kind: 'requirement', fields: { title: 'AllDay-' + i, start: '2026-12-05', end: '2026-12-05' },
  }));
  const capped = calendar.render(manyAllDay);
  const cappedHeader = capped.slice(capped.indexOf('class="time-head"'), capped.indexOf('class="time-scroll"'));
  assert.equal((cappedHeader.match(/class="calendar-event /g) || []).length, 6);
  assert.match(cappedHeader, /另有 6 项/);
});
