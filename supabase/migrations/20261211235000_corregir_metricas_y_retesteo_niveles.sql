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
        SELECT NULLIF(raw_payload->'atr_m5'->>'value', '')::numeric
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
                    WHEN maximo >= r.zona_min AND minimo <= r.zona_max
                    THEN CASE
                        WHEN r.tipo ILIKE '%SOPORTE%'
                            THEN GREATEST(0, r.zona_min - minimo)
                        ELSE GREATEST(0, maximo - r.zona_max)
                    END
                    ELSE 0
                END AS penetracion,
                CASE
                    WHEN maximo >= r.zona_min AND minimo <= r.zona_max
                    THEN CASE
                        WHEN r.tipo ILIKE '%SOPORTE%'
                            THEN GREATEST(0, cierre - r.zona_max)
                        ELSE GREATEST(0, r.zona_min - cierre)
                    END
                    ELSE 0
                END AS reaccion,
                CASE
                    WHEN maximo >= r.zona_min AND minimo <= r.zona_max
                    THEN CASE
                        WHEN r.tipo ILIKE '%SOPORTE%'
                            THEN minimo < r.zona_min AND cierre > r.zona_max
                        ELSE maximo > r.zona_max AND cierre < r.zona_min
                    END
                    ELSE false
                END AS barrida,
                CASE
                    WHEN maximo >= r.zona_min AND minimo <= r.zona_max
                    THEN CASE
                        WHEN r.tipo ILIKE '%SOPORTE%'
                            THEN cierre <= r.zona_max
                        ELSE cierre >= r.zona_min
                    END
                    ELSE false
                END AS presion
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
        ),
        agrupados AS (
            SELECT *,
                SUM(nuevo_contacto) OVER (
                    ORDER BY bar_time_ms
                ) AS episodio
            FROM episodios
        ),
        resumen AS (
            SELECT
                episodio,
                BOOL_OR(contacto) AS contacto,
                BOOL_OR(barrida) AS barrida,
                BOOL_OR(presion) AS presion,
                MAX(penetracion) AS penetracion,
                MAX(reaccion) AS reaccion
            FROM agrupados
            WHERE contacto
            GROUP BY episodio
        )
        SELECT
            COUNT(*)::integer,
            COUNT(*) FILTER (
                WHERE barrida
                  AND penetracion / v_atr >= 0.10
                  AND reaccion / v_atr >= 0.20
            )::integer,
            COUNT(*) FILTER (
                WHERE reaccion > 0
                  AND reaccion / v_atr < 0.20
                  AND NOT barrida
            )::integer,
            COUNT(*) FILTER (WHERE barrida)::integer,
            COUNT(*) FILTER (WHERE presion)::integer,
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
        FROM resumen;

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
            WHEN v_contactos > 0
                THEN 'CONTACTO_SIN_RECHAZO'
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
        LAG(bar_time_ms) OVER (ORDER BY bar_time_ms) AS tiempo_anterior,
        LAG(cierre, 2) OVER (ORDER BY bar_time_ms) AS cierre_dos_velas,
        LAG(bar_time_ms, 2) OVER (ORDER BY bar_time_ms) AS tiempo_dos_velas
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
          AND tiempo_anterior - tiempo_dos_velas = 60000
          AND (
              (
                  r.tipo = 'RESISTENCIA'
                  AND cierre > r.zona_max
                  AND cierre_anterior > r.zona_max
                  AND cierre_dos_velas <= r.zona_max
              )
              OR
              (
                  r.tipo = 'SOPORTE'
                  AND cierre < r.zona_min
                  AND cierre_anterior < r.zona_min
                  AND cierre_dos_velas >= r.zona_min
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

            IF v_retest IS NOT NULL
               AND v_retest > v_ruptura THEN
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
