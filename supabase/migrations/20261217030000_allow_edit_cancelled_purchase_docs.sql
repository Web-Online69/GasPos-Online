CREATE OR REPLACE FUNCTION gaspos_private.update_purchase(
 p_id uuid,p_partner_id uuid,p_notes text,p_items jsonb,p_reference text,
 p_invoice_date date,p_due_date date,p_freight numeric,p_other numeric
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
 d public.gas_documents%rowtype;
 v_item jsonb; v_old public.gas_document_items%rowtype;
 v_product uuid; v_qty integer; v_empty integer; v_price numeric; v_cyl numeric; v_mode text;
 v_id uuid; v_recv_full bigint; v_recv_empty bigint; v_owed bigint; v_returned bigint;
 v_complete boolean:=true; v_has_moves boolean; v_row record;
 v_total numeric; v_paid numeric; v_refunded numeric; v_returns numeric;
BEGIN
 IF auth.uid() IS NULL OR gaspos_private.current_role()<>'OWNER' THEN
   RAISE EXCEPTION 'Khusus Owner';
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(948621);
 SELECT * INTO d FROM public.gas_documents WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR d.document_type<>'PURCHASE' OR d.status NOT IN ('DRAFT','PARTIAL','APPROVED','CANCELLED','REJECTED') THEN
   RAISE EXCEPTION 'Pembelian tidak ditemukan atau berstatus dibatalkan';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gas_partners WHERE id=p_partner_id AND partner_type='SUPPLIER') THEN
   RAISE EXCEPTION 'Suplayer tidak valid';
 END IF;
 IF p_freight IS NULL OR p_other IS NULL OR p_freight<0 OR p_other<0 OR p_freight>100000000000 OR p_other>100000000000 THEN
   RAISE EXCEPTION 'Biaya tidak valid';
 END IF;
 IF p_invoice_date IS NOT NULL AND p_due_date IS NOT NULL AND p_due_date<p_invoice_date THEN
   RAISE EXCEPTION 'Jatuh tempo sebelum tanggal faktur';
 END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN
   RAISE EXCEPTION 'Daftar barang kosong';
 END IF;
 IF EXISTS(
   SELECT 1 FROM jsonb_array_elements(p_items) a
   GROUP BY a.value->>'product_id' HAVING count(*)>1
 ) THEN RAISE EXCEPTION 'Barang yang sama tidak boleh diulang dalam satu pembelian'; END IF;

 IF d.partner_id IS DISTINCT FROM p_partner_id AND (
   EXISTS(SELECT 1 FROM public.gas_logistics_requests WHERE purchase_document_id=p_id)
   OR EXISTS(SELECT 1 FROM public.gas_payments WHERE document_id=p_id)
   OR EXISTS(SELECT 1 FROM public.gas_supplier_refunds WHERE document_id=p_id)
   OR EXISTS(SELECT 1 FROM public.gas_purchase_returns r JOIN public.gas_document_items i ON i.id=r.purchase_item_id WHERE i.document_id=p_id)
   OR EXISTS(SELECT 1 FROM public.gas_empty_obligations o JOIN public.gas_document_items i ON i.id=o.document_item_id WHERE i.document_id=p_id)
 ) THEN
   RAISE EXCEPTION 'Supplier tidak dapat diganti karena pembelian sudah terhubung dengan penerimaan, retur, kewajiban tabung, atau pembayaran';
 END IF;

 -- Validate all submitted lines before changing any rows.
 FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
   IF jsonb_typeof(v_item)<>'object'
      OR coalesce(v_item->>'quantity_full','') !~ '^[0-9]+$'
      OR coalesce(v_item->>'quantity_empty','0') !~ '^[0-9]+$'
      OR coalesce(v_item->>'unit_price','') !~ '^[0-9]+$'
      OR coalesce(v_item->>'cylinder_unit_price','0') !~ '^[0-9]+$' THEN
     RAISE EXCEPTION 'Jumlah atau harga tidak valid';
   END IF;
   v_product:=(v_item->>'product_id')::uuid;
   v_qty:=(v_item->>'quantity_full')::integer;
   v_empty:=coalesce(v_item->>'quantity_empty','0')::integer;
   v_price:=(v_item->>'unit_price')::numeric;
   v_cyl:=coalesce(v_item->>'cylinder_unit_price','0')::numeric;
   v_mode:=coalesce(v_item->>'purchase_mode','EXCHANGE');
   IF v_mode NOT IN ('EXCHANGE','REFILL_NO_EXCHANGE','NEW_CYLINDER','EMPTY_ONLY')
      OR (v_mode IN ('NEW_CYLINDER','REFILL_NO_EXCHANGE') AND v_empty<>0)
      OR (v_mode<>'NEW_CYLINDER' AND v_cyl<>0)
      OR (v_mode='EMPTY_ONLY' AND (v_qty<>0 OR v_empty<1))
      OR (v_mode<>'EMPTY_ONLY' AND v_qty NOT BETWEEN 1 AND 1000000)
      OR v_empty NOT BETWEEN 0 AND 1000000
      OR v_price<0 OR v_cyl<0 OR v_price+v_cyl>100000000000
      OR NOT EXISTS(SELECT 1 FROM public.gas_products WHERE id=v_product) THEN
     RAISE EXCEPTION 'Barang, jenis pembelian, jumlah, atau harga tidak valid';
   END IF;
   SELECT * INTO v_old FROM public.gas_document_items
     WHERE document_id=p_id AND product_id=v_product FOR UPDATE;
   IF FOUND THEN
     SELECT EXISTS(SELECT 1 FROM public.gas_stock_movements WHERE document_item_id=v_old.id) INTO v_has_moves;
     IF v_has_moves THEN
       IF v_old.purchase_mode IS DISTINCT FROM v_mode THEN
         RAISE EXCEPTION 'Jenis pembelian tidak dapat diubah setelah penerimaan stok tercatat';
       END IF;
       SELECT coalesce(sum(delta_full),0),
         coalesce(sum(CASE WHEN v_old.purchase_mode='EMPTY_ONLY' THEN delta_empty ELSE -delta_empty END),0)
       INTO v_recv_full,v_recv_empty
       FROM public.gas_stock_movements WHERE document_item_id=v_old.id;
       IF v_qty<v_recv_full OR v_empty<v_recv_empty THEN
         RAISE EXCEPTION 'Jumlah pesanan tidak boleh lebih kecil dari jumlah yang sudah diterima Logistik';
       END IF;
     END IF;
   END IF;
 END LOOP;

 -- Remove lines only when no physical or accounting history depends on them.
 FOR v_old IN SELECT * FROM public.gas_document_items WHERE document_id=p_id FOR UPDATE LOOP
   IF NOT EXISTS(
     SELECT 1 FROM jsonb_array_elements(p_items) a
     WHERE (a.value->>'product_id')::uuid=v_old.product_id
   ) THEN
     IF EXISTS(SELECT 1 FROM public.gas_stock_movements WHERE document_item_id=v_old.id)
       OR EXISTS(SELECT 1 FROM public.gas_empty_obligations WHERE document_item_id=v_old.id)
       OR EXISTS(SELECT 1 FROM public.gas_purchase_returns WHERE purchase_item_id=v_old.id)
       OR EXISTS(SELECT 1 FROM public.gas_logistics_requests WHERE purchase_document_id=p_id AND product_id=v_old.product_id) THEN
       RAISE EXCEPTION 'Barang % sudah memiliki riwayat penerimaan, retur, atau kewajiban tabung sehingga tidak dapat dihapus dari pembelian',v_old.product_id;
     END IF;
     DELETE FROM public.gas_financial_entries WHERE document_item_id=v_old.id;
     DELETE FROM public.gas_document_items WHERE id=v_old.id;
   END IF;
 END LOOP;

 UPDATE public.gas_documents SET partner_id=p_partner_id,
   notes=nullif(btrim(p_notes),''),reference_no=nullif(left(btrim(p_reference),120),''),
   invoice_date=p_invoice_date,due_date=p_due_date,freight_cost=p_freight,other_cost=p_other
 WHERE id=p_id;

 -- Keep existing item IDs so receipt movements and return history remain attached.
 FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
   v_product:=(v_item->>'product_id')::uuid;
   v_qty:=(v_item->>'quantity_full')::integer;
   v_empty:=coalesce(v_item->>'quantity_empty','0')::integer;
   v_price:=(v_item->>'unit_price')::numeric;
   v_cyl:=coalesce(v_item->>'cylinder_unit_price','0')::numeric;
   v_mode:=coalesce(v_item->>'purchase_mode','EXCHANGE');
   SELECT * INTO v_old FROM public.gas_document_items
     WHERE document_id=p_id AND product_id=v_product FOR UPDATE;
   IF FOUND THEN
     v_id:=v_old.id;
     UPDATE public.gas_document_items SET quantity_full=v_qty,quantity_empty=v_empty,
       purchase_mode=v_mode,cylinder_unit_price=v_cyl WHERE id=v_id;
   ELSE
     INSERT INTO public.gas_document_items(document_id,product_id,quantity_full,quantity_empty,purchase_mode,cylinder_unit_price)
     VALUES(p_id,v_product,v_qty,v_empty,v_mode,v_cyl) RETURNING id INTO v_id;
   END IF;
   UPDATE public.gas_financial_entries SET unit_price=v_price+v_cyl,
     total=(v_price+v_cyl)*CASE WHEN v_mode='EMPTY_ONLY' THEN v_empty ELSE v_qty END
   WHERE document_item_id=v_id;
   IF NOT FOUND THEN
     INSERT INTO public.gas_financial_entries(document_item_id,unit_price,total)
     VALUES(v_id,v_price+v_cyl,(v_price+v_cyl)*CASE WHEN v_mode='EMPTY_ONLY' THEN v_empty ELSE v_qty END);
   END IF;

   IF v_mode NOT IN ('NEW_CYLINDER','EMPTY_ONLY') THEN
     SELECT coalesce(sum(delta_full+delta_empty),0) INTO v_owed
       FROM public.gas_stock_movements WHERE document_item_id=v_id;
     SELECT coalesce(sum(quantity),0) INTO v_returned
       FROM public.gas_empty_returns WHERE obligation_item_id=v_id;
     IF v_owed<v_returned THEN
       RAISE EXCEPTION 'Edit akan mengurangi kewajiban tabung kosong di bawah jumlah yang sudah dikembalikan';
     END IF;
     IF EXISTS(SELECT 1 FROM public.gas_stock_movements WHERE document_item_id=v_id) THEN
       INSERT INTO public.gas_empty_obligations(document_item_id,supplier_id,owed_qty)
       VALUES(v_id,p_partner_id,greatest(0,v_owed)::integer)
       ON CONFLICT(document_item_id) DO UPDATE SET supplier_id=excluded.supplier_id,owed_qty=excluded.owed_qty;
     END IF;
   ELSE
     IF EXISTS(SELECT 1 FROM public.gas_empty_returns WHERE obligation_item_id=v_id) THEN
       RAISE EXCEPTION 'Jenis tabung tidak dapat diubah karena sudah ada pengembalian tabung kosong';
     END IF;
     DELETE FROM public.gas_empty_obligations WHERE document_item_id=v_id;
   END IF;
 END LOOP;

 -- Preserve posted payments/refunds; reject edits that would make the supplier account overpaid.
 SELECT coalesce(sum(total),0) INTO v_total
   FROM public.gas_financial_entries f JOIN public.gas_document_items i ON i.id=f.document_item_id
   WHERE i.document_id=p_id;
 v_total:=v_total+p_freight+p_other;
 SELECT coalesce(sum(amount),0) INTO v_returns
   FROM public.gas_purchase_returns r JOIN public.gas_document_items i ON i.id=r.purchase_item_id
   WHERE i.document_id=p_id;
 v_total:=v_total-v_returns;
 SELECT coalesce(sum(amount),0) INTO v_paid FROM public.gas_payments WHERE document_id=p_id;
 SELECT coalesce(sum(amount),0) INTO v_refunded FROM public.gas_supplier_refunds WHERE document_id=p_id;
 IF v_paid-v_refunded>v_total THEN
   RAISE EXCEPTION 'Harga/biaya baru membuat pembayaran melebihi total tagihan bersih. Periksa pembayaran dan retur terlebih dahulu';
 END IF;

 -- Derive document status from actual posted receipts, never post stock here.
 FOR v_row IN SELECT id,quantity_full,quantity_empty,purchase_mode FROM public.gas_document_items WHERE document_id=p_id LOOP
   SELECT coalesce(sum(delta_full),0),
     coalesce(sum(CASE WHEN v_row.purchase_mode='EMPTY_ONLY' THEN delta_empty ELSE -delta_empty END),0)
   INTO v_recv_full,v_recv_empty
   FROM public.gas_stock_movements WHERE document_item_id=v_row.id;
   IF v_recv_full<v_row.quantity_full OR v_recv_empty<v_row.quantity_empty THEN
     v_complete:=false;
   END IF;
 END LOOP;
 UPDATE public.gas_documents SET
   status=CASE WHEN NOT EXISTS(SELECT 1 FROM public.gas_stock_movements m JOIN public.gas_document_items i ON i.id=m.document_item_id WHERE i.document_id=p_id)
               THEN 'DRAFT' WHEN v_complete THEN 'APPROVED' ELSE 'PARTIAL' END,
   approved_by=CASE WHEN v_complete AND EXISTS(SELECT 1 FROM public.gas_stock_movements m JOIN public.gas_document_items i ON i.id=m.document_item_id WHERE i.document_id=p_id) THEN coalesce(d.approved_by,auth.uid()) ELSE NULL END
 WHERE id=p_id;
 RETURN p_id;
END;
$function$;

REVOKE ALL ON FUNCTION gaspos_private.update_purchase(uuid,uuid,text,jsonb,text,date,date,numeric,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION gaspos_private.update_purchase(uuid,uuid,text,jsonb,text,date,date,numeric,numeric) TO authenticated;
