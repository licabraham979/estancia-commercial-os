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

        const { data, error } = await supabaseServer
            .from('tradingzone_evaluaciones')
            .select(`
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
            `)
            .eq('owner_id', auth.ownerId)
            .in('mercado', ['BTCUSD', 'GOLD', 'US100Cash', 'US30Cash'])
            .order('evaluated_at', { ascending: false })
            .limit(100);

        if (error) throw error;

        const ultimaPorMercado = new Map();

        for (const evaluacion of data || []) {
            if (!ultimaPorMercado.has(evaluacion.mercado)) {
                ultimaPorMercado.set(evaluacion.mercado, evaluacion);
            }
        }

        const evaluaciones = [...ultimaPorMercado.values()];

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
                    rupturas_ultimas_3_pct
                `)
                .eq('owner_id', auth.ownerId)
                .in('id', idsNiveles);

            if (errorNiveles) throw errorNiveles;

            nivelesPorId = new Map(
                (niveles || []).map((nivel) => [nivel.id, nivel])
            );
        }

        const resultado = evaluaciones.map((evaluacion) => ({
            ...evaluacion,
            niveles_estructura: {
                superior: evaluacion.zona_superior_id
                    ? nivelesPorId.get(evaluacion.zona_superior_id) || null
                    : null,
                inferior: evaluacion.zona_inferior_id
                    ? nivelesPorId.get(evaluacion.zona_inferior_id) || null
                    : null
            }
        }));

        return json({
            success: true,
            evaluaciones: resultado
        });
    } catch (error) {
        console.error('[TradingZone evaluaciones GET]', error);

        return json({
            success: false,
            error: 'No se pudieron consultar las evaluaciones TradingZone.'
        }, { status: 500 });
    }
}
