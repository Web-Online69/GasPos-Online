-- Automatically close finished past periods without an Owner checklist.
-- An explicitly reopened period remains available for correction for 24 hours.
CREATE OR REPLACE FUNCTION gaspos_private.try_auto_close(p_month date)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE s jsonb;
BEGIN
 IF p_month IS NULL OR p_month<>date_trunc('month',p_month)::date OR p_month>=date_trunc('month',gaspos_private.wib_date(now()))::date THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM gaspos_private.monthly_periods() p WHERE p=p_month) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.gas_month_closures c WHERE c.period_start=p_month AND (c.status='CLOSED' OR c.reopened_at>now()-interval '24 hours')) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM gaspos_private.monthly_issues(p_month)) THEN RETURN false; END IF;
 LOCK TABLE public.gas_documents,public.gas_document_items,public.gas_financial_entries,public.gas_logistics_requests,public.gas_trips,public.gas_trip_stops,public.gas_customer_cylinder_returns,public.gas_operating_expenses,public.gas_payments,public.gas_purchase_returns,public.gas_sale_returns,public.gas_customer_refunds,public.gas_supplier_refunds,public.gas_stock_movements,public.gas_inventory_opening_costs,public.gas_products IN SHARE MODE NOWAIT;
 LOCK TABLE public.gas_month_closures,gaspos_private.monthly_review IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 IF EXISTS(SELECT 1 FROM public.gas_month_closures c WHERE c.period_start=p_month AND (c.status='CLOSED' OR c.reopened_at>now()-interval '24 hours')) OR EXISTS(SELECT 1 FROM gaspos_private.monthly_issues(p_month)) THEN RETURN false; END IF;
 s:=gaspos_private.monthly_summary(p_month);
 IF (s->>'missing_cost')::int>0 THEN RETURN false; END IF;
 INSERT INTO gaspos_private.monthly_review(period_start,snapshot) VALUES(p_month,s)
 ON CONFLICT(period_start) DO UPDATE SET snapshot=excluded.snapshot;
 INSERT INTO public.gas_month_closures(period_start,status,closed_at,closed_by,note,updated_at)
 VALUES(p_month,'CLOSED',now(),null,'Closing otomatis — pekerjaan terdeteksi selesai',now())
 ON CONFLICT(period_start) DO UPDATE SET status='CLOSED',closed_at=now(),closed_by=null,reopened_at=null,reopened_by=null,note=excluded.note,updated_at=now();
 INSERT INTO public.gas_month_closure_events(period_start,action,actor_id,note)
 VALUES(p_month,'CLOSE',null,'Closing otomatis setelah semua pekerjaan terdeteksi selesai');
 RETURN true;
EXCEPTION WHEN lock_not_available THEN RETURN false;
END $$;

CREATE OR REPLACE FUNCTION gaspos_private.monthly_cron()
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE m date;
BEGIN
 FOR m IN SELECT p FROM gaspos_private.monthly_periods() p
  LEFT JOIN public.gas_month_closures c ON c.period_start=p
  WHERE p<date_trunc('month',gaspos_private.wib_date(now()))::date
  AND coalesce(c.status,'OPEN')<>'CLOSED'
  AND (c.reopened_at IS NULL OR c.reopened_at<=now()-interval '24 hours')
  ORDER BY p
 LOOP
  PERFORM gaspos_private.try_auto_close(m);
 END LOOP;
END $$;

-- Notices describe actual unfinished work (including the current month's work).
-- Receivables are intentionally excluded here and listed separately in the UI.
CREATE OR REPLACE FUNCTION public.gaspos_monthly_notice()
RETURNS table(period_start date,pending bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_role text:=gaspos_private.current_role();
BEGIN
 IF auth.uid() IS NULL OR v_role NOT IN ('OWNER','KEUANGAN','LOGISTIK','SALES_SOPIR') THEN RAISE EXCEPTION 'Akses ditolak'; END IF;
 RETURN QUERY
 SELECT p,
 CASE WHEN v_role IN ('OWNER','KEUANGAN') THEN
  coalesce((SELECT sum(i.n) FROM gaspos_private.monthly_issues(p) i),0)::bigint+
    CASE WHEN (gaspos_private.monthly_summary(p)->>'missing_cost')::int>0 THEN 1 ELSE 0 END
 WHEN v_role='LOGISTIK' THEN coalesce((SELECT sum(i.n) FROM gaspos_private.monthly_issues(p) i WHERE i.responsible='LOGISTIK'),0)::bigint
 ELSE (SELECT count(*) FROM public.gas_trips t WHERE t.driver_user_id=auth.uid()
   AND gaspos_private.wib_date(t.created_at)>=p AND gaspos_private.wib_date(t.created_at)<(p+interval '1 month')::date
   AND (t.status<>'RETURNED' OR EXISTS(SELECT 1 FROM public.gas_trip_stops s WHERE s.trip_id=t.id AND NOT s.receiver_confirmed)))
 END
 FROM gaspos_private.monthly_periods() p LEFT JOIN public.gas_month_closures c ON c.period_start=p
 WHERE coalesce(c.status,'OPEN')<>'CLOSED' ORDER BY p;
END $$;

-- Keep existing access boundaries. The scheduler uses the private functions.
REVOKE EXECUTE ON FUNCTION gaspos_private.try_auto_close(date),gaspos_private.monthly_cron() FROM PUBLIC,anon,authenticated;
REVOKE EXECUTE ON FUNCTION public.gaspos_monthly_notice() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gaspos_monthly_notice() TO authenticated;

-- Legacy clients no longer need owner confirmation. Retain the RPC only to give
-- a clear response rather than creating a manual closing prerequisite.
CREATE OR REPLACE FUNCTION public.gaspos_confirm_month_inputs(p_month date)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF auth.uid() IS NULL OR gaspos_private.current_role()<>'OWNER' THEN RAISE EXCEPTION 'Hanya Owner dapat melihat status'; END IF;
 RAISE EXCEPTION 'Konfirmasi tidak diperlukan. Closing berjalan otomatis setelah pekerjaan selesai.';
END $$;
REVOKE EXECUTE ON FUNCTION public.gaspos_confirm_month_inputs(date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.gaspos_confirm_month_inputs(date) TO authenticated;
