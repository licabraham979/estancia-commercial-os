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

/** @param {unknown} valor */
function tendencia(valor) {
    const numero = Number(valor);

    if (!Number.isFinite(numero)) return 'SIN DATO';
    if (numero > 0) return 'ALCISTA';
    if (numero < 0) return 'BAJISTA';
    return 'NEUTRAL';
}

export async function GET({ request }) {
    try {
        const auth = await autenticar(request);
        if (auth.error) return auth.error;

        const mercados = ['BTCUSD', 'GOLD', 'US100Cash', 'US30Cash'];

        const { data, error } = await supabaseServer
            .from('tradingzone_oportunidades')
            .select(`
                id,
                setup_id,
                market,
                side,
                route,
                estado,
                opinion,
                detalle,
                contexto,
                entry_price,
                stop_loss,
                take_profit,
                risk_reward,
                started_at,
                last_event_at,
                last_evaluated_at,
                last_bar_time_ms,
                opinion_auxiliar,
                detalle_auxiliar,
                contexto_auxiliar,
                last_bar_time_ms_auxiliar,
                last_evaluated_at_auxiliar,
                estado_evento,
                created_at,
                updated_at
            `)
            .eq('owner_id', auth.ownerId)
            .eq('route', 'TRADINGZONE')
            .in('market', mercados)
            .order('started_at', { ascending: false })
            .limit(100);

        if (error) throw error;

        const setupIds = [...new Set((data || []).map(o => o.setup_id).filter(Boolean))];

        /** @type {any[]} */
        let seguimientos = [];

        if (setupIds.length) {
            const { data: historial, error: errorHistorial } = await supabaseServer
                .from('tradingzone_oportunidad_seguimiento')
                .select('setup_id, market, side, bar_time_ms, precio_referencia, precio_observado, movimiento_favorable, movimiento_adverso, created_at')
                .eq('owner_id', auth.ownerId)
                .in('setup_id', setupIds)
                .order('bar_time_ms', { ascending: false })
                .limit(1000);

            if (errorHistorial) throw errorHistorial;
            seguimientos = historial || [];
        }

        /** @type {Record<string, any[]>} */
        const historialPorSetup = {};

        for (const registro of seguimientos) {
            (historialPorSetup[registro.setup_id] ||= []).push(registro);
        }

        for (const historial of Object.values(historialPorSetup)) {
            historial.reverse();
        }

        const { data: lotes, error: errorLotes } = await supabaseServer
            .from('trading_lotes')
            .select('raw_payload, bar_time_ms')
            .eq('owner_id', auth.ownerId)
            .eq('source', 'estancia_mt5')
            .eq('chart_timeframe', 'M1')
            .order('bar_time_ms', { ascending: false })
            .limit(100);

        if (errorLotes) throw errorLotes;

        /** @type {Record<string, {
         * tendencia_h4: string,
         * tendencia_m30: string,
         * tendencia_bar_time_ms: number | null
         * }>} */
        const tendencias = {};

        for (const lote of lotes || []) {
            const payload = lote.raw_payload || {};
            const market = String(payload.market || '');

            if (!mercados.includes(market) || tendencias[market]) continue;

            const timeframes = payload.timeframes || {};

            tendencias[market] = {
                tendencia_h4: tendencia(timeframes.H4?.trend_state),
                tendencia_m30: tendencia(timeframes.M30?.trend_state),
                tendencia_bar_time_ms: lote.bar_time_ms
            };
        }

        return json({
            success: true,
            oportunidades: (data || []).map((oportunidad) => ({
                ...oportunidad,
                seguimiento: historialPorSetup[oportunidad.setup_id] || [],
                ...(tendencias[oportunidad.market] || {
                    tendencia_h4: 'SIN DATO',
                    tendencia_m30: 'SIN DATO',
                    tendencia_bar_time_ms: null
                })
            }))
        });
    } catch (error) {
        console.error('[TradingZone oportunidades GET]', error);
        return json({
            success: false,
            error: 'No se pudieron consultar las oportunidades autónomas.'
        }, { status: 500 });
    }
}

export async function DELETE({ request }) {
    try {
        const auth = await autenticar(request);
        if (auth.error) return auth.error;

        const body = await request.json();
        const ids = [...new Set(body.ids || [])]
            .filter((id) => typeof id === 'string' && id.length > 0);

        if (!ids.length) {
            return json({ success: false, error: 'Selecciona al menos un escenario.' }, { status: 400 });
        }

        const { data, error } = await supabaseServer
            .from('tradingzone_oportunidades')
            .update({ estado: 'CANCELLED' })
            .eq('owner_id', auth.ownerId)
            .eq('route', 'TRADINGZONE')
            .eq('estado', 'ACTIVE')
            .in('id', ids)
            .select('id');

        if (error) throw error;

        return json({
            success: true,
            canceladas: data?.length || 0
        });
    } catch (error) {
        console.error('[TradingZone oportunidades DELETE]', error);
        return json({
            success: false,
            error: 'No se pudieron cancelar los escenarios seleccionados.'
        }, { status: 500 });
    }
}
