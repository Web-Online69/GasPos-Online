import {filterPeriods,sumMetrics,monthLabel,closingPeriodBounds} from './monthly-closing-model.js';
import {dateKey} from './history-filters.js';

export const bopNames=Object.freeze({
 BBM:'BBM',UPAH:'Upah',TOL_PARKIR:'Tol & Parkir',MAKAN:'Makan',BONGKAR_MUAT:'Bongkar Muat',PERAWATAN:'Perawatan Kendaraan',LAINNYA:'Lainnya',
 BOP_PEMBELIAN:'Ongkos angkut & biaya tambahan pembelian'
});
const rounded=value=>Math.round((value+Number.EPSILON)*100)/100;
const monthOf=value=>{const day=dateKey(value),period=day.slice(0,7)+'-01';return closingPeriodBounds(period)?period:'';};
const amount=value=>{if(value==null||!Number.isFinite(Number(value)))throw Error('Nominal biaya tidak valid.');return Number(value);};

export function profitLossSelection(periods,expenses,purchases,year='',month=''){
 const rows=filterPeriods(periods,year,month),selected=new Set(rows.map(row=>row.period_start));
 const totals=sumMetrics(rows);
 const metrics=rows.length?{
  sales:totals.sales,hpp:totals.hpp,bop:totals.bop,profit:totals.profit,
  gross:totals.sales==null||totals.hpp==null?null:rounded(totals.sales-totals.hpp)
 }:{sales:null,hpp:null,bop:null,profit:null,gross:null};
 const purchaseIds=new Set(purchases.map(x=>x.id));
 const detail=[
  ...purchases.filter(x=>x.status==='APPROVED'&&selected.has(monthOf(x.invoice_date||x.created_at))).flatMap(x=>{
   const freight=amount(x.freight_cost??0),other=amount(x.other_cost??0),cost=rounded(freight+other);
   return cost>0?[{id:x.id,date:dateKey(x.invoice_date||x.created_at),category:'BOP_PEMBELIAN',description:(x.display_no||x.document_no||'Pembelian')+' · Angkut '+freight.toLocaleString('id-ID')+' · Biaya tambahan '+other.toLocaleString('id-ID'),amount:cost}]:[];
  }),
  ...expenses.filter(x=>!purchaseIds.has(x.document_id)&&selected.has(monthOf(x.expense_date))).map(x=>({id:x.id,date:dateKey(x.expense_date),category:x.category,description:x.description,amount:amount(x.amount)}))
 ].sort((a,b)=>b.date.localeCompare(a.date)||String(a.id).localeCompare(String(b.id)));
 const grouped=new Map();
 for(const x of detail){
  const row=grouped.get(x.category)||{category:x.category,count:0,total:0};
  row.count++;row.total=rounded(row.total+x.amount);grouped.set(x.category,row);
 }
 const detailTotal=rounded(detail.reduce((n,x)=>n+x.amount,0));
 return {rows,metrics,detail,groups:[...grouped.values()],detailTotal,detailMatches:metrics.bop!=null&&Math.abs(detailTotal-metrics.bop)<0.005,provisional:rows.filter(x=>x.status!=='CLOSED').length};
}

export function profitLossPeriodLabel(year,month){
 if(year&&month)return monthLabel(year+'-'+month+'-01');
 if(month)return monthLabel('2026-'+month+'-01').replace(' 2026','')+' · Semua Tahun';
 return year?'Semua Bulan '+year:'Semua Bulan · Semua Tahun';
}
