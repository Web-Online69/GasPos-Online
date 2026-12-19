import {readAll} from './history-filters.js';
import {invoiceReceivables} from './monthly-closing-model.js';

export async function loadReceivables(api,withLabels=false){
 const result=await readAll(api.from('gaspos_trade_balances').select('id,document_no,document_type,status,invoice_date,created_at,document_total,paid_total').eq('document_type','SALE').eq('status','APPROVED').order('id'));
 if(result.error)throw Error(result.error.message);
 const list=invoiceReceivables(result.data);
 if(withLabels&&list.length){
  const labels=new Map();
  for(let i=0;i<list.length;i+=100){
   const q=await api.from('gas_documents').select('id,display_no').in('id',list.slice(i,i+100).map(x=>x.id));
   if(q.error)throw Error(q.error.message);
   for(const row of q.data||[])labels.set(row.id,row.display_no);
  }
  for(const row of list)row.ref=labels.get(row.id)||row.ref;
 }
 return list;
}
