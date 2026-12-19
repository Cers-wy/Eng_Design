import {test} from 'node:test';
import assert from 'node:assert/strict';
import {invoiceRows} from '../src/invoices/xlsx.js';

test('invoice export keeps the selected order, numeric currency and literal invoice identifiers',()=>{
  const rows=invoiceRows([{fields:{buyer:'=A1',number:'00001234567890123456',cents:1234}},
    {fields:{buyer:'甲方',number:'00000002',cents:0}}],['buyer','number','cents']);
  assert.deepEqual(rows[0].map(cell=>cell.value),['购买方','发票号码','价税合计']);
  assert.equal(rows.length,3);
  assert.deepEqual(rows[1][0],{type:String,value:'=A1'});
  assert.deepEqual(rows[1][1],{type:String,value:'00001234567890123456'});
  assert.equal(rows[1][2].type,Number);
  assert.equal(rows[1][2].value,12.34);
  assert.equal(rows[2][2].value,0);
  assert.throws(()=>invoiceRows([],['number']));
  assert.throws(()=>invoiceRows([{fields:{}}],[]));
});

test('export preferences preserve order and unchecked fields across schema changes', async () => {
  const {exportFields,columns}=await import('../src/invoices/xlsx.js');
  const fields=exportFields({order:['number','buyer','removed','buyer'],checked:['number','removed']});
  assert.equal(fields.length,columns.size);
  assert.deepEqual(fields.slice(0,2).map(f=>f.key),['number','buyer']);
  assert.deepEqual(fields.filter(f=>f.checked).map(f=>f.key),['number']);
  assert.ok(exportFields({checked:[]}).every(f=>!f.checked));
  assert.deepEqual(exportFields().filter(f=>f.checked).map(f=>f.key),['buyer','number','cents']);
});
