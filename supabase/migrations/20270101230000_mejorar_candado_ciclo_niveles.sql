CREATE OR REPLACE FUNCTION public.refrescar_trading_niveles_ciclo_v2(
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

    v_inicio timestamptz := clock_timestamp();
    v_lock_inicio timestamptz;
    v_lock_ms numeric;

    v_count_inicio timestamptz;
    v_count_ms numeric;

    v_refresh_inicio timestamptz;
    v_refresh_ms numeric;
BEGIN
    IF p_owner_id IS NULL
       OR p_bar_time_ms IS NULL
       OR p_bar_time_ms <= 0 THEN
        RAISE EXCEPTION 'Parámetros de refresco inválidos';
    END IF;

    -- Primera comprobación: evitar trabajo innecesario.
    IF EXISTS (
        SELECT 1
        FROM public.trading_niveles_ciclos_refrescados
        WHERE owner_id = p_owner_id
          AND bar_time_ms >= p_bar_time_ms
    ) THEN
        RAISE WARNING
            '[MT5_DIAG_V2] ciclo status=ALREADY_REFRESHED total_ms=% bar_time_ms=%',
            ROUND(EXTRACT(EPOCH FROM clock_timestamp() - v_inicio) * 1000, 2),
            p_bar_time_ms;

        RETURN jsonb_build_object(
            'status', 'ALREADY_REFRESHED'
        );
    END IF;

    -- Comprobar disponibilidad de los cuatro mercados antes del candado.
    v_count_inicio := clock_timestamp();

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

    v_count_ms := EXTRACT(
        EPOCH FROM clock_timestamp() - v_count_inicio
    ) * 1000;

    IF v_mercados < 4 THEN
        RAISE WARNING
            '[MT5_DIAG_V2] ciclo status=WAITING_FOR_MARKETS markets=% count_ms=% total_ms=% bar_time_ms=%',
            v_mercados,
            ROUND(v_count_ms, 2),
            ROUND(EXTRACT(EPOCH FROM clock_timestamp() - v_inicio) * 1000, 2),
            p_bar_time_ms;

        RETURN jsonb_build_object(
            'status', 'WAITING_FOR_MARKETS',
            'markets_received', v_mercados,
            'markets_required', 4
        );
    END IF;

    -- Intento no bloqueante del candado por propietario.
    v_lock_inicio := clock_timestamp();

    IF NOT pg_try_advisory_xact_lock(
        hashtextextended(p_owner_id::text, 0)
    ) THEN
        v_lock_ms := EXTRACT(
            EPOCH FROM clock_timestamp() - v_lock_inicio
        ) * 1000;

        RAISE WARNING
            '[MT5_DIAG_V2] ciclo status=LOCKED lock_ms=% count_ms=% total_ms=% bar_time_ms=%',
            ROUND(v_lock_ms, 2),
            ROUND(v_count_ms, 2),
            ROUND(EXTRACT(EPOCH FROM clock_timestamp() - v_inicio) * 1000, 2),
            p_bar_time_ms;

        RETURN jsonb_build_object(
            'status', 'LOCKED'
        );
    END IF;

    v_lock_ms := EXTRACT(
        EPOCH FROM clock_timestamp() - v_lock_inicio
    ) * 1000;

    -- Segunda comprobación: otro proceso pudo completar el ciclo.
    IF EXISTS (
        SELECT 1
        FROM public.trading_niveles_ciclos_refrescados
        WHERE owner_id = p_owner_id
          AND bar_time_ms >= p_bar_time_ms
    ) THEN
        RAISE WARNING
            '[MT5_DIAG_V2] ciclo status=ALREADY_REFRESHED lock_ms=% total_ms=% bar_time_ms=%',
            ROUND(v_lock_ms, 2),
            ROUND(EXTRACT(EPOCH FROM clock_timestamp() - v_inicio) * 1000, 2),
            p_bar_time_ms;

        RETURN jsonb_build_object(
            'status', 'ALREADY_REFRESHED'
        );
    END IF;

    -- Reconstrucción completa original.
    v_refresh_inicio := clock_timestamp();

    v_clasificados :=
        public.refrescar_trading_niveles_v2(p_owner_id);

    v_refresh_ms := EXTRACT(
        EPOCH FROM clock_timestamp() - v_refresh_inicio
    ) * 1000;

    INSERT INTO public.trading_niveles_ciclos_refrescados (
        owner_id,
        bar_time_ms
    )
    VALUES (
        p_owner_id,
        p_bar_time_ms
    );

    RAISE WARNING
        '[MT5_DIAG_V2] ciclo status=REFRESHED lock_ms=% count_ms=% refresh_ms=% total_ms=% markets=% classified=% bar_time_ms=%',
        ROUND(v_lock_ms, 2),
        ROUND(v_count_ms, 2),
        ROUND(v_refresh_ms, 2),
        ROUND(EXTRACT(EPOCH FROM clock_timestamp() - v_inicio) * 1000, 2),
        v_mercados,
        v_clasificados,
        p_bar_time_ms;

    RETURN jsonb_build_object(
        'status', 'REFRESHED',
        'classified', v_clasificados,
        'markets_received', v_mercados,
        'bar_time_ms', p_bar_time_ms
    );
END;
$function$;
