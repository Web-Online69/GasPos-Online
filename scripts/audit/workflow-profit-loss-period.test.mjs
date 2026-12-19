import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {profitLossSelection,profitLossPeriodLabel} from '../../src/profit-loss-model.js';

const periods=[
 {period_start:'2026-12-01',status:'CURRENT',summary:{sales:1500,hpp:900,bop:100,profit:500}},
 {period_start:'2026-11-01',status:'CLOSED',summary:{sales:1000,hpp:700,bop:200,profit:100}},
 {period_start:'2025-11-01',status:'CLOSED',summary:{sales:200,hpp:100,bop:30,profit:70}}
];
const expenses=[
 {id:'e1',expense_date:'2026-11-30',category:'BBM',amount:150,description:'Fuel'},
 {id:'duplicate',expense_date:'2026-11-30',category:'BBM',amount:50,document_id:'p1'},
 {id:'e2',expense_date:'2026-12-01',category:'UPAH',amount:80},
 {id:'e3',expense_date:'2025-11-01',category:'BBM',amount:30},
 {id:'excluded',expense_date:'2026-11-02',category:'BBM',amount:10,document_id:'p3'}
];
const purchases=[
 {id:'p1',status:'APPROVED',invoice_date:'2026-11-15',freight_cost:40,other_cost:10},
 {id:'p2',status:'APPROVED',invoice_date:null,created_at:'2026-11-30T18:00:00Z',freight_cost:20,other_cost:0},
 {id:'p3',status:'CANCELLED',invoice_date:'2026-11-02',freight_cost:10,other_cost:0}
];

test('Saring laba rugi bulanan berdasarkan ringkasan closing dan rincian BOP pada bulan yang sama',()=>{
 const nov=profitLossSelection(periods,expenses,purchases,'2026','11');
 assert.deepEqual(nov.metrics,{sales:1000,hpp:700,bop:200,profit:100,gross:300});
 assert.equal(nov.provisional,0);
 assert.deepEqual(nov.detail.map(x=>x.id).sort(),['e1','p1']);
 assert.equal(nov.detailTotal,200);
 assert.equal(nov.detailMatches,true);
 const dec=profitLossSelection(periods,expenses,purchases,'2026','12');
 assert.equal(dec.detailTotal,100);
 assert.equal(dec.provisional,1);
 assert.equal(dec.detail.find(x=>x.id==='p2').date,'2026-12-01');
});

test('Semua bulan dan semua tahun menjumlahkan laporan per bulan tanpa menggandakan BOP',()=>{
 const year=profitLossSelection(periods,expenses,purchases,'2026','');
 assert.deepEqual(year.metrics,{sales:2500,hpp:1600,bop:300,profit:600,gross:900});
 assert.equal(year.detailTotal,300);
 assert.equal(year.detailMatches,true);
 const all=profitLossSelection(periods,expenses,purchases);
 assert.equal(all.metrics.sales,2700);
 assert.equal(all.metrics.profit,670);
 assert.equal(all.detailTotal,330);
 assert.equal(profitLossSelection(periods,expenses,purchases,'','11').rows.length,2);
 assert.match(profitLossPeriodLabel('2026','11'),/November 2026/);
 assert.equal(profitLossPeriodLabel('2026',''),'Semua Bulan 2026');
});
test('HPP belum lengkap tidak menghasilkan laba palsu; snapshot dan detail BOP berbeda diberi keterangan',()=>{
 const missing=[{...periods[0],summary:{...periods[0].summary,hpp:null,profit:null}},periods[1]];
 const r=profitLossSelection(missing,expenses,purchases,'2026','');
 assert.equal(r.metrics.hpp,null);assert.equal(r.metrics.gross,null);assert.equal(r.metrics.profit,null);
 assert.equal(r.metrics.sales,2500);
 const closed=profitLossSelection(periods,[],purchases,'2026','11');
 assert.equal(closed.metrics.bop,200);
 assert.equal(closed.detailMatches,false);
 const noRows=profitLossSelection(periods,expenses,purchases,'2026','02');
 assert.equal(noRows.rows.length,0);
 assert.equal(noRows.metrics.profit,null);
});
test('Menu Laba Rugi memiliki pilihan periode, memakai report closing dan tidak menggabungkan pembayaran ke penjualan',()=>{
 const main=fs.readFileSync(new URL('../../src/main.js',import.meta.url),'utf8');
 const page=fs.readFileSync(new URL('../../src/profit-loss.js',import.meta.url),'utf8');
 assert.match(main,/showProfitLossReport\(content,api,addBackButton\)/);
 assert.match(page,/id="pl-year"/);assert.match(page,/id="pl-month"/);
 assert.match(page,/year.onchange=month.onchange=/);
 assert.match(page,/api.rpc\('gaspos_monthly_report'\)/);
 assert.doesNotMatch(page,/gas_payments|gaspos_profit_loss_summary/);
 assert.match(page,/report.detailMatches/);
});
