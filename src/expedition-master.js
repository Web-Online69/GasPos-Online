const masters = [
 {key:'drivers',table:'expedition_drivers',title:'Sopir',fields:[['code','Kode Sopir','text',true],['name','Nama Sopir','text',true],['phone','Nomor HP','tel',false],['active','Status','bool',false]]},
 {key:'vehicles',table:'expedition_vehicles',title:'Kendaraan',fields:[['code','Kode Kendaraan','text',true],['plate','Nomor Polisi','text',true],['vehicle_type','Jenis Kendaraan','text',true],['notes','Catatan','text',false],['active','Status','bool',false]]},
 {key:'areas',table:'expedition_areas',title:'Wilayah',fields:[['code','Kode Wilayah','text',true],['name','Nama Wilayah','text',true],['active','Status','bool',false]]},
 {key:'tariffs',table:'expedition_tariffs',title:'Tarif',fields:[['code','Kode Tarif','text',true],['area_id','Wilayah','area',true],['service_name','Jenis Layanan','text',true],['amount','Nominal Tarif','number',true],['notes','Catatan','text',false],['active','Status','bool',false]]},
 {key:'bop',table:'expedition_bop_categories',title:'Kategori BOP',fields:[['code','Kode Kategori','text',true],['name','Nama Kategori','text',true],['active','Status','bool',false]]}
];
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function showExpeditionMasterContent(host,api,role,onBack){
 let current='drivers', cache={}, areas=[];
 const areaResult=await api.from('expedition_areas').select('id,code,name,active').order('code');
 if(!areaResult.error)areas=areaResult.data||[];
 host.innerHTML='<div class="expedition-subpage"><button type="button" class="trade-secondary expedition-back" id="exp-master-back">← Kembali ke Expedisi</button><div class="app-heading"><p>MASTER DATA</p><h1>Master Data Expedisi</h1><span>Kelola data dasar operasional Expedisi.</span></div><div class="app-menu-grid expedition-master-tabs" id="exp-master-tabs"></div><section class="app-data-panel expedition-data-panel" id="exp-master-panel"></section></div>';
 host.querySelector('#exp-master-back').onclick=()=>onBack?.();
 const tabs=host.querySelector('#exp-master-tabs'),panel=host.querySelector('#exp-master-panel');
 tabs.innerHTML=masters.map(m=>'<button type="button" class="app-menu-tile expedition-menu-card" data-master="'+m.key+'"><strong>Master '+m.title+'</strong><small>Kelola data →</small></button>').join('');
 tabs.onclick=e=>{const b=e.target.closest('[data-master]');if(b){current=b.dataset.master;load()}};
 async function load(){
  const m=masters.find(x=>x.key===current);
  panel.innerHTML='<div class="app-panel-head"><h2>Master '+m.title+'</h2><button type="button" id="exp-add" class="product-add">+ Tambah</button></div><div class="product-search"><input id="exp-search" type="search" placeholder="Cari '+m.title+'..."><span id="exp-count">Memuat...</span></div><div class="product-table-wrap"><table class="product-table mobile-records"><thead><tr>'+m.fields.map(f=>'<th>'+f[1]+'</th>').join('')+'<th>Aksi</th></tr></thead><tbody id="exp-rows"><tr><td>Memuat...</td></tr></tbody></table></div><div id="exp-editor"></div>';
  const add=panel.querySelector('#exp-add'); if(role!=='OWNER')add.remove();else add.onclick=()=>edit(null);
  const rows=panel.querySelector('#exp-rows'),search=panel.querySelector('#exp-search'),count=panel.querySelector('#exp-count');
  const result=await api.from(m.table).select('*').order('code');
  if(result.error){rows.innerHTML='<tr><td colspan="'+(m.fields.length+1)+'">Gagal memuat: '+esc(result.error.message)+'</td></tr>';count.textContent='Gagal';return}
  cache[current]=result.data||[];
  if(current==='areas')areas=cache[current];
  const draw=()=>{const q=search.value.trim().toLowerCase(),found=cache[current].filter(r=>m.fields.some(f=>String(f[0]==='area_id'?(areas.find(a=>a.id===r.area_id)?.name||''):r[f[0]]??'').toLowerCase().includes(q)));count.textContent=found.length+' data';rows.innerHTML=found.length?found.map(r=>'<tr>'+m.fields.map(f=>'<td data-mobile-label="'+f[1]+'">'+esc(f[0]==='area_id'?(areas.find(a=>a.id===r.area_id)?.name||'—'):f[0]==='active'?(r.active?'Aktif':'Nonaktif'):f[0]==='amount'?Number(r.amount).toLocaleString('id-ID'):r[f[0]]||'—')+'</td>').join('')+'<td data-mobile-label="Aksi">'+(role==='OWNER'?'<button type="button" class="product-action" data-edit="'+r.id+'">Edit</button>':'—')+'</td></tr>').join(''):'<tr><td colspan="'+(m.fields.length+1)+'">Belum ada data.</td></tr>'};
  draw();search.oninput=draw;
  rows.onclick=e=>{const b=e.target.closest('[data-edit]');if(b){const r=cache[current].find(x=>x.id===b.dataset.edit);if(r)edit(r)}};
  function edit(record){
   const editor=panel.querySelector('#exp-editor');
   editor.innerHTML='<div class="supplier-overlay"><div class="supplier-dialog" role="dialog" aria-modal="true"><h2>'+(record?'Edit':'Tambah')+' Master '+m.title+'</h2><form id="exp-form">'+m.fields.map(f=>'<label>'+f[1]+(f[3]?' *':'')+'</label>'+(f[2]==='bool'?'<select name="'+f[0]+'"><option value="true">Aktif</option><option value="false">Nonaktif</option></select>':f[2]==='area'?'<select name="area_id" required><option value="">Pilih Wilayah</option>'+areas.filter(a=>a.active).map(a=>'<option value="'+a.id+'">'+esc(a.code+' - '+a.name)+'</option>').join('')+'</select>':'<input name="'+f[0]+'" type="'+f[2]+'" '+(f[3]?'required':'')+' '+(f[2]==='number'?'min="0" step="0.01"':'')+' maxlength="150">')).join('')+'<p id="exp-error" role="alert"></p><div class="supplier-actions"><button type="button" id="exp-cancel">Batal</button><button type="submit" id="exp-save">Simpan</button></div></form></div></div>';
   const form=editor.querySelector('form');m.fields.forEach(f=>{const input=form.elements[f[0]];if(!input)return;const v=record?.[f[0]];input.value=f[2]==='bool'?String(v??true):v??''});
   editor.querySelector('#exp-cancel').onclick=()=>editor.replaceChildren();
   form.onsubmit=async ev=>{ev.preventDefault();const values={};for(const f of m.fields){const input=form.elements[f[0]];if(!input)continue;let v=input.value;values[f[0]]=f[2]==='bool'?v==='true':f[2]==='number'?(Number(v)||0):v.trim()||null}
    const save=form.querySelector('#exp-save'),msg=form.querySelector('#exp-error');save.disabled=true;msg.textContent='Menyimpan...';
    const req=record?api.from(m.table).update(values).eq('id',record.id):api.from(m.table).insert(values);
    const {error}=await req;if(error){msg.textContent='Gagal menyimpan: '+error.message;save.disabled=false;return}
    editor.replaceChildren();await load();
   };
  }
 }
 await load();
}

export async function showExpeditionMaster(host,api,role,onBack){
 const items=[
  ['master','▦','Master Data','Sopir, kendaraan, wilayah, tarif, dan kategori BOP'],
  ['sj','🚚','Surat Jalan','Pencatatan pengiriman dan tujuan'],
  ['invoice','▤','Invoice','Pembuatan tagihan expedisi'],
  ['payment','↔','Pembayaran','Pencatatan penerimaan pembayaran'],
  ['bop','▣','BOP','Biaya operasional, terpisah dari Surat Jalan'],
  ['reports','▥','Rekap','Ringkasan transaksi expedisi']
 ];
 const shell=host.closest('.app-shell');shell?.classList.add('expedition-mode');
 const render=(active='home')=>{
  host.innerHTML='<div class="expedition-app"><header class="expedition-top"><div class="expedition-brand"><span class="expedition-brand-mark">E</span><div><strong>EXPEDISI</strong><small>LINGKAR PERDANA ENERGI</small></div></div><button type="button" class="expedition-exit" id="exp-home-back">← Menu Gaspos</button></header><div class="expedition-layout"><aside class="expedition-sidebar"><div class="expedition-side-caption">MENU EXPEDISI</div><button type="button" class="expedition-nav '+(active==='home'?'active':'')+'" data-exp-menu="home"><span>⌂</span> Dashboard</button>'+items.map(([id,ico,title])=>'<button type="button" class="expedition-nav '+(active===id?'active':'')+'" data-exp-menu="'+id+'"><span>'+ico+'</span>'+title+'</button>').join('')+'<div class="expedition-side-foot">Akses: '+esc(role)+'</div></aside><main class="expedition-workspace" id="exp-workspace"></main></div></div>';
  host.querySelector('#exp-home-back').onclick=()=>{shell?.classList.remove('expedition-mode');onBack?.()};
  host.querySelector('.expedition-sidebar').onclick=async e=>{const b=e.target.closest('[data-exp-menu]');if(!b)return;await openPage(b.dataset.expMenu)};
  if(active==='home')renderHome(host.querySelector('#exp-workspace'));
  else if(active==='master')showExpeditionMasterContent(host.querySelector('#exp-workspace'),api,role,()=>openPage('home'));
  else renderPlaceholder(active,host.querySelector('#exp-workspace'));
 };
 function renderHome(workspace){
  workspace.innerHTML='<div class="expedition-welcome"><p>OPERASIONAL</p><h1>Dashboard Expedisi</h1><span>Kelola seluruh kegiatan expedisi dari satu halaman.</span></div><div class="expedition-stats"><div><small>MODUL</small><strong>06</strong><span>Menu Expedisi</span></div><div><small>DATA DASAR</small><strong>05</strong><span>Master tersedia</span></div></div><div class="expedition-home-grid">'+items.map(([id,ico,title,desc])=>'<button type="button" class="expedition-home-card" data-exp-menu="'+id+'"><span class="expedition-home-icon">'+ico+'</span><strong>'+title+'</strong><small>'+desc+'</small><b>Buka halaman →</b></button>').join('')+'</div>';
  workspace.onclick=async e=>{const b=e.target.closest('[data-exp-menu]');if(b)await openPage(b.dataset.expMenu)};
 }
 function renderPlaceholder(key,workspace){
  const item=items.find(x=>x[0]===key);workspace.innerHTML='<div class="expedition-subpage"><div class="app-heading"><p>OPERASIONAL EXPEDISI</p><h1>'+item[2]+'</h1><span>'+item[3]+'.</span></div><section class="app-data-panel expedition-data-panel"><h2>Halaman '+item[2]+'</h2><p>Kerangka halaman ini sudah dipisahkan dari navigasi utama Gaspos. Fitur transaksi akan dibuat pada tahap berikutnya.</p></section></div>';
 }
 async function openPage(key){render(key)}
 render();
}
