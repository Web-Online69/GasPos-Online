export const monthLabel=period=>new Date(period+'T00:00:00Z').toLocaleDateString('id-ID',{month:'long',year:'numeric',timeZone:'UTC'});
export const timeLabel=value=>value?new Date(value).toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Jakarta'})+' WIB':'—';
export const closingStatus=row=>row.status==='CLOSED'?'Selesai':row.status==='CURRENT'?'Berjalan':row.status==='REOPENED'?'Dibuka kembali':row.checked_at&&!row.issues?.length&&!Number(row.summary?.missing_cost||0)?'Menunggu pemeriksaan otomatis':'Belum lengkap';
export function filterPeriods(rows,year,month){return rows.filter(r=>(!year||r.period_start.slice(0,4)===year)&&(!month||r.period_start.slice(5,7)===month));}
export const metrics=[['sales','Penjualan neto'],['purchases','Pembelian neto (barang)'],['hpp','HPP estimasi'],['bop','Biaya operasional'],['profit','Laba bersih estimasi'],['cash_in','Kas masuk'],['cash_out','Kas keluar'],['cash_net','Arus kas bersih']];
export function sumMetrics(rows){return Object.fromEntries(metrics.map(([k])=>[k,rows.some(r=>r.summary?.[k]==null)?null:rows.reduce((sum,r)=>sum+Number(r.summary[k]),0)]));}

// A closing action is scoped to one exact reference (or a manual-entry form).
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
 bop:{view:'operational',label:'Isi BOP'},
 purchase_new:{view:'purchases',label:'Isi pembelian'},
 sale_new:{view:'sales',label:'Isi penjualan lama'},
 payment:{view:'gas_payments',label:'Isi pembayaran'}
});
export function closingPeriodBounds(period){
 if(!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(period||''))return null;
 const year=Number(period.slice(0,4)),month=Number(period.slice(5,7));
 return {min:period,max:new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)};
}
export function closingTask(kind,period,ref=''){
 if(!Object.hasOwn(closingTaskTypes,kind)||!closingPeriodBounds(period))return null;
 const data=closingTaskTypes[kind];
 return {kind,period,ref:String(ref||''),view:data.view,label:data.label};
}
export function matchClosingRef(rows,ref,keys=['id','display_no','document_no']){
 const matches=(rows||[]).filter(row=>keys.some(k=>row[k]!=null&&String(row[k])===String(ref)));
 return matches.length===1?matches[0]:null;
}
