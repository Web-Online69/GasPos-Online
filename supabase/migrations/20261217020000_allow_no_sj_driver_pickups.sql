-- A driver may collect customer empties without an SJ; they stay in vehicle custody until Logistics receives them.
ALTER TABLE public.gas_customer_cylinder_returns
  DROP CONSTRAINT IF EXISTS gas_customer_cylinder_returns_check;
ALTER TABLE public.gas_customer_cylinder_returns
  ADD CONSTRAINT gas_customer_cylinder_returns_check CHECK (
    (status='IN_VEHICLE' AND received_at IS NULL AND received_by IS NULL)
    OR
    (status='RECEIVED' AND received_at IS NOT NULL AND received_by IS NOT NULL AND document_id IS NOT NULL)
    OR
    (status='VOID' AND voided_by IS NOT NULL AND length(btrim(void_reason))>=5)
  );