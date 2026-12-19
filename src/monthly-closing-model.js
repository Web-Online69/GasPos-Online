export const monthLabel=period=>new Date(period+'T00:00:00Z').toLocaleDateString('id-ID',{month:'long',year:'numeric',timeZone:'UTC'});
export const timeLabel=value=>value?new Date(value).toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Jakarta'})+' WIB':'—';
export function closingWorkCount(row){return row.status==='CLOSED'?0:(row.issues||[]).reduce((n,i)=>n+Math.max(0,Number(i.n)||0),0)+(Number(row.summary?.missing_cost||0)>0?1:0);}
export function closingStatus(row){
 if(row.status==='CLOSED')return 'Selesai';
 if(row.status==='CURRENT')return 'Berjalan';
 if(row.status==='REOPENED')return 'Dibuka kembali';
 if(closingWorkCount(row)>0)return 'Belum lengkap';
 return 'Siap closing otomatis';
}
export function filterPeriods(rows,year,month){return rows.filter(r=>(!year||r.period_start.slice(0,4)===year)&&(!month||r.period_start.slice(5,7)===month));}
export const metrics=[['sales','Penjualan neto'],['purchases','Pembelian neto (barang)'],['hpp','HPP estimasi'],['bop','Biaya operasional'],['profit','Laba bersih estimasi'],['cash_in','Kas masuk'],['cash_out','Kas keluar'],['cash_net','Arus kas bersih']];
export function sumMetrics(rows){return Object.fromEntries(metrics.map(([k])=>[k,rows.some(r=>r.summary?.[k]==null)?null:rows.reduce((sum,r)=>sum+Number(r.summary[k]),0)]));}

// A closing action is scoped to an outstanding reference or a detected missing HPP basis.
// The view/operation is locally allow-listed; no arbitrary route from the RPC.
export const closingTaskTypes=Object.freeze({
 purchase:{view:'warehouse_receipts',label:'Isi penerimaan'},
 sale:{view:'sales',label:'Isi pengiriman'},
 log:{view:'logistics',label:'Tinjau dokumen'},
 trip:{view:'trip_returns',label:'Isi penerimaan kembali'},
 signature:{view:'trips',label:'Isi tanda tangan'},
 invoice:{view:'trips',label:'Buat INV'},
 returns:{view:'cylinder_returns',label:'Terima tabung'},
 price:{view:'gas_financial_entries',label:'Isi nominal'},
 hpp:{view:'gas_financial_entries',label:'Isi dasar HPP'},
 collection:{view:'gas_payments',label:'Catat uang masuk'}
});
export function closingPeriodBounds(period){
 if(!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(period||''))return null;
 const year=Number(period.slice(0,4)),month=Number(period.slice(5,7));
 return {min:period,max:new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)};
}
export function closingTask(kind,period,ref=''){
 if(!Object.hasOwn(closingTaskTypes,kind)||!closingPeriodBounds(period))return null;
 if(kind!=='hpp'&&!String(ref||'').trim())return null;
 const data=closingTaskTypes[kind];
 return {kind,period,ref:String(ref||''),view:data.view,label:data.label};
}
export function matchClosingRef(rows,ref,keys=['id','display_no','document_no']){
 const matches=(rows||[]).filter(row=>keys.some(k=>row[k]!=null&&String(row[k])===String(ref)));
 return matches.length===1?matches[0]:null;
}

// Receivables are a live follow-up list, never a closing issue or a change to profit.
export function invoiceReceivables(rows){
 return (rows||[]).flatMap(row=>{
  if(row.document_type!=='SALE'||row.status!=='APPROVED')return [];
  const total=Number(row.document_total),paid=Number(row.paid_total);
  if(row.document_total==null||row.paid_total==null||!Number.isFinite(total)||!Number.isFinite(paid))throw Error('Saldo INV tidak valid.');
  const remaining=Math.round((total-paid)*100)/100;
  if(remaining<=0)return [];
  let period=row.invoice_date?.slice(0,7)+'-01';
  if(!closingPeriodBounds(period)){
   const dt=new Date(row.created_at),parts=new Intl.DateTimeFormat('en-GB',{year:'numeric',month:'2-digit',timeZone:'Asia/Jakarta'}).formatToParts(dt);
   period=parts.find(x=>x.type==='year').value+'-'+parts.find(x=>x.type==='month').value+'-01';
  }
  return [{id:row.id,period,ref:row.display_no||row.document_no,remaining,total,paid}];
 });
}

// Count actionable work separately from invoice collection; an error is never a fake task.
export function closingNoticeSummary(rows,invoices,error=''){
 const pending=(rows||[]).map(row=>({period:row.period_start,count:Math.max(0,Number(row.pending)||0)})).filter(row=>row.count>0);
 const work=pending.reduce((n,row)=>n+row.count,0),unpaid=(invoices||[]).length;
 return {pending,work,unpaid,total:work+unpaid,error};
}
