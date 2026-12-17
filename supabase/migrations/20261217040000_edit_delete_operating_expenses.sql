CREATE OR REPLACE FUNCTION public.gaspos_update_operating_expense(
 p_id uuid,p_date date,p_category text,p_description text,p_amount numeric
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v public.gas_operating_expenses%rowtype;
BEGIN
 IF auth.uid() IS NULL OR coalesce(gaspos_private.current_role(),'') NOT IN ('OWNER','KEUANGAN') THEN
  RAISE EXCEPTION 'Hanya Owner atau Keuangan dapat mengubah biaya';
 END IF;
 IF p_id IS NULL OR p_date IS NULL
  OR p_category NOT IN ('BBM','TOL_PARKIR','MAKAN','BONGKAR_MUAT','PERAWATAN','LAINNYA')
  OR length(btrim(coalesce(p_description,''))) NOT BETWEEN 1 AND 300
  OR p_amount IS NULL OR p_amount<=0 OR p_amount>100000000000 THEN
  RAISE EXCEPTION 'Data biaya operasional tidak valid';
 END IF;
 SELECT * INTO v FROM public.gas_operating_expenses WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Catatan biaya operasional tidak ditemukan'; END IF;
 UPDATE public.gas_operating_expenses SET expense_date=p_date,category=p_category,
  description=btrim(p_description),amount=p_amount WHERE id=p_id;
 RETURN p_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.gaspos_update_operating_expense(uuid,date,text,text,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gaspos_update_operating_expense(uuid,date,text,text,numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.gaspos_delete_operating_expense(p_id uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $function$
DECLARE v_id uuid;
BEGIN
 IF auth.uid() IS NULL OR coalesce(gaspos_private.current_role(),'') NOT IN ('OWNER','KEUANGAN') THEN
  RAISE EXCEPTION 'Hanya Owner atau Keuangan dapat menghapus biaya';
 END IF;
 IF p_id IS NULL THEN RAISE EXCEPTION 'ID biaya wajib diisi'; END IF;
 DELETE FROM public.gas_operating_expenses WHERE id=p_id RETURNING id INTO v_id;
 IF v_id IS NULL THEN RAISE EXCEPTION 'Catatan biaya operasional tidak ditemukan'; END IF;
 RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.gaspos_delete_operating_expense(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gaspos_delete_operating_expense(uuid) TO authenticated;