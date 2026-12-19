import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const read=path=>fs.readFileSync(new URL('../../'+path,import.meta.url),'utf8');

test('Closing tetap final tanpa pelunasan: INV masuk laba, pelunasan berikutnya hanya masuk kas',async()=>{
 const db=new PGlite();
 const q=async(sql,params=[])=>(await db.query(sql,params)).rows;
 const one=async(sql,params=[])=>Object.values((await q(sql,params))[0])[0];
 try{
  // Use the existing invoice/payment schema and real closing functions.
  // Model the pre-existing closure storage/guard contract in the local DB;
  // pg_cron is unavailable in PGlite, so invoke its job function directly.
  await db.exec(read('scripts/audit/fixtures/baseline-schema.sql'));
  await db.exec(read('supabase/audit_finance.sql'));
  await db.exec(read('supabase/audit_payment_retry.sql'));
  await db.exec(`
   alter table gas_documents add column display_no text;
   alter table gas_logistics_requests add column display_no text;
   alter table gas_trips add column display_no text;
   alter table gas_trip_stops add column display_no text;
   alter table gas_operating_expenses add column document_id uuid;
   create table gas_customer_cylinder_returns(id uuid primary key,display_no text,status text,created_at timestamptz);
   create table gas_month_closures(period_start date primary key,status text,closed_at timestamptz,closed_by uuid,reopened_at timestamptz,reopened_by uuid,note text,updated_at timestamptz);
   create table gas_month_closure_events(period_start date,action text,actor_id uuid,note text);
   create function gaspos_private.assert_month_open(p_date date,p_label text) returns void language plpgsql as $$
   begin
    if exists(select 1 from public.gas_month_closures where period_start=date_trunc('month',p_date)::date and status='CLOSED') then
     raise exception 'Periode sudah ditutup: %',p_label;
    end if;
   end $$;
  `);
  const migration=read('supabase/migrations/20261219035626_automatic_monthly_closing.sql')
   .replace('create extension if not exists pg_cron;','')
   .replace(/select cron\.schedule\([^\n]+\);/,'');
  await db.exec(migration);
  await db.exec(read('supabase/migrations/20261219035942_allow_monthly_input_review_before_tasks_complete.sql'));
  await db.exec(read('supabase/migrations/20261219045812_closing_without_checklist.sql'));
  await db.exec(`
   create trigger closing_guard_document before insert or update or delete on gas_documents
    for each row execute function gaspos_private.guard_monthly_document();
   create trigger closing_guard_payment before insert or update or delete on gas_payments
    for each row execute function gaspos_private.guard_monthly_payment();
  `);
  const owner=crypto.randomUUID();
  await q('insert into auth.users(id) values($1)',[owner]);
  await q("insert into gas_members(user_id,role,active) values($1,'OWNER',true)",[owner]);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
  const month=await one("select (date_trunc('month',gaspos_private.wib_date(now()))-interval '1 month')::date::text");
  const current=await one("select date_trunc('month',gaspos_private.wib_date(now()))::date::text");
  const product=await one("insert into gas_products(code,name) values('TEST-GAS','Gas test') returning id");
  const supplier=await one("insert into gas_partners(name,partner_type) values('Supplier test','SUPPLIER') returning id");
  const customer=await one("insert into gas_partners(name,partner_type) values('Customer test','CUSTOMER') returning id");
  const doc=async(kind,no,partner,price)=>{
   const id=await one("insert into gas_documents(document_no,document_type,status,partner_id,created_by,invoice_date,created_at) values($1,$2,'APPROVED',$3,$4,$5,$5::date::timestamp at time zone 'Asia/Jakarta') returning id",[no,kind,partner,owner,month]);
   const item=await one('insert into gas_document_items(document_id,product_id,quantity_full) values($1,$2,10) returning id',[id,product]);
   await q('insert into gas_financial_entries(document_item_id,unit_price,total) values($1,$2,$3)',[item,price,price*10]);
   return id;
  };
  await doc('PURCHASE','BEL-TEST',supplier,700000);
  const invoice=await doc('SALE','INV-TEST',customer,1000000);
  await q("insert into gas_operating_expenses(expense_date,category,description,amount,created_by) values($1,'BBM','BOP test',1000000,$2)",[month,owner]);
  const balance=async()=>await one('select document_total-paid_total from gaspos_trade_balances where id=$1',[invoice]);
  const summary=async(period)=>await one('select gaspos_private.monthly_summary($1)',[period]);
  const before=await summary(month);
  assert.equal(Number(before.sales),10000000);
  assert.equal(Number(before.hpp),7000000);
  assert.equal(Number(before.bop),1000000);
  assert.equal(Number(before.profit),2000000);
  assert.equal(Number(before.cash_in),0);
  assert.equal(Number(await balance()),10000000);
  assert.deepEqual(await q('select * from gaspos_private.monthly_issues($1)',[month]),[]);
  // A real unfinished invoice blocks the past month, with no checkbox involved.
  const draft=await one("insert into gas_documents(document_no,document_type,status,partner_id,created_by,invoice_date) values('DRAFT-TEST','SALE','DRAFT',$1,$2,$3) returning id",[customer,owner,month]);
  assert.equal(Number(await one('select pending from gaspos_monthly_notice() where period_start=$1',[month])),1);
  await q('select gaspos_private.monthly_cron()');
  assert.equal(await one('select count(*)::int from gas_month_closures where period_start=$1',[month]),0);
  await q('delete from gas_documents where id=$1',[draft]);
  assert.equal(Number(await one('select pending from gaspos_monthly_notice() where period_start=$1',[month])),0);
  await q('select gaspos_private.monthly_cron()');
  assert.equal(await one('select count(*)::int from gas_month_closures where period_start=$1',[current]),0);
  assert.equal(await one('select checked_at is null from gaspos_private.monthly_review where period_start=$1',[month]),true);
  assert.equal(await one('select status from gas_month_closures where period_start=$1',[month]),'CLOSED');
  const frozen=await one('select snapshot from gaspos_private.monthly_review where period_start=$1',[month]);
  assert.deepEqual(frozen,before);
  assert.deepEqual(await one('select summary from gaspos_monthly_report() where period_start=$1',[month]),before);
  await assert.rejects(q("update gas_documents set notes='cannot edit' where id=$1",[invoice]),/Periode sudah ditutup/);
  const pay=async(amount,request)=>await one('select gaspos_record_payment_once($1,$2,$3)',[invoice,amount,request]);
  const key=crypto.randomUUID();
  const paid=await pay(8000000,key);
  assert.equal(await pay(8000000,key),paid,'Retry must not double-post');
  assert.equal(Number(await balance()),2000000);
  await pay(2000000,crypto.randomUUID());
  assert.equal(Number(await balance()),0);
  await assert.rejects(pay(1,crypto.randomUUID()),/melebihi sisa tagihan/);
  const after=await summary(current);
  assert.equal(Number(after.cash_in),10000000);
  assert.equal(Number(after.sales),0);
  assert.equal(Number(after.profit),0);
  assert.deepEqual(await summary(month),before);
  assert.deepEqual(await one('select summary from gaspos_monthly_report() where period_start=$1',[month]),frozen);
  assert.deepEqual(await one('select snapshot from gaspos_private.monthly_review where period_start=$1',[month]),frozen);
  assert.equal(await one('select count(*)::int from gas_month_closure_events where period_start=$1 and action=\'CLOSE\'',[month]),1);
  const pl=(await q('select * from gaspos_profit_loss_summary()'))[0];
  assert.equal(Number(pl.revenue),10000000);
  assert.equal(Number(pl.net_profit),2000000);
  // A deliberate reopen is not immediately locked by the next scheduled run.
  await q("select gaspos_reopen_month($1,'Correct source data')",[month]);
  await q('select gaspos_private.monthly_cron()');
  assert.equal(await one('select status from gas_month_closures where period_start=$1',[month]),'OPEN');
  await q("update gas_month_closures set reopened_at=now()-interval '25 hours' where period_start=$1",[month]);
  await q('select gaspos_private.monthly_cron()');
  assert.equal(await one('select status from gas_month_closures where period_start=$1',[month]),'CLOSED');
 }finally{await db.close();}
});
