import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {monthLabel,closingStatus,filterPeriods,sumMetrics,metrics,closingTask,closingPeriodBounds,matchClosingRef} from '../../src/monthly-closing-model.js';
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
 assert.equal(closingStatus(rows[1]),'Belum lengkap');
 assert.equal(closingStatus({...rows[1],checked_at:'2026-12-19'}),'Menunggu pemeriksaan otomatis');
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
 assert.match(page,/gaspos_confirm_month_inputs/);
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
 assert.match(page,/data-closing-confirm/);
});
