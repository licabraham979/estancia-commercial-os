CREATE OR REPLACE FUNCTION public.actualizar_tradingzone_automatico(
    p_owner_id uuid,
    p_mercado text,
    p_bar_time_ms bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_contexto integer := 0;
    v_senales integer := 0;
    v_riesgo integer := 0;
    v_niveles integer := 0;
    v_oportunidades integer := 0;
    v_opiniones integer := 0;
    v_autonomas integer := 0;
    v_seguimientos integer := 0;
    v_ultima_vela bigint;
BEGIN
    IF p_owner_id IS NULL
       OR p_mercado NOT IN ('BTCUSD', 'GOLD', 'US100Cash', 'US30Cash')
       OR p_bar_time_ms IS NULL
       OR p_bar_time_ms <= 0 THEN
        RAISE EXCEPTION 'Parámetros TradingZone inválidos';
    END IF;

    IF auth.uid() IS NOT NULL AND auth.uid() <> p_owner_id THEN
        RAISE EXCEPTION 'No autorizado';
    END IF;

    IF NOT pg_try_advisory_xact_lock(hashtextextended(p_owner_id::text, 0)) THEN
        RETURN jsonb_build_object(
            'success', true,
            'actualizada', false,
            'motivo', 'ACTUALIZACION_EN_CURSO'
        );
    END IF;

    v_oportunidades := public.sincronizar_oportunidades_tradingzone(
        p_owner_id, p_mercado
    );

    SELECT MAX(bar_time_ms)
    INTO v_ultima_vela
    FROM public.tradingzone_evaluaciones
    WHERE owner_id = p_owner_id
      AND mercado = p_mercado
      AND timeframe = 'M5';

    IF v_ultima_vela IS NOT NULL AND v_ultima_vela >= p_bar_time_ms THEN
        RETURN jsonb_build_object(
            'success', true,
            'actualizada', false,
            'motivo', 'VELA_YA_EVALUADA',
            'oportunidades_sincronizadas', v_oportunidades
        );
    END IF;

    v_niveles := public.clasificar_trading_niveles(
        p_owner_id, p_mercado, p_bar_time_ms
    );

    v_contexto := public.evaluar_tradingzone(p_owner_id);
    v_senales := public.evaluar_senales_tradingzone(p_owner_id);
    v_riesgo := public.calcular_riesgo_tradingzone(p_owner_id);

    v_opiniones := public.evaluar_opiniones_tradingzone(
        p_owner_id, p_mercado
    );

    v_autonomas := public.detectar_oportunidades_autonomas_tradingzone(
        p_owner_id, p_mercado
    );

    v_seguimientos := public.registrar_seguimiento_autonomo_tradingzone(
        p_owner_id, p_mercado
    );

    RETURN jsonb_build_object(
        'success', true,
        'actualizada', true,
        'contexto', v_contexto,
        'senales', v_senales,
        'riesgo', v_riesgo,
        'niveles_clasificados', v_niveles,
        'oportunidades_sincronizadas', v_oportunidades,
        'opiniones_actualizadas', v_opiniones,
        'oportunidades_autonomas', v_autonomas,
        'seguimientos_registrados', v_seguimientos
    );
END;
$function$;
