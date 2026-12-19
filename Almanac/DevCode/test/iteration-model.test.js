import test from 'node:test';
import assert from 'node:assert/strict';
import {collectIterations,iterationDocuments,iterationDocumentId,iterationKey,scopeIncludes,updateMembership} from '../src/work/iteration-model.js';
const req=(id,project,version,extra={})=>({id,kind:'requirement',fields:{project,version,...extra},files:[{id:'attachment'}]});
test('legacy versions are grouped by project and get an independent initial phase',()=>{
 const data=[req('a','p1','V1',{status:'done'}),req('b','p2','V1',{status:'review'}),req('c','p1','',{status:''})];
 const groups=collectIterations(data,[{project:'p1',version:'V2',stage:'develop'}]);
 assert.equal(groups.length,3);
 assert.equal(groups.find(x=>x.key===iterationKey('p1','V1')).stage,'plan');
 assert.deepEqual(groups.find(x=>x.key===iterationKey('p2','V1')).members.map(x=>x.id),['b']);
 assert.equal(groups.find(x=>x.key===iterationKey('p1','V2')).members.length,0);
 assert.deepEqual(data.map(x=>x.fields.status),['done','review','']);
});
test('membership alters only the version field and cannot cross projects',()=>{
 const item=req('a','p1','',{status:'review',dependencies:['b']});
 assert.equal(scopeIncludes(item),true);
 const next={...item,fields:updateMembership(item,'p1','V1')};
 assert.equal(scopeIncludes(next),false);
 assert.equal(scopeIncludes(next,'assigned'),true);
 assert.equal(scopeIncludes(next,'all'),true);
 assert.deepEqual({...next,fields:updateMembership(next,'p1','')},item);
 assert.throws(()=>updateMembership(item,'p2','V2'));
});
test('same project-version reopens the same document but same version in another project has its own document',async()=>{
 const id=await iterationDocumentId('p1','V1.0');
 assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 assert.equal(id,await iterationDocumentId('p1','V1.0'));
 assert.notEqual(id,await iterationDocumentId('p2','V1.0'));
});


test('iteration documents prefer real associations and exclude meetings and reassigned legacy IDs', () => {
  const item = {project:'p',version:'V1'};
  const group = {project:'p',iteration:'V1'};
  const linked = {id:'manual',name:'改名.md',group};
  const legacy = {id:'old',group:{project:null,iteration:null}};
  const other = {id:'other',group:{...group,project:'q'}};
  const meeting = {...linked,id:'meeting',meeting:true};
  const find = entries => iterationDocuments(entries,item,legacy.id);
  assert.deepEqual(find([legacy,linked,other,meeting]),[linked]);
  assert.deepEqual(find([legacy,other]),[legacy]);
  assert.deepEqual(find([{...legacy,meeting:true},other]),[]);
  assert.deepEqual(find([{...legacy,group:{...group,iteration:'V2'}}]),[]);
  const second = {...linked,id:'second'};
  assert.deepEqual(find([linked,second]),[linked,second]);
});
