CREATE OR REPLACE FUNCTION public.clasificar_trading_niveles(
    p_owner_id uuid,
    p_mercado text,
    p_bar_time_ms bigint
)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
    r RECORD;
    v_cierre numeric;
    v_ruptura bigint;
    v_retest bigint;
    v_estado text;
    v_funcion text;
    v_filas integer := 0;
BEGIN
    IF p_owner_id IS NULL
       OR p_mercado NOT IN ('BTCUSD', 'GOLD', 'US100Cash', 'US30Cash')
       OR p_bar_time_ms IS NULL
       OR p_bar_time_ms <= 0 THEN
        RAISE EXCEPTION 'Parámetros de clasificación inválidos';
    END IF;

    IF auth.uid() IS NOT NULL
       AND auth.uid() <> p_owner_id THEN
        RAISE EXCEPTION 'No autorizado';
    END IF;

    DROP TABLE IF EXISTS pg_temp.tz_velas_clasificacion;

    CREATE TEMP TABLE tz_velas_clasificacion
    ON COMMIT DROP AS
    WITH velas AS (
        SELECT
            bar_time_ms,
            (raw_payload->'timeframes'->'M1'->>'close')::numeric AS cierre,
            (raw_payload->'timeframes'->'M1'->>'high')::numeric AS high,
            (raw_payload->'timeframes'->'M1'->>'low')::numeric AS low
        FROM public.trading_lotes
        WHERE owner_id = p_owner_id
          AND source = 'estancia_mt5'
          AND chart_timeframe = 'M1'
          AND raw_payload->>'market' = p_mercado
          AND raw_payload->'timeframes'->'M1'->>'complete' = 'true'
          AND bar_time_ms <= p_bar_time_ms
    )
    SELECT
        *,
        LAG(cierre) OVER (ORDER BY bar_time_ms) AS cierre_anterior,
        LAG(bar_time_ms) OVER (ORDER BY bar_time_ms) AS tiempo_anterior
    FROM velas;

    CREATE INDEX ON tz_velas_clasificacion (bar_time_ms);

    SELECT cierre
    INTO v_cierre
    FROM tz_velas_clasificacion
    ORDER BY bar_time_ms DESC
    LIMIT 1;

    IF v_cierre IS NULL THEN
        RETURN 0;
    END IF;

    FOR r IN
        SELECT *
        FROM public.trading_niveles
        WHERE owner_id = p_owner_id
          AND mercado = p_mercado
    LOOP
        v_ruptura := NULL;
        v_retest := NULL;
        v_funcion := NULL;

        SELECT MAX(bar_time_ms)
        INTO v_ruptura
        FROM tz_velas_clasificacion
        WHERE bar_time_ms - tiempo_anterior = 60000
          AND (
              (
                  r.tipo = 'RESISTENCIA'
                  AND cierre > r.zona_max
                  AND cierre_anterior > r.zona_max
              )
              OR
              (
                  r.tipo = 'SOPORTE'
                  AND cierre < r.zona_min
                  AND cierre_anterior < r.zona_min
              )
          );

        IF v_ruptura IS NOT NULL THEN
            SELECT MAX(f.bar_time_ms)
            INTO v_retest
            FROM tz_velas_clasificacion t
            JOIN tz_velas_clasificacion f
              ON f.bar_time_ms > t.bar_time_ms
             AND f.bar_time_ms <= t.bar_time_ms + 300000
            WHERE t.bar_time_ms > v_ruptura
              AND t.bar_time_ms - t.tiempo_anterior = 60000
              AND t.low <= r.zona_max
              AND t.high >= r.zona_min
              AND (
                  (
                      r.tipo = 'RESISTENCIA'
                      AND t.cierre_anterior > r.zona_max
                      AND f.cierre > r.zona_max
                  )
                  OR
                  (
                      r.tipo = 'SOPORTE'
                      AND t.cierre_anterior < r.zona_min
                      AND f.cierre < r.zona_min
                  )
              );
        END IF;

        IF v_ruptura IS NOT NULL
           AND (
               (r.tipo = 'RESISTENCIA' AND v_cierre > r.zona_max)
               OR
               (r.tipo = 'SOPORTE' AND v_cierre < r.zona_min)
           ) THEN

            IF v_retest IS NOT NULL AND v_retest > v_ruptura THEN
                v_estado := 'CAMBIO_CONFIRMADO';

                v_funcion := CASE
                    WHEN r.tipo = 'RESISTENCIA' THEN 'SOPORTE'
                    ELSE 'RESISTENCIA'
                END;
            ELSE
                v_estado := 'ROTA';
            END IF;

        ELSIF r.rechazo_visitas_anteriores_pct IS NOT NULL
          AND r.reaccion_anterior IS NOT NULL
          AND r.penetracion_anterior IS NOT NULL
          AND (
              COALESCE(r.ruptura_reciente_pct, 0) > 0
              OR r.rechazo_reciente_pct < r.rechazo_visitas_anteriores_pct
              OR (
                  r.reaccion_reciente < r.reaccion_anterior
                  AND r.penetracion_reciente > r.penetracion_anterior
              )
          ) THEN

            v_estado := 'DEBILITANDO';

        ELSIF r.rechazo_reciente_pct IS NOT NULL
          AND r.rechazo_visitas_anteriores_pct IS NOT NULL
          AND r.reaccion_reciente IS NOT NULL
          AND r.reaccion_anterior IS NOT NULL
          AND r.penetracion_reciente IS NOT NULL
          AND r.penetracion_anterior IS NOT NULL
          AND r.rechazo_reciente_pct >= r.rechazo_visitas_anteriores_pct
          AND r.reaccion_reciente >= r.reaccion_anterior
          AND r.penetracion_reciente <= r.penetracion_anterior
          AND COALESCE(r.ruptura_reciente_pct, 0) = 0 THEN

            v_estado := 'FUERTE';

        ELSE
            v_estado := 'PENDIENTE';
        END IF;

        UPDATE public.trading_niveles
        SET
            estado = v_estado,
            ultima_ruptura_confirmada_ms = v_ruptura,
            ultimo_retest_confirmado_ms = v_retest,
            funcion_confirmada = v_funcion,
            ultima_evaluacion_ms = p_bar_time_ms
        WHERE id = r.id;

        v_filas := v_filas + 1;
    END LOOP;

    RETURN v_filas;
END;
$function$;
