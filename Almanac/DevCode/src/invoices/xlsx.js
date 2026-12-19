export const columns = new Map([
  ['buyer','购买方'], ['number','发票号码'], ['cents','价税合计'], ['title','发票名称'],
  ['code','业务编号'], ['date','开票日期'], ['seller','开票方'], ['sellerTax','销售方税号'],
  ['buyerTax','购买方税号'], ['netCents','未税金额'], ['taxCents','税额'], ['direction','收支方向'],
  ['expenseDate','消费日期'], ['project','报销项目'], ['reimbursed','报销状态'], ['ocr','识别状态'], ['note','备注'],
]);

export function exportFields(saved) {
  const previous = Array.isArray(saved?.order) ? saved.order : [];
  const order = [...new Set([...previous.filter(key => columns.has(key)), ...columns.keys()])];
  const checked = new Set(Array.isArray(saved?.checked) ? saved.checked : order.slice(0, 3));
  return order.map(key => ({ key, label: columns.get(key), checked: checked.has(key) }));
}

export function invoiceRows(records, keys) {
  if (!keys.length || !records.length) throw new Error('请选择发票和导出字段');
  return [keys.map(key => ({value: columns.get(key), fontWeight: 'bold'})),
    ...records.map(({fields}) => keys.map(key => {
      const value = fields[key];
      if (key === 'reimbursed') return fields.reimbursed ? '已报销' : '未报销';
      if (value == null || value === '') return null;
      if (['cents','netCents','taxCents'].includes(key)) return {type:Number, value:Number(value)/100, format:'#,##0.00'};
      return {type:String, value:String(value)};
    }))];
}
