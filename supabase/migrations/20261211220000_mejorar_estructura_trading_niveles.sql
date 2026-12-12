CREATE OR REPLACE FUNCTION public.actualizar_metricas_estructura_trading_niveles(
    p_owner_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
    r RECORD;
    v_atr numeric;
    v_contactos integer;
    v_fuertes integer;
    v_debiles integer;
    v_barridas integer;
    v_presiones integer;
    v_penetracion numeric;
    v_reaccion numeric;
    v_lectura text;
    v_actualizados integer := 0;
BEGIN
    FOR r IN
        SELECT *
        FROM public.trading_niveles
        WHERE owner_id = p_owner_id
    LOOP
        SELECT
            NULLIF(raw_payload->'atr_m5'->>'value', '')::numeric
        INTO v_atr
        FROM public.trading_lotes
        WHERE owner_id = p_owner_id
          AND source = 'estancia_mt5'
          AND chart_timeframe = 'M1'
          AND raw_payload->>'market' = r.mercado
          AND raw_payload->'timeframes'->'M1'->>'complete' = 'true'
        ORDER BY bar_time_ms DESC
        LIMIT 1;

        IF v_atr IS NULL OR v_atr <= 0 THEN
            CONTINUE;
        END IF;

        WITH velas AS (
            SELECT
                bar_time_ms,
                (raw_payload->'timeframes'->'M1'->>'open')::numeric AS apertura,
                (raw_payload->'timeframes'->'M1'->>'high')::numeric AS maximo,
                (raw_payload->'timeframes'->'M1'->>'low')::numeric AS minimo,
                (raw_payload->'timeframes'->'M1'->>'close')::numeric AS cierre
            FROM public.trading_lotes
            WHERE owner_id = p_owner_id
              AND source = 'estancia_mt5'
              AND chart_timeframe = 'M1'
              AND raw_payload->>'market' = r.mercado
              AND raw_payload->'timeframes'->'M1'->>'complete' = 'true'
              AND bar_time_ms >= (
                  SELECT MAX(bar_time_ms) - 3600000
                  FROM public.trading_lotes
                  WHERE owner_id = p_owner_id
                    AND source = 'estancia_mt5'
                    AND chart_timeframe = 'M1'
                    AND raw_payload->>'market' = r.mercado
                    AND raw_payload->'timeframes'->'M1'->>'complete' = 'true'
              )
        ),
        calculos AS (
            SELECT *,
                (
                    maximo >= r.zona_min
                    AND minimo <= r.zona_max
                ) AS contacto,
                CASE
                    WHEN r.tipo ILIKE '%SOPORTE%'
                        THEN GREATEST(0, r.zona_min - minimo)
                    ELSE GREATEST(0, maximo - r.zona_max)
                END AS penetracion,
                CASE
                    WHEN r.tipo ILIKE '%SOPORTE%'
                        THEN GREATEST(0, cierre - r.zona_max)
                    ELSE GREATEST(0, r.zona_min - cierre)
                END AS reaccion,
                CASE
                    WHEN r.tipo ILIKE '%SOPORTE%'
                        THEN minimo < r.zona_min AND cierre > r.zona_max
                    ELSE maximo > r.zona_max AND cierre < r.zona_min
                END AS barrida
            FROM velas
        ),
        episodios AS (
            SELECT *,
                CASE
                    WHEN contacto AND NOT COALESCE(
                        LAG(contacto) OVER (ORDER BY bar_time_ms),
                        false
                    ) THEN 1
                    ELSE 0
                END AS nuevo_contacto
            FROM calculos
        )
        SELECT
            COALESCE(SUM(nuevo_contacto), 0)::integer,
            COUNT(*) FILTER (
                WHERE barrida
                  AND penetracion / v_atr >= 0.10
                  AND reaccion / v_atr >= 0.20
            )::integer,
            COUNT(*) FILTER (
                WHERE contacto
                  AND reaccion / v_atr < 0.20
                  AND NOT barrida
            )::integer,
            COUNT(*) FILTER (WHERE barrida)::integer,
            COUNT(*) FILTER (
                WHERE contacto
                  AND (
                      (r.tipo ILIKE '%SOPORTE%' AND cierre <= r.zona_max)
                      OR
                      (r.tipo NOT ILIKE '%SOPORTE%' AND cierre >= r.zona_min)
                  )
            )::integer,
            COALESCE(MAX(penetracion), 0),
            COALESCE(MAX(reaccion), 0)
        INTO
            v_contactos,
            v_fuertes,
            v_debiles,
            v_barridas,
            v_presiones,
            v_penetracion,
            v_reaccion
        FROM episodios;

        v_lectura := CASE
            WHEN r.estado IN ('ROTA', 'CAMBIO_CONFIRMADO')
                THEN 'RUPTURA_CONFIRMADA'
            WHEN v_fuertes > 0 AND v_fuertes >= v_presiones
                THEN 'DEFENSA_FUERTE'
            WHEN v_barridas > 0 AND v_fuertes = 0
                THEN 'BARRIDA_FALSA'
            WHEN v_presiones >= 2
                THEN 'PRESION_RUPTURA'
            WHEN v_debiles > 0
                THEN 'DEFENSA_DEBIL'
            ELSE 'SIN_CONTACTO'
        END;

        UPDATE public.trading_niveles
        SET
            atr_referencia = v_atr,
            ancho_atr = (zona_max - zona_min) / v_atr,
            contactos_recientes = COALESCE(v_contactos, 0),
            defensas_fuertes = COALESCE(v_fuertes, 0),
            defensas_debiles = COALESCE(v_debiles, 0),
            barridas_falsas = COALESCE(v_barridas, 0),
            presiones_ruptura = COALESCE(v_presiones, 0),
            penetracion_atr = v_penetracion / v_atr,
            reaccion_atr = v_reaccion / v_atr,
            lectura_estructura = v_lectura
        WHERE id = r.id;

        v_actualizados := v_actualizados + 1;
    END LOOP;

    RETURN v_actualizados;
END;
$function$;

CREATE OR REPLACE FUNCTION public.refrescar_trading_niveles(p_owner_id uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
    v_reconstruidos integer;
    v_metricas integer;
    v_clasificados integer := 0;
    r RECORD;
BEGIN
    v_reconstruidos :=
        public.actualizar_trading_niveles(p_owner_id);

    v_metricas :=
        public.actualizar_metricas_estructura_trading_niveles(p_owner_id);

    FOR r IN
        SELECT DISTINCT ON (raw_payload->>'market')
            raw_payload->>'market' AS mercado,
            bar_time_ms
        FROM public.trading_lotes
        WHERE owner_id = p_owner_id
          AND source = 'estancia_mt5'
          AND chart_timeframe = 'M1'
          AND raw_payload->'timeframes'->'M1'->>'complete' = 'true'
        ORDER BY
            raw_payload->>'market',
            bar_time_ms DESC
    LOOP
        v_clasificados :=
            v_clasificados +
            public.clasificar_trading_niveles(
                p_owner_id,
                r.mercado,
                r.bar_time_ms
            );
    END LOOP;

    RETURN v_clasificados;
END;
$function$;
