import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {businessMonth,dashboardFinanceSummary,ownerOverviewMarkup,loadOwnerOverview} from '../../src/owner-dashboard.js';
import {navigationGroups,dashboardMenuGroups} from '../../src/navigation-groups.js';

const periods=[
 {period_start:'2026-11-01',status:'CLOSED',summary:{sales:100000000,profit:25000000}},
 {period_start:'2026-12-01',status:'CURRENT',summary:{sales:85000000,profit:17500000}}
];
test('Owner overview uses WIB current period and independent all-period receivables',()=>{
 assert.equal(businessMonth(new Date('2026-11-30T18:00:00Z')),'2026-12-01');
 const data=dashboardFinanceSummary(periods,[{remaining:60000,period:'2026-11-01'},{remaining:40000,period:'2026-12-01'}],new Date('2026-11-01'));
 assert.deepEqual(data,{period:'2026-12-01',hasReport:true,sales:85000000,profit:17500000,provisional:true,receivable:100000,invoiceCount:2});
 const collected=dashboardFinanceSummary(periods,[]);
 assert.equal(collected.profit,data.profit);
 assert.equal(collected.receivable,0);
 assert.equal(collected.invoiceCount,0);
});
test('Missing or failed current-period report is not disguised as older data or zero',()=>{
 const now=new Date('2026-12-19T05:00:00Z');
 const data=dashboardFinanceSummary([periods[0]],null,now);
 assert.equal(data.period,'2026-12-01');
 assert.equal(data.sales,null);
 assert.equal(data.receivable,null);
 const missing=dashboardFinanceSummary([{...periods[1],summary:{sales:1000,profit:null}}],[]);
 assert.equal(missing.hasReport,true);
 assert.equal(missing.sales,1000);
 assert.equal(missing.profit,null);
 assert.equal(dashboardFinanceSummary([{...periods[1],summary:{sales:0,profit:-1000}}],[]).profit,-1000);
});
const invoice=(id,document_total,paid_total)=>({id,document_type:'SALE',status:'APPROVED',document_total,paid_total,invoice_date:'2026-12-01',document_no:id});
function mockHost(){
 const values=new Map();
 return {isConnected:true,values,querySelector(s){if(!values.has(s))values.set(s,{textContent:'',dataset:{}});return values.get(s);}};
}
function mockApi({report=periods,reportError=null,invoiceError=null,rows=[]}={}){
 const calls=[];
 const api={calls,async rpc(name){calls.push(name);return {data:report,error:reportError};},from(table){
  calls.push(table);const q={select(){return q;},eq(){return q;},order(){return q;},async range(start){return invoiceError?{error:invoiceError,data:null}:{data:start?[]:rows,error:null};}};return q;
 }};
 return api;
}
test('Overview reads the existing report and approved balances, and exposes errors separately',async()=>{
 const host=mockHost(),api=mockApi({rows:[invoice('inv1',1000,200),invoice('paid',500,500)]});
 await loadOwnerOverview(host,api);
 assert.deepEqual(api.calls,['gaspos_monthly_report','gaspos_trade_balances']);
 assert.match(host.values.get('#owner-overview-month').textContent,/Desember 2026/);
 assert.match(host.values.get('[data-overview-value="profit"]').textContent,/17\.500\.000/);
 assert.match(host.values.get('[data-overview-value="receivable"]').textContent,/800/);
 assert.match(host.values.get('[data-overview-note="receivable"]').textContent,/1 INV belum lunas/);
 const partial=mockHost();
 await loadOwnerOverview(partial,mockApi({reportError:{message:'unavailable'},rows:[invoice('inv1',1000,200)]}));
 assert.equal(partial.values.get('[data-overview-value="sales"]').textContent,'—');
 assert.match(partial.values.get('[data-overview-value="receivable"]').textContent,/800/);
 const reverse=mockHost();
 await loadOwnerOverview(reverse,mockApi({invoiceError:{message:'unavailable'}}));
 assert.match(reverse.values.get('[data-overview-value="profit"]').textContent,/17\.500\.000/);
 assert.equal(reverse.values.get('[data-overview-value="receivable"]').textContent,'—');
 const detached=mockHost();
 detached.isConnected=false;
 await loadOwnerOverview(detached,api);
 assert.equal(detached.values.size,0);
});
test('Owner KPI markup only links to already authorized views; reports stay grouped by role',()=>{
 const view=ownerOverviewMarkup();
 assert.match(view,/data-view="profit_loss"/);
 assert.match(view,/data-view="gas_payments"/);
 const main=fs.readFileSync(new URL('../../src/main.js',import.meta.url),'utf8');
 assert.match(main,/const ownerHome=role==='OWNER'/);
 assert.match(main,/ownerHome\?ownerOverviewMarkup\(\):''/);
 assert.match(main,/ownerHome\?loadOwnerOverview\(overviewHost,api\):Promise.resolve\(\)/);
 const menus=['ringkasan','reports','profit_loss','cash_flow','monthly_close'].map(x=>[x,'',x]);
 assert.deepEqual(navigationGroups(menus,'OWNER').find(x=>x.id==='reports').menus.map(x=>x[0]),menus.slice(1).map(x=>x[0]));
 assert.equal(dashboardMenuGroups(menus).find(x=>x.id==='report').menus.length,4);
 assert.equal(navigationGroups(menus.slice(0,2),'LOGISTIK').find(x=>x.id==='reports').menus.length,1);
});
test('Login visibility uses a focusable icon control, retains password and submission flow',()=>{
 const main=fs.readFileSync(new URL('../../src/main.js',import.meta.url),'utf8');
 const css=fs.readFileSync(new URL('../../src/professional-ui.css',import.meta.url),'utf8');
 assert.match(main,/id="toggle" class="toggle-password" aria-label="Tampilkan kata sandi" aria-pressed="false" aria-controls="password"/);
 assert.match(main,/p.type=show\?'text':'password';t.setAttribute\('aria-pressed',String\(show\)\)/);
 assert.match(css,/password-wrap \{ display: grid; grid-template-columns: minmax\(0,1fr\) 48px/);
 assert.match(css,/report-breakdown \{ width: 100%; min-width: 0!important/);
});
