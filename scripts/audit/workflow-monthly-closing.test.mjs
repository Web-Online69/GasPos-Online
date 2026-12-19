import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {monthLabel,closingStatus,closingWorkCount,filterPeriods,sumMetrics,metrics,closingTask,closingPeriodBounds,matchClosingRef,invoiceReceivables,closingNoticeSummary} from '../../src/monthly-closing-model.js';
import {navigationGroups,dashboardMenuGroups} from '../../src/navigation-groups.js';
const value=n=>Object.fromEntries(metrics.map(([k])=>[k,n]));
const rows=[
 {period_start:'2026-12-01',status:'CURRENT',summary:value(20)},
 {period_start:'2026-11-01',status:'PENDING',summary:{...value(10),profit:null}},
 {period_start:'2025-12-01',status:'CLOSED',summary:value(5)}
];
test('Filter bulan, tahun, semua bulan dan tahun',()=>{
 assert.equal(filterPeriods(rows,'2026','').length,2);
 assert.deepEqual(filterPeriods(rows,'','12').map(x=>x.period_start),['2026-12-01','2025-12-01']);
 assert.equal(filterPeriods(rows,'2026','11')[0].period_start,'2026-11-01');
 assert.equal(filterPeriods(rows,'','').length,3);
});
test('Total tidak menyamarkan HPP/laba yang belum tersedia',()=>{
 assert.equal(sumMetrics(rows).sales,35);
 assert.equal(sumMetrics(rows).profit,null);
 assert.equal(sumMetrics([rows[0],rows[2]]).profit,25);
});
test('Status tidak menganggap periode yang belum final sudah selesai',()=>{
 assert.equal(closingStatus(rows[0]),'Berjalan');
 assert.equal(closingStatus(rows[1]),'Siap closing otomatis');
 assert.equal(closingStatus({...rows[1],issues:[{n:1}]}),'Belum lengkap');
 assert.equal(closingStatus({...rows[1],checked_at:'2026-12-19'}),'Siap closing otomatis');
 assert.equal(closingStatus(rows[2]),'Selesai');
 assert.equal(closingStatus({...rows[2],status:'REOPENED'}),'Dibuka kembali');
 assert.match(monthLabel('2026-11-01'),/November 2026/);
});
test('Closing terdaftar di grup laporan tanpa memperluas izin menu',()=>{
 const menus=[['ringkasan','','Beranda'],['reports','','Laporan Transaksi'],['monthly_close','','Laporan Closing Bulanan']];
 assert.equal(navigationGroups(menus,'OWNER').find(x=>x.id==='reports').menus.length,2);
 assert.equal(dashboardMenuGroups(menus).find(x=>x.id==='report').menus.length,2);
 assert.equal(navigationGroups(menus.slice(0,2),'LOGISTIK').find(x=>x.id==='reports').menus.length,1);
});
test('Tidak ada tombol closing manual / RPC manual di UI',()=>{
 const main=fs.readFileSync(new URL('../../src/main.js',import.meta.url),'utf8');
 const page=fs.readFileSync(new URL('../../src/monthly-closing.js',import.meta.url),'utf8');
 assert.doesNotMatch(main+page,/rpc\('gaspos_close_month'|Tutup Buku Bulan Ini|close-month-btn/);
 assert.doesNotMatch(page,/gaspos_confirm_month_inputs|data-closing-confirm/);
 assert.match(page,/gaspos_reopen_month/);
 assert.match(page,/gaspos_monthly_notice/);
});

test('Tombol pengisian mengarah ke formulir yang diizinkan dan referensi tertentu',()=>{
 const refs=['FK-123','FK-124'];
 assert.deepEqual(refs.map(ref=>closingTask('invoice','2026-11-01',ref).ref),refs);
 assert.equal(closingTask('purchase','2026-11-01','PB-1').view,'warehouse_receipts');
 assert.equal(closingTask('hpp','2026-11-01').view,'gas_financial_entries');
 assert.equal(closingTask('returns','2026-11-01','TB-1').view,'cylinder_returns');
 assert.equal(closingTask('constructor','2026-11-01'),null);
 assert.equal(closingTask('bop','2026-11-12'),null);
});
test('Periode laporan valid, termasuk Februari kabisat',()=>{
 assert.deepEqual(closingPeriodBounds('2026-11-01'),{min:'2026-11-01',max:'2026-11-30'});
 assert.deepEqual(closingPeriodBounds('2024-02-01'),{min:'2024-02-01',max:'2024-02-29'});
 assert.equal(closingPeriodBounds('2026-13-01'),null);
});
test('Referensi harus cocok unik dan tidak boleh memilih dokumen yang mirip',()=>{
 const list=[{id:'a',display_no:'FK-1'},{id:'b',display_no:'FK-10'}];
 assert.equal(matchClosingRef(list,'FK-1').id,'a');
 assert.equal(matchClosingRef(list,'FK'),null);
 assert.equal(matchClosingRef([...list,{id:'c',display_no:'FK-1'}],'FK-1'),null);
});
test('Closing membuka form per referensi dan mempertahankan periode ketika kembali',()=>{
 const main=fs.readFileSync(new URL('../../src/main.js',import.meta.url),'utf8');
 const page=fs.readFileSync(new URL('../../src/monthly-closing.js',import.meta.url),'utf8');
 const returns=fs.readFileSync(new URL('../../src/cylinder-returns.js',import.meta.url),'utf8');
 assert.match(page,/i\.refs\.map\(ref=>/);
 assert.match(page,/await openTask\(task\)/);
 assert.match(main,/\.eq\(key,ref\)\.limit\(2\)/);
 assert.match(main,/navigate\('monthly_close',\{period:ctx\.period,returnToClosing:true\}\)/);
 assert.match(main,/lines\.filter\(x=>x\.document_id===task\.recordId\)/);
 assert.match(main,/b\.getAttribute\(attr\)===task\.stopId/);
 assert.match(returns,/x\.dataset\.cylinderReceive===task\.recordId/);
 assert.match(returns,/confirmGaspos\('Terima '\+formatNumberId\(record\.quantity\)/);
});

test('Tidak menawarkan input baru yang tidak terdeteksi belum lengkap',()=>{
 const page=fs.readFileSync(new URL('../../src/monthly-closing.js',import.meta.url),'utf8');
 for(const kind of ['purchase_new','sale_new','bop','payment'])assert.equal(closingTask(kind,'2026-11-01'),null);
 assert.equal(closingTask('invoice','2026-11-01'),null);
 assert.equal(closingTask('purchase','2026-11-01',' '),null);
 assert.doesNotMatch(page,/entryActions|action\('(?:purchase_new|sale_new|bop|payment)'/);
 assert.match(page,/unknown\?'<li>/);
 assert.doesNotMatch(page,/data-closing-confirm/);
});

test('Pekerjaan terdeteksi terlihat juga selama bulan berjalan, sebelum rekap angka',()=>{
 const current={...rows[0],issues:[{kind:'trip',refs:['SJ-TEST'],n:1},{kind:'invoice',refs:['FK-TEST-1','FK-TEST-2'],n:2}]};
 assert.equal(closingWorkCount(current),3);
 assert.equal(closingWorkCount({...current,status:'CLOSED'}),0);
 assert.equal(closingWorkCount({...rows[1],summary:{...rows[1].summary,missing_cost:2}}),1);
 assert.equal(closingWorkCount(rows[1]),0);
 const page=fs.readFileSync(new URL('../../src/monthly-closing.js',import.meta.url),'utf8');
 assert.match(page,/closing dilakukan setelah akhir bulan/);
 assert.match(page,/\+\(count\?'<h4>'\+number\(count\)/);
 assert.ok(page.indexOf('<h2>Pekerjaan yang belum selesai</h2>')<page.indexOf('<h2>Rekap laporan</h2>'));
});

test('Sisa INV menjadi tindak lanjut uang masuk, bukan penghambat closing',()=>{
 const inv={id:'test-invoice',document_type:'SALE',status:'APPROVED',document_no:'INV-TEST',invoice_date:'2026-11-15',document_total:1000000,paid_total:600000};
 const data=invoiceReceivables([inv,{...inv,id:'paid',paid_total:1000000},{...inv,id:'supplier',document_type:'PURCHASE'},{...inv,id:'draft',status:'DRAFT'}]);
 assert.deepEqual(data,[{id:'test-invoice',period:'2026-11-01',ref:'INV-TEST',remaining:400000,total:1000000,paid:600000}]);
 assert.equal(invoiceReceivables([{...inv,invoice_date:null,created_at:'2026-11-30T18:00:00Z'}])[0].period,'2026-12-01');
 assert.equal(closingWorkCount({...rows[1],receivables:data}),0);
 assert.equal(closingTask('collection','2026-11-01','test-invoice').view,'gas_payments');
 assert.equal(invoiceReceivables([{...inv,paid_total:1000000}]).length,0);
 assert.throws(()=>invoiceReceivables([{...inv,paid_total:null}]),/Saldo INV/);
});
test('Notifikasi keuangan berdasarkan jumlah pekerjaan dan saldo INV nyata',()=>{
 const page=fs.readFileSync(new URL('../../src/monthly-closing.js',import.meta.url),'utf8');
 const main=fs.readFileSync(new URL('../../src/main.js',import.meta.url),'utf8');
 assert.deepEqual(closingNoticeSummary([{period_start:'2026-12-01',pending:3},{period_start:'2026-11-01',pending:0}],[{id:'INV-1'}]),{pending:[{period:'2026-12-01',count:3}],work:3,unpaid:1,total:4,error:''});
 assert.equal(closingNoticeSummary([],[]).total,0);
 assert.equal(closingNoticeSummary([],[],'Gagal').total,0);
 assert.match(page,/badge.hidden=!total&&!error/);
 assert.match(page,/shell.querySelector\('\.app-topbar'\).append\(host\)/);
 assert.match(page,/aria-expanded="false"/);
 assert.match(page,/link.dataset.view=financial\?'monthly_close':'work_queue'/);
 assert.match(page,/link.onclick=\(\)=>showPanel\(false\)/);
 assert.match(page,/action\('collection',row.period_start,x.id,x.ref\)/);
 assert.match(page,/\+collection\+review/);
 assert.match(main,/doc\)openPayment\(doc.id\)/);
 assert.match(main,/select.value=target;select.dispatchEvent/);
 assert.match(main,/x.id===target&&x.document_type==='SALE'/);
});
