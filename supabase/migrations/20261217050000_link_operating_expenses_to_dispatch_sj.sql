-- Link Finance operating expenses to approved dispatch / Surat Jalan records.
alter table public.gas_operating_expenses
  add column if not exists document_id uuid null references public.gas_documents(id) on delete restrict;

create index if not exists gas_operating_expenses_document_id_idx
  on public.gas_operating_expenses(document_id)
  where document_id is not null;

create or replace function public.gaspos_add_dispatch_expense_once(
  p_document uuid,
  p_description text,
  p_amount numeric,
  p_request uuid
) returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_doc public.gas_documents%rowtype;
  v_existing public.gas_operating_expenses%rowtype;
  v_id uuid;
  v_date date;
  v_description text;
begin
  if auth.uid() is null or coalesce(public.gaspos_private.current_role(),'') not in ('OWNER','KEUANGAN') then
    raise exception 'Hanya Owner atau Keuangan dapat mencatat biaya SJ';
  end if;
  if p_document is null or p_request is null then
    raise exception 'Surat Jalan dan ID permintaan wajib dipilih';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000000 or p_amount <> pg_catalog.round(p_amount,2) then
    raise exception 'Nominal biaya tidak valid';
  end if;
  v_description := pg_catalog.btrim(coalesce(p_description,''));
  if pg_catalog.length(v_description) not between 1 and 300 then
    raise exception 'Keterangan biaya wajib diisi (maksimal 300 karakter)';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_request::text,0));
  select * into v_existing from public.gas_operating_expenses where request_id=p_request;
  if found then
    if v_existing.document_id is distinct from p_document
      or v_existing.description is distinct from v_description
      or v_existing.amount is distinct from p_amount
      or v_existing.created_by is distinct from auth.uid() then
      raise exception 'ID permintaan sudah digunakan untuk data berbeda';
    end if;
    return v_existing.id;
  end if;

  select * into v_doc from public.gas_documents
  where id=p_document and document_type='DISPATCH' and status='APPROVED'
  for share;
  if not found then
    raise exception 'Surat Jalan tidak ditemukan atau belum disetujui';
  end if;

  v_date := (v_doc.created_at at time zone 'Asia/Jakarta')::date;
  insert into public.gas_operating_expenses
    (expense_date,category,description,amount,created_by,request_id,document_id)
  values
    (v_date,'LAINNYA',v_doc.display_no||' - '||v_description,p_amount,auth.uid(),p_request,p_document)
  returning id into v_id;
  return v_id;
end;
$function$;

revoke all on function public.gaspos_add_dispatch_expense_once(uuid,text,numeric,uuid) from public;
grant execute on function public.gaspos_add_dispatch_expense_once(uuid,text,numeric,uuid) to authenticated;
