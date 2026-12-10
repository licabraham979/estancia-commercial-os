WITH RECURSIVE
velas AS (
    SELECT
        raw_payload->>'market' AS mercado,
        bar_time_ms,
        to_timestamp(bar_time_ms / 1000.0) AS momento,
        (raw_payload->'timeframes'->'M1'->>'high')::numeric AS high,
        (raw_payload->'timeframes'->'M1'->>'low')::numeric AS low,
        (raw_payload->'timeframes'->'M1'->>'close')::numeric AS close
    FROM trading_lotes
    WHERE chart_timeframe = 'M1'
      AND raw_payload->'timeframes'->'M1'->>'complete' = 'true'
),
ordenadas AS (
    SELECT *,
        LAG(high, 2) OVER w AS high_2,
        LAG(high, 1) OVER w AS high_1,
        LEAD(high, 1) OVER w AS high_next_1,
        LEAD(high, 2) OVER w AS high_next_2,
        LAG(low, 2) OVER w AS low_2,
        LAG(low, 1) OVER w AS low_1,
        LEAD(low, 1) OVER w AS low_next_1,
        LEAD(low, 2) OVER w AS low_next_2
    FROM velas
    WINDOW w AS (
        PARTITION BY mercado ORDER BY bar_time_ms
    )
),
pivotes AS (
    SELECT mercado, 'RESISTENCIA' AS tipo,
           bar_time_ms, high AS precio
    FROM ordenadas
    WHERE high > high_1 AND high > high_2
      AND high > high_next_1 AND high > high_next_2

    UNION ALL

    SELECT mercado, 'SOPORTE',
           bar_time_ms, low
    FROM ordenadas
    WHERE low < low_1 AND low < low_2
      AND low < low_next_1 AND low < low_next_2
),
tolerancias AS (
    SELECT *
    FROM (VALUES
        ('BTCUSD', 25.70::numeric),
        ('GOLD', 1.00::numeric),
        ('US100Cash', 6.875::numeric),
        ('US30Cash', 7.00::numeric)
    ) AS t(mercado, tolerancia)
),
pivotes_ordenados AS (
    SELECT
        p.*,
        t.tolerancia,
        ROW_NUMBER() OVER (
            PARTITION BY p.mercado, p.tipo
            ORDER BY p.precio, p.bar_time_ms
        ) AS rn
    FROM pivotes p
    JOIN tolerancias t USING (mercado)
),
zonas_recursivas AS (
    SELECT
        mercado, tipo, rn,
        precio AS ancla,
        precio AS precio_min,
        precio AS precio_max,
        tolerancia,
        1 AS grupo
    FROM pivotes_ordenados
    WHERE rn = 1

    UNION ALL

    SELECT
        p.mercado,
        p.tipo,
        p.rn,
        CASE
            WHEN p.precio - z.ancla > p.tolerancia
            THEN p.precio ELSE z.ancla
        END,
        CASE
            WHEN p.precio - z.ancla > p.tolerancia
            THEN p.precio ELSE LEAST(z.precio_min, p.precio)
        END,
        CASE
            WHEN p.precio - z.ancla > p.tolerancia
            THEN p.precio ELSE GREATEST(z.precio_max, p.precio)
        END,
        p.tolerancia,
        CASE
            WHEN p.precio - z.ancla > p.tolerancia
            THEN z.grupo + 1 ELSE z.grupo
        END
    FROM zonas_recursivas z
    JOIN pivotes_ordenados p
      ON p.mercado = z.mercado
     AND p.tipo = z.tipo
     AND p.rn = z.rn + 1
),
zonas AS (
    SELECT
        mercado,
        tipo,
        grupo,
        MIN(precio_min) AS zona_min,
        MAX(precio_max) AS zona_max,
        COUNT(*) AS cantidad_pivotes
    FROM zonas_recursivas
    GROUP BY mercado, tipo, grupo
    HAVING COUNT(*) >= 3
),
toques AS (
    SELECT
        z.mercado,
        z.tipo,
        z.grupo,
        z.zona_min,
        z.zona_max,
        z.cantidad_pivotes,
        v.bar_time_ms,
        v.momento,
        v.high,
        v.low
    FROM zonas z
    JOIN velas v
      ON v.mercado = z.mercado
     AND v.low <= z.zona_max
     AND v.high >= z.zona_min
),
separacion AS (
    SELECT *,
        CASE
            WHEN LAG(bar_time_ms) OVER w IS NULL THEN 1
            WHEN bar_time_ms - LAG(bar_time_ms) OVER w = 60000 THEN 0
            ELSE 1
        END AS nueva_visita
    FROM toques
    WINDOW w AS (
        PARTITION BY mercado, tipo, grupo
        ORDER BY bar_time_ms
    )
),
visitas AS (
    SELECT *,
        SUM(nueva_visita) OVER (
            PARTITION BY mercado, tipo, grupo
            ORDER BY bar_time_ms
        ) AS visita
    FROM separacion
),
episodios AS (
    SELECT
        mercado,
        tipo,
        grupo,
        zona_min,
        zona_max,
        cantidad_pivotes,
        visita,
        MIN(momento) AS inicio_visita,
        MAX(momento) AS fin_visita,
        COUNT(*) AS velas_en_contacto
    FROM visitas
    GROUP BY
        mercado, tipo, grupo,
        zona_min, zona_max,
        cantidad_pivotes, visita
),

visitas_con_siguiente AS (
    SELECT
        *,
        LEAD(inicio_visita) OVER (
            PARTITION BY mercado, tipo, grupo, zona_min, zona_max
            ORDER BY inicio_visita
        ) AS siguiente_visita
    FROM episodios
),

cierres_futuros AS (
    SELECT
        e.mercado,
        e.tipo,
        e.grupo,
        e.zona_min,
        e.zona_max,
        e.visita,
        v.bar_time_ms,

        CASE
            WHEN e.tipo = 'RESISTENCIA'
                 AND v.close > e.zona_max THEN 1
            WHEN e.tipo = 'SOPORTE'
                 AND v.close < e.zona_min THEN 1
            ELSE 0
        END AS fuera

    FROM visitas_con_siguiente e
    JOIN velas v
        ON v.mercado = e.mercado
       AND v.momento > e.fin_visita
       AND v.momento <= LEAST(
            e.fin_visita + INTERVAL '15 minutes',
            COALESCE(
                e.siguiente_visita,
                e.fin_visita + INTERVAL '15 minutes'
            )
       )
),

cierres_secuenciados AS (
    SELECT
        *,
        (
            (bar_time_ms / 60000)::bigint
            -
            ROW_NUMBER() OVER (
                PARTITION BY mercado, tipo, grupo,
                             zona_min, zona_max, visita, fuera
                ORDER BY bar_time_ms
            )
        ) AS bloque

    FROM cierres_futuros
),

cierres_bloques AS (
    SELECT
        mercado,
        tipo,
        grupo,
        zona_min,
        zona_max,
        visita,
        fuera,
        bloque,
        COUNT(*) AS cantidad
    FROM cierres_secuenciados
    GROUP BY
        mercado, tipo, grupo,
        zona_min, zona_max,
        visita, fuera, bloque
),

cierres_zona AS (
    SELECT
        mercado,
        tipo,
        grupo,
        zona_min,
        zona_max,
        visita,

        SUM(cantidad) FILTER (
            WHERE fuera = 1
        ) AS cierres_ruptura,

        MAX(cantidad) FILTER (
            WHERE fuera = 1
        ) AS max_cierres_consecutivos

    FROM cierres_bloques
    GROUP BY
        mercado, tipo, grupo,
        zona_min, zona_max, visita
),
reteteos_candidatos AS (
    SELECT DISTINCT ON (
        anterior.mercado,
        anterior.tipo,
        anterior.grupo,
        anterior.zona_min,
        anterior.zona_max,
        anterior.visita
    )
        anterior.mercado,
        anterior.tipo,
        anterior.grupo,
        anterior.zona_min,
        anterior.zona_max,
        anterior.visita AS visita_ruptura,
        actual.visita AS visita_retest,
        actual.fin_visita AS fin_retest,
        anterior.fin_visita,
        actual.inicio_visita,
        previo.close AS cierre_antes_retest
    FROM episodios anterior
    JOIN cierres_zona cz
      ON cz.mercado = anterior.mercado
     AND cz.tipo = anterior.tipo
     AND cz.grupo = anterior.grupo
     AND cz.zona_min = anterior.zona_min
     AND cz.zona_max = anterior.zona_max
     AND cz.visita = anterior.visita

    JOIN episodios actual
      ON actual.mercado = anterior.mercado
     AND actual.tipo = anterior.tipo
     AND actual.grupo = anterior.grupo
     AND actual.zona_min = anterior.zona_min
     AND actual.zona_max = anterior.zona_max
     AND actual.inicio_visita > anterior.fin_visita

    LEFT JOIN LATERAL (
        SELECT v.close
        FROM velas v
        WHERE v.mercado = actual.mercado
          AND v.momento < actual.inicio_visita
        ORDER BY v.bar_time_ms DESC
        LIMIT 1
    ) previo ON TRUE

    WHERE COALESCE(cz.max_cierres_consecutivos, 0) >= 2
      AND (
          (anterior.tipo = 'RESISTENCIA'
           AND previo.close > anterior.zona_max)
          OR
          (anterior.tipo = 'SOPORTE'
           AND previo.close < anterior.zona_min)
      )

    ORDER BY
        anterior.mercado,
        anterior.tipo,
        anterior.grupo,
        anterior.zona_min,
        anterior.zona_max,
        anterior.visita,
        actual.inicio_visita
),

retesteos_secuenciados AS (
    SELECT
        datos.*,
        COUNT(*) OVER (
            PARTITION BY
                mercado, tipo, grupo, zona_min, zona_max,
                visita_ruptura, visita_retest, favorable, bloque
        ) AS largo_bloque
    FROM (
        SELECT
            r.mercado,
            r.tipo,
            r.grupo,
            r.zona_min,
            r.zona_max,
            r.visita_ruptura,
            r.visita_retest,
            v.bar_time_ms,
            v.high,
            v.low,

            CASE
                WHEN r.tipo = 'RESISTENCIA'
                     AND v.close > r.zona_max THEN 1
                WHEN r.tipo = 'SOPORTE'
                     AND v.close < r.zona_min THEN 1
                ELSE 0
            END AS favorable,

            (
                (v.bar_time_ms / 60000)::bigint
                - ROW_NUMBER() OVER (
                    PARTITION BY
                        r.mercado, r.tipo, r.grupo,
                        r.zona_min, r.zona_max,
                        r.visita_ruptura, r.visita_retest,
                        CASE
                            WHEN r.tipo = 'RESISTENCIA'
                                 AND v.close > r.zona_max THEN 1
                            WHEN r.tipo = 'SOPORTE'
                                 AND v.close < r.zona_min THEN 1
                            ELSE 0
                        END
                    ORDER BY v.bar_time_ms
                )
            ) AS bloque

        FROM reteteos_candidatos r
        JOIN velas v
          ON v.mercado = r.mercado
         AND v.momento > r.fin_retest
         AND v.momento <= r.fin_retest + INTERVAL '5 minutes'
    ) datos
),

retesteos_reaccion AS (
    SELECT
        mercado,
        tipo,
        grupo,
        zona_min,
        zona_max,
        visita_ruptura,
        visita_retest,

        MAX(largo_bloque) FILTER (
            WHERE favorable = 1
        ) AS cierres_confirmacion,

        GREATEST(
            0,
            COALESCE(
                MAX(high) FILTER (
                    WHERE tipo = 'RESISTENCIA'
                ) - zona_max,
                0
            )
        ) AS excursion_alcista,

        GREATEST(
            0,
            COALESCE(
                zona_min - MIN(low) FILTER (
                    WHERE tipo = 'SOPORTE'
                ),
                0
            )
        ) AS excursion_bajista

    FROM retesteos_secuenciados
    GROUP BY
        mercado, tipo, grupo, zona_min, zona_max,
        visita_ruptura, visita_retest
),
reacciones AS (
    SELECT
        e.*,
        r.min_low_5,
        r.max_high_5,
        r.min_low_15,
        r.max_high_15
    FROM visitas_con_siguiente e
    LEFT JOIN LATERAL (
        SELECT
            MIN(v.low) FILTER (
                WHERE v.momento <= LEAST(
                    e.fin_visita + INTERVAL '5 minutes',
                    COALESCE(
                        e.siguiente_visita,
                        e.fin_visita + INTERVAL '5 minutes'
                    )
                )
            ) AS min_low_5,

            MAX(v.high) FILTER (
                WHERE v.momento <= LEAST(
                    e.fin_visita + INTERVAL '5 minutes',
                    COALESCE(
                        e.siguiente_visita,
                        e.fin_visita + INTERVAL '5 minutes'
                    )
                )
            ) AS max_high_5,

            MIN(v.low) AS min_low_15,
            MAX(v.high) AS max_high_15

        FROM velas v
        WHERE v.mercado = e.mercado
          AND v.momento > e.fin_visita
          AND v.momento <= LEAST(
              e.fin_visita + INTERVAL '15 minutes',
              COALESCE(
                  e.siguiente_visita,
                  e.fin_visita + INTERVAL '15 minutes'
              )
          )
    ) r ON TRUE
),
metricas AS (
    SELECT
        r.*,

        CASE
            WHEN r.min_low_5 IS NULL THEN NULL
            WHEN r.tipo = 'RESISTENCIA'
                THEN GREATEST(0, r.zona_min - r.min_low_5)
            ELSE GREATEST(0, r.max_high_5 - r.zona_max)
        END AS reaccion_5m,

        CASE
            WHEN r.min_low_5 IS NULL THEN NULL
            WHEN r.tipo = 'RESISTENCIA'
                THEN GREATEST(0, r.max_high_5 - r.zona_max)
            ELSE GREATEST(0, r.zona_min - r.min_low_5)
        END AS penetracion_5m,

        CASE
            WHEN r.min_low_15 IS NULL THEN NULL
            WHEN r.tipo = 'RESISTENCIA'
                THEN GREATEST(0, r.zona_min - r.min_low_15)
            ELSE GREATEST(0, r.max_high_15 - r.zona_max)
        END AS reaccion_15m,

        CASE
            WHEN r.min_low_15 IS NULL THEN NULL
            WHEN r.tipo = 'RESISTENCIA'
                THEN GREATEST(0, r.max_high_15 - r.zona_max)
            ELSE GREATEST(0, r.zona_min - r.min_low_15)
        END AS penetracion_15m,

        COALESCE(c.cierres_ruptura, 0)
            AS cierres_ruptura_15m,

        COALESCE(c.max_cierres_consecutivos, 0)
            AS max_cierres_consecutivos_15m,

        COALESCE(c.max_cierres_consecutivos >= 2, FALSE)
            AS ruptura_2_cierres

    FROM reacciones r

    LEFT JOIN cierres_zona c
        ON c.mercado = r.mercado
       AND c.tipo = r.tipo
       AND c.grupo = r.grupo
       AND c.zona_min = r.zona_min
       AND c.zona_max = r.zona_max
       AND c.visita = r.visita
),
 visitas_ordenadas AS (
    SELECT
        *,
        ROW_NUMBER() OVER (
            PARTITION BY mercado, tipo, grupo, zona_min, zona_max
            ORDER BY fin_visita DESC
        ) AS orden_reciente,

        CASE mercado
            WHEN 'BTCUSD' THEN 51.40
            WHEN 'GOLD' THEN 1.99
            WHEN 'US100Cash' THEN 13.75
            WHEN 'US30Cash' THEN 14.00
        END AS rango_referencia

    FROM metricas
)

SELECT
    v.mercado,
    v.tipo,
    v.grupo,
    v.zona_min,
    v.zona_max,

    COUNT(*) AS total_visitas,
    COUNT(DISTINCT rr.visita_retest)
    FILTER (WHERE rr.cierres_confirmacion >= 1)
    AS retesteos_confirmados,

ROUND(AVG(
    CASE
        WHEN v.tipo = 'RESISTENCIA'
        THEN rr.excursion_alcista
        WHEN v.tipo = 'SOPORTE'
        THEN rr.excursion_bajista
    END
), 2) AS excursion_media_post_retest,

MAX(rr.cierres_confirmacion)
    AS max_cierres_confirmacion_post_retest,

    COUNT(*) FILTER (
        WHERE v.orden_reciente <= 3
    ) AS visitas_recientes,

    ROUND((
        COUNT(*) FILTER (
            WHERE v.orden_reciente <= 3
              AND v.reaccion_5m > v.penetracion_5m
        ) * 100.0 /
        NULLIF(COUNT(*) FILTER (
            WHERE v.orden_reciente <= 3
        ), 0)
    )::numeric, 1) AS rechazo_ultimas_3_pct,

    ROUND(
        AVG(v.reaccion_5m / NULLIF(v.rango_referencia, 0))
        FILTER (WHERE v.orden_reciente <= 3)::numeric, 2
    ) AS reaccion_reciente,

    ROUND(
        AVG(v.penetracion_5m / NULLIF(v.rango_referencia, 0))
        FILTER (WHERE v.orden_reciente <= 3)::numeric, 2
    ) AS penetracion_reciente,

    ROUND((
        COUNT(*) FILTER (
            WHERE v.orden_reciente > 3
              AND v.reaccion_5m > v.penetracion_5m
        ) * 100.0 /
        NULLIF(COUNT(*) FILTER (
            WHERE v.orden_reciente > 3
        ), 0)
    )::numeric, 1) AS rechazo_visitas_anteriores_pct,

    ROUND(
        AVG(v.reaccion_5m / NULLIF(v.rango_referencia, 0))
        FILTER (WHERE v.orden_reciente > 3)::numeric, 2
    ) AS reaccion_anterior,

    ROUND(
        AVG(v.penetracion_5m / NULLIF(v.rango_referencia, 0))
        FILTER (WHERE v.orden_reciente > 3)::numeric, 2
    ) AS penetracion_anterior,

    COUNT(*) FILTER (
        WHERE v.ruptura_2_cierres
    ) AS visitas_con_ruptura_2_cierres,

    COUNT(*) FILTER (
        WHERE v.orden_reciente <= 3
          AND v.ruptura_2_cierres
    ) AS rupturas_ultimas_3,

    ROUND((
        COUNT(*) FILTER (
            WHERE v.orden_reciente <= 3
              AND v.ruptura_2_cierres
        ) * 100.0 /
        NULLIF(COUNT(*) FILTER (
            WHERE v.orden_reciente <= 3
        ), 0)
    )::numeric, 1) AS ruptura_ultimas_3_pct,

    MAX(v.max_cierres_consecutivos_15m)
        FILTER (WHERE v.orden_reciente <= 3)
        AS max_cierres_consecutivos_recientes,

      COUNT(*) FILTER (
        WHERE rc.visita_retest IS NOT NULL
    ) AS retesteos_candidatos,

    COUNT(*) FILTER (
        WHERE rc.visita_retest IS NOT NULL
          AND (
              (v.tipo = 'RESISTENCIA'
               AND rc.cierre_antes_retest > v.zona_max)
              OR
              (v.tipo = 'SOPORTE'
               AND rc.cierre_antes_retest < v.zona_min)
          )
    ) AS retesteos_desde_lado_ruptura

FROM visitas_ordenadas v

LEFT JOIN retesteos_reaccion rr
  ON rr.mercado = v.mercado
 AND rr.tipo = v.tipo
 AND rr.grupo = v.grupo
 AND rr.zona_min = v.zona_min
 AND rr.zona_max = v.zona_max
 AND rr.visita_ruptura = v.visita

LEFT JOIN reteteos_candidatos rc
  ON rc.mercado = v.mercado
 AND rc.tipo = v.tipo
 AND rc.grupo = v.grupo
 AND rc.zona_min = v.zona_min
 AND rc.zona_max = v.zona_max
 AND rc.visita_ruptura = v.visita
   

GROUP BY
    v.mercado,
    v.tipo,
    v.grupo,
    v.zona_min,
    v.zona_max

ORDER BY
    v.mercado,
    v.tipo,
    v.grupo;
