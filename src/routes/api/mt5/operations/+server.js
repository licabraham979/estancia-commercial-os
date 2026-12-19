import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

const MERCADOS = ['BTCUSD', 'US100Cash', 'GOLD', 'US30Cash'];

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
            .from('trading_operaciones')
            .select('id, evento_id, market, tv_symbol, side, status, entry_price, exit_price, opened_at, closed_at, notes, created_at')
            .eq('owner_id', auth.ownerId)
            .order('opened_at', { ascending: false });

        if (error) throw error;

        const operaciones = data || [];
        const eventoIds = [...new Set(
            operaciones.map((op) => op.evento_id).filter(Boolean)
        )];

        /** @type {Record<string, any>} */
        let eventosPorId = {};

        if (eventoIds.length) {
            const { data: eventos, error: eventosError } = await supabaseServer
                .from('trading_eventos')
                .select('id, raw_event')
                .eq('owner_id', auth.ownerId)
                .in('id', eventoIds);

            if (eventosError) throw eventosError;

            eventosPorId = Object.fromEntries(
                (eventos || []).map((evento) => [evento.id, evento.raw_event])
            );
        }

        return json({
            success: true,
            operaciones: operaciones.map((op) => ({
                ...op,
                contexto_evento: op.evento_id
                    ? eventosPorId[op.evento_id] || null
                    : null
            }))
        });
    } catch (error) {
        console.error('[MT5 operations GET]', error);
        return json({ error: 'No se pudieron consultar las operaciones.' }, { status: 500 });
    }
}


export async function POST({ request }) {
    try {
        const auth = await autenticar(request);
        if (auth.error) return auth.error;

        const body = await request.json();
        /** @type {Record<string, any>} */
        let operacion;

        if (body.evento_id) {
            const { data: evento, error: eventoError } = await supabaseServer
                .from('trading_eventos')
                .select('id, market, tv_symbol, event_type, side, route, timing, event_price, event_time_ms, raw_event')
                .eq('id', body.evento_id)
                .eq('owner_id', auth.ownerId)
                .maybeSingle();

            if (eventoError) throw eventoError;
            if (!evento) return json({ error: 'No se encontró el evento.' }, { status: 404 });

            const esEventoAnterior = ['ENTRY_SETUP_STARTED', 'ENTRY_SETUP_CONFIRMED']
                .includes(evento.event_type);

            const esOriginalD1 =
                evento.event_type === 'ORIGINAL_D1_ENTRY_SIGNAL' &&
                evento.raw_event?.engine === 'ORIGINAL_D1' &&
                evento.raw_event?.strategy_id === 'EMA_9_20_200_ATR_D1' &&
                evento.raw_event?.category === 'ENTRY';

            if (!esEventoAnterior && !esOriginalD1) {
                return json({ error: 'Este evento no representa una oportunidad de entrada válida.' }, { status: 400 });
            }

            if (!['BUY', 'SELL'].includes(evento.side) ||
                !Number.isFinite(Number(evento.event_price)) ||
                Number(evento.event_price) <= 0) {
                return json({ error: 'El evento no tiene dirección o precio de entrada válido.' }, { status: 400 });
            }

            const { data: eventoExistente, error: eventoExistenteError } = await supabaseServer
                .from('trading_operaciones')
                .select('id')
                .eq('owner_id', auth.ownerId)
                .eq('evento_id', evento.id)
                .maybeSingle();

            if (eventoExistenteError) throw eventoExistenteError;
            if (eventoExistente) {
                return json({ error: 'Este evento ya fue tomado.' }, { status: 409 });
            }

            const setupId = String(evento.raw_event?.setup_id || '').trim();

            if (!setupId) {
                return json({ error: 'El evento no tiene un identificador de oportunidad válido.' }, { status: 400 });
            }

            const { data: existente, error: existenteError } = await supabaseServer
                .from('trading_operaciones')
                .select('id')
                .eq('owner_id', auth.ownerId)
                .eq('market', evento.market)
                .eq('setup_id', setupId)
                .maybeSingle();

            if (existenteError) throw existenteError;
            if (existente) {
                return json({ error: 'Esta oportunidad ya fue tomada.' }, { status: 409 });
            }

            const openedAt = Number.isFinite(Number(evento.event_time_ms))
                ? new Date(Number(evento.event_time_ms)).toISOString()
                : new Date().toISOString();

            operacion = {
                owner_id: auth.ownerId,
                evento_id: evento.id,
                setup_id: setupId,
                market: evento.market,
                tv_symbol: evento.tv_symbol,
                side: evento.side,
                entry_price: Number(evento.event_price),
                stop_price: esOriginalD1 ? Number(evento.raw_event.stop_loss) : null,
                opened_at: openedAt,
                notes: [evento.route, evento.timing].filter(Boolean).join(' · ') || null
            };
        } else {
            const market = String(body.market || '');
            const side = String(body.side || '');
            const entryPrice = Number(body.entry_price);

            if (!MERCADOS.includes(market)) {
                return json({ error: 'Selecciona un mercado válido.' }, { status: 400 });
            }
            if (!['BUY', 'SELL'].includes(side)) {
                return json({ error: 'Selecciona BUY o SELL.' }, { status: 400 });
            }
            if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
                return json({ error: 'Introduce un precio de entrada válido.' }, { status: 400 });
            }

            operacion = {
                owner_id: auth.ownerId,
                market,
                tv_symbol: body.tv_symbol || null,
                side,
                entry_price: entryPrice,
                notes: body.notes ? String(body.notes).slice(0, 1000) : null
            };
        }

        // Capturar el último snapshot disponible del mercado al tomar la operación.
        const capturedAt = new Date();
        const market = operacion.market;

        const { data: lote, error: loteError } = await supabaseServer
            .from('trading_lotes')
            .select('id, script_version, bar_time_ms, raw_payload, received_at')
            .eq('owner_id', auth.ownerId)
            .eq('source', 'estancia_mt5')
            .filter('raw_payload->>market', 'eq', market)
            .order('received_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        if (loteError) throw loteError;

        if (lote) {
            const timeframes = lote.raw_payload?.timeframes || {};
            const marcos = ['M1', 'M5', 'M15', 'M30', 'H4', 'D1'];
            const faltantes = marcos.filter(
                (tf) => timeframes[tf]?.complete !== true
            );

            const receivedAtMs = Date.parse(lote.received_at);

            operacion.contexto_mercado = {
                available: true,
                captured_at: capturedAt.toISOString(),
                source_lote_id: lote.id,
                script_version: lote.script_version,
                bar_time_ms: lote.bar_time_ms,
                received_at: lote.received_at,
                snapshot_age_ms: Number.isFinite(receivedAtMs)
                    ? Math.max(0, capturedAt.getTime() - receivedAtMs)
                    : null,
                complete: faltantes.length === 0,
                missing_timeframes: faltantes,
                timeframes,
                atr_m5: lote.raw_payload?.atr_m5 ?? null
            };
        } else {
            operacion.contexto_mercado = {
                available: false,
                captured_at: capturedAt.toISOString(),
                reason: 'No había un snapshot disponible para este mercado.'
            };
        }

        const { data, error } = await supabaseServer
            .from('trading_operaciones')
            .insert(operacion)
            .select('id, evento_id, setup_id, market, tv_symbol, side, status, entry_price, exit_price, opened_at, closed_at, notes, contexto_mercado, created_at')
            .single();

        if (error) {
            if (error.code === '23505') {
                return json({ error: 'Esta oportunidad ya fue tomada.' }, { status: 409 });
            }
            throw error;
        }

        return json({ success: true, operacion: data }, { status: 201 });
    } catch (error) {
        console.error('[MT5 operations POST]', error);
        return json({ error: 'No se pudo registrar la operación.' }, { status: 500 });
    }
}
export async function DELETE({ request }) {
    try {
        const auth = await autenticar(request);
        if (auth.error) return auth.error;

        const body = await request.json();
        const ids = [...new Set(body.ids || [])]
            .filter((id) => typeof id === 'string' && id);

        if (!ids.length) {
            return json({ error: 'Selecciona al menos una operación.' }, { status: 400 });
        }

        // Obtener las operaciones seleccionadas antes de eliminarlas.
        const { data: seleccionadas, error: seleccionError } = await supabaseServer
            .from('trading_operaciones')
            .select('id, evento_id, setup_id, market')
            .eq('owner_id', auth.ownerId)
            .in('id', ids);

        if (seleccionError) throw seleccionError;

        if (!seleccionadas?.length) {
            return json({ success: true, eliminadas: 0, oportunidades_canceladas: 0 });
        }

        // Consultar todas las operaciones restantes para no cancelar
        // un escenario que todavía esté siendo utilizado por otra operación.
        const { data: todas, error: todasError } = await supabaseServer
            .from('trading_operaciones')
            .select('id, evento_id, setup_id, market')
            .eq('owner_id', auth.ownerId);

        if (todasError) throw todasError;

        const seleccionIds = new Set(seleccionadas.map((op) => op.id));
        const restantes = (todas || []).filter((op) => !seleccionIds.has(op.id));
        const operacionesAnalizadas = [...seleccionadas, ...restantes];

        // Resolver setup_id desde la operación o desde su evento asociado.
        const eventoIds = [...new Set(
            operacionesAnalizadas.map((op) => op.evento_id).filter(Boolean)
        )];

        /** @type {Record<string, any>} */
        const eventosPorId = {};

        if (eventoIds.length) {
            const { data: eventos, error: eventosError } = await supabaseServer
                .from('trading_eventos')
                .select('id, raw_event')
                .eq('owner_id', auth.ownerId)
                .in('id', eventoIds);

            if (eventosError) throw eventosError;

            for (const evento of eventos || []) {
                eventosPorId[evento.id] = evento.raw_event;
            }
        }

        /** @param {any} op */
        const resolverClave = (op) => {
            const setupId = String(
                op.setup_id ||
                eventosPorId[op.evento_id]?.setup_id ||
                ''
            ).trim();

            if (!setupId || !op.market) return null;
            return `${op.market}::${setupId}`;
        };

        /** @type {Set<string>} */
        const clavesRestantes = new Set();

        for (const op of restantes) {
            const clave = resolverClave(op);
            if (clave) clavesRestantes.add(clave);
        }

        // Solo cancelar escenarios sin ninguna operación restante vinculada.
        /** @type {Set<string>} */
        const clavesACancelar = new Set();

        for (const op of seleccionadas) {
            const clave = resolverClave(op);
            if (clave && !clavesRestantes.has(clave)) {
                clavesACancelar.add(clave);
            }
        }

        let oportunidadesCanceladas = 0;

        if (clavesACancelar.size) {
            const pares = [...clavesACancelar].map((clave) => {
                const separador = clave.indexOf('::');
                return {
                    market: clave.slice(0, separador),
                    setup_id: clave.slice(separador + 2)
                };
            });

            const setupIds = [...new Set(pares.map((par) => par.setup_id))];
            const mercados = [...new Set(pares.map((par) => par.market))];

            const { data: oportunidades, error: oportunidadesError } =
                await supabaseServer
                    .from('tradingzone_oportunidades')
                    .select('id, market, setup_id, route')
                    .eq('owner_id', auth.ownerId)
                    .in('setup_id', setupIds)
                    .in('market', mercados)
                    .in('route', ['TRADITIONAL', 'EARLY']);

            if (oportunidadesError) throw oportunidadesError;

            const oportunidadIds = (oportunidades || [])
                .filter((oportunidad) =>
                    clavesACancelar.has(
                        `${oportunidad.market}::${oportunidad.setup_id}`
                    )
                )
                .map((oportunidad) => oportunidad.id);

            if (oportunidadIds.length) {
                const { data: actualizadas, error: actualizarError } =
                    await supabaseServer
                        .from('tradingzone_oportunidades')
                        .update({ estado: 'CANCELLED' })
                        .eq('owner_id', auth.ownerId)
                        .in('id', oportunidadIds)
                        .select('id');

                if (actualizarError) throw actualizarError;
                oportunidadesCanceladas = actualizadas?.length || 0;
            }
        }

        // Eliminar únicamente las operaciones seleccionadas.
        const { data, error } = await supabaseServer
            .from('trading_operaciones')
            .delete()
            .eq('owner_id', auth.ownerId)
            .in('id', seleccionadas.map((op) => op.id))
            .select('id');

        if (error) throw error;

        return json({
            success: true,
            eliminadas: data?.length || 0,
            oportunidades_canceladas: oportunidadesCanceladas
        });
    } catch (error) {
        console.error('[MT5 operations DELETE]', error);
        return json({
            error: 'No se pudieron eliminar las operaciones seleccionadas.'
        }, { status: 500 });
    }
}
