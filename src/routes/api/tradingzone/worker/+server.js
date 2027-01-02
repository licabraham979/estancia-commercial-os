import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

export const config = {
    maxDuration: 300
};

const PRESUPUESTO_MS = 250000;
const MARGEN_RECLAMACION_MS = 20000;
const LEASE_SECONDS = 330;
const RETRY_SECONDS = 60;
const CONCURRENCY_RETRY_SECONDS = 30;
const MAX_ATTEMPTS = 3;

/**
 * @param {Request} request
 */
async function autenticar(request) {
    const authorization = request.headers.get('authorization');

    if (!authorization?.startsWith('Bearer ')) {
        return { error: json({ error: 'No autorizado.' }, { status: 401 }) };
    }

    const { data, error } = await supabaseServer.auth.getUser(
        authorization.slice(7)
    );

    if (error || !data?.user) {
        return { error: json({ error: 'Sesión no válida.' }, { status: 401 }) };
    }

    const ownerId = env.TRADING_SIGNAL_OWNER_ID;

    if (!ownerId || data.user.id !== ownerId) {
        return { error: json({ error: 'Sin permiso para procesar estas tareas.' }, { status: 403 }) };
    }

    return { ownerId };
}

/**
 * @param {{
 *   id: string,
 *   lote_id: string,
 *   owner_id: string,
 *   market: string,
 *   bar_time_ms: number,
 *   etapa: string,
 *   claim_token: string,
 *   attempts: number
 * }} tarea
 */
async function ejecutarEtapa(tarea) {
    const base = {
        p_owner_id: tarea.owner_id,
        p_market: tarea.market,
        p_bar_time_ms: tarea.bar_time_ms
    };

    switch (tarea.etapa) {
        case 'trading_niveles': {
            const { data, error } = await supabaseServer.rpc(
                'refrescar_trading_niveles_ciclo_v2',
                {
                    p_owner_id: tarea.owner_id,
                    p_bar_time_ms: tarea.bar_time_ms
                }
            );

            if (error) throw error;

            return {
                completada: ['REFRESHED', 'ALREADY_REFRESHED'].includes(data?.status),
                resultado: data
            };
        }

        case 'tradingzone': {
            const { data, error } = await supabaseServer.rpc(
                'actualizar_tradingzone_automatico',
                {
                    p_owner_id: tarea.owner_id,
                    p_mercado: tarea.market,
                    p_bar_time_ms: tarea.bar_time_ms
                }
            );

            if (error) throw error;

            return {
                completada:
                    data?.actualizada === true ||
                    data?.motivo === 'VELA_YA_EVALUADA',
                resultado: data
            };
        }

        case 'tradingzone_v2_m1': {
            const { data, error } = await supabaseServer.rpc(
                'procesar_tradingzone_estructura_v2',
                base
            );

            if (error) throw error;

            return {
                completada: ['PROCESSED', 'ALREADY_PROCESSED'].includes(data?.status),
                resultado: data
            };
        }

        case 'tradingzone_v2_m15':
        case 'tradingzone_v2_m30':
        case 'tradingzone_v2_h4': {
            /** @type {Record<string, string>} */
            const timeframes = {
                tradingzone_v2_m15: 'M15',
                tradingzone_v2_m30: 'M30',
                tradingzone_v2_h4: 'H4'
            };
            const timeframe = timeframes[tarea.etapa];

            const { data, error } = await supabaseServer.rpc(
                'procesar_tradingzone_estructura_v2_mt',
                {
                    ...base,
                    p_timeframe: timeframe
                }
            );

            if (error) throw error;

            return {
                completada: data?.status === 'PROCESSED',
                resultado: data
            };
        }

        default:
            throw new Error(`Etapa no reconocida: ${tarea.etapa}`);
    }
}

export async function POST({ request }) {
    const auth = await autenticar(request);
    if (auth.error) return auth.error;

    const inicio = Date.now();

    /** @type {{ success: boolean, reclamadas: number, completadas: number, reintentadas: number, dead: number, pendientes_confirmacion: number, resultados: Array<Record<string, unknown>>, tiempo_ms?: number, tareas_por_segundo?: number, limite_tiempo_alcanzado?: boolean }} */
    const resumen = {
        success: true,
        reclamadas: 0,
        completadas: 0,
        reintentadas: 0,
        dead: 0,
        pendientes_confirmacion: 0,
        resultados: []
    };

    try {
        while (Date.now() - inicio < PRESUPUESTO_MS) {
            if (PRESUPUESTO_MS - (Date.now() - inicio) < MARGEN_RECLAMACION_MS) {
                break;
            }

            const { data: tarea, error: errorClaim } =
                await supabaseServer.rpc(
                    'reclamar_trading_lote_etapa',
                    { p_lease_seconds: LEASE_SECONDS }
                );

            if (errorClaim) throw errorClaim;

            if (!tarea?.success) {
                throw new Error('No se pudo reclamar la siguiente tarea.');
            }

            if (!tarea.claimed) break;

            resumen.reclamadas++;

            const referencia = {
                id: tarea.id,
                market: tarea.market,
                bar_time_ms: tarea.bar_time_ms,
                etapa: tarea.etapa,
                attempts: tarea.attempts
            };

            try {
                if (tarea.owner_id !== auth.ownerId) {
                    throw new Error('La tarea no pertenece al propietario autenticado.');
                }

                const ejecucion = await ejecutarEtapa(tarea);

                const estadoEsperaDatos =
                    ejecucion.resultado?.status === 'WAITING_FOR_DATA' ||
                    ejecucion.resultado?.status === 'WAITING_FOR_HISTORY';

                const estadoTransitorio =
                    ejecucion.resultado?.status === 'LOCKED' ||
                    ejecucion.resultado?.status === 'WAITING_FOR_MARKETS' ||
                    ejecucion.resultado?.motivo === 'ACTUALIZACION_EN_CURSO' ||
                    estadoEsperaDatos;

                if (!ejecucion.completada && estadoTransitorio) {
                    const { data: aplazamiento, error: errorAplazamiento } =
                        await supabaseServer.rpc(
                            'posponer_trading_lote_etapa',
                            {
                                p_id: tarea.id,
                                p_claim_token: tarea.claim_token,
                                p_retry_seconds: estadoEsperaDatos
                                    ? 300
                                    : CONCURRENCY_RETRY_SECONDS
                            }
                        );

                    if (errorAplazamiento || !aplazamiento?.success) {
                        resumen.pendientes_confirmacion++;
                        resumen.resultados.push({
                            ...referencia,
                            estado: 'DEFERRED_TRANSIENT_PENDING',
                            detalle: errorAplazamiento?.message ||
                                aplazamiento?.reason ||
                                'No se pudo aplazar la tarea.'
                        });
                        break;
                    }

                    resumen.reintentadas++;
                    resumen.resultados.push({
                        ...referencia,
                        estado: 'DEFERRED_TRANSIENT',
                        motivo: ejecucion.resultado?.status ||
                            ejecucion.resultado?.motivo,
                        attempts: aplazamiento.attempts,
                        available_at: aplazamiento.available_at
                    });

                    // Las esperas de datos no deben bloquear otras etapas.
                    // El aplazamiento de 300 s evita reclamar esta tarea
                    // nuevamente dentro del presupuesto de esta ejecución.
                    if (estadoEsperaDatos) {
                        continue;
                    }

                    // Se conserva el comportamiento para bloqueos de concurrencia.
                    break;
                }

                if (!ejecucion.completada) {
                    throw new Error(
                        `Etapa aún no completada: ${JSON.stringify(ejecucion.resultado)}`
                    );
                }

                const { data: confirmacion, error: errorConfirmacion } =
                    await supabaseServer.rpc(
                        'confirmar_trading_lote_etapa',
                        {
                            p_id: tarea.id,
                            p_claim_token: tarea.claim_token
                        }
                    );

                if (errorConfirmacion) {
                    throw errorConfirmacion;
                }

                if (!confirmacion?.success) {
                    resumen.pendientes_confirmacion++;
                    resumen.resultados.push({
                        ...referencia,
                        estado: 'CONFIRMATION_PENDING',
                        detalle: confirmacion?.reason || 'No se pudo confirmar la tarea.'
                    });
                    continue;
                }

                resumen.completadas++;
                resumen.resultados.push({
                    ...referencia,
                    estado: 'COMPLETED',
                    resultado: ejecucion.resultado
                });
            } catch (errorEtapa) {
                const mensaje = errorEtapa instanceof Error
                    ? errorEtapa.message
                    : String(errorEtapa);

                const { data: fallo, error: errorFallo } =
                    await supabaseServer.rpc(
                        'fallar_trading_lote_etapa',
                        {
                            p_id: tarea.id,
                            p_claim_token: tarea.claim_token,
                            p_error: mensaje,
                            p_retry_seconds: RETRY_SECONDS,
                            p_max_attempts: MAX_ATTEMPTS
                        }
                    );

                if (errorFallo || !fallo?.success) {
                    resumen.pendientes_confirmacion++;
                    resumen.resultados.push({
                        ...referencia,
                        estado: 'FAILURE_REGISTRATION_PENDING',
                        error: mensaje,
                        detalle: errorFallo?.message || fallo?.reason
                    });
                    continue;
                }

                if (fallo.estado === 'DEAD') {
                    resumen.dead++;
                } else {
                    resumen.reintentadas++;
                }

                resumen.resultados.push({
                    ...referencia,
                    estado: fallo.estado,
                    attempts: fallo.attempts,
                    error: mensaje
                });
            }
        }

        resumen.tiempo_ms = Date.now() - inicio;
        resumen.tareas_por_segundo = resumen.tiempo_ms > 0
            ? Number((resumen.completadas / (resumen.tiempo_ms / 1000)).toFixed(3))
            : 0;
        resumen.limite_tiempo_alcanzado =
            resumen.tiempo_ms >= PRESUPUESTO_MS - 1000;

        return json(resumen);
    } catch (error) {
        console.error('[TradingZone Worker]', error);

        return json({
            success: false,
            error: error instanceof Error
                ? error.message
                : 'Error inesperado en el worker.',
            resumen,
            tiempo_ms: Date.now() - inicio
        }, { status: 500 });
    }
}
