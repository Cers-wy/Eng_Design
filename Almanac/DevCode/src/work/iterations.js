
import { today,toDate,button, dialogButton, esc, field, icon, openModal, select } from '../core/ui.js';
import { matches } from '../core/forms.js';
import { shiftDay,choices, referenceChoices, isDone, nameOf } from './model.js';
import { collectIterations, iterationKey, iterationPreference, iterationStages, updateMembership } from './iteration-model.js';
import './iterations.css';

export function iterationWorkspace(store, {openDocument, goIterations, statusLabel}) {
 let cachedRevision = -1, cachedPlans, cachedItems = [];
 const all = () => {
   const plans = store.preferences[iterationPreference];
   if(cachedRevision!==store.revision||cachedPlans!==plans){
     cachedRevision=store.revision;
     cachedPlans=plans;
     cachedItems=collectIterations(store.all('requirement'),plans);
     for(const item of cachedItems)item.code=store.preferences.businessNumbers?.[item.key]||'';
   }
   return cachedItems;
 };
 let locatedKey;
 const find = (project, version) => all().find(item=>item.key===iterationKey(project,version));
 const projects = () => choices(store,'project');
 const token = value => encodeURIComponent(value);
 const fromToken = value => all().find(x=>token(x.key)===value);
 const expanded = new Set();
 const shown = new Map();
 const heading = project => nameOf(store,project) || (project ? '已移除项目' : '未分配项目');
 const controls = (key, label, glyph, value) => button('iteration-'+key+':'+token(value), label, glyph, {quiet:true});
 const projectGroups = items => {
   const groups = new Map();
   for(const item of items) {
     const project = item.project ?? item.fields?.project ?? '';
     if(!groups.has(project)) groups.set(project,[]);
     groups.get(project).push(item);
   }
   return [...groups].sort(([a],[b])=>heading(a).localeCompare(heading(b),'zh-CN'));
 };
 function listFilters() {
  return [
   {key:'title',label:'版本编号或目标',type:'text',test:(item,value)=>(item.code+' '+item.version+' '+item.goal).toLowerCase().includes(value.toLowerCase())},
   {key:'project',label:'项目',choices:projects(),multiple:true,test:(item,value)=>item.project===value},
   {key:'stage',label:'版本阶段',choices:iterationStages,multiple:true,test:(item,value)=>item.stage===value}
  ];
 }
 function persist(meta) {
   const saved = store.preferences[iterationPreference];
   const plans = (Array.isArray(saved)?saved:[]).filter(x=>iterationKey(x.project,x.version)!==iterationKey(meta.project,meta.version));
   return store.preference(iterationPreference,[...plans,meta]);
 }
 function edit(item,origin,initial='plan',fromDetail=false) {
   const locked = Boolean(item);
   let saved=false;
   if(!locked && !referenceChoices(store,'project').length) throw new Error('请先在字典中创建或启用项目');
   const current = item ?? {project:'',version:'',stage:iterationStages.some(([id])=>id===initial)?initial:'plan',goal:'',start:'',end:'',members:[]};

   const projectField = locked ? field('项目','project-display',heading(current.project),'text','readonly') :
     select('项目','project',current.project,[['','请选择'],...referenceChoices(store,'project')],'required');
   openModal(locked?'编辑迭代':'新建迭代', '<div class="form-grid">'+projectField+
     field('版本编号','version',current.version,'text',locked?'readonly':'required maxlength="50"')+
     select('版本阶段','stage',current.stage,iterationStages)+
     field('计划开始','start',current.start,'date')+field('计划上线','end',current.end,'date')+'</div>'+
     field('版本目标','goal',current.goal,'text','maxlength="200"'), {
     origin, drawer:true, replaceDrawer:fromDetail, closeLabel:fromDetail?'返回详情':'取消',
     actions:button('submit-modal','保存','save',{primary:true}),
     onClose(outside) {
       if(fromDetail && !outside && origin?.isConnected && !saved) detail(item,origin,true);
     },
     async onSubmit(form,close) {
      const read=k=>String(form.elements[k]?.value??'').trim();
      const project=locked?current.project:read('project');
      const version=locked?current.version:read('version');
      const stage=read('stage'), start=read('start'), end=read('end');
      if(!locked && (!project||!version)) throw new Error('请选择项目并填写版本编号');
      if(!locked && all().some(x=>x.key===iterationKey(project,version))) throw new Error('该项目已有同名版本');
      if(start && end && start>end) throw new Error('计划上线不能早于开始日期');
      await persist({project,version,stage,start,end,goal:read('goal')});
      saved=true;
      close();
     }
   });
 }
 function detail(item,origin,replaceDrawer=false) {
   const rows = [['业务编号',item.code],['项目',heading(item.project)],['版本编号',item.version],
     ['版本阶段',iterationStages.find(([id])=>id===item.stage)?.[1]],
     ['计划开始',item.start],['计划上线',item.end],['版本目标',item.goal],['关联需求',item.members.length]];
   openModal('迭代详情','<dl class="iteration-detail">'+rows.map(([label,value])=>
     '<dt>'+label+'</dt><dd>'+esc(value === '' ? '未填写' : value)+'</dd>').join('')+'</dl>',{
     origin,drawer:true,replaceDrawer,actions:button('edit-iteration','编辑迭代','edit',{primary:true}),
     onAction(key){if(key==='edit-iteration') edit(item,origin,item.stage,true);}
   });
 }
 function assign(record,item,origin) {
  const candidates = record ? all().filter(x=>x.project===(record.fields.project||'')&&x.stage!=='release'&&x.version!==record.fields.version) : [];
  const available = item ? store.all('requirement').filter(x=>!x.fields.version&&(x.fields.project||'')===item.project) : [];
  if(item?.stage==='release') throw new Error('已上线版本不能继续纳入需求');
  if(record&&!candidates.length){
    openModal('纳入迭代','<p id="modal-confirmation-message">该项目暂无可纳入的版本，请先建立版本。</p>',{
      origin,compact:true,confirmation:true,closeLabel:'取消',actions:dialogButton('go','前往迭代',{primary:true}),onAction(key,form,close){close();goIterations();}
    });return;
  }
  if(item&&!available.length) throw new Error('该项目没有未纳入版本的需求');
  const options = record ? candidates.map(x=>[x.key,x.version]) : available.map(x=>[x.id,x.fields.title||'未命名需求']);
  openModal('纳入迭代',select(record?'版本':'需求','choice','',[['','请选择'],...options],'required'),{
   origin,compact:true,closeLabel:'取消',actions:dialogButton('submit-modal','确认',{primary:true}),
   async onSubmit(form,close){
    const choice = form.elements.choice.value;
    const version = item ? all().find(x=>x.key===item.key) : all().find(x=>x.key===choice);
    const current=store.get(record?.id||choice);
    if(!version||version.stage==='release'||!current||current.fields.version) throw new Error('当前需求或版本已变更，请重新打开');
    await store.save('requirement',updateMembership(current,version.project,version.version),current.id);
    close();
   }
  });
 }
 function remove(id,origin) {
  const record=store.get(id);
  if(!record?.fields.version)return;
  if(all().find(x=>x.key===iterationKey(record.fields.project,record.fields.version))?.stage==='release') throw new Error('请先调整已上线版本阶段，再移出需求');
  openModal('移出迭代','<p id="modal-confirmation-message">「'+esc(record.fields.title)+'」将回到未纳入版本的需求中。原需求、附件及关联任务都不会删除。</p>',{
   origin,closeLabel:'取消',compact:true,confirmation:true,actions:dialogButton('submit-modal','确认',{primary:true}),
   async onSubmit(form,close){
     const now=store.get(id);
     if(!now||now.fields.version!==record.fields.version) throw new Error('需求归属已变化，请刷新后再试');
     await store.save('requirement',updateMembership(now,record.fields.project,''),id);
     close();
   }
  });
 }
 function memberRows(item) {
   const n=item.members.length, limit=shown.get(item.key)||20;
   return (n?'<ul>'+item.members.slice(0,limit).map(record=>'<li>'+
     '<button type="button" class="link-button" data-action="work-open:'+esc(record.id)+'" title="'+esc(record.fields.title)+'">'+esc(record.fields.title||'未命名需求')+'</button>'+
     '<span class="muted">'+esc(statusLabel(record))+'</span>'+
     (item.stage!=='release'?controls('remove','移出迭代','close',record.id):'')+'</li>').join('')+'</ul>':'<p class="muted">暂未纳入需求</p>')+
     (limit<n?button('iteration-more:'+token(item.key),'加载更多需求','chevron-down',{text:true,quiet:true}):'');
 }
 function listCard(item) {
   const actions=controls('edit','编辑迭代','edit',item.key)+controls('doc','版本需求文档','file',item.key)+
     (item.stage!=='release'?controls('add','纳入需求','plus',item.key):'');
   const phase='<span class="tag-pill">'+esc(iterationStages.find(([key])=>key===item.stage)?.[1])+'</span>';
   return '<article class="iteration-card"><header><button type="button" class="link-button" data-action="iteration-detail:'+token(item.key)+'">'+esc(item.version)+'</button>'+phase+'<div>'+actions+'</div></header>'+
     (item.goal?'<p class="iteration-goal">'+esc(item.goal)+'</p>':'')+
     (item.start||item.end?'<p class="muted">'+esc(item.start||'未定')+' 至 '+esc(item.end||'未定')+'</p>':'')+
     '<details data-iteration-key="'+esc(item.key)+'"'+(expanded.has(item.key)?' open':'')+'><summary data-iteration-disclosure>版本需求 <span>'+item.members.length+'</span></summary>'+
     memberRows(item)+'</details></article>';
 }
 function boardCard(item) {
   const key=esc(token(item.key)), project=esc(heading(item.project)), version=esc(item.version);
   if(!item.members.length) expanded.delete(item.key);
   const open=expanded.has(item.key), panelId='iteration-members-'+key;
   const date=esc(item.end||item.start);
   const dateTitle=item.start||item.end?esc('计划：'+(item.start||'未定')+' 至 '+(item.end||'未定')):'';
   const actions=button('iteration-doc:'+token(item.key),'版本需求文档','file',{plain:true,quiet:true})+
     (item.stage!=='release'?button('iteration-add:'+token(item.key),'纳入需求','plus',{plain:true,quiet:true}):'');
   return `<div class="iteration-board-item">
     <article class="work-card iteration-card iteration-board-card" data-movable data-drag-id="${key}">
       <div class="card-project">${icon('folder')}<span class="project-name" title="${project}">${project}</span></div>
       <div class="card-title"><button type="button" class="link-button" data-action="iteration-detail:${key}" aria-label="迭代详情 ${version}" title="${version}">${version}</button></div>
       <p class="card-summary" title="${esc(item.goal)}">${esc(item.goal)}</p>
       <div class="card-footer">
         <button type="button" class="iteration-members-toggle" data-action="iteration-toggle:${key}" aria-expanded="${open}" aria-controls="${panelId}" ${item.members.length?"":"disabled"}>${icon('chevron-down')}<span>需求 ${item.members.length}</span></button>
         <time title="${dateTitle}">${date}</time>${actions}
       </div>
       <div class="iteration-members-panel" id="${panelId}" role="region" aria-label="${version} 版本需求"${open?'':' hidden'}>${open?memberRows(item):''}</div>
     </article>
   </div>`;
 }
 async function move(encoded,stage,origin) {
   const item=fromToken(encoded);
   if(!item||item.stage===stage||!iterationStages.some(([key])=>key===stage))return;
   const commit=({project,version,goal,start,end})=>persist({project,version,goal,start,end,stage});
   const unfinished=item.members.filter(record=>!isDone(record)).length;
   if(stage!=='release'||!unfinished)return commit(item);
   openModal('移到上线阶段','<p id="modal-confirmation-message">还有 '+unfinished+' 条需求未完成。继续只会更新版本阶段，不会修改需求状态。</p>',{
     origin,compact:true,confirmation:true,closeLabel:'取消',actions:dialogButton('submit-modal','仍然上线',{primary:true}),
     async onSubmit(form,close){
       const latest=fromToken(encoded);
       if(!latest || latest.stage!==item.stage || latest.members.filter(record=>!isDone(record)).length!==unfinished)
         throw new Error('迭代或需求状态已变化，请取消后重新拖动');
       await commit(latest);
       close();
     }
   });
 }
 return {
  timeline(filter) {
    return all().filter(x=>matches(x,listFilters(),filter)).map(item=>{
      const stage=iterationStages.find(([key])=>key===item.stage)[1];
      const dated=item.start&&item.end&&item.start<=item.end;
      return {id:token(item.key), title:stage+' · '+heading(item.project)+' · '+item.version,
        project:item.project,stage,status:stage,release:item.version,
        startDate:dated?item.start:'',endDate:dated?item.end:''};
    });
  },
  async shift(id,days) {
    const item=fromToken(id);
    if(!item?.start||!item.end)return;
    const {project,version,stage,goal}=item;
    const start=today(shiftDay(toDate(item.start),days)),end=today(shiftDay(toDate(item.end),days));
    if(!/^\d{4}-/.test(start)||!/^\d{4}-/.test(end)||start<'0001-01-01'||end<start)throw new Error('日期超出可用范围');
    await persist({project,version,stage,goal,start,end});
  },
  all,find,projectGroups,heading,listFilters,create:(origin,stage)=>edit(null,origin,stage),move,
  assign:(record,origin)=>assign(record,null,origin),
  locate(item) { locatedKey=item.key; expanded.add(item.key); },
  clearLocation() { locatedKey=undefined; },
  board(filter,renderBoard) {
    const items=projectGroups(all().filter(x=>matches(x,listFilters(),filter))).flatMap(([,items])=>items);
    const located=locatedKey&&all().find(item=>item.key===locatedKey);
    if(located){ // Deep links reveal a version without changing the user's saved filter.
      const visible=items.filter(item=>item.stage===located.stage).slice(0,20).includes(located);
      if(!visible){const at=items.indexOf(located);if(at!==-1)items.splice(at,1);items.unshift(located);}
    }
    return '<div class="board-host iteration-board-host">'+renderBoard('iteration',
      items.map(item=>({...item,fields:{status:item.stage}})),{columns:iterationStages,fixed:true,
        renderCard:boardCard})+'</div>';
  },
  summary(filter,pageRows){
    const items=projectGroups(all().filter(x=>matches(x,listFilters(),filter))).flatMap(([,items])=>items);
    const chunks=projectGroups(pageRows(items));
    return '<div class="iteration-workspace iteration-list">'+(chunks.length?chunks.map(([project,versions])=>
      '<section class="iteration-project"><h2>'+esc(heading(project))+'</h2>'+
      versions.map(listCard).join('')+'</section>').join(''):'<p class="muted iteration-empty">没有符合条件的迭代，可从标题栏新建。</p>')+'</div>';
  },
  toggle(node){if(node.open)expanded.add(node.dataset.iterationKey);else expanded.delete(node.dataset.iterationKey);},
  clearCache(){cachedRevision=-1;cachedPlans=undefined;cachedItems=[];},
  action(command,value,origin,redraw){
   if(command==='iteration-remove')return remove(decodeURIComponent(value),origin);
   const item=fromToken(value);
   if(!item)throw new Error('找不到当前迭代，请刷新后再试');
   if(command==='iteration-toggle'){
     const panel=origin.closest('.iteration-board-item')?.querySelector('.iteration-members-panel');
     if(!panel)return;
     const open=panel.hidden;
     if(open)expanded.add(item.key);else expanded.delete(item.key);
     panel.innerHTML=open?memberRows(item):'';
     panel.hidden=!open;
     origin.setAttribute('aria-expanded',String(open));
     return;
   }
   if(command==='iteration-detail')return detail(item,origin);
   if(command==='iteration-edit')return edit(item,origin);
   if(command==='iteration-add')return assign(null,item,origin);
   if(command==='iteration-doc')return openDocument(item);
   if(command==='iteration-more'){expanded.add(item.key);shown.set(item.key,(shown.get(item.key)||20)+20);redraw();}
  },
 };
}

