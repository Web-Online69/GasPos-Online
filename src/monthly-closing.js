import {downloadWorkbook,openOutput} from './transaction-output.js';
import {promptGaspos} from './system-dialog.js';
import './monthly-closing.css';
import {readAll} from './history-filters.js';
import {monthLabel,timeLabel,closingStatus,closingWorkCount,filterPeriods,metrics,sumMetrics,closingTask,invoiceReceivables,closingNoticeSummary} from './monthly-closing-model.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=value=>value==null?'Belum valid':new Intl.NumberFormat('id-ID',{style:'currency',currency:'IDR',maximumFractionDigits:0}).format(Number(value));
const number=value=>new Intl.NumberFormat('id-ID').format(Number(value||0));
async function loadReceivables(api,withLabels=false){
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
const notes='Penjualan/pembelian berdasarkan tanggal faktur (retur sesuai tanggal kejadian); arus kas berdasarkan tanggal pembayaran/refund. HPP estimasi rata-rata tertimbang kumulatif sampai akhir bulan termasuk stok awal, BOP terpisah. Mutasi fisik mengikuti tanggal WIB. Laba rugi mengikuti nilai INV, bukan uang yang diterima. Piutang/utang yang belum lunas dan pinjaman tabung tidak menghambat closing. Pelunasan setelah closing mengikuti tanggal pencatatan kas dan tidak menambah penjualan. Periode belum selesai masih sementara.';

export async function showMonthlyClosing(root,api,{owner,back,refreshNotice,openTask,initialPeriod=''}){
 root.innerHTML='<div class="app-heading"><p>LAPORAN</p><h1>Laporan Closing Bulanan</h1><span>Periode diperiksa otomatis setiap menit berdasarkan WIB. Pekerjaan bulan baru tetap berjalan.</span></div><section class="app-data-panel closing-panel"><div class="trade-toolbar"><h2>Rekap periode</h2><button type="button" class="trade-secondary" id="closing-refresh">Muat ulang</button></div><form class="closing-filters"><label>Tahun<select id="closing-year" data-native-select="true"></select></label><label>Bulan<select id="closing-month" data-native-select="true"></select></label></form><p id="closing-status" role="status">Memuat laporan…</p><div id="closing-result"></div></section>';
 back();
 const year=root.querySelector('#closing-year'),month=root.querySelector('#closing-month'),status=root.querySelector('#closing-status'),host=root.querySelector('#closing-result'),refresh=root.querySelector('#closing-refresh');
 let periods=[],events=[],receivables=[],receivableError='',busy=false,first=true,actions=[];
 const metricRows=s=>metrics.map(([k,label])=>'<tr><th>'+esc(label)+'</th><td>'+esc(money(s?.[k]))+'</td></tr>').join('');
 function render(){
  actions=[];
  const action=(kind,period,ref='',caption='')=>{const task=closingTask(kind,period,ref);if(!task)return '';if(caption)task.caption=caption;const index=actions.push(task)-1;return '<button class="trade-secondary closing-action" type="button" data-closing-task="'+index+'">'+esc(task.label)+'</button>';};
  const visible=filterPeriods(periods,year.value,month.value),totals=sumMetrics(visible),single=visible.length===1;
  if(!visible.length){host.textContent='Tidak ada periode sesuai filter.';return;}
  const pending=visible.filter(r=>r.status!=='CLOSED').length;
  const summary='<p class="closing-subtitle">'+esc(pending?pending+' periode masih sementara; total dapat berubah.':'Semua periode pilihan sudah selesai.')+'</p><div class="app-kpis">'+[['sales','Penjualan neto'],['bop','Total BOP'],['profit','Estimasi laba bersih'],['cash_net','Arus kas bersih']].map(([k,l])=>'<div class="app-kpi"><small>'+esc(l)+'</small><strong>'+esc(money(totals[k]))+'</strong></div>').join('')+'</div>';
  const columns=['Bulan','Status',...metrics.map(([,label])=>label)];
  const table='<div class="product-table-wrap"><table class="product-table closing-table report-table" data-no-history-filters><thead><tr>'+columns.map(l=>'<th>'+esc(l)+'</th>').join('')+'</tr></thead><tbody>'+visible.map(r=>'<tr><td><button type="button" class="trade-view" data-closing-select="'+esc(r.period_start)+'">'+esc(monthLabel(r.period_start))+'</button></td><td><span class="closing-badge '+(r.status==='CLOSED'?'done':r.status==='CURRENT'?'current':'pending')+'">'+esc(closingStatus(r))+'</span></td>'+metrics.map(([k])=>'<td>'+esc(money(r.summary?.[k]))+'</td>').join('')+'</tr>').join('')+'<tr><th>Total</th><td>—</td>'+metrics.map(([k])=>'<th>'+esc(money(totals[k]))+'</th>').join('')+'</tr></tbody></table></div>';
  const detail=visible.map(row=>{
   const issues=row.issues||[],s=row.summary||{},closed=row.status==='CLOSED',current=row.status==='CURRENT',unknown=Number(s.missing_cost)>0,count=closingWorkCount(row);
   const taskList=issues.map(i=>'<li><div><strong>'+esc(i.label)+' ('+number(i.n)+')</strong><small>'+esc(i.responsible)+'</small>'+(owner&&i.refs?.length?'<div class="closing-ref-actions">'+i.refs.map(ref=>'<div class="closing-ref-action"><span>'+esc(ref)+'</span>'+action(i.kind,row.period_start,ref)+'</div>').join('')+'</div>':'')+'</div></li>').join('');
   const costIssue=unknown?'<li><div><strong>Dasar HPP belum lengkap</strong><small>Periksa nilai stok awal dan harga beli.</small></div>'+(owner?action('hpp',row.period_start):'<button type="button" class="trade-secondary" data-view="profit_loss">Lihat estimasi HPP</button>')+'</li>':'';
   const balances=receivables.filter(x=>x.period===row.period_start);
   const collection=receivableError?'<p class="closing-review">Saldo penerimaan uang tidak dapat diperiksa: '+esc(receivableError)+'</p>':balances.length?'<section class="closing-collection"><h4>'+number(balances.length)+' INV belum lunas</h4><small>Tindak lanjut penerimaan uang · tidak menghambat closing. Catat hanya uang yang sudah diterima.</small><div class="closing-ref-actions">'+balances.map(x=>'<div class="closing-ref-action"><div><strong>'+esc(x.ref)+'</strong><small>Sisa: '+esc(money(x.remaining))+'</small></div>'+action('collection',row.period_start,x.id,x.ref)+'</div>').join('')+'</div></section>':'';
   const review=row.status==='REOPENED'?'<p class="closing-review">Periode dibuka untuk koreksi. Closing otomatis dilanjutkan setelah 24 jam sejak dibuka kembali dan pekerjaan selesai.</p>':!closed&&!current&&!count?'<p class="closing-work-clear">Siap ditutup otomatis oleh sistem.</p>':'';
   const stock=single&&s.stock?.length?'<h4>Saldo mutasi fisik gudang sampai akhir periode</h4><div class="product-table-wrap"><table class="product-table report-table" data-no-history-filters><thead><tr><th>Jenis tabung</th><th>Isi</th><th>Kosong</th></tr></thead><tbody>'+s.stock.map(x=>'<tr><td>'+esc(x.product)+'</td><td>'+number(x.full)+'</td><td>'+number(x.empty)+'</td></tr>').join('')+'</tbody></table></div>':'';
   return '<article class="closing-period"><div class="trade-toolbar"><h3>'+esc(monthLabel(row.period_start))+'</h3><span class="closing-badge '+(closed?'done':current?'current':'pending')+'">'+esc(closingStatus(row))+'</span></div>'+(closed?'<p>Closing: '+esc(timeLabel(row.closed_at))+'</p>':(current?'<p>Bulan berjalan; closing dilakukan setelah akhir bulan.</p>':'')+(count?'<h4>'+number(count)+' pekerjaan belum selesai</h4><ul class="closing-issues">'+taskList+costIssue+'</ul>':'<p class="closing-work-clear">✓ Tidak ada pekerjaan tertunda yang terdeteksi.</p>'))+collection+review+(owner&&closed?'<button class="trade-secondary" type="button" data-closing-reopen="'+esc(row.period_start)+'">Buka kembali untuk koreksi</button>':'')+(single?'<div class="product-table-wrap"><table class="product-table report-table" data-no-history-filters><tbody>'+metricRows(s)+'</tbody></table></div>':'')+stock+'</article>';
  }).join('');
  const historyRows=events.filter(e=>visible.some(r=>r.period_start===e.period_start));
  host.innerHTML=summary+'<div class="transaction-outputs"><button type="button" class="trade-secondary" id="closing-print">Cetak / PDF</button><button type="button" class="trade-secondary" id="closing-excel">Excel (.xlsx)</button></div><h2>Pekerjaan yang belum selesai</h2>'+detail+'<h2>Rekap laporan</h2>'+table+'<p class="app-disclaimer">'+esc(notes)+'</p>'+(owner?'<h2>Riwayat tutup / buka periode</h2><div class="product-table-wrap"><table class="product-table report-table" data-no-history-filters><thead><tr><th>Waktu</th><th>Periode</th><th>Aksi</th><th>Catatan</th></tr></thead><tbody>'+(historyRows.map(e=>'<tr><td>'+esc(timeLabel(e.created_at))+'</td><td>'+esc(monthLabel(e.period_start))+'</td><td>'+esc(e.action==='CLOSE'?'Closing':'Buka kembali')+'</td><td>'+esc(e.note||'—')+'</td></tr>').join('')||'<tr><td colspan="4">Belum ada riwayat pada pilihan ini.</td></tr>')+'</tbody></table></div>':'');
  const output=()=>({title:'Laporan Closing '+(year.value||'Semua Tahun')+(month.value?' - '+month.value:' - Semua Bulan'),headers:columns,rows:[...visible.map(r=>[monthLabel(r.period_start),closingStatus(r),...metrics.map(([k])=>r.summary?.[k]==null?'Belum valid':Number(r.summary[k]))]),['Total','—',...metrics.map(([k])=>totals[k]==null?'Belum valid':totals[k])]],context:[notes,pending?pending+' periode masih sementara.':'Semua periode pilihan selesai.']});
  host.querySelector('#closing-print').onclick=()=>openOutput(output());
  host.querySelector('#closing-excel').onclick=()=>downloadWorkbook(output());
 }
 async function load(){
  if(busy||!host.isConnected)return;busy=true;refresh.disabled=true;status.textContent='Memuat laporan…';
  try{
   const [result,receivableResult]=await Promise.all([api.rpc('gaspos_monthly_report'),loadReceivables(api,true).then(data=>({data}),error=>({error}))]);
   receivables=receivableResult.data||[];receivableError=receivableResult.error?.message||'';
   if(result.error)throw Error(result.error.message);
   if(!host.isConnected)return;
   periods=result.data||[];
   const oldYear=year.value,oldMonth=month.value;
   const years=[...new Set(periods.map(r=>r.period_start.slice(0,4)))];
   year.innerHTML='<option value="">Semua tahun</option>'+years.map(v=>'<option>'+esc(v)+'</option>').join('');
   year.value=first?(years.includes(initialPeriod.slice(0,4))?initialPeriod.slice(0,4):years[0]||''):oldYear;
   month.innerHTML='<option value="">Semua bulan</option>'+Array.from({length:12},(_,i)=>{const v=String(i+1).padStart(2,'0');return '<option value="'+v+'">'+esc(new Date(Date.UTC(2026,i,1)).toLocaleDateString('id-ID',{month:'long',timeZone:'UTC'}))+'</option>';}).join('');
   month.value=first?(initialPeriod.slice(5,7)||''):oldMonth;first=false;
   if(owner){const result=await api.from('gas_month_closure_events').select('period_start,action,note,created_at').order('created_at',{ascending:false}).limit(200);if(result.error){status.textContent='Riwayat audit belum tersedia: '+result.error.message;events=[];}else{events=result.data||[];status.textContent='Laporan diperbarui.';}}
   else status.textContent='Laporan diperbarui.';
   if(host.isConnected)render();
   refreshNotice?.();
  }catch(e){if(host.isConnected){host.replaceChildren();status.textContent='Laporan gagal dimuat: '+e.message;}}
  finally{busy=false;refresh.disabled=false;}
 }
 root.querySelector(".closing-filters").onsubmit=e=>e.preventDefault();year.onchange=month.onchange=render;refresh.onclick=load;
 host.onclick=async e=>{
  const button=e.target.closest('[data-closing-task]');if(button){const task=actions[Number(button.dataset.closingTask)];if(!task||!openTask)return;button.disabled=true;try{await openTask(task);}catch(error){if(status.isConnected)status.textContent='Form gagal dibuka: '+error.message;}finally{button.disabled=false;}return;}
  const select=e.target.closest('[data-closing-select]');if(select){const m=select.dataset.closingSelect;year.value=m.slice(0,4);month.value=m.slice(5,7);render();return;}
  const reopen=e.target.closest('[data-closing-reopen]');if(!reopen||!owner)return;
  const reason=await promptGaspos('Alasan membuka kembali '+monthLabel(reopen.dataset.closingReopen)+' untuk koreksi 24 jam (wajib):','');
  if(!reason?.trim())return;
  reopen.disabled=true;const r=await api.rpc('gaspos_reopen_month',{p_month:reopen.dataset.closingReopen,p_note:reason.trim()});if(r.error){status.textContent=r.error.message;reopen.disabled=false;}else await load();
 };
 await load();
}

export function installClosingNotice(shell,api,getRole){
 const host=document.createElement('div');host.className='closing-notice';
 host.innerHTML='<button type="button" class="closing-notice-bell" aria-label="Notifikasi" aria-expanded="false" aria-controls="closing-notice-panel" title="Notifikasi"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg><span class="closing-notice-count" aria-hidden="true" hidden></span></button><section id="closing-notice-panel" class="closing-notice-panel" role="region" aria-label="Notifikasi pekerjaan" hidden><h3>Notifikasi</h3><div class="closing-notice-body" role="status"></div><button type="button" class="closing-notice-link" data-view="monthly_close" hidden>Lihat rincian <span aria-hidden="true">→</span></button></section>';
 shell.querySelector('.app-topbar').append(host);
 const bell=host.querySelector('.closing-notice-bell'),badge=host.querySelector('.closing-notice-count'),panel=host.querySelector('.closing-notice-panel'),body=host.querySelector('.closing-notice-body'),link=host.querySelector('.closing-notice-link');
 let version=0,alive=true,lastRole;
 function showPanel(open){panel.hidden=!open;bell.setAttribute('aria-expanded',String(open));}
 bell.onclick=()=>showPanel(panel.hidden);
 link.onclick=()=>showPanel(false);
 const outside=e=>{if(!host.contains(e.target))showPanel(false);};
 const escape=e=>{if(e.key==='Escape'&&!panel.hidden){showPanel(false);bell.focus();}};
 document.addEventListener('click',outside);
 document.addEventListener('keydown',escape);
 function render(summary,financial){
  const {pending,work,unpaid,total,error,loading}=summary;
  badge.hidden=!total&&!error;
  badge.textContent=total?(total>99?'99+':String(total)):(error?'!':'');
  badge.classList.toggle('is-error',!total&&Boolean(error));
  bell.setAttribute('aria-label','Notifikasi'+(total?' ('+number(total)+')':'')+(error?', pemeriksaan belum lengkap':''));
  if(loading){body.textContent='Memuat notifikasi…';link.hidden=true;return;}
  body.innerHTML=(work?'<div class="closing-notice-item"><strong>'+number(work)+' pekerjaan belum selesai</strong>'+pending.map(x=>'<div class="closing-notice-period"><span>'+esc(monthLabel(x.period))+'</span><span>'+number(x.count)+'</span></div>').join('')+'</div>':'')+
   (unpaid?'<div class="closing-notice-item"><strong>'+number(unpaid)+' INV belum lunas</strong><small>Tindak lanjut uang masuk, bukan penghambat closing.</small></div>':'')+
   (error?'<p class="closing-notice-message">'+esc(error)+'</p>':'')+
   (!total&&!error?'<p class="closing-notice-message">Tidak ada pekerjaan tertunda.</p>':'');
  link.dataset.view=financial?'monthly_close':'work_queue';
  link.hidden=!total&&!error;
 }
 const refresh=async()=>{
  const ticket=++version,role=getRole(),financial=['OWNER','KEUANGAN'].includes(role);
  if(lastRole!==role){lastRole=role;showPanel(false);render({loading:true},financial);}
  try{
   const [r,balanceResult]=await Promise.all([api.rpc('gaspos_monthly_notice'),financial?loadReceivables(api).then(data=>({data}),error=>({error})):Promise.resolve({data:[]})]);
   if(!alive||ticket!==version||!shell.isConnected)return;
   if(r.error)throw Error(r.error.message);
   render(closingNoticeSummary(r.data,balanceResult.data,balanceResult.error?'Saldo INV belum dapat diperiksa.':''),financial);
  }catch{if(alive&&ticket===version&&shell.isConnected)render(closingNoticeSummary([],[],'Status closing belum dapat diperiksa. Operasional tetap berjalan.'),financial);}
 };
 function dispose(){alive=false;clearInterval(timer);document.removeEventListener('click',outside);document.removeEventListener('keydown',escape);host.remove();}
 const timer=setInterval(()=>{if(!shell.isConnected){dispose();return;}refresh();},60000);
 refresh();
 return {refresh,dispose};
}
