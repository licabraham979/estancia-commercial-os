import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { supabaseServer } from '$lib/server/supabase.js';

const MAX_BODY_SIZE = 64 * 1024;

const ALLOWED_MARKETS = [
	'BTCUSD',
	'US100Cash',
	'GOLD',
	'US30Cash'
];

const TIMEFRAMES = [
	'M1',
	'M5',
	'M15',
	'M30',
	'H4',
	'D1'
];

const EMA_PERIODS = ['20', '50', '100', '200'];

/** @param {unknown} recibido @param {unknown} esperado */
function tokenValido(recibido, esperado) {
	if (
		typeof recibido !== 'string' ||
		typeof esperado !== 'string' ||
		!recibido ||
		!esperado
	) {
		return false;
	}

	const a = Buffer.from(recibido, 'utf8');
	const b = Buffer.from(esperado, 'utf8');

	return a.length === b.length && timingSafeEqual(a, b);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function esObjeto(value) {
	return (
		value !== null &&
		typeof value === 'object' &&
		!Array.isArray(value)
	);
}

/** @param {unknown} value @returns {value is number} */
function esNumero(value) {
	return typeof value === 'number' && Number.isFinite(value);
}

/** @param {unknown} value @returns {value is number} */
/** @param {unknown} value */
function esTiempo(value) {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** @param {unknown} tf @param {string} nombre */
function validarTemporalidad(tf, nombre) {
	if (!esObjeto(tf)) {
		throw new Error(`Temporalidad ${nombre} inválida.`);
	}

	if (tf.complete !== true) {
		throw new Error(`Temporalidad ${nombre} incompleta.`);
	}

	if (!esTiempo(tf.bar_time_ms)) {
		throw new Error(`Hora de vela inválida en ${nombre}.`);
	}

	if (!esNumero(tf.close) || tf.close <= 0) {
		throw new Error(`Precio de cierre inválido en ${nombre}.`);
	}

	if (!esObjeto(tf.ema)) {
		throw new Error(`EMAs inválidas en ${nombre}.`);
	}

	for (const period of EMA_PERIODS) {
		const value = tf.ema[period];

		if (!esNumero(value) || value <= 0) {
			throw new Error(`EMA ${period} inválida en ${nombre}.`);
		}
	}

	if (!esNumero(tf.rsi) || tf.rsi < 0 || tf.rsi > 100) {
		throw new Error(`RSI inválido en ${nombre}.`);
	}

	if (
		!esNumero(tf.rsi_ma) ||
		tf.rsi_ma < 0 ||
		tf.rsi_ma > 100
	) {
		throw new Error(`Media RSI inválida en ${nombre}.`);
	}

	if (!esNumero(tf.rsi_separation) || tf.rsi_separation < 0) {
		throw new Error(`Separación RSI inválida en ${nombre}.`);
	}

	if (typeof tf.rsi_direction !== 'number' || ![-1, 0, 1].includes(tf.rsi_direction)) {
		throw new Error(`Dirección RSI inválida en ${nombre}.`);
	}

	if (typeof tf.trend_state !== 'number' || ![-1, 0, 1].includes(tf.trend_state)) {
		throw new Error(`Tendencia inválida en ${nombre}.`);
	}
}

/** @param {unknown} payload */
function validarSnapshot(payload) {
	if (!esObjeto(payload)) {
		throw new Error('Formato de mensaje inválido.');
	}

	if (
		payload.source !== 'estancia_mt5' ||
		payload.schema_version !== 1
	) {
		throw new Error('Origen o versión del mensaje inválidos.');
	}

	if (
		typeof payload.script_version !== 'string' ||
		payload.script_version.length < 1 ||
		payload.script_version.length > 100
	) {
		throw new Error('Versión del EA inválida.');
	}

	if (typeof payload.market !== 'string' || !ALLOWED_MARKETS.includes(payload.market)) {
		throw new Error('Mercado no autorizado.');
	}

	if (!esTiempo(payload.bar_time_ms)) {
		throw new Error('Hora principal del snapshot inválida.');
	}

	if (!esObjeto(payload.timeframes)) {
		throw new Error('No se recibieron las temporalidades.');
	}

	for (const name of TIMEFRAMES) {
		validarTemporalidad(payload.timeframes[name], name);
	}

	if (!esObjeto(payload.atr_m5) || payload.atr_m5.valid !== true) {
		throw new Error('Contexto ATR M5 inválido.');
	}

	const atr = payload.atr_m5;

	if (
		!esNumero(atr.value) ||
		atr.value <= 0 ||
		!esNumero(atr.average) ||
		atr.average <= 0 ||
		!esNumero(atr.ratio) ||
		atr.ratio <= 0 ||
		typeof atr.state !== 'number' || ![-1, 0, 1, 2].includes(atr.state)
	) {
		throw new Error('Valores ATR M5 inválidos.');
	}

	const m1 = payload.timeframes.M1;

	if (!esObjeto(m1) || m1.bar_time_ms !== payload.bar_time_ms) {
		throw new Error('La hora principal no coincide con el cierre M1.');
	}
}


/** @param {unknown} payload */
function validarEvento(payload) {
	if (!esObjeto(payload)) {
		throw new Error('Formato de evento inválido.');
	}

	if (
		payload.source !== 'estancia_mt5' ||
		payload.message_type !== 'event' ||
		payload.schema_version !== 1
	) {
		throw new Error('Origen, tipo o versión del evento inválidos.');
	}

	if (
		typeof payload.script_version !== 'string' ||
		payload.script_version.length < 1 ||
		payload.script_version.length > 100
	) {
		throw new Error('Versión del EA inválida.');
	}

	if (typeof payload.market !== 'string' || !ALLOWED_MARKETS.includes(payload.market)) {
		throw new Error('Mercado no autorizado.');
	}

	if (
		typeof payload.tv_symbol !== 'string' ||
		payload.tv_symbol.length < 1 ||
		payload.tv_symbol.length > 100
	) {
		throw new Error('Símbolo del evento inválido.');
	}

	if (
		typeof payload.event_id !== 'string' ||
		payload.event_id.length < 1 ||
		payload.event_id.length > 200 ||
		typeof payload.setup_id !== 'string' ||
		payload.setup_id.length < 1 ||
		payload.setup_id.length > 200
	) {
		throw new Error('Identificador del evento o setup inválido.');
	}

	const eventTypes = [
		'ENTRY_SETUP_STARTED',
		'ENTRY_SETUP_CONFIRMED',
		'ENTRY_SETUP_CANCELLED',
		'ENTRY_SETUP_EXPIRED',
		'ENTRY_SETUP_MAX_MOVE'
	];

	if (
		typeof payload.event_type !== 'string' ||
		!eventTypes.includes(payload.event_type) ||
		payload.category !== 'ENTRY'
	) {
		throw new Error('Tipo o categoría del evento inválidos.');
	}

	if (typeof payload.side !== 'string' || !['BUY', 'SELL'].includes(payload.side)) {
		throw new Error('Dirección del evento inválida.');
	}

	if (typeof payload.route !== 'string' || !['TRADITIONAL', 'EARLY'].includes(payload.route)) {
		throw new Error('Ruta del evento inválida.');
	}

	if (
		payload.timing !== 'M1_CLOSE' ||
		payload.chart_timeframe !== 'M1'
	) {
		throw new Error('Temporalidad o momento del evento inválidos.');
	}

	if (
		typeof payload.reason !== 'string' ||
		payload.reason.length < 1 ||
		payload.reason.length > 500
	) {
		throw new Error('Motivo del evento inválido.');
	}

	for (const field of ['previous_state', 'new_state', 'wait_bars']) {
		if (!Number.isSafeInteger(payload[field])) {
			throw new Error(`Campo ${field} inválido.`);
		}
	}

	if (typeof payload.wait_bars !== 'number' || payload.wait_bars < 0) {
		throw new Error('Espera de velas inválida.');
	}

	if (
		!esNumero(payload.event_price) ||
		payload.event_price <= 0 ||
		!esNumero(payload.reference_price) ||
		payload.reference_price <= 0
	) {
		throw new Error('Precios del evento inválidos.');
	}

	if (
		payload.confirmation_price !== null &&
		(!esNumero(payload.confirmation_price) || payload.confirmation_price <= 0)
	) {
		throw new Error('Precio de confirmación inválido.');
	}

	if (!esNumero(payload.move_pct)) {
		throw new Error('Movimiento porcentual inválido.');
	}

	if (typeof payload.preferred_move_reached !== 'boolean') {
		throw new Error('Estado del movimiento preferido inválido.');
	}

	if (!esTiempo(payload.event_time_ms)) {
		throw new Error('Hora del evento inválida.');
	}

	if (
		payload.atr_ratio !== null &&
		(!esNumero(payload.atr_ratio) || payload.atr_ratio <= 0)
	) {
		throw new Error('Relación ATR inválida.');
	}

	if (!esObjeto(payload.context)) {
		throw new Error('Contexto del evento inválido.');
	}

	for (const name of ['M1', 'M5', 'M15', 'M30']) {
		if (!esObjeto(payload.context[name])) {
			throw new Error(`Falta el contexto ${name}.`);
		}
	}
}


/** @param {unknown} payload */
function validarEventoOriginalD1(payload) {
	if (!esObjeto(payload)) {
		throw new Error('Formato de evento D1 inválido.');
	}

	if (
		payload.source !== 'estancia_mt5' ||
		payload.message_type !== 'event' ||
		payload.schema_version !== 1 ||
		payload.engine !== 'ORIGINAL_D1' ||
		payload.strategy_id !== 'EMA_9_20_200_ATR_D1'
	) {
		throw new Error('Origen, motor, estrategia o versión D1 inválidos.');
	}

	if (typeof payload.market !== 'string' || !ALLOWED_MARKETS.includes(payload.market)) {
		throw new Error('Mercado D1 no autorizado.');
	}

	if (
		typeof payload.tv_symbol !== 'string' ||
		payload.tv_symbol.length < 1 ||
		payload.tv_symbol.length > 100
	) {
		throw new Error('Símbolo D1 inválido.');
	}

	for (const field of ['event_id', 'setup_id']) {
		if (
			typeof payload[field] !== 'string' ||
			payload[field].length < 1 ||
			payload[field].length > 200
		) {
			throw new Error(`Identificador D1 ${field} inválido.`);
		}
	}

	const isEntry = payload.event_type === 'ORIGINAL_D1_ENTRY_SIGNAL';
	const isContext = payload.event_type === 'ORIGINAL_D1_CROSS_ALERT';

	if (
		(!isEntry && !isContext) ||
		payload.category !== (isEntry ? 'ENTRY' : 'CONTEXT')
	) {
		throw new Error('Tipo o categoría del evento D1 inválidos.');
	}

	if (
		typeof payload.side !== 'string' ||
		!['BUY', 'SELL'].includes(payload.side)
	) {
		throw new Error('Dirección del evento D1 inválida.');
	}

	if (
		payload.route !== null ||
		payload.timing !== 'D1_CLOSE' ||
		payload.chart_timeframe !== 'D1'
	) {
		throw new Error('Ruta o temporalidad del evento D1 inválidas.');
	}

	if (
		typeof payload.reason !== 'string' ||
		payload.reason !== 'D1_CLOSED_EMA9_EMA20_CROSS'
	) {
		throw new Error('Motivo del evento D1 inválido.');
	}

	if (
		!esTiempo(payload.event_time_ms) ||
		!esNumero(payload.event_price) ||
		payload.event_price <= 0 ||
		!esNumero(payload.reference_price) ||
		payload.reference_price !== payload.event_price ||
		payload.confirmation_price !== null
	) {
		throw new Error('Precio u hora del evento D1 inválidos.');
	}

	if (
		!esNumero(payload.atr14) ||
		payload.atr14 <= 0 ||
		payload.atr_multiplier !== 1.6 ||
		payload.stop_fixed !== true
	) {
		throw new Error('Parámetros ATR o stop fijo D1 inválidos.');
	}

	if (isEntry) {
		if (
			!esNumero(payload.stop_loss) ||
			payload.stop_loss <= 0 ||
			(payload.side === 'BUY' && payload.stop_loss >= payload.event_price) ||
			(payload.side === 'SELL' && payload.stop_loss <= payload.event_price)
		) {
			throw new Error('Stop loss de entrada D1 inválido.');
		}
	} else if (payload.stop_loss !== null) {
		throw new Error('La alerta de contexto D1 no debe tener stop loss.');
	}

	if (!esObjeto(payload.context) || !esObjeto(payload.context.D1)) {
		throw new Error('Falta el contexto D1.');
	}

	const d1 = payload.context.D1;

	for (const field of ['close', 'ema9', 'ema20', 'ema200', 'atr14']) {
		if (!esNumero(d1[field]) || d1[field] <= 0) {
			throw new Error(`Valor ${field} inválido en contexto D1.`);
		}
	}

	if (
		d1.close !== payload.event_price ||
		d1.atr14 !== payload.atr14
	) {
		throw new Error('El contexto D1 no coincide con los valores del evento.');
	}
}


/** @param {unknown} payload */
function validarEventoPruebaEA(payload) {
	if (
		!esObjeto(payload) ||
		payload.source !== 'estancia_mt5' ||
		payload.message_type !== 'event' ||
		payload.schema_version !== 1 ||
		payload.engine !== 'EA_DIAGNOSTIC' ||
		payload.event_type !== 'EA_CONNECTION_TEST' ||
		payload.category !== 'TEST' ||
		payload.side !== null ||
		payload.route !== null ||
		payload.timing !== 'DAILY_CHECK' ||
		payload.chart_timeframe !== null ||
		payload.reason !== 'DAILY_CONNECTION_CHECK'
	) {
		throw new Error('Evento de prueba EA inválido.');
	}

	for (const field of ['script_version', 'market', 'tv_symbol', 'event_id', 'setup_id']) {
		if (typeof payload[field] !== 'string' || !payload[field].length || payload[field].length > 200) {
			throw new Error(`Campo ${field} inválido en prueba EA.`);
		}
	}

	if (
		typeof payload.market !== 'string' ||
		!ALLOWED_MARKETS.includes(payload.market) ||
		!esTiempo(payload.event_time_ms)
	) {
		throw new Error('Mercado u hora inválidos en prueba EA.');
	}
}

export async function POST({ request, params }) {
	const requestId = randomUUID();
	const requestStartedAt = Date.now();
	let requestMarket = 'unknown';

	/**
	 * @param {Parameters<typeof supabaseServer.rpc>[0]} nombre
	 * @param {Parameters<typeof supabaseServer.rpc>[1]} parametros
	 */
	const medirRpc = async (nombre, parametros) => {
		const inicio = Date.now();

		console.info('[MT5][TRACE] RPC inicio:', {
			request_id: requestId,
			market: requestMarket,
			rpc: nombre
		});

		try {
			const resultado = await supabaseServer.rpc(nombre, parametros);

			console.info('[MT5][TRACE] RPC fin:', {
				request_id: requestId,
				market: requestMarket,
				rpc: nombre,
				duration_ms: Date.now() - inicio,
				error: resultado?.error
					? {
						message: resultado.error.message,
						code: resultado.error.code
					}
					: null
			});

			return resultado;
		} catch (error) {
			console.error('[MT5][TRACE] RPC excepción:', {
				request_id: requestId,
				market: requestMarket,
				rpc: nombre,
				duration_ms: Date.now() - inicio,
				error: error instanceof Error ? error.message : String(error)
			});

			throw error;
		}
	};

	try {
		const expectedToken = env.MT5_WEBHOOK_TOKEN;
		const ownerId = env.TRADING_SIGNAL_OWNER_ID;

		if (!expectedToken || !ownerId) {
			console.error('MT5: faltan variables privadas.');
			return json(
				{ error: 'Receptor MT5 no configurado.' },
				{ status: 500 }
			);
		}

		if (!tokenValido(params.token, expectedToken)) {
			return json(
				{ error: 'No autorizado.' },
				{ status: 401 }
			);
		}

		if (
			!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ownerId)
		) {
			console.error('MT5: owner_id inválido.');
			return json(
				{ error: 'Configuración de propietario inválida.' },
				{ status: 500 }
			);
		}

		const rawBody = await request.text();

		if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_SIZE) {
			return json(
				{ error: 'El mensaje supera el tamaño permitido.' },
				{ status: 413 }
			);
		}

		let payload;

		try {
			payload = JSON.parse(rawBody);
		} catch {
			return json(
				{ error: 'El mensaje no contiene JSON válido.' },
				{ status: 400 }
			);
		}


		if (esObjeto(payload) && payload.message_type === 'event') {
			try {
				if (payload.engine === 'ORIGINAL_D1') {
					validarEventoOriginalD1(payload);
				} else if (payload.event_type === 'EA_CONNECTION_TEST') {
					validarEventoPruebaEA(payload);
				} else {
					validarEvento(payload);
				}
			} catch (error) {
				return json(
					{
						error: error instanceof Error
							? error.message
							: 'Evento inválido.'
					},
					{ status: 400 }
				);
			}

			const evento = {
				owner_id: ownerId,
				lote_id: null,
				event_id: payload.event_id,
				category: payload.category,
				market: payload.market,
				tv_symbol: payload.tv_symbol,
				event_type: payload.event_type,
				side: payload.side,
				route: payload.route,
				timing: payload.timing,
				event_price: payload.event_price,
				reference_price: payload.reference_price,
				confirmation_price: payload.confirmation_price,
				atr_ratio: payload.atr_ratio,
				event_time_ms: payload.event_time_ms,
				chart_timeframe: payload.chart_timeframe,
				raw_event: payload
			};

			const { data, error: eventoError } = await supabaseServer
				.from('trading_eventos')
				.upsert(evento, {
					onConflict: 'owner_id,event_id',
					ignoreDuplicates: true
				})
				.select('id');

			if (eventoError) {
				console.error('MT5: error guardando evento:', eventoError);
				return json(
					{ error: 'No se pudo guardar el evento.' },
					{ status: 500 }
				);
			}

			const eventoNuevo = data?.length > 0;

			return json({
				success: true,
				duplicate: !eventoNuevo,
				evento_id: eventoNuevo ? data[0].id : null,
				event_id: payload.event_id,
				market: payload.market,
				event_type: payload.event_type
			});
		}

		try {
			validarSnapshot(payload);

		} catch (error) {
			return json(
				{
					error: error instanceof Error
						? error.message
						: 'Snapshot inválido.'
				},
				{ status: 400 }
			);
		}

		requestMarket = payload.market;

		console.info('[MT5][TRACE] Snapshot recibido:', {
			request_id: requestId,
			market: payload.market,
			bar_time_ms: payload.bar_time_ms,
			timestamp: new Date().toISOString()
		});

		const sourceKey = `${payload.market}:${payload.bar_time_ms}`;

		let lote = null;
		let snapshotDuplicado = false;

		const inicioInsertSnapshot = Date.now();

		const { data: loteNuevo, error: loteError } = await supabaseServer
			.from('trading_lotes')
			.insert({
				owner_id: ownerId,
				source: 'estancia_mt5',
				source_key: sourceKey,
				schema_version: 1,
				script_version: payload.script_version,
				chart_timeframe: 'M1',
				bar_time_ms: payload.bar_time_ms,
				summary: `Snapshot MT5 ${payload.market}`,
				raw_payload: payload
			})
			.select('id')
			.single();

		console.info('[MT5][TRACE] Inserción snapshot finalizada:', {
			request_id: requestId,
			market: payload.market,
			bar_time_ms: payload.bar_time_ms,
			duration_ms: Date.now() - inicioInsertSnapshot,
			error_code: loteError?.code ?? null
		});

		if (loteError) {
			// Un reintento de la misma vela puede chocar con el índice único.
			if (loteError.code === '23505') {
				const { data: existente, error: consultaError } =
					await supabaseServer
						.from('trading_lotes')
						.select('id')
						.eq('owner_id', ownerId)
						.eq('source', 'estancia_mt5')
						.eq('source_key', sourceKey)
						.maybeSingle();

				if (!consultaError && existente) {
					lote = existente;
					snapshotDuplicado = true;

					console.warn('[MT5] Snapshot duplicado recuperado:', {
						market: payload.market,
						bar_time_ms: payload.bar_time_ms,
						source_key: sourceKey,
						lote_id: existente.id
					});
				}
			}

			if (!lote) {
				console.error('MT5: error guardando snapshot:', loteError);

				return json(
					{ error: 'No se pudo guardar el snapshot.' },
					{ status: 500 }
				);
			}
		} else {
			lote = loteNuevo;
		}

		let tradingZone = null;
		let tradingNiveles = null;
		let tradingZoneV2 = null;
		/** @type {Record<string, unknown>} */
		let tradingZoneV2MT = {};
		const etapasPendientes = [];

		// Los niveles se refrescan con M1 completa, independientemente del ATR.
		if (payload.timeframes?.M1?.complete === true) {
			const { data: nivelesData, error: nivelesError } =
				await medirRpc(
					'refrescar_trading_niveles_ciclo_v2',
					{
						p_owner_id: ownerId,
						p_bar_time_ms: payload.bar_time_ms
					}
				);

			if (nivelesError) {
				console.error(
					'MT5: error refrescando niveles tradicionales:',
					nivelesError
				);
				etapasPendientes.push('trading_niveles');
			} else {
				tradingNiveles = nivelesData;

				if (
					!['REFRESHED', 'ALREADY_REFRESHED',
						'WAITING_FOR_MARKETS'].includes(nivelesData?.status)
				) {
					etapasPendientes.push('trading_niveles');
				}
			}

			// Las evaluaciones tradicionales y V2 requieren ATR M5 válido.
			if (payload.atr_m5?.valid === true) {
				const { data, error } = await medirRpc(
					'actualizar_tradingzone_automatico',
				{
					p_owner_id: ownerId,
					p_mercado: payload.market,
					p_bar_time_ms: payload.bar_time_ms
				}
			);

			if (error) {
				console.error(
					'MT5: error actualizando TradingZone:',
					error
				);
				etapasPendientes.push('tradingzone');
			} else {
				tradingZone = data;

				if (data?.motivo === 'ACTUALIZACION_EN_CURSO') {
					console.warn('[MT5] TradingZone bloqueado por concurrencia:', {
						market: payload.market,
						bar_time_ms: payload.bar_time_ms,
						motivo: data.motivo,
						actualizada: data.actualizada,
						duplicate: snapshotDuplicado
					});
				}

				const actualizacionAceptada =
					data?.actualizada === true ||
					data?.motivo === 'VELA_YA_EVALUADA';

				if (!actualizacionAceptada) {
					etapasPendientes.push('tradingzone');
				}

				// Solicitud auxiliar: opiniones sobre la vela M5 exacta de MT5.
				// No bloquea ni modifica el procesamiento principal.
				if (actualizacionAceptada) {
					const m5 = payload.timeframes?.M5;

					if (m5?.complete === true && esTiempo(payload.bar_time_ms)) {
						try {
							const { data: evaluacionM5, error: consultaM5Error } =
								await supabaseServer
									.from('tradingzone_evaluaciones')
									.select('bar_time_ms')
									.eq('owner_id', ownerId)
									.eq('mercado', payload.market)
									.eq('timeframe', 'M5')
									.eq('bar_time_ms', payload.bar_time_ms)
									.maybeSingle();

							if (consultaM5Error) {
								console.error(
									'[MT5] No se pudo verificar la evaluación M5 auxiliar:',
									consultaM5Error
								);
							} else if (evaluacionM5) {
								const { data: estadoCola, error: estadoColaError } =
									await medirRpc(
										'consultar_estado_tradingzone_pendiente',
										{
											p_owner_id: ownerId,
											p_mercado: payload.market
										}
									);

								if (estadoColaError) {
									console.error('[MT5] No se pudo consultar el estado de la cola auxiliar:', estadoColaError);
									throw estadoColaError;
								}
								const barSolicitada = Number(payload.bar_time_ms);
								const barProcesada = Number(estadoCola?.processed_bar_time_ms || 0);
								const barSolicitadaCola = Number(estadoCola?.requested_bar_time_ms || 0);
								const barReclamada = Number(estadoCola?.claimed_bar_time_ms || 0);
								const pendientes = estadoCola?.motivos_pendientes || [];
								const reclamados = estadoCola?.motivos_reclamados || [];
								const motivoAuxiliar = 'ACTUALIZACION_OPINIONES';

								const yaCompletada =
									estadoCola?.estado === 'COMPLETED' &&
									barProcesada >= barSolicitada;

								const yaPendiente =
									estadoCola?.estado === 'PENDING' &&
									barSolicitadaCola >= barSolicitada &&
									pendientes.includes(motivoAuxiliar);

								const yaEnProceso =
									estadoCola?.estado === 'PROCESSING' && (
										(barReclamada >= barSolicitada && reclamados.includes(motivoAuxiliar)) ||
										(barSolicitadaCola >= barSolicitada && pendientes.includes(motivoAuxiliar))
									);

								if (yaCompletada || yaPendiente || yaEnProceso) {
									console.info('[MT5] Solicitud auxiliar omitida: vela ya cubierta por la cola.', {
										market: payload.market,
										m5_bar_time_ms: barSolicitada,
										estado: estadoCola?.estado,
										processed_bar_time_ms: barProcesada,
										requested_bar_time_ms: barSolicitadaCola
									});
								} else {
									const { data: solicitudAuxiliar, error: auxiliarError } =
										await medirRpc(
											'registrar_tradingzone_pendiente',
											{
												p_owner_id: ownerId,
												p_mercado: payload.market,
												p_bar_time_ms: payload.bar_time_ms,
												p_motivo: motivoAuxiliar
											}
										);

									if (auxiliarError) {
										console.error('[MT5] Error registrando opiniones auxiliares:', auxiliarError);
									} else {
										console.info('[MT5] Solicitud auxiliar registrada:', {
											market: payload.market,
											evaluation_bar_time_ms: payload.bar_time_ms,
											solicitud: solicitudAuxiliar
										});
									}
								}
							} else {
								console.warn(
									'[MT5] No existe evaluación M5 exacta; se omite solicitud auxiliar:',
									{
										market: payload.market,
										evaluation_bar_time_ms: payload.bar_time_ms
									}
								);
							}
						} catch (errorAuxiliar) {
							console.error(
								'[MT5] Excepción registrando opiniones auxiliares:',
								errorAuxiliar
							);
						}
					}
				}
			}

			// Detector estructural V2: no modifica señales ni entradas.
			try {
				const { data: dataV2, error: errorV2 } =
					await medirRpc(
						'procesar_tradingzone_estructura_v2',
						{
							p_owner_id: ownerId,
							p_market: payload.market,
							p_bar_time_ms: payload.bar_time_ms
						}
					);

				if (errorV2) {
					console.error(
						'MT5: error procesando TradingZone V2:',
						errorV2
					);
					etapasPendientes.push('tradingzone_v2_m1');
				} else {
					tradingZoneV2 = dataV2;

					const estadosV2Aceptados = [
						'PROCESSED',
						'ALREADY_PROCESSED',
						'WAITING_FOR_DATA'
					];

					if (
						!estadosV2Aceptados.includes(dataV2?.status)
					) {
						etapasPendientes.push('tradingzone_v2_m1');
					}
				}
			} catch (errorV2) {
				console.error(
					'MT5: excepción procesando TradingZone V2:',
					errorV2
				);
				etapasPendientes.push('tradingzone_v2_m1');
			}

			// Estructuras independientes M15, M30 y H4.
			for (const timeframe of ['M15', 'M30', 'H4']) {
				const tf = payload.timeframes?.[timeframe];

				if (
					tf?.complete !== true ||
					![tf.open, tf.high, tf.low, tf.close].every(
						value => value !== null &&
							value !== undefined &&
							Number.isFinite(Number(value))
					)
				) {
					continue;
				}

				try {
					const { data, error } = await medirRpc(
						'procesar_tradingzone_estructura_v2_mt',
						{
							p_owner_id: ownerId,
							p_market: payload.market,
							p_timeframe: timeframe,
							p_bar_time_ms: payload.bar_time_ms
						}
					);

					if (error) {
						console.error(
							`MT5: error procesando TradingZone V2 ${timeframe}:`,
							error
						);
						etapasPendientes.push(`tradingzone_v2_${timeframe.toLowerCase()}`);
					} else {
						tradingZoneV2MT[timeframe] = data;

						const estadosMTAceptados = [
							'PROCESSED',
							'WAITING_FOR_DATA',
							'WAITING_FOR_HISTORY'
						];

						if (
							!estadosMTAceptados.includes(data?.status)
						) {
							etapasPendientes.push(`tradingzone_v2_${timeframe.toLowerCase()}`);
						}
					}
				} catch (error) {
					console.error(
						`MT5: excepción procesando TradingZone V2 ${timeframe}:`,
						error
					);
					etapasPendientes.push(`tradingzone_v2_${timeframe.toLowerCase()}`);
				}
			}
			}
		}

		const etapasRegistradas = [];

		for (const etapa of [...new Set(etapasPendientes)]) {
			const { data: registro, error: errorRegistro } = await medirRpc(
				'registrar_trading_lote_etapa',
				{
					p_lote_id: lote.id,
					p_owner_id: ownerId,
					p_market: payload.market,
					p_bar_time_ms: payload.bar_time_ms,
					p_etapa: etapa
				}
			);

			if (errorRegistro || registro?.success !== true) {
				console.error('[MT5] No se pudo registrar una etapa pendiente:', {
					request_id: requestId,
					lote_id: lote.id,
					etapa,
					error: errorRegistro?.message || registro?.reason || 'Respuesta inválida'
				});

				return json(
					{
						success: false,
						error: 'No se pudieron registrar todas las etapas pendientes.',
						lote_id: lote.id,
						market: payload.market,
						bar_time_ms: payload.bar_time_ms,
						pending_stages: etapasPendientes,
						registered_stages: etapasRegistradas
					},
					{ status: 500 }
				);
			}

			etapasRegistradas.push(etapa);
		}

		if (etapasRegistradas.length > 0) {
			console.info('[MT5] Etapas registradas en cola persistente:', {
				request_id: requestId,
				lote_id: lote.id,
				market: payload.market,
				bar_time_ms: payload.bar_time_ms,
				stages: etapasRegistradas
			});
		}

		console.info('[MT5][TRACE] Respuesta final:', {
			request_id: requestId,
			market: payload.market,
			bar_time_ms: payload.bar_time_ms,
			http_status: 200,
			duplicate: snapshotDuplicado,
			duration_ms: Date.now() - requestStartedAt
		});

		return json({
			success: true,
			duplicate: snapshotDuplicado,
			lote_id: lote.id,
			market: payload.market,
			bar_time_ms: payload.bar_time_ms,
			trading_niveles: tradingNiveles,
			tradingzone: tradingZone,
			tradingzone_v2: tradingZoneV2,
			tradingzone_v2_multitimeframe: tradingZoneV2MT
		});

	} catch (error) {
		console.error('[MT5][TRACE] Error inesperado:', {
			request_id: requestId,
			market: requestMarket,
			duration_ms: Date.now() - requestStartedAt,
			error: error instanceof Error ? error.message : String(error)
		});

		console.error('MT5: error inesperado:', error);

		return json(
			{ error: 'No se pudo procesar el snapshot.' },
			{ status: 500 }
		);
	}
}
