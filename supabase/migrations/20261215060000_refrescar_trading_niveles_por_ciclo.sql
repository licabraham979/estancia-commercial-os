CREATE TABLE IF NOT EXISTS public.trading_niveles_ciclos_refrescados (
    owner_id uuid NOT NULL,
    bar_time_ms bigint NOT NULL,
    refreshed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, bar_time_ms)
);

ALTER TABLE public.trading_niveles_ciclos_refrescados
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.trading_niveles_ciclos_refrescados
    FROM PUBLIC, anon, authenticated;

GRANT ALL ON public.trading_niveles_ciclos_refrescados
    TO service_role;


CREATE OR REPLACE FUNCTION public.refrescar_trading_niveles_ciclo(
    p_owner_id uuid,
    p_bar_time_ms bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_mercados integer;
    v_clasificados integer;
BEGIN
    IF p_owner_id IS NULL
       OR p_bar_time_ms IS NULL
       OR p_bar_time_ms <= 0 THEN
        RAISE EXCEPTION 'Parámetros de refresco inválidos';
    END IF;

    PERFORM pg_advisory_xact_lock(
        hashtextextended(
            p_owner_id::text || ':' || p_bar_time_ms::text,
            0
        )
    );

    IF EXISTS (
        SELECT 1
        FROM public.trading_niveles_ciclos_refrescados
        WHERE owner_id = p_owner_id
          AND bar_time_ms = p_bar_time_ms
    ) THEN
        RETURN jsonb_build_object(
            'status', 'ALREADY_REFRESHED'
        );
    END IF;

    SELECT COUNT(DISTINCT raw_payload->>'market')
    INTO v_mercados
    FROM public.trading_lotes
    WHERE owner_id = p_owner_id
      AND source = 'estancia_mt5'
      AND chart_timeframe = 'M1'
      AND bar_time_ms = p_bar_time_ms
      AND raw_payload->'timeframes'->'M1'->>'complete' = 'true'
      AND raw_payload->>'market' IN (
          'BTCUSD', 'GOLD', 'US100Cash', 'US30Cash'
      );

    IF v_mercados < 4 THEN
        RETURN jsonb_build_object(
            'status', 'WAITING_FOR_MARKETS',
            'markets_received', v_mercados,
            'markets_required', 4
        );
    END IF;

    v_clasificados :=
        public.refrescar_trading_niveles(p_owner_id);

    INSERT INTO public.trading_niveles_ciclos_refrescados (
        owner_id,
        bar_time_ms
    )
    VALUES (
        p_owner_id,
        p_bar_time_ms
    );

    RETURN jsonb_build_object(
        'status', 'REFRESHED',
        'classified', v_clasificados,
        'markets_received', v_mercados,
        'bar_time_ms', p_bar_time_ms
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.refrescar_trading_niveles_ciclo(uuid, bigint)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.refrescar_trading_niveles_ciclo(uuid, bigint)
    TO service_role;
