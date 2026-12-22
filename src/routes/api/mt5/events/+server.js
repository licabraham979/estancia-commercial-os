import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

export async function GET({ request }) {
	try {
		const authorization = request.headers.get('authorization');

		if (!authorization?.startsWith('Bearer ')) {
			return json({ error: 'No autorizado.' }, { status: 401 });
		}

		const accessToken = authorization.slice(7);
		const { data, error: authError } =
			await supabaseServer.auth.getClaims(accessToken);

		if (authError || !data?.claims?.sub) {
			return json({ error: 'Sesión no válida.' }, { status: 401 });
		}

		const ownerId = env.TRADING_SIGNAL_OWNER_ID;

		if (!ownerId || data.claims.sub !== ownerId) {
			return json({ error: 'Sin permiso para consultar estos datos.' }, { status: 403 });
		}

		const [
			{ data: eventos, error: eventosError, count: totalEventos },
			{ count: entradasConfirmadas, error: confirmadasError },
			{ data: operaciones, error: operacionesError }
		] = await Promise.all([
			supabaseServer
				.from('trading_eventos')
				.select(
					'id, event_id, category, market, tv_symbol, event_type, side, route, timing, event_price, reference_price, confirmation_price, atr_ratio, event_time_ms, chart_timeframe, received_at, raw_event',
					{ count: 'exact' }
				)
				.eq('owner_id', ownerId)
				.order('event_time_ms', { ascending: false })
				.limit(30),

			supabaseServer
				.from('trading_eventos')
				.select('id', { count: 'exact', head: true })
				.eq('owner_id', ownerId)
				.eq('event_type', 'ENTRY_SETUP_CONFIRMED'),

			supabaseServer
				.from('trading_operaciones')
				.select('id, status, pnl_amount, evento_id')
				.eq('owner_id', ownerId)
		]);

		if (eventosError) throw eventosError;
		if (confirmadasError) throw confirmadasError;
		if (operacionesError) throw operacionesError;

		// Consultar toda la actividad ORIGINAL_D1 sin el límite del historial.
		const eventosVinculados = new Set(
			(operaciones || [])
				.map((operacion) => operacion.evento_id)
				.filter(Boolean)
		);

		const oportunidadesPendientes = [];
		const tamanoPagina = 500;
		let desde = 0;

		while (true) {
			const { data: pagina, error: oportunidadesError } = await supabaseServer
				.from('trading_eventos')
				.select(
					'id, event_id, category, market, tv_symbol, event_type, side, route, timing, event_price, reference_price, confirmation_price, atr_ratio, event_time_ms, chart_timeframe, received_at, raw_event'
				)
				.eq('owner_id', ownerId)
				.in('event_type', ['ORIGINAL_D1_ENTRY_SIGNAL', 'ORIGINAL_D1_CROSS_ALERT', 'EA_CONNECTION_TEST'])
				.order('event_time_ms', { ascending: false })
				.range(desde, desde + tamanoPagina - 1);

			if (oportunidadesError) throw oportunidadesError;

			oportunidadesPendientes.push(...(pagina || []));

			if (!pagina || pagina.length < tamanoPagina) break;
			desde += tamanoPagina;
		}

		// Recuperar snapshots de registros y oportunidades.
		const eventosParaEnriquecer = [
			...new Map(
				[...(eventos || []), ...oportunidadesPendientes]
					.map((evento) => [evento.id, evento])
			).values()
		];

		const sourceKeys = [...new Set(
			eventosParaEnriquecer.map((evento) =>
				`${evento.market}:${evento.event_time_ms}`
			)
		)];

		/** @type {Record<string, any>} */
		let snapshotsPorClave = {};

		if (sourceKeys.length) {
			const { data: snapshots, error: snapshotsError } = await supabaseServer
				.from('trading_lotes')
				.select('source_key, h4:raw_payload->timeframes->H4, d1:raw_payload->timeframes->D1')
				.eq('owner_id', ownerId)
				.eq('source', 'estancia_mt5')
				.in('source_key', sourceKeys);

			if (snapshotsError) throw snapshotsError;

			snapshotsPorClave = Object.fromEntries(
				(snapshots || []).map((snapshot) => [
					snapshot.source_key,
					{ timeframes: { H4: snapshot.h4, D1: snapshot.d1 } }
				])
			);
		}

		/** @param {any} evento */
		const enriquecerEvento = (evento) => {
			const clave = `${evento.market}:${evento.event_time_ms}`;
			const snapshot = snapshotsPorClave[clave];
			const timeframes = snapshot?.timeframes || {};

			/** @param {any} datos */
			const timeframeValido = (datos) =>
				datos?.complete === true &&
				Number.isFinite(Number(datos.bar_time_ms)) &&
				Number(datos.bar_time_ms) <= Number(evento.event_time_ms);

			return {
				...evento,
				operacion_vinculada: eventosVinculados.has(evento.id),
				context: evento.raw_event?.context || null,
				snapshot_context: {
					H4: timeframeValido(timeframes.H4) ? timeframes.H4 : null,
					D1: timeframeValido(timeframes.D1) ? timeframes.D1 : null
				}
			};
		};

		const eventosEnriquecidos = (eventos || []).map(enriquecerEvento);
		const oportunidadesEnriquecidas = oportunidadesPendientes.map(enriquecerEvento);

		const resultadoAcumulado = (operaciones || [])
			.filter((operacion) =>
				operacion.status === 'CLOSED' &&
				operacion.pnl_amount !== null
			)
			.reduce((total, operacion) => total + Number(operacion.pnl_amount), 0);

		return json({
			success: true,
			eventos: eventosEnriquecidos,
			oportunidades: oportunidadesEnriquecidas,
			resumen: {
				eventos_registrados: totalEventos || 0,
				entradas_confirmadas: entradasConfirmadas || 0,
				operaciones_realizadas: operaciones?.length || 0,
				resultado_acumulado: resultadoAcumulado
			}
		});
	} catch (error) {
		console.error('[MT5 events]', error);
		return json(
			{ error: 'No se pudieron consultar los eventos MT5.' },
			{ status: 500 }
		);
	}
}


export async function DELETE({ request }) {
	try {
		const authorization = request.headers.get('authorization');

		if (!authorization?.startsWith('Bearer ')) {
			return json({ error: 'No autorizado.' }, { status: 401 });
		}

		const { data: claimsData, error: authError } =
			await supabaseServer.auth.getClaims(authorization.slice(7));

		if (authError || !claimsData?.claims?.sub) {
			return json({ error: 'Sesión no válida.' }, { status: 401 });
		}

		const ownerId = env.TRADING_SIGNAL_OWNER_ID;

		if (!ownerId || claimsData.claims.sub !== ownerId) {
			return json({ error: 'Sin permiso para eliminar estos datos.' }, { status: 403 });
		}

		const body = await request.json();
		const ids = [...new Set(body.ids || [])]
			.filter((id) => typeof id === 'string' && id.length > 0);

		if (!ids.length) {
			return json({ error: 'Selecciona al menos un evento.' }, { status: 400 });
		}

		const { data: vinculadas, error: vinculadasError } = await supabaseServer
			.from('trading_operaciones')
			.select('evento_id')
			.eq('owner_id', ownerId)
			.in('evento_id', ids);

		if (vinculadasError) throw vinculadasError;

		if (vinculadas?.length) {
			return json({
				error: 'No se pueden eliminar eventos vinculados a operaciones. Elimina primero las operaciones correspondientes.'
			}, { status: 409 });
		}

		const { data: existentes, error: existentesError } = await supabaseServer
			.from('trading_eventos')
			.select('id')
			.eq('owner_id', ownerId)
			.in('id', ids);

		if (existentesError) throw existentesError;

		if (!existentes?.length) {
			return json({
				error: 'Los eventos seleccionados ya no existen o no pertenecen a este propietario.',
				coincidentes: 0
			}, { status: 409 });
		}

		const { data, error } = await supabaseServer
			.from('trading_eventos')
			.delete()
			.eq('owner_id', ownerId)
			.in('id', existentes.map((evento) => evento.id))
			.select('id');

		if (error) throw error;

		const eliminados = data?.length || 0;

		if (eliminados !== existentes.length) {
			console.error('[MT5 events DELETE] Diferencia entre encontrados y eliminados:', {
				coincidentes: existentes.length,
				eliminados
			});
			return json({
				error: `Se encontraron ${existentes.length} eventos, pero solo se eliminaron ${eliminados}.`,
				coincidentes: existentes.length,
				eliminados
			}, { status: 409 });
		}

		return json({ success: true, eliminados });
	} catch (error) {
		console.error('[MT5 events DELETE]', error);
		return json({ error: 'No se pudieron eliminar los eventos seleccionados.' }, { status: 500 });
	}
}
