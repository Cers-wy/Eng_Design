import { dialogButton, openModal, say, today } from '../core/ui.js';
import { saveBytes } from '../core/api.js';
import { exportFields, invoiceRows } from './xlsx.js';

const preference = 'invoiceExportFields';
let pending = Promise.resolve();

export async function exportDialog(records, origin, store) {
  await pending;
  if (!records.length) return;
  const fields = exportFields(store.preferences[preference]).map(({key,label,checked}) =>
    `<li><button type="button" aria-label="拖动或用上下键调整${label}顺序">⠿</button>
       <label><input type="checkbox" value="${key}" ${checked?'checked':''}><span>${label}</span></label></li>`).join('');
  const {form} = openModal('导出发票', `<p>已选 ${records.length} 张发票 · 拖动调整列序</p>
    <ol class="xlsx-fields">${fields}</ol>`, {
    origin, compact:true, closeLabel:'取消', actions:dialogButton('submit-modal','导出',{primary:true}),
    async onSubmit(_,close) {
      const keys=selected();
      const {default:write}=await import('write-excel-file/browser');
      const bytes=await write(invoiceRows(records,keys),{sheet:'发票',columns:keys.map(()=>({width:24}))}).toArrayBuffer();
      if(await saveBytes(new Uint8Array(bytes),'发票-'+today()+'.xlsx')) {close();say('已导出 '+records.length+' 张发票');}
    },
  });
  const list=form.querySelector('ol');
  const selected=()=>[...list.querySelectorAll('input:checked')].map(el=>el.value);
  function refresh(){
    form.querySelector('[type=submit]').disabled=!selected().length;
  }
  function remember(){
    const order = [...list.querySelectorAll('input')].map(el=>el.value);
    const checked = selected();
    refresh();
    pending = pending.then(()=>store.preference(preference, {order,checked}, {refresh:false}))
      .catch(()=>say('导出字段设置未能保存，请重试'));
  }
  list.onchange=remember;
  list.onkeydown=e=>{
    if(!e.target.matches('button') || !['ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();
    const row=e.target.parentNode;
    if(e.key==='ArrowUp')row.previousElementSibling?.before(row);
    else row.nextElementSibling?.after(row);
    e.target.focus();remember();
  };
  list.onpointerdown=e=>{
    if(!e.target.matches('button')||e.button!==0)return;
    const row=e.target.parentNode;
    const previous=row.nextElementSibling;
    list.setPointerCapture(e.pointerId);
    row.classList.add('moving');
    list.onpointermove=event=>{
      const rect=list.getBoundingClientRect();
      if(event.clientY<rect.top+20)list.scrollTop-=12;
      if(event.clientY>rect.bottom-20)list.scrollTop+=12;
      const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('li');
      if(!target||target===row||target.parentNode!==list)return;
      if(target.offsetTop<row.offsetTop)target.before(row);else target.after(row);
    };
    list.onlostpointercapture=()=>{
      row.classList.remove('moving');
      list.onpointermove=null;
      if(previous!==row.nextElementSibling) remember();
    };
  };
  refresh();
}
