// Owner overview is read-only and reuses the same period and receivable sources
// as Closing and Laba Rugi. Payments never reduce the reported profit.
import {closingPeriodBounds,monthLabel} from './monthly-closing-model.js';
import {loadReceivables} from './receivables.js';

const currency=new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0});
const count=new Intl.NumberFormat('id-ID');
const amount=value=>value==null||!Number.isFinite(Number(value))?null:Number(value);
export function businessMonth(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-GB',{year:'numeric',month:'2-digit',timeZone:'Asia/Jakarta'}).formatToParts(now);
 return parts.find(x=>x.type==='year').value+'-'+parts.find(x=>x.type==='month').value+'-01';
}
export function dashboardFinanceSummary(periods,invoices,now=new Date()){
 // The server determines CURRENT in WIB; use the local WIB month only as a
 // label if the report is not yet available. Never substitute an older month.
 const current=(periods||[]).find(row=>row.status==='CURRENT'&&closingPeriodBounds(row.period_start));
 const period=current?.period_start||businessMonth(now);
 const row=current||(periods||[]).find(row=>row.period_start===period);
 const summary=row?.summary;
 const values=Array.isArray(invoices)?invoices.map(x=>amount(x.remaining)):null;
 const receivable=values&&values.every(x=>x!==null&&x>=0)?Math.round(values.reduce((total,value)=>total+value,0)*100)/100:null;
 return {
  period,hasReport:!!summary,sales:amount(summary?.sales),profit:amount(summary?.profit),
  provisional:row?.status!=='CLOSED',receivable,
  invoiceCount:receivable===null?null:invoices.length
 };
}
const money=value=>value===null?'—':currency.format(value);
export function ownerOverviewMarkup(){
 return '<section class="owner-overview" aria-labelledby="owner-overview-title"><div class="owner-overview-heading"><div><h2 id="owner-overview-title">Ringkasan usaha</h2><p id="owner-overview-month">'+monthLabel(businessMonth())+' · Bulan berjalan</p></div><button type="button" class="overview-link" data-view="profit_loss">Laba Rugi <span aria-hidden="true">→</span></button></div><div class="owner-metrics" aria-live="polite"><div class="owner-metric"><small>Penjualan neto</small><strong data-overview-value="sales">—</strong><span data-overview-note="sales">Memuat…</span></div><div class="owner-metric owner-metric-profit"><small>Laba bersih estimasi</small><strong data-overview-value="profit">—</strong><span data-overview-note="profit">Memuat…</span></div><div class="owner-metric owner-metric-receivable"><div><small>Piutang pelanggan</small><strong data-overview-value="receivable">—</strong><span data-overview-note="receivable">Memuat…</span></div><button type="button" class="overview-link" data-view="gas_payments">Uang masuk <span aria-hidden="true">→</span></button></div></div></section>';
}
export async function loadOwnerOverview(host,api){
 if(!host)return;
 const [reportResult,invoiceResult]=await Promise.allSettled([
  Promise.resolve().then(()=>api.rpc('gaspos_monthly_report')),
  Promise.resolve().then(()=>loadReceivables(api))
 ]);
 if(!host.isConnected)return;
 const report=reportResult.status==='fulfilled'&&!reportResult.value.error?reportResult.value.data:null;
 const invoices=invoiceResult.status==='fulfilled'?invoiceResult.value:null;
 const m=dashboardFinanceSummary(report,invoices);
 host.querySelector('#owner-overview-month').textContent=monthLabel(m.period)+(m.provisional?' · Bulan berjalan':' · Selesai');
 for(const key of ['sales','profit','receivable']){
  const el=host.querySelector('[data-overview-value="'+key+'"]');
  el.textContent=money(m[key]);el.dataset.tone=m[key]===null?'muted':key==='profit'?(m[key]<0?'negative':'positive'):'normal';
 }
 host.querySelector('[data-overview-note="sales"]').textContent=m.sales===null?'Belum tersedia':'Sesuai nilai INV';
 host.querySelector('[data-overview-note="profit"]').textContent=m.profit===null?(m.hasReport?'Laba belum valid':'Belum tersedia'):(m.provisional?'HPP estimasi · sementara':'Periode selesai');
 host.querySelector('[data-overview-note="receivable"]').textContent=m.invoiceCount===null?'Saldo belum tersedia':count.format(m.invoiceCount)+' INV belum lunas · semua periode';
}
