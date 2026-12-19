ALTER TABLE public.trading_eventos
DROP CONSTRAINT IF EXISTS trading_eventos_category_check;

ALTER TABLE public.trading_eventos
ADD CONSTRAINT trading_eventos_category_check
CHECK (category IN ('CONTEXT', 'ENTRY', 'TEST'));
