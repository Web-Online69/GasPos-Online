-- Automatic WIB monthly closing. Existing transaction guards and audit history
-- remain authoritative; confirmed periods only are eligible for finalization.
create table if not exists gaspos_private.monthly_review (
  period_start date primary key check (extract(day from period_start)=1),
  checked_by uuid references auth.users(id),
  checked_at timestamptz,
  snapshot jsonb
);
revoke all on gaspos_private.monthly_review from public, anon, authenticated;

create or replace function gaspos_private.wib_date(p_time timestamptz)
returns date language sql immutable strict set search_path='' as $$
 select (p_time at time zone 'Asia/Jakarta')::date
$$;

create or replace function gaspos_private.monthly_periods()
returns setof date language sql stable set search_path='' as $$
 select generate_series(
   date_trunc('month',least(
      (select min(coalesce(invoice_date,gaspos_private.wib_date(created_at))) from public.gas_documents),
      (select min(expense_date) from public.gas_operating_expenses),
      (select min(gaspos_private.wib_date(paid_at)) from public.gas_payments),
      (select min(gaspos_private.wib_date(created_at)) from public.gas_logistics_requests),
      (select min(period_start) from public.gas_month_closures),
      gaspos_private.wib_date(now())
   ))::date::timestamp,
   date_trunc('month',gaspos_private.wib_date(now()))::date::timestamp,
   interval '1 month'
 )::date
$$;

-- Outstanding receivables/payables and cylinder loans are legitimate balances,
-- not missing input. Pending completion of actual operational documents is.
create or replace function gaspos_private.monthly_issues(p_month date)
returns table(kind text, responsible text, label text, view_id text, refs jsonb, n bigint)
language sql stable set search_path='' as $$
 with bounds as (select p_month a,(p_month+interval '1 month')::date b),
 issues as (
  select 'purchase' k,'LOGISTIK' r,'Pembelian belum selesai diterima / diproses' l,'warehouse_receipts' v,coalesce(d.display_no,d.document_no) ref
  from public.gas_documents d,bounds where d.document_type='PURCHASE' and d.status in ('DRAFT','PENDING','PARTIAL') and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))>=a and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))<b
  union all
  select 'sale','OWNER','Penjualan belum disetujui','sales',coalesce(d.display_no,d.document_no) from public.gas_documents d,bounds where d.document_type='SALE' and d.status in ('DRAFT','PENDING','PARTIAL') and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))>=a and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))<b
  union all
  select 'log','LOGISTIK','Dokumen gudang belum diproses','logistics',coalesce(r.display_no,r.id::text) from public.gas_logistics_requests r,bounds where r.status='PENDING' and gaspos_private.wib_date(r.created_at)>=a and gaspos_private.wib_date(r.created_at)<b
  union all
  select 'trip','LOGISTIK','Perjalanan belum diterima kembali','trip_returns',coalesce(r.display_no,t.display_no,t.id::text) from public.gas_trips t join public.gas_logistics_requests r on r.id=t.request_id cross join bounds where t.status<>'RETURNED' and gaspos_private.wib_date(t.created_at)>=a and gaspos_private.wib_date(t.created_at)<b
  union all
  select 'signature','SALES_SOPIR','Faktur barang belum dikonfirmasi','trips',coalesce(s.display_no,s.id::text) from public.gas_trip_stops s join public.gas_trips t on t.id=s.trip_id cross join bounds where not s.receiver_confirmed and gaspos_private.wib_date(t.created_at)>=a and gaspos_private.wib_date(t.created_at)<b
  union all
  select 'invoice','OWNER','Faktur barang belum menjadi INV','trips',coalesce(s.display_no,s.id::text) from public.gas_trip_stops s join public.gas_trips t on t.id=s.trip_id cross join bounds where s.receiver_confirmed and s.invoice_document_id is null and gaspos_private.wib_date(t.created_at)>=a and gaspos_private.wib_date(t.created_at)<b
  union all
  select 'returns','LOGISTIK','Tabung kembali belum diterima gudang','cylinder_returns',coalesce(r.display_no,r.id::text) from public.gas_customer_cylinder_returns r,bounds where r.status='IN_VEHICLE' and gaspos_private.wib_date(r.created_at)>=a and gaspos_private.wib_date(r.created_at)<b
  union all
  select 'price','OWNER','Nilai transaksi belum lengkap','gas_financial_entries',coalesce(d.display_no,d.document_no) from public.gas_documents d,bounds where d.document_type in ('SALE','PURCHASE') and d.status='APPROVED' and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))>=a and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))<b and (not exists(select 1 from public.gas_document_items i where i.document_id=d.id) or exists(select 1 from public.gas_document_items i where i.document_id=d.id and not exists(select 1 from public.gas_financial_entries f where f.document_item_id=i.id)))
 )
 select k,r,l,v,jsonb_agg(distinct ref order by ref),count(distinct ref) from issues group by k,r,l,v order by r,k
$$;

-- The reporting basis for documents is invoice date (fallback to input WIB);
-- payments, refunds, physical stock movements and returns use event date WIB.
create or replace function gaspos_private.monthly_summary(p_month date)
returns jsonb language sql stable set search_path='' as $$
 with b as(select p_month a,(p_month+interval '1 month')::date z),
 trade as (
  select d.id,d.document_type kind,d.freight_cost,d.other_cost,i.product_id,i.quantity_full qty,f.total amount,coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at)) dt
  from public.gas_documents d join public.gas_document_items i on i.document_id=d.id join public.gas_financial_entries f on f.document_item_id=i.id where d.status='APPROVED' and d.document_type in ('PURCHASE','SALE')
 ), events as (
  select kind,product_id,qty::numeric qty,amount,dt from trade
  union all select 'PURCHASE',i.product_id,-r.quantity,-r.amount,gaspos_private.wib_date(r.created_at) from public.gas_purchase_returns r join public.gas_document_items i on i.id=r.purchase_item_id
  union all select 'SALE',i.product_id,-r.quantity,-r.amount,gaspos_private.wib_date(r.created_at) from public.gas_sale_returns r join public.gas_document_items i on i.id=r.sale_item_id
 ), base as(
  select product_id,sum(qty) qty,sum(amount) cost from (
   select product_id,qty,amount from events,b where kind='PURCHASE' and dt<z
   union all select product_id,full_qty,full_qty*unit_cost from public.gas_inventory_opening_costs
  ) x group by product_id
 ), sold as(
  select product_id,sum(qty) qty,sum(amount) revenue from events,b where kind='SALE' and dt>=a and dt<z group by product_id
 ), cost as(
  select coalesce(sum(s.revenue),0) sales,coalesce(sum(s.qty),0) sale_qty,
    coalesce(sum(case when c.qty>0 then s.qty*c.cost/c.qty else 0 end),0) hpp,
    count(*) filter(where s.qty<>0 and (c.qty is null or c.qty<=0 or (not exists(select 1 from public.gas_inventory_opening_costs o where o.product_id=s.product_id) and exists(select 1 from public.gas_stock_movements m join public.gas_document_items i on i.id=m.document_item_id where i.product_id=s.product_id and m.movement_key like 'RESTORE-GUDANG-%' and m.delta_full>0)))) missing
  from sold s left join base c using(product_id)
 ), purchased as (select coalesce(sum(amount),0) total,coalesce(sum(qty),0) qty from events,b where kind='PURCHASE' and dt>=a and dt<z),
 bop as (
  select coalesce((select sum(e.amount) from public.gas_operating_expenses e,b where e.expense_date>=a and e.expense_date<z and not exists(select 1 from public.gas_documents d where d.id=e.document_id and d.document_type='PURCHASE')),0)
   +coalesce((select sum(d.freight_cost+d.other_cost) from public.gas_documents d,b where d.document_type='PURCHASE' and d.status='APPROVED' and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))>=a and coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at))<z),0) total
 ), cash as (
  select coalesce(sum(x.income),0) incoming,coalesce(sum(x.outgo),0) outgoing from (
   select case when d.document_type='SALE' then p.amount else 0 end income,case when d.document_type='PURCHASE' then p.amount else 0 end outgo,gaspos_private.wib_date(p.paid_at) dt from public.gas_payments p join public.gas_documents d on d.id=p.document_id
   union all select amount,0,gaspos_private.wib_date(received_at) from public.gas_supplier_refunds
   union all select 0,amount,gaspos_private.wib_date(created_at) from public.gas_customer_refunds
   union all select 0,e.amount,e.expense_date from public.gas_operating_expenses e where not exists(select 1 from public.gas_documents d where d.id=e.document_id and d.document_type='PURCHASE')
  ) x,b where dt>=a and dt<z
 ), stock as (
   select coalesce(jsonb_agg(jsonb_build_object('product',name,'full',full_qty,'empty',empty_qty) order by name),'[]'::jsonb) detail from (
    select p.name,coalesce(sum(m.delta_full) filter(where gaspos_private.wib_date(m.created_at)<z),0) full_qty,coalesce(sum(m.delta_empty) filter(where gaspos_private.wib_date(m.created_at)<z),0) empty_qty
    from public.gas_products p cross join b left join public.gas_document_items i on i.product_id=p.id left join public.gas_stock_movements m on m.document_item_id=i.id group by p.id,p.name
   ) s
 )
 select jsonb_build_object('sales',round(cost.sales,2),'purchases',round(purchased.total,2),'sold_qty',cost.sale_qty,'purchased_qty',purchased.qty,'hpp',case when cost.missing=0 then round(cost.hpp,2) end,'bop',round(bop.total,2),'profit',case when cost.missing=0 then round(cost.sales-cost.hpp-bop.total,2) end,'cash_in',cash.incoming,'cash_out',cash.outgoing,'cash_net',cash.incoming-cash.outgoing,'stock',stock.detail,'missing_cost',cost.missing)
 from cost,purchased,bop,cash,stock
$$;

-- No automatic close without explicit reconciliation of data not observable
-- by the system (e.g. a receipt/BOP that has never been entered).
create or replace function gaspos_private.try_auto_close(p_month date)
returns boolean language plpgsql set search_path='' as $$
 declare s jsonb; checked uuid;
 begin
  if p_month is null or p_month<>date_trunc('month',p_month)::date or p_month>=date_trunc('month',gaspos_private.wib_date(now()))::date then return false; end if;
  if not exists(select 1 from gaspos_private.monthly_review r where r.period_start=p_month and r.checked_at is not null) or exists(select 1 from public.gas_month_closures c where c.period_start=p_month and c.status='CLOSED') then return false; end if;
  if exists(select 1 from gaspos_private.monthly_issues(p_month)) then return false; end if;
  -- Recheck after acquiring short, non-waiting locks; never lock operations
  -- while a staff transaction is in progress. The cron retries next minute.
  lock table public.gas_documents,public.gas_document_items,public.gas_financial_entries,public.gas_logistics_requests,public.gas_trips,public.gas_trip_stops,public.gas_customer_cylinder_returns,public.gas_operating_expenses,public.gas_payments,public.gas_purchase_returns,public.gas_sale_returns,public.gas_customer_refunds,public.gas_supplier_refunds,public.gas_stock_movements,public.gas_inventory_opening_costs,public.gas_products in share mode nowait;
  lock table public.gas_month_closures,gaspos_private.monthly_review in share row exclusive mode nowait;
  select checked_by into checked from gaspos_private.monthly_review where period_start=p_month and checked_at is not null;
  if checked is null or exists(select 1 from public.gas_month_closures c where c.period_start=p_month and c.status='CLOSED') or exists(select 1 from gaspos_private.monthly_issues(p_month)) then return false; end if;
  s:=gaspos_private.monthly_summary(p_month);
  if (s->>'missing_cost')::int>0 then return false; end if;
  update gaspos_private.monthly_review set snapshot=s where period_start=p_month;
  insert into public.gas_month_closures(period_start,status,closed_at,closed_by,note,updated_at)
  values(p_month,'CLOSED',now(),null,'Otomatis — data dan rekonsiliasi lengkap',now())
  on conflict(period_start) do update set status='CLOSED',closed_at=now(),closed_by=null,reopened_at=null,reopened_by=null,note=excluded.note,updated_at=now();
  insert into public.gas_month_closure_events(period_start,action,actor_id,note) values(p_month,'CLOSE',null,'Closing otomatis; data dan rekonsiliasi lengkap');
  return true;
 exception when lock_not_available then return false;
 end
$$;

create or replace function gaspos_private.monthly_cron()
returns void language plpgsql set search_path='' as $$
 declare m date;
 begin
  for m in select r.period_start from gaspos_private.monthly_review r where r.checked_at is not null and r.period_start<date_trunc('month',gaspos_private.wib_date(now()))::date and not exists(select 1 from public.gas_month_closures c where c.period_start=r.period_start and c.status='CLOSED') order by r.period_start loop
    perform gaspos_private.try_auto_close(m);
  end loop;
 end
$$;

-- Owner records completeness; closing itself is exclusively automatic.
create or replace function public.gaspos_confirm_month_inputs(p_month date)
returns void language plpgsql security definer set search_path='' as $$
 begin
  if auth.uid() is null or gaspos_private.current_role()<>'OWNER' then raise exception 'Hanya Owner dapat mengonfirmasi kelengkapan'; end if;
  if p_month is null or not exists(select 1 from gaspos_private.monthly_periods() p where p=p_month) or p_month>=date_trunc('month',gaspos_private.wib_date(now()))::date then raise exception 'Periode belum berakhir atau tidak valid'; end if;
  if exists(select 1 from public.gas_month_closures c where c.period_start=p_month and c.status='CLOSED') then raise exception 'Periode sudah ditutup'; end if;
  if exists(select 1 from gaspos_private.monthly_issues(p_month)) then raise exception 'Selesaikan pekerjaan yang terdeteksi terlebih dahulu'; end if;
  if (gaspos_private.monthly_summary(p_month)->>'missing_cost')::int>0 then raise exception 'Dasar HPP belum tersedia'; end if;
  insert into gaspos_private.monthly_review(period_start,checked_by,checked_at) values(p_month,auth.uid(),now())
  on conflict(period_start) do update set checked_by=excluded.checked_by,checked_at=excluded.checked_at;
 end
$$;

-- Disable the legacy manual-close path, including old browser sessions.
create or replace function public.gaspos_close_month(p_month date,p_note text default null)
returns void language plpgsql security definer set search_path='' as $$
 begin raise exception 'Tutup buku berjalan otomatis setelah data lengkap'; end
$$;

-- Preserve the Owner-only reopen action and invalidate the previous checklist.
create or replace function public.gaspos_reopen_month(p_month date,p_note text)
returns void language plpgsql security definer set search_path='' as $$
 begin
  if auth.uid() is null or gaspos_private.current_role()<>'OWNER' then raise exception 'Hanya Owner dapat buka kunci buku'; end if;
  if p_month is null or p_month<>date_trunc('month',p_month)::date or nullif(btrim(p_note),'') is null then raise exception 'Periode dan alasan wajib diisi'; end if;
  update public.gas_month_closures set status='OPEN',reopened_at=now(),reopened_by=auth.uid(),note=left(btrim(p_note),500),updated_at=now() where period_start=p_month and status='CLOSED';
  if not found then raise exception 'Periode belum ditutup atau sudah terbuka'; end if;
  update gaspos_private.monthly_review set checked_at=null,checked_by=null where period_start=p_month;
  insert into public.gas_month_closure_events(period_start,action,actor_id,note) values(p_month,'REOPEN',auth.uid(),left(btrim(p_note),500));
 end
$$;

create or replace function public.gaspos_monthly_report()
returns table(period_start date,status text,closed_at timestamptz,checked_at timestamptz,issues jsonb,summary jsonb)
language plpgsql stable security definer set search_path='' as $$
 declare v_role text:=gaspos_private.current_role();
 begin
  if auth.uid() is null or v_role not in ('OWNER','KEUANGAN') then raise exception 'Akses laporan closing ditolak'; end if;
  return query
  select p,
    case when c.status='CLOSED' then 'CLOSED' when p=date_trunc('month',gaspos_private.wib_date(now()))::date then 'CURRENT' when c.reopened_at is not null then 'REOPENED' else 'PENDING' end,
    c.closed_at,r.checked_at,
    case when c.status='CLOSED' then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('kind',i.kind,'responsible',i.responsible,'label',i.label,'view',i.view_id,'n',i.n,'refs',case when v_role='OWNER' then i.refs else '[]'::jsonb end)) from gaspos_private.monthly_issues(p) i),'[]'::jsonb) end,
    case when c.status='CLOSED' and r.snapshot is not null then r.snapshot else gaspos_private.monthly_summary(p) end
  from gaspos_private.monthly_periods() p left join public.gas_month_closures c on c.period_start=p left join gaspos_private.monthly_review r on r.period_start=p order by p desc;
 end
$$;

-- Only a count and period are exposed to operational roles; no financial
-- amounts or other employees' document references are returned.
create or replace function public.gaspos_monthly_notice()
returns table(period_start date,pending bigint)
language plpgsql stable security definer set search_path='' as $$
 declare v_role text:=gaspos_private.current_role();
 begin
  if auth.uid() is null or v_role not in ('OWNER','KEUANGAN','LOGISTIK','SALES_SOPIR') then raise exception 'Akses ditolak'; end if;
  return query select p,case when v_role in ('OWNER','KEUANGAN') then 1::bigint
   when v_role='LOGISTIK' then coalesce((select sum(i.n) from gaspos_private.monthly_issues(p) i where i.responsible='LOGISTIK'),0)::bigint
   else (select count(*) from public.gas_trips t where t.driver_user_id=auth.uid() and gaspos_private.wib_date(t.created_at)>=p and gaspos_private.wib_date(t.created_at)<(p+interval '1 month')::date and (t.status<>'RETURNED' or exists(select 1 from public.gas_trip_stops s where s.trip_id=t.id and not s.receiver_confirmed))) end
  from gaspos_private.monthly_periods() p left join public.gas_month_closures c on c.period_start=p where p<date_trunc('month',gaspos_private.wib_date(now()))::date and coalesce(c.status,'OPEN')<>'CLOSED' order by p;
 end
$$;

revoke execute on function gaspos_private.wib_date(timestamptz),gaspos_private.monthly_periods(),gaspos_private.monthly_issues(date),gaspos_private.monthly_summary(date),gaspos_private.try_auto_close(date),gaspos_private.monthly_cron() from public,anon,authenticated;
revoke execute on function public.gaspos_confirm_month_inputs(date),public.gaspos_monthly_report(),public.gaspos_monthly_notice(),public.gaspos_close_month(date,text),public.gaspos_reopen_month(date,text) from public,anon;
grant execute on function public.gaspos_confirm_month_inputs(date),public.gaspos_monthly_report(),public.gaspos_monthly_notice(),public.gaspos_reopen_month(date,text) to authenticated;

-- Server scheduler, independent of open app or browser.
create extension if not exists pg_cron;
select cron.schedule('gaspos-automatic-monthly-close','* * * * *',$job$select gaspos_private.monthly_cron();$job$);

-- Align existing guards with the report's WIB date boundary.
CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_document()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_old date; v_new date;
begin
 if tg_op<>'INSERT' then v_old:=coalesce(old.invoice_date,gaspos_private.wib_date(old.created_at)); perform gaspos_private.assert_month_open(v_old,'dokumen'); end if;
 if tg_op<>'DELETE' then v_new:=coalesce(new.invoice_date,gaspos_private.wib_date(new.created_at)); perform gaspos_private.assert_month_open(v_new,'dokumen'); return new; end if;
 return old;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_trip_stop()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_trip uuid; v_date date; v_invoice uuid;
begin
 v_trip:=case when tg_op='DELETE' then old.trip_id else new.trip_id end;
 select gaspos_private.wib_date(created_at) into v_date from public.gas_trips where id=v_trip;
 perform gaspos_private.assert_month_open(v_date,'rincian pengiriman sopir');
 if tg_op<>'DELETE' and new.invoice_document_id is not null then
   select coalesce(invoice_date,gaspos_private.wib_date(created_at)) into v_date from public.gas_documents where id=new.invoice_document_id;
   perform gaspos_private.assert_month_open(v_date,'faktur pengiriman');
 end if;
 if tg_op='DELETE' then return old; else return new; end if;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_trip()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if tg_op<>'INSERT' then perform gaspos_private.assert_month_open(gaspos_private.wib_date(old.created_at),'perjalanan sopir'); end if;
 if tg_op<>'DELETE' then perform gaspos_private.assert_month_open(gaspos_private.wib_date(new.created_at),'perjalanan sopir'); return new; end if;
 return old;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_stock_movement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_item uuid; v_date date;
begin
 v_item:=case when tg_op='DELETE' then old.document_item_id else new.document_item_id end;
 select coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at)) into v_date from public.gas_document_items i join public.gas_documents d on d.id=i.document_id where i.id=v_item;
 perform gaspos_private.assert_month_open(v_date,'mutasi stok');
 if tg_op='DELETE' then return old; else return new; end if;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_expense()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if tg_op<>'INSERT' then perform gaspos_private.assert_month_open(old.expense_date,'biaya operasional'); end if;
 if tg_op<>'DELETE' then perform gaspos_private.assert_month_open(new.expense_date,'biaya operasional'); return new; end if;
 return old;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_payment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_date date;
begin
 if tg_op<>'INSERT' then perform gaspos_private.assert_month_open(gaspos_private.wib_date(old.paid_at),'pembayaran'); end if;
 if tg_op<>'DELETE' then perform gaspos_private.assert_month_open(gaspos_private.wib_date(new.paid_at),'pembayaran'); return new; end if;
 return old;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_financial_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_item uuid; v_date date;
begin
 v_item:=case when tg_op='DELETE' then old.document_item_id else new.document_item_id end;
 select coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at)) into v_date from public.gas_document_items i join public.gas_documents d on d.id=i.document_id where i.id=v_item;
 perform gaspos_private.assert_month_open(v_date,'nilai transaksi');
 if tg_op='DELETE' then return old; else return new; end if;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_document_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid; v_date date;
begin
 v_id:=case when tg_op='DELETE' then old.document_id else new.document_id end;
 select coalesce(invoice_date,gaspos_private.wib_date(created_at)) into v_date from public.gas_documents where id=v_id;
 perform gaspos_private.assert_month_open(v_date,'rincian dokumen');
 if tg_op='DELETE' then return old; else return new; end if;
end $function$
;

CREATE OR REPLACE FUNCTION gaspos_private.guard_monthly_related()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v jsonb; v_item uuid; v_date date;
begin
 if tg_op='UPDATE' then
   v:=to_jsonb(old);
   if nullif(v->>'created_at','') is not null then perform gaspos_private.assert_month_open(gaspos_private.wib_date((v->>'created_at')::timestamptz),tg_table_name); end if;
   if nullif(v->>'received_at','') is not null then perform gaspos_private.assert_month_open(gaspos_private.wib_date((v->>'received_at')::timestamptz),tg_table_name); end if;
 end if;
 v:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
 -- Event transactions belong to the month in which they were recorded.
 if v ? 'created_at' and nullif(v->>'created_at','') is not null then
   perform gaspos_private.assert_month_open(gaspos_private.wib_date((v->>'created_at')::timestamptz),tg_table_name);
 end if;
 if v ? 'received_at' and nullif(v->>'received_at','') is not null then
   perform gaspos_private.assert_month_open(gaspos_private.wib_date((v->>'received_at')::timestamptz),tg_table_name);
 end if;
 -- Open cylinder-obligation balances are part of their originating purchase record.
 if tg_table_name in ('gas_empty_obligations','gas_customer_empty_obligations') then
   if v ? 'document_item_id' and nullif(v->>'document_item_id','') is not null then v_item:=(v->>'document_item_id')::uuid;
   elsif v ? 'item_id' and nullif(v->>'item_id','') is not null then v_item:=(v->>'item_id')::uuid;
   end if;
   if v_item is not null then
     select coalesce(d.invoice_date,gaspos_private.wib_date(d.created_at)) into v_date from public.gas_document_items i join public.gas_documents d on d.id=i.document_id where i.id=v_item;
     perform gaspos_private.assert_month_open(v_date,tg_table_name||' terkait pembelian');
   end if;
 end if;
 if tg_op='DELETE' then return old; else return new; end if;
end $function$
;
