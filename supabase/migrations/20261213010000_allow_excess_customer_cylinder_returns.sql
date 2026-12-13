CREATE OR REPLACE FUNCTION public.gaspos_collect_customer_cylinders(
 p_customer uuid,p_product uuid,p_qty integer,p_trip uuid,p_customer_name text,
 p_signature jsonb,p_notes text,p_request uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
 role_name text:=coalesce(gaspos_private.current_role(),'');
 old public.gas_customer_cylinder_returns%rowtype;
 t public.gas_trips%rowtype;
 r public.gas_logistics_requests%rowtype;
 doc uuid;
 item uuid;
BEGIN
 IF auth.uid() IS NULL OR role_name NOT IN ('OWNER','LOGISTIK','SALES_SOPIR') THEN
  RAISE EXCEPTION 'Akses pengembalian tabung ditolak';
 END IF;
 IF p_request IS NULL OR p_qty IS NULL OR p_qty NOT BETWEEN 1 AND 1000000
    OR length(btrim(coalesce(p_customer_name,''))) NOT BETWEEN 3 AND 120 THEN
  RAISE EXCEPTION 'Data pengembalian tidak valid';
 END IF;
 PERFORM pg_advisory_xact_lock(948621);
 SELECT * INTO old FROM public.gas_customer_cylinder_returns WHERE id=p_request;
 IF FOUND THEN
  IF old.created_by IS DISTINCT FROM auth.uid()
     OR old.customer_id IS DISTINCT FROM p_customer
     OR old.product_id IS DISTINCT FROM p_product
     OR old.quantity IS DISTINCT FROM p_qty
     OR old.trip_id IS DISTINCT FROM p_trip
     OR old.customer_name IS DISTINCT FROM btrim(p_customer_name)
     OR old.signature IS DISTINCT FROM p_signature
     OR coalesce(old.notes,'') IS DISTINCT FROM left(btrim(coalesce(p_notes,'')),500) THEN
   RAISE EXCEPTION 'Nomor permintaan sudah digunakan untuk data berbeda';
  END IF;
  RETURN old.id;
 END IF;
 PERFORM gaspos_private.validate_cylinder_signature(p_signature);
 IF NOT EXISTS(
  SELECT 1 FROM public.gas_partners
  WHERE id=p_customer AND partner_type IN ('CUSTOMER','BOTH')
 ) THEN
  RAISE EXCEPTION 'Pelanggan tidak valid';
 END IF;
 IF p_trip IS NULL THEN
  -- Sopir boleh mengambil kosong tanpa SJ; fisik tetap di kendaraan sampai Logistik menerima.
  IF role_name='SALES_SOPIR' THEN
   NULL;
  ELSE
   -- Owner/Logistik menerima langsung di gudang.
   INSERT INTO public.gas_documents(document_no,document_type,partner_id,status,created_by,approved_by,notes)
   VALUES('CER2-'||p_request::text,'EMPTY_RETURN',p_customer,'APPROVED',auth.uid(),auth.uid(),'Penerimaan kosong pelanggan di gudang')
   RETURNING id INTO doc;
   INSERT INTO public.gas_document_items(document_id,product_id,quantity_full,quantity_empty)
   VALUES(doc,p_product,0,p_qty) RETURNING id INTO item;
   INSERT INTO public.gas_stock_movements(document_item_id,movement_key,delta_full,delta_empty)
   VALUES(item,'CER2-'||p_request::text,0,p_qty);
  END IF;
 ELSE
  SELECT * INTO t FROM public.gas_trips WHERE id=p_trip FOR UPDATE;
  IF NOT FOUND OR t.status<>'ON_ROUTE' THEN
   RAISE EXCEPTION 'Perjalanan tidak aktif';
  END IF;
  IF role_name='SALES_SOPIR' AND t.driver_user_id IS DISTINCT FROM auth.uid() THEN
   RAISE EXCEPTION 'Bukan sopir perjalanan ini';
  END IF;
  SELECT * INTO r FROM public.gas_logistics_requests WHERE id=t.request_id;
  IF r.product_id IS DISTINCT FROM p_product THEN
   RAISE EXCEPTION 'Jenis tabung harus sesuai perjalanan';
  END IF;
 END IF;
 -- Tidak membatasi pengembalian pada saldo pinjaman: kelebihan menjadi saldo kredit
 -- (owed_qty negatif) melalui ledger pengembalian yang sama.
 INSERT INTO public.gas_customer_cylinder_returns(
  id,display_no,customer_id,product_id,quantity,trip_id,status,customer_name,
  signature,notes,created_by,received_by,received_at,document_id
 )
 VALUES(
  p_request,
  coalesce((SELECT display_no FROM public.gas_documents WHERE id=doc),gaspos_private.next_document_label('TKM')),
  p_customer,p_product,p_qty,p_trip,
  CASE WHEN p_trip IS NULL AND role_name<>'SALES_SOPIR' THEN 'RECEIVED' ELSE 'IN_VEHICLE' END,
  btrim(p_customer_name),p_signature,nullif(left(btrim(coalesce(p_notes,'')),500),''),
  auth.uid(),
  CASE WHEN p_trip IS NULL AND role_name<>'SALES_SOPIR' THEN auth.uid() END,
  CASE WHEN p_trip IS NULL AND role_name<>'SALES_SOPIR' THEN now() END,
  doc
 );
 RETURN p_request;
END
$$;
REVOKE ALL ON FUNCTION public.gaspos_collect_customer_cylinders(uuid,uuid,integer,uuid,text,jsonb,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gaspos_collect_customer_cylinders(uuid,uuid,integer,uuid,text,jsonb,text,uuid) TO authenticated;
