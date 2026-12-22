import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

/** @param {Request} request */
async function autenticar(request) {
    const authorization = request.headers.get('authorization');

    if (!authorization?.startsWith('Bearer ')) {
        return { error: json({ error: 'No autorizado.' }, { status: 401 }) };
    }

    const { data: { user }, error } =
        await supabaseServer.auth.getUser(authorization.slice(7));

    if (error || !user) {
        return { error: json({ error: 'Sesión no válida.' }, { status: 401 }) };
    }

    const ownerId = env.TRADING_SIGNAL_OWNER_ID;

    if (!ownerId || user.id !== ownerId) {
        return { error: json({ error: 'Sin permiso para estos datos.' }, { status: 403 }) };
    }

    return { ownerId };
}

export async function GET({ request }) {
    try {
        const auth = await autenticar(request);
        if (auth.error) return auth.error;

        const mercadosPermitidos = ['BTCUSD', 'GOLD', 'US100Cash', 'US30Cash'];

        // Evaluación más reciente por mercado.
        const columnas = `
            id, mercado, timeframe, setup, signal_side,
            entry_price, stop_loss, take_profit, risk_reward,
            motivo, contexto,
            zona_superior_id, zona_superior_tipo,
            zona_superior_min, zona_superior_max,
            zona_inferior_id, zona_inferior_tipo,
            zona_inferior_min, zona_inferior_max,
            distancia_zona_superior_atr,
            distancia_zona_inferior_atr,
            atr_ratio_m5, atr_estado, evaluated_at
        `;

        const respuestas = await Promise.all(mercadosPermitidos.map((mercado) =>
            supabaseServer
                .from('tradingzone_evaluaciones')
                .select(columnas)
                .eq('owner_id', auth.ownerId)
                .eq('mercado', mercado)
                .order('evaluated_at', { ascending: false })
                .limit(1)
                .maybeSingle()
        ));

        const fallo = respuestas.find((r) => r.error);
        if (fallo) throw fallo.error;

        const evaluaciones = respuestas
            .flatMap((r) => r.data ? [r.data] : [])
            .sort((a, b) => Date.parse(b.evaluated_at) - Date.parse(a.evaluated_at));

        // Estructura tradicional vinculada por ID.
        const idsNiveles = [
            ...new Set(
                evaluaciones.flatMap((e) => [
                    e.zona_superior_id,
                    e.zona_inferior_id
                ]).filter(Boolean)
            )
        ];

        let nivelesPorId = new Map();

        if (idsNiveles.length > 0) {
            const { data: niveles, error: errorNiveles } = await supabaseServer
                .from('trading_niveles')
                .select(`
                    id, mercado, tipo, zona_min, zona_max, estado,
                    funcion_confirmada, cantidad_pivotes, total_visitas,
                    rechazo_reciente_pct, ruptura_reciente_pct,
                    reaccion_reciente, penetracion_reciente,
                    atr_referencia, ancho_atr,
                    contactos_recientes, defensas_fuertes,
                    defensas_debiles, barridas_falsas,
                    presiones_ruptura, penetracion_atr,
                    reaccion_atr, lectura_estructura,
                    retesteos_confirmados, visitas_recientes,
                    ruptura_ultimas_3_pct
                `)
                .eq('owner_id', auth.ownerId)
                .in('id', idsNiveles);

            if (errorNiveles) throw errorNiveles;

            nivelesPorId = new Map(
                (niveles || []).map((nivel) => [nivel.id, nivel])
            );
        }

        // Estructura V2 independiente: no altera las evaluaciones tradicionales.
        /** @type {any[]} */
        let estructurasV2 = [];
        let estructuraV2Disponible = true;

        try {
            const { data: estructuras, error: errorV2 } = await supabaseServer
                .from('tradingzone_estructura_v2')
                .select(`
                    id, market, structure_key, level_role, hierarchy,
                    zone_low, zone_high, pivot_price,
                    atr_reference, atr_average, atr_ratio,
                    touch_count, pivot_count, defense_count,
                    rejection_count, breakout_count, retest_count,
                    pressure_side, pressure_score, structure_state,
                    first_pivot_time_ms, last_pivot_time_ms,
                    last_touch_time_ms, last_breakout_time_ms,
                    last_retest_time_ms, last_processed_bar_ms,
                    updated_at
                `)
                .eq('owner_id', auth.ownerId)
                .in('market', mercadosPermitidos)
                .eq('structure_state', 'ACTIVE')
                .order('updated_at', { ascending: false })
                .limit(1000);

            if (errorV2) throw errorV2;

            estructurasV2 = estructuras || [];
        } catch (errorV2) {
            estructuraV2Disponible = false;
            console.error('[TradingZone V2 estructuras]', errorV2);
        }

        const estructurasPorMercado = Object.fromEntries(
            mercadosPermitidos.map((mercado) => [
                mercado,
                estructurasV2.filter((/** @type {any} */ estructura) => estructura.market === mercado)
            ])
        );

        const resultado = evaluaciones.map((evaluacion) => ({
            ...evaluacion,
            niveles_estructura: {
                superior: evaluacion.zona_superior_id
                    ? nivelesPorId.get(evaluacion.zona_superior_id) || null
                    : null,
                inferior: evaluacion.zona_inferior_id
                    ? nivelesPorId.get(evaluacion.zona_inferior_id) || null
                    : null
            },
            estructuras_v2: estructurasPorMercado[evaluacion.mercado] || []
        }));

        return json({
            success: true,
            evaluaciones: resultado,
            estructura_v2_disponible: estructuraV2Disponible
        });
    } catch (error) {
        console.error('[TradingZone evaluaciones GET]', error);

        return json({
            success: false,
            error: 'No se pudieron consultar las evaluaciones TradingZone.'
        }, { status: 500 });
    }
}
