import {readAll,escapeText as esc} from './history-filters.js';
import {monthLabel,closingStatus} from './monthly-closing-model.js';
import {profitLossSelection,profitLossPeriodLabel,bopNames} from './profit-loss-model.js';
const currency=new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0});
const money=value=>value==null?'Belum valid':currency.format(value);
const rowsHtml=rows=>rows.map(([label,value])=>'<tr><th>'+esc(label)+'</th><td>'+esc(money(value))+'</td></tr>').join('');

export async function showProfitLossReport(root,api,back){
 root.innerHTML='<div class="app-heading"><p>KEUANGAN</p><h1>Laporan Laba Rugi</h1><span>Penjualan neto berdasarkan INV, dikurangi HPP dan biaya operasional.</span></div><section class="app-data-panel"><div class="trade-toolbar"><h2>Ringkasan Laba Rugi</h2><button id="pl-refresh" type="button" class="trade-secondary">Muat ulang</button></div><form class="closing-filters" id="pl-filters"><label>Tahun<select id="pl-year" data-native-select="true" disabled><option value="">Semua Tahun</option></select></label><label>Bulan<select id="pl-month" data-native-select="true" disabled><option value="">Semua Bulan</option></select></label></form><strong id="pl-period">Semua Bulan · Semua Tahun</strong><div id="pl-kpis" class="app-kpis financial-kpis">Memuat…</div><p id="pl-note" role="status">Mengambil data…</p></section><section class="app-data-panel"><h2>Rincian Perhitungan</h2><div class="product-table-wrap"><table class="product-table report-breakdown" data-no-history-filters><tbody id="pl-lines"></tbody></table></div></section><section class="app-data-panel" id="pl-months-section" hidden><h2>Rekap Laba Rugi per Bulan</h2><div class="product-table-wrap"><table class="product-table report-table" data-no-history-filters><thead><tr><th>Bulan</th><th>Status</th><th>Penjualan</th><th>HPP</th><th>BOP</th><th>Laba Bersih</th></tr></thead><tbody id="pl-months"></tbody></table></div></section><section class="app-data-panel"><h2>Rincian BOP per Jenis</h2><p id="pl-bop-note" role="status"></p><div class="product-table-wrap"><table class="product-table" data-no-history-filters><thead><tr><th>Jenis BOP</th><th>Jumlah</th><th>Total</th></tr></thead><tbody id="pl-cats"></tbody></table></div></section><section class="app-data-panel"><h2>Riwayat BOP</h2><div class="product-table-wrap"><table class="product-table" data-no-history-filters><thead><tr><th>Tanggal</th><th>Jenis</th><th>Keterangan</th><th>Nominal</th></tr></thead><tbody id="pl-other"></tbody></table></div></section>';
 back();
 const find=id=>root.querySelector('#'+id),year=find('pl-year'),month=find('pl-month'),refresh=find('pl-refresh'),note=find('pl-note'),kpis=find('pl-kpis');
 let periods=[],expenses=[],purchases=[],detailError='',busy=false,ready=false;
 const empty=(id,cols,msg)=>{find(id).innerHTML='<tr><td colspan="'+cols+'">'+esc(msg)+'</td></tr>';};
 function render(){
  if(!ready||!kpis.isConnected)return;
  const report=profitLossSelection(periods,expenses,purchases,year.value,month.value),m=report.metrics;
  find('pl-period').textContent=profitLossPeriodLabel(year.value,month.value);
  find('pl-months-section').hidden=report.rows.length<2;
  if(!report.rows.length){
   kpis.textContent='Tidak ada periode sesuai pilihan.';
   note.textContent='Pilih bulan atau tahun yang memiliki data.';
   empty('pl-lines',2,'Tidak ada data');empty('pl-cats',3,'Tidak ada data');empty('pl-other',4,'Tidak ada data');find('pl-bop-note').textContent='';return;
  }
  kpis.innerHTML=[['Penjualan Bersih',m.sales],['HPP Barang',m.hpp],['Laba Kotor',m.gross],['Total BOP',m.bop],['Laba Bersih',m.profit]].map(([label,value])=>'<div class="app-kpi'+(label==='Laba Bersih'?' financial-kpi-profit':'')+'" data-tone="'+(value==null?'muted':label==='Laba Bersih'&&Number(value)<0?'negative':'normal')+'"><small>'+esc(label)+'</small><strong>'+esc(money(value))+'</strong></div>').join('');
  find('pl-lines').innerHTML=rowsHtml([['Penjualan bersih',m.sales],['(−) HPP barang',m.hpp],['Laba kotor',m.gross],['(−) Beban Operasional (BOP)',m.bop],['Laba bersih',m.profit]]);
  find('pl-months').innerHTML=report.rows.map(r=>'<tr><td>'+esc(monthLabel(r.period_start))+'</td><td>'+esc(closingStatus(r))+'</td>'+['sales','hpp','bop','profit'].map(key=>'<td>'+esc(money(r.summary?.[key]))+'</td>').join('')+'</tr>').join('');
  note.textContent=(report.provisional?report.provisional+' periode belum closing; angka sementara. ':'Seluruh periode pilihan sudah closing. ')+(m.hpp==null?'Laba belum valid karena dasar HPP belum lengkap. ':'')+'HPP estimasi mengikuti saldo biaya hingga akhir masing-masing bulan; semua bulan adalah penjumlahan laporan bulanan. Uang masuk/keluar tidak menambah atau mengurangi laba.';
  if(detailError){find('pl-bop-note').textContent='Rincian BOP belum dapat dimuat: '+detailError;empty('pl-cats',3,'Tidak tersedia');empty('pl-other',4,'Tidak tersedia');return;}
  find('pl-bop-note').textContent=report.detailMatches?'Total rincian BOP: '+money(report.detailTotal):'Rincian BOP aktif berbeda dengan total laporan periode ('+money(report.detailTotal)+' vs '+money(m.bop)+'). Total ringkasan mengikuti laporan closing.';
  find('pl-cats').innerHTML=report.groups.map(x=>'<tr><td>'+esc(bopNames[x.category]||x.category)+'</td><td>'+x.count+'</td><td>'+esc(money(x.total))+'</td></tr>').join('')||'<tr><td colspan="3">Belum ada BOP.</td></tr>';
  find('pl-other').innerHTML=report.detail.map(x=>'<tr><td>'+esc(x.date)+'</td><td>'+esc(bopNames[x.category]||x.category)+'</td><td>'+esc(x.description)+'</td><td>'+esc(money(x.amount))+'</td></tr>').join('')||'<tr><td colspan="4">Belum ada BOP.</td></tr>';
 }
 async function load(){
  if(busy||!kpis.isConnected)return;busy=true;ready=false;year.disabled=month.disabled=refresh.disabled=true;note.textContent='Memuat laporan…';
  try{
   const [report,er,pur]=await Promise.all([
    api.rpc('gaspos_monthly_report'),
    readAll(api.from('gas_operating_expenses').select('id,expense_date,category,description,amount,document_id').order('expense_date',{ascending:false}).order('id')),
    readAll(api.from('gas_documents').select('id,display_no,document_no,status,invoice_date,created_at,freight_cost,other_cost').eq('document_type','PURCHASE').order('invoice_date',{ascending:false}).order('id'))
   ]);
   if(!kpis.isConnected)return;
   if(report.error)throw Error(report.error.message);
   periods=report.data||[];expenses=er.data||[];purchases=pur.data||[];detailError=er.error?.message||pur.error?.message||'';
   const previousYear=year.value,previousMonth=month.value;
   const years=[...new Set(periods.map(r=>r.period_start.slice(0,4)))].sort().reverse();
   year.innerHTML='<option value="">Semua Tahun</option>'+years.map(y=>'<option value="'+esc(y)+'">'+esc(y)+'</option>').join('');
   month.innerHTML='<option value="">Semua Bulan</option>'+Array.from({length:12},(_,i)=>String(i+1).padStart(2,'0')).map(m=>'<option value="'+m+'">'+esc(profitLossPeriodLabel('',m).split(' · ')[0])+'</option>').join('');
   year.value=years.includes(previousYear)?previousYear:'';month.value=previousMonth;ready=true;
   render();
  }catch(error){
   if(!kpis.isConnected)return;ready=false;kpis.textContent='Laporan tidak tersedia.';note.textContent='Gagal memuat: '+(error.message||error);
   find('pl-months-section').hidden=true;empty('pl-lines',2,'Tidak tersedia');empty('pl-cats',3,'Tidak tersedia');empty('pl-other',4,'Tidak tersedia');
  }finally{
   busy=false;if(kpis.isConnected){refresh.disabled=false;year.disabled=month.disabled=!ready}
  }
 }
 find('pl-filters').onsubmit=e=>e.preventDefault();year.onchange=month.onchange=()=>{try{render()}catch(error){note.textContent='Laporan tidak valid: '+error.message;}};refresh.onclick=load;
 await load();
}
