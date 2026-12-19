-- Review manual source documents independently; cron still verifies all operational issues and HPP.
create or replace function public.gaspos_confirm_month_inputs(p_month date)
returns void language plpgsql security definer set search_path='' as $$
 begin
  if auth.uid() is null or gaspos_private.current_role()<>'OWNER' then raise exception 'Hanya Owner dapat mengonfirmasi kelengkapan'; end if;
  if p_month is null or not exists(select 1 from gaspos_private.monthly_periods() p where p=p_month) or p_month>=date_trunc('month',gaspos_private.wib_date(now()))::date then raise exception 'Periode belum berakhir atau tidak valid'; end if;
  if exists(select 1 from public.gas_month_closures c where c.period_start=p_month and c.status='CLOSED') then raise exception 'Periode sudah ditutup'; end if;
  insert into gaspos_private.monthly_review(period_start,checked_by,checked_at) values(p_month,auth.uid(),now())
  on conflict(period_start) do update set checked_by=excluded.checked_by,checked_at=excluded.checked_at;
 end
$$;

