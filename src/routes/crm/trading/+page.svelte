<script>
	import { onMount } from 'svelte';
	import { supabase } from '$lib/supabase/client';

	const mercados = [
		{ market: 'US30Cash', nombre: 'US30', simbolo: 'CAPITALCOM:US30', descripcion: 'Dow Jones', inicial: '30', color: 'blue' },
		{ market: 'US100Cash', nombre: 'US100', simbolo: 'SKILLING:US100', descripcion: 'Nasdaq 100', inicial: '100', color: 'purple' },
		{ market: 'GOLD', nombre: 'ORO', simbolo: 'OANDA:XAUUSD', descripcion: 'Gold / USD', inicial: 'Au', color: 'gold' },
		{ market: 'BTCUSD', nombre: 'BITCOIN', simbolo: 'CRYPTO:BTCUSD', descripcion: 'Bitcoin / USD', inicial: '₿', color: 'orange' }
	];

	/** @type {Array<{market: string, snapshot: any}>} */
	let snapshots = $state([]);
	let mercadoSeleccionado = $state('BTCUSD');
	let temporalidadSeleccionada = $state('M1');
	let cargandoSnapshots = $state(false);
	let errorSnapshots = $state('');

	let ahora = $state(Date.now());
	let desfaseServidorMs = $derived(calcularDesfaseServidorMs());
	let estadosMercados = $derived(
		mercados.map((mercado) => calcularEstadoMercado(mercado.market))
	);
	/** @type {Array<any>} */
	let eventos = $state([]);
	/** @type {Array<any>} */
	let oportunidades = $state([]);
	/** @type {Array<any>} */
	let evaluacionesTradingZone = $state([]);
	let errorTradingZone = $state('');
	/** @type {Array<any>} */
	let oportunidadesAutonomas = $state([]);
	let errorOportunidadesAutonomas = $state('');
	let cargandoOportunidadesAutonomas = false;

	let resumenEventos = $state({ eventos_registrados: 0, entradas_confirmadas: 0, operaciones_realizadas: 0, resultado_acumulado: 0 });
	let cargandoEventos = $state(false);
	let errorEventos = $state('');
	let mensajeEventos = $state('');

	/** Estado independiente del motor ORIGINAL_D1_EARLY. */
	/** @type {Record<string, any>[]} */
	let alertasOriginalD1Early = $state([]);
	/** @type {Record<string, any>[]} */
	let historialOriginalD1Early = $state([]);
	let resumenOriginalD1Early = $state({
		total: 0,
		approaching: 0,
		cross_provisional: 0,
		cross_discarded: 0,
		confirmed: 0,
		expired: 0
	});
	let cargandoOriginalD1Early = $state(false);
	let errorOriginalD1Early = $state('');
	/** @type {string[]} */
	let oportunidadesEarlyOcultas = $state([]);
	let mostrarOcultasEarly = $state(false);
	let mostrarAuditoriaEarly = $state(false);
	/** @type {string[]} */
	let seleccionEarly = $state([]);
	/** @type {Array<any>} */
	let operaciones = $state([]);
	let cargandoOperaciones = $state(false);
	let errorOperaciones = $state('');
	let mensajeOperaciones = $state('');
	let nuevoMercado = $state('GOLD');
	let nuevoLado = $state('BUY');
	let nuevoPrecio = $state('');
	let nuevoComentario = $state('');
	/** @type {Record<string, string>} */
	let preciosSalida = $state({});
	/** @type {string[]} */
	let seleccionEventos = $state([]);
	/** @type {string[]} */
	let seleccionOperaciones = $state([]);
	let mostrarAuditoriaTradingZone = $state(false);
	/** @type {string[]} */
	let oportunidadesOcultas = $state([]);
	let mostrarOcultasTradingZone = $state(false);
	/** @type {string[]} */
	let seleccionOportunidadesTradingZone = $state([]);

	/** @param {string | null | undefined} side */
	function etiquetaLadoEarly(side) {
		if (side === 'BUY') return 'COMPRA';
		if (side === 'SELL') return 'VENTA';
		return side || 'DIRECCIÓN NO DISPONIBLE';
	}

	/** @param {string} status @param {string | null | undefined} side @param {string} [reason] */
	function etiquetaEstadoEarly(status, side, reason = '') {
		const lado = etiquetaLadoEarly(side);
		switch (status) {
			case 'APPROACHING':
				return `APROXIMANDO CRUCE · ${lado} FAVORABLE`;
			case 'CROSS_PROVISIONAL':
				return `CRUCE PROVISIONAL · ${lado} FAVORABLE`;
			case 'CONFIRMED':
				return `CRUCE CONFIRMADO · ${lado}`;
			case 'EXPIRED':
				if (reason === 'APPROACHING_CONDITION_LOST') return 'NO LLEGÓ AL CRUCE';
				if (reason === 'EXPIRED_BY_COUNTER_SIGNAL') return 'CANCELADA POR SEÑAL CONTRARIA';
				return 'OPORTUNIDAD FINALIZADA';
			default:
				return status || 'ESTADO NO DISPONIBLE';
		}
	}

	/** @param {string} reason */
	function etiquetaMotivoEarly(reason) {
		/** @type {Record<string, string>} */
		const motivos = {
			EMA_DISTANCE_CONTRACTING: 'Distancia entre medias en contracción',
			APPROACHING_CONDITION_LOST: 'No llegó al cruce: perdió la condición de aproximación',
			EXPIRED_BY_COUNTER_SIGNAL: 'Cancelada por señal contraria',
			HTTP_TEST_FROM_MT5: 'Prueba HTTP enviada desde MT5',
			HTTP_CONNECTIVITY_TEST: 'Prueba de conectividad HTTP'
		};
		return motivos[reason] || reason;
	}

	/** @param {string} id @param {boolean} seleccionada */
	function seleccionarOportunidadTradingZone(id, seleccionada) {
		seleccionOportunidadesTradingZone = seleccionada
			? [...new Set([...seleccionOportunidadesTradingZone, id])]
			: seleccionOportunidadesTradingZone.filter((item) => item !== id);
	}

	function ocultarSeleccionadasTradingZone() {
		for (const id of seleccionOportunidadesTradingZone) {
			ocultarOportunidadTradingZone(id);
		}
		seleccionOportunidadesTradingZone = [];
	}

	let pestanaTrading = $state('oportunidades');

	let workerEnCurso = $state(false);
	let workerError = $state('');
	/** @type {{ reclamadas: number, completadas: number, reintentadas: number, dead: number, pendientes_confirmacion: number, tiempo_ms: number, limite_tiempo_alcanzado: boolean } | null} */
	let workerResumen = $state(null);


	let snapshotActual = $derived(
		snapshots.find((item) => item.market === mercadoSeleccionado)?.snapshot ?? null
	);
	let datosTF = $derived(
		snapshotActual?.timeframes?.[temporalidadSeleccionada] ?? null
	);

	let continuidadTF = $derived(
		snapshotActual?.continuidad?.[temporalidadSeleccionada] ?? null
	);

	let rendimiento = $derived(calcularRendimiento());

	/** @returns {{ positivas: number, negativas: number, be: number, tasa: number | null }} */
	function calcularRendimiento() {
		const resultado = { positivas: 0, negativas: 0, be: 0, tasa: /** @type {number | null} */ (null) };
		for (const op of operaciones) {
			if (op.status !== 'CLOSED') continue;
			const entrada = Number(op.entry_price);
			const salida = Number(op.exit_price);
			if (!Number.isFinite(entrada) || !Number.isFinite(salida)) continue;
			if (entrada === salida) {
				resultado.be++;
			} else if (
				(op.side === 'BUY' && salida > entrada) ||
				(op.side === 'SELL' && salida < entrada)
			) {
				resultado.positivas++;
			} else {
				resultado.negativas++;
			}
		}
		const evaluadas = resultado.positivas + resultado.negativas;
		resultado.tasa = evaluadas
			? (resultado.positivas / evaluadas) * 100
			: null;
		return resultado;
	}

	onMount(() => {
		try {
			const guardadas = JSON.parse(localStorage.getItem('tradingzone_oportunidades_ocultas') || '[]');
			oportunidadesOcultas = Array.isArray(guardadas) ? guardadas : [];
		} catch {
			oportunidadesOcultas = [];
		}
		actualizarTodo();
		const intervalo = setInterval(() => {
			ahora = Date.now();
			if (!document.hidden) void actualizarFuentes();
		}, 60000);
		return () => clearInterval(intervalo);
	});

	/** @param {string} id */
	function ocultarOportunidadTradingZone(id) {
		if (!oportunidadesOcultas.includes(id)) {
			oportunidadesOcultas = [...oportunidadesOcultas, id];
			localStorage.setItem('tradingzone_oportunidades_ocultas', JSON.stringify(oportunidadesOcultas));
		}
	}

	/** @param {string} id */
	function restaurarOportunidadTradingZone(id) {
		oportunidadesOcultas = oportunidadesOcultas.filter((item) => item !== id);
		localStorage.setItem('tradingzone_oportunidades_ocultas', JSON.stringify(oportunidadesOcultas));
	}

	/** @param {string} id @param {boolean} seleccionada */
	function seleccionarEarly(id, seleccionada) {
		seleccionEarly = seleccionada
			? [...new Set([...seleccionEarly, id])]
			: seleccionEarly.filter((item) => item !== id);
	}

	function ocultarSeleccionadasEarly() {
		oportunidadesEarlyOcultas = [...new Set([...oportunidadesEarlyOcultas, ...seleccionEarly])];
		localStorage.setItem('original_d1_early_ocultas', JSON.stringify(oportunidadesEarlyOcultas));
		seleccionEarly = [];
	}

	/** @param {string} id */
	function restaurarEarly(id) {
		oportunidadesEarlyOcultas = oportunidadesEarlyOcultas.filter((item) => item !== id);
		localStorage.setItem('original_d1_early_ocultas', JSON.stringify(oportunidadesEarlyOcultas));
	}

	onMount(() => {
		try {
			const guardadas = JSON.parse(localStorage.getItem('original_d1_early_ocultas') || '[]');
			oportunidadesEarlyOcultas = Array.isArray(guardadas) ? guardadas : [];
		} catch {
			oportunidadesEarlyOcultas = [];
		}
	});

	/** @type {Promise<void> | null} */
	let actualizacionFuentesEnCurso = null;

	async function actualizarFuentes() {
		if (actualizacionFuentesEnCurso) {
			return actualizacionFuentesEnCurso;
		}

		const tarea = Promise.all([
			cargarSnapshots(),
			cargarEventos(),
			cargarEvaluacionesTradingZone(),
			cargarOportunidadesAutonomas(),
			cargarOriginalD1Early()
		]).then(() => {});

		actualizacionFuentesEnCurso = tarea;

		try {
			await tarea;
		} finally {
			if (actualizacionFuentesEnCurso === tarea) {
				actualizacionFuentesEnCurso = null;
			}
		}
	}

	async function actualizarTodo() {
		await Promise.all([actualizarFuentes(), cargarOperaciones()]);
	}

	async function cargarSnapshots() {
		cargandoSnapshots = true;
		errorSnapshots = '';

		try {
			const { data: { session } } = await supabase.auth.getSession();

			if (!session?.access_token) {
				throw new Error('No se encontró una sesión activa.');
			}

			const response = await fetch('/api/mt5/snapshots', {
				headers: { Authorization: `Bearer ${session.access_token}` }
			});

			const resultado = await response.json();

			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudieron cargar los datos MT5.');
			}

			snapshots = resultado.snapshots || [];
		} catch (error) {
			errorSnapshots = error instanceof Error
				? error.message
				: 'Error de conexión.';
		} finally {
			cargandoSnapshots = false;
		}
	}

	async function cargarEventos() {
		cargandoEventos = true;
		errorEventos = '';
		try {
			const { data: { session } } = await supabase.auth.getSession();
			if (!session?.access_token) throw new Error('No se encontró una sesión activa.');
			const response = await fetch('/api/mt5/events', {
				headers: { Authorization: `Bearer ${session.access_token}` }
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudieron cargar los eventos MT5.');
			}
			eventos = resultado.eventos || [];
			oportunidades = resultado.oportunidades || [];
			const idsDisponibles = new Set(eventos.filter((evento) => !evento.operacion_vinculada).map((evento) => evento.id));
			seleccionEventos = seleccionEventos.filter((id) => idsDisponibles.has(id));
			resumenEventos = resultado.resumen || resumenEventos;
		} catch (error) {
			errorEventos = error instanceof Error ? error.message : 'Error de conexión.';
		} finally {
			cargandoEventos = false;
		}
	}


	async function cargarOriginalD1Early() {
		if (cargandoOriginalD1Early) return;

		cargandoOriginalD1Early = true;
		errorOriginalD1Early = '';

		try {
			const response = await fetch('/api/mt5/original-d1-early', {
				headers: {
					Authorization: `Bearer ${await tokenActual()}`
				}
			});

			const resultado = await response.json();

			if (!response.ok || !resultado.success) {
				throw new Error(
					resultado.error || 'No se pudieron cargar los avisos ORIGINAL D1 EARLY.'
				);
			}

			alertasOriginalD1Early = resultado.alertas || [];
			historialOriginalD1Early = resultado.historial || [];
			resumenOriginalD1Early = resultado.resumen || resumenOriginalD1Early;
		} catch (error) {
			errorOriginalD1Early = error instanceof Error
				? error.message
				: 'Error de conexión con ORIGINAL D1 EARLY.';
		} finally {
			cargandoOriginalD1Early = false;
		}
	}


	async function cargarEvaluacionesTradingZone() {
		errorTradingZone = '';
		try {
			const response = await fetch('/api/tradingzone/evaluaciones', {
				headers: { Authorization: `Bearer ${await tokenActual()}` }
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudieron cargar las evaluaciones TradingZone.');
			}
			evaluacionesTradingZone = resultado.evaluaciones || [];
		} catch (error) {
			errorTradingZone = error instanceof Error ? error.message : 'Error de conexión TradingZone.';
		}
	}

	async function cargarOportunidadesAutonomas() {
		if (cargandoOportunidadesAutonomas) return;
		cargandoOportunidadesAutonomas = true;
		errorOportunidadesAutonomas = '';
		try {
			const response = await fetch('/api/tradingzone/oportunidades', {
				headers: { Authorization: `Bearer ${await tokenActual()}` }
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudieron cargar las oportunidades autónomas.');
			}
			oportunidadesAutonomas = resultado.oportunidades || [];
		} catch (error) {
			errorOportunidadesAutonomas = error instanceof Error
				? error.message
				: 'Error de conexión con las oportunidades autónomas.';
		} finally {
			cargandoOportunidadesAutonomas = false;
		}
	}

	/** @param {any} evento */

	function evaluarTradingZone(evento) {
		const evaluacion = evaluacionesTradingZone.find(
			(item) => item.mercado === evento.market
		);

		if (!evaluacion) {
			return {
				titulo: 'ESPERAR',
				clase: 'mixed',
				detalle: errorTradingZone || 'No hay una evaluación TradingZone disponible para este mercado.',
				evaluacion: null,
				niveles: null
			};
		}

		const ctx = evaluacion.contexto || {};
		/** @param {'superior' | 'inferior'} lado */
		const nivel = (lado) => ({
			min: evaluacion[`zona_${lado}_min`],
			max: evaluacion[`zona_${lado}_max`],
			tipo: evaluacion[`zona_${lado}_tipo`],
			estado: ctx[`${lado}_estado`] || 'SIN DATO',
			funcion: ctx[`${lado}_funcion_actual`] || evaluacion[`zona_${lado}_tipo`],
			distancia: evaluacion[`distancia_zona_${lado}_atr`],
			estructura: evaluacion.niveles_estructura?.[lado] || null
		});

		/** @type {any} */
		const niveles = {
			superior: nivel('superior'),
			inferior: nivel('inferior'),
			rotoSuperior: ctx.nivel_roto_superior || null,
			rotoInferior: ctx.nivel_roto_inferior || null
		};

		// Lectura estructural V2: independiente del motor tradicional.
		const precioReferencia = Number(evento.event_price);
		/** @type {any[]} */
		const estructurasV2 = evaluacion.estructuras_v2 || [];

		/** @param {string} role */
		const prepararEstructuraV2 = (role) => {
			if (!Number.isFinite(precioReferencia)) return null;

			return estructurasV2
				.filter((e) => e.level_role === role && e.structure_state === 'ACTIVE')
				.map((e) => {
					const low = Number(e.zone_low);
					const high = Number(e.zone_high);
					const atr = Number(e.atr_reference);

					if (!Number.isFinite(low) || !Number.isFinite(high) || high < low) return null;
					if (role === 'RESISTANCE' && high < precioReferencia) return null;
					if (role === 'SUPPORT' && low > precioReferencia) return null;

					const distancia = precioReferencia < low
						? low - precioReferencia
						: precioReferencia > high ? precioReferencia - high : 0;

					const distanciaAtr = atr > 0 ? distancia / atr : null;
					const pivotes = Number(e.pivot_count) || 0;
					const defensas = Number(e.defense_count) || 0;
					const rechazos = Number(e.rejection_count) || 0;
					const reacciones = defensas + rechazos;
					const ratioAtr = Number(e.atr_ratio) || 0;

					const jerarquia = pivotes >= 4 && reacciones >= 2
						? 'MAIN'
						: pivotes >= 2 && reacciones >= 1
							? 'INTERMEDIATE'
							: 'IMMEDIATE';

					const ladoRuptura = role === 'RESISTANCE' ? 'BUY' : 'SELL';
					const presionRuptura = e.pressure_side === ladoRuptura;
					const presionDefensa = e.pressure_side === (ladoRuptura === 'BUY' ? 'SELL' : 'BUY');

					const proximidad = distanciaAtr == null ? 'SIN ATR'
						: distanciaAtr <= 0.25 ? 'MUY CERCA'
						: distanciaAtr <= 0.60 ? 'CERCA' : 'DISTANTE';

					const lecturaPresion = presionRuptura
						? 'PRESIÓN COMPATIBLE CON RUPTURA'
						: presionDefensa ? 'DEFENSA PREDOMINANTE' : 'PRESIÓN NEUTRAL';

					const capacidadRuptura = presionRuptura && ratioAtr >= 1.2
						? 'Presión y expansión de volatilidad. Falta confirmar aceptación fuera de la zona.'
						: presionRuptura
							? 'Hay presión hacia la ruptura, pero todavía no destaca la expansión de volatilidad.'
							: presionDefensa
								? 'La defensa predomina. Existe riesgo de rechazo.'
								: 'Sin predominio estructural claro. Esperar evolución.';

					return {
						...e,
						jerarquia_calculada: jerarquia,
						reacciones,
						distancia_atr: distanciaAtr,
						proximidad,
						lectura_presion: lecturaPresion,
						lectura_atr: ratioAtr >= 1.5 ? 'EXPANSIÓN ALTA'
							: ratioAtr >= 1.2 ? 'EXPANSIÓN' : 'NORMAL O BAJA',
						capacidad_ruptura: capacidadRuptura
					};
				})
				.filter(Boolean)
				.sort((a, b) => (a.distancia_atr ?? Infinity) - (b.distancia_atr ?? Infinity))[0] || null;
		};

		niveles.v2 = {
			resistencia: prepararEstructuraV2('RESISTANCE'),
			soporte: prepararEstructuraV2('SUPPORT')
		};

		// Detectar solapamiento entre soporte y resistencia V2.
		const resistenciaV2 = niveles.v2.resistencia;
		const soporteV2 = niveles.v2.soporte;

		if (resistenciaV2 && soporteV2) {
			const limiteInferior = Math.max(
				Number(resistenciaV2.zone_low),
				Number(soporteV2.zone_low)
			);
			const limiteSuperior = Math.min(
				Number(resistenciaV2.zone_high),
				Number(soporteV2.zone_high)
			);

			niveles.v2.confluencia =
				Number.isFinite(limiteInferior) &&
				Number.isFinite(limiteSuperior) &&
				limiteInferior <= limiteSuperior
					? {
						min: limiteInferior,
						max: limiteSuperior,
						ancho: limiteSuperior - limiteInferior
					}
					: null;
		} else {
			niveles.v2.confluencia = null;
		}

		// Comparación independiente de niveles tradicionales y estructuras V2.
		/** @param {any} a @param {any} b */
		const calcularInterseccion = (a, b) => {
			if (!a || !b) return null;

			const min = Math.max(Number(a.min ?? a.zone_low), Number(b.min ?? b.zone_low));
			const max = Math.min(Number(a.max ?? a.zone_high), Number(b.max ?? b.zone_high));

			return Number.isFinite(min) && Number.isFinite(max) && min <= max
				? { min, max, ancho: max - min }
				: null;
		};

		niveles.confluenciaTradicional = calcularInterseccion(
			niveles.superior,
			niveles.inferior
		);

		if (resistenciaV2 && soporteV2) {
			const limiteSuperiorSoporte = Number(soporteV2.zone_high);
			const limiteInferiorResistencia = Number(resistenciaV2.zone_low);

			niveles.v2.separacion = niveles.v2.confluencia
				? 0
				: Math.max(0, limiteInferiorResistencia - limiteSuperiorSoporte);
		} else {
			niveles.v2.separacion = null;
		}

		const timestamp = Date.parse(evaluacion.evaluated_at);
		const antiguedad = Date.now() - timestamp;
		const ladoEvento = evento.side;
		const ladoTZ = evaluacion.signal_side === 'LONG'
			? 'BUY'
			: evaluacion.signal_side === 'SHORT' ? 'SELL' : 'NEUTRAL';

		if (!Number.isFinite(timestamp) || antiguedad < -60000 || antiguedad > 5 * 60 * 1000) {
			return {
				titulo: 'ESPERAR · DATOS DESACTUALIZADOS',
				clase: 'warning',
				detalle: 'La evaluación supera cinco minutos. Los niveles se muestran como referencia, no como confirmación.',
				evaluacion,
				niveles
			};
		}

		if (ladoTZ !== 'NEUTRAL' && ladoTZ !== ladoEvento) {
			return {
				titulo: 'DESCARTAR',
				clase: 'warning',
				detalle: `TradingZone detecta ${ladoTZ}, en oposición a la oportunidad ${ladoEvento}.`,
				evaluacion,
				niveles
			};
		}

		const setupConfirmado = ['RUPTURA', 'RECHAZO', 'RETESTEO'].includes(evaluacion.setup);
		const rr = Number(evaluacion.risk_reward);
		const nivelesValidos =
			Number(evaluacion.entry_price) > 0 &&
			Number(evaluacion.stop_loss) > 0 &&
			Number(evaluacion.take_profit) > 0 &&
			Number.isFinite(rr) && rr >= 1.5;

		if (evaluacion.setup === 'ESPERA' || ladoTZ === 'NEUTRAL' || !setupConfirmado) {
			return {
				titulo: 'ESPERAR',
				clase: 'mixed',
				detalle: evaluacion.motivo || 'Todavía no existe ruptura, rechazo o retesteo confirmado.',
				evaluacion,
				niveles
			};
		}

		const nivelOpuesto = ladoEvento === 'BUY'
			? niveles.superior
			: niveles.inferior;

		if (nivelOpuesto.min != null &&
			['FUERTE', 'PENDIENTE'].includes(nivelOpuesto.estado)) {
			return {
				titulo: 'ESPERAR',
				clase: 'warning',
				detalle: `${nivelOpuesto.funcion || 'Nivel opuesto'} ${nivelOpuesto.estado}: todavía puede frenar el movimiento.`,
				evaluacion,
				niveles
			};
		}

		if (!nivelesValidos) {
			return {
				titulo: 'ESPERAR',
				clase: 'warning',
				detalle: 'Faltan niveles completos o una relación riesgo/beneficio mínima de 1.5.',
				evaluacion,
				niveles
			};
		}

		const avisoNivel = nivelOpuesto.estado === 'DEBILITANDO'
			? ` El nivel opuesto está DEBILITÁNDOSE (${nivelOpuesto.funcion}).`
			: '';

		return {
			titulo: 'CONSIDERAR',
			clase: 'favorable',
			detalle: `Señal confirmada, dirección coincidente y riesgo/beneficio válido.${avisoNivel} Decisión final manual.`,
			evaluacion,
			niveles
		};
	}


	/** @param {string} mercado */
	function evaluarRumboAutonomo(mercado) {
		const oportunidad = oportunidadesAutonomas.find(
			(item) => item.market === mercado && item.estado === 'ACTIVE'
		);

		if (!oportunidad) return null;

		const contexto = oportunidad.contexto || {};
		const rumbo = contexto.direccion_probable ||
			(oportunidad.side === 'BUY' ? 'ALCISTA' : 'BAJISTA');

		return {
			oportunidad,
			rumbo,
			etapa: contexto.etapa || 'SEGUIMIENTO_INICIAL',
			puntaje: contexto.puntaje_contextual,
			soporte: contexto.estado_soporte || 'SIN DATO',
			resistencia: contexto.estado_resistencia || 'SIN DATO',
			lectura: contexto.rumbo_niveles || oportunidad.detalle || 'Sin lectura estructural.',
			h4: oportunidad.tendencia_h4 || 'SIN DATO',
			m30: oportunidad.tendencia_m30 || 'SIN DATO',
			clase: oportunidad.opinion === 'FAVORABLE'
				? 'favorable'
				: oportunidad.opinion === 'PRECAUCION'
					? 'warning'
					: 'mixed'
		};
	}


	async function cargarOperaciones() {
		cargandoOperaciones = true;
		errorOperaciones = '';
		try {
			const { data: { session } } = await supabase.auth.getSession();
			if (!session?.access_token) throw new Error('No se encontró una sesión activa.');

			const response = await fetch('/api/mt5/operations', {
				headers: { Authorization: `Bearer ${session.access_token}` }
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudieron cargar las operaciones.');
			}
			operaciones = resultado.operaciones || [];
			resumenEventos = {
				...resumenEventos,
				operaciones_realizadas: operaciones.length
			};
		} catch (error) {
			errorOperaciones = error instanceof Error ? error.message : 'Error de conexión.';
		} finally {
			cargandoOperaciones = false;
		}
	}

	async function tokenActual() {
		const { data: { session } } = await supabase.auth.getSession();
		if (!session?.access_token) throw new Error('No se encontró una sesión activa.');
		return session.access_token;
	}

	async function ejecutarWorker() {
		if (workerEnCurso) return;

		workerEnCurso = true;
		workerError = '';

		try {
			const response = await fetch('/api/tradingzone/worker', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${await tokenActual()}`
				}
			});

			const resultado = await response.json();

			if (!response.ok || resultado.success !== true) {
				throw new Error(resultado.error || 'No se pudo procesar la cola.');
			}

			workerResumen = resultado;
			await actualizarFuentes();
		} catch (error) {
			workerError = error instanceof Error
				? error.message
				: 'Error al ejecutar el worker.';
		} finally {
			workerEnCurso = false;
		}
	}

	/** @param {any} evento */
	async function tomarEvento(evento) {
		mensajeOperaciones = '';
		errorOperaciones = '';
		try {
			const response = await fetch('/api/mt5/operations', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${await tokenActual()}`
				},
				body: JSON.stringify({ evento_id: evento.id })
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudo tomar la oportunidad.');
			}
			mensajeOperaciones = `Oportunidad ${evento.market} registrada como operación.`;
			await Promise.all([cargarOperaciones(), cargarEventos()]);
		} catch (error) {
			errorOperaciones = error instanceof Error ? error.message : 'No se pudo tomar la oportunidad.';
		}
	}

	async function registrarOperacion() {
		mensajeOperaciones = '';
		errorOperaciones = '';
		try {
			const response = await fetch('/api/mt5/operations', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${await tokenActual()}`
				},
				body: JSON.stringify({
					market: nuevoMercado,
					side: nuevoLado,
					entry_price: nuevoPrecio,
					notes: nuevoComentario
				})
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudo registrar la operación.');
			}
			nuevoPrecio = '';
			nuevoComentario = '';
			mensajeOperaciones = 'Operación manual registrada.';
			await cargarOperaciones();
		} catch (error) {
			errorOperaciones = error instanceof Error ? error.message : 'No se pudo registrar la operación.';
		}
	}

	/** @param {string} id */
	async function cerrarOperacion(id) {
		const precio = Number(preciosSalida[id]);
		if (!Number.isFinite(precio) || precio <= 0) {
			errorOperaciones = 'Introduce un precio de salida válido.';
			return;
		}
		mensajeOperaciones = '';
		errorOperaciones = '';
		try {
			const response = await fetch(`/api/mt5/operations/${id}`, {
				method: 'PATCH',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${await tokenActual()}`
				},
				body: JSON.stringify({ exit_price: precio })
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudo cerrar la operación.');
			}
			mensajeOperaciones = 'Operación cerrada con el precio de salida indicado.';
			await cargarOperaciones();
		} catch (error) {
			errorOperaciones = error instanceof Error ? error.message : 'No se pudo cerrar la operación.';
		}
	}

	/** @param {string} id @param {'evento' | 'operacion'} tipo */
	function alternarSeleccion(id, tipo) {
		const actual = tipo === 'evento' ? seleccionEventos : seleccionOperaciones;
		const siguiente = actual.includes(id)
			? actual.filter((item) => item !== id)
			: [...actual, id];
		if (tipo === 'evento') seleccionEventos = siguiente;
		else seleccionOperaciones = siguiente;
	}

	function seleccionarEventosDisponibles() {
		const ids = eventos
			.filter((evento) => !evento.operacion_vinculada)
			.map((evento) => evento.id);

		if (!ids.length) return;

		const todosSeleccionados = ids.every((id) => seleccionEventos.includes(id));
		seleccionEventos = todosSeleccionados ? [] : ids;
	}

	async function borrarEventosSeleccionados() {
		if (!seleccionEventos.length) return;
		errorEventos = '';
		mensajeEventos = '';
		try {
			const response = await fetch('/api/mt5/events', {
				method: 'DELETE',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${await tokenActual()}`
				},
				body: JSON.stringify({ ids: seleccionEventos })
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudieron eliminar los eventos.');
			}
			seleccionEventos = [];
			mensajeEventos = `Eventos eliminados: ${resultado.eliminados ?? 0}.`;
			await cargarEventos();
			setTimeout(() => {
				mensajeEventos = '';
			}, 3000);
		} catch (error) {
			errorEventos = error instanceof Error ? error.message : 'No se pudieron eliminar los eventos.';
		}
	}

	async function borrarOperacionesSeleccionadas() {
		if (!seleccionOperaciones.length) return;
		errorOperaciones = '';
		try {
			const response = await fetch('/api/mt5/operations', {
				method: 'DELETE',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${await tokenActual()}`
				},
				body: JSON.stringify({ ids: seleccionOperaciones })
			});
			const resultado = await response.json();
			if (!response.ok || !resultado.success) {
				throw new Error(resultado.error || 'No se pudieron eliminar las operaciones.');
			}
			seleccionOperaciones = [];
			await Promise.all([cargarOperaciones(), cargarEventos()]);
		} catch (error) {
			errorOperaciones = error instanceof Error ? error.message : 'No se pudieron eliminar las operaciones.';
		}
	}

	/** @param {string | null | undefined} tipo */
	function nombreEvento(tipo) {
		/** @type {Record<string, string>} */
		const nombres = {
			ENTRY_SETUP_STARTED: 'Oportunidad detectada',
			ENTRY_SETUP_CONFIRMED: 'Entrada confirmada',
			ENTRY_SETUP_CANCELLED: 'Oportunidad cancelada',
			ENTRY_SETUP_EXPIRED: 'Oportunidad expirada',
			ENTRY_SETUP_MAX_MOVE: 'Movimiento máximo alcanzado',
			ORIGINAL_D1_ENTRY_SIGNAL: 'Señal ORIGINAL D1',
			ORIGINAL_D1_CROSS_ALERT: 'Cruce contrario ORIGINAL D1',
			EA_CONNECTION_TEST: 'Prueba diaria EA · Conexión correcta'
		};
		const clave = tipo || '';
		return nombres[clave] || String(tipo || 'Evento recibido').replaceAll('_', ' ');
	}

	/** @param {unknown} valor @param {number} [decimales=2] */
	function formato(valor, decimales = 2) {
		if (valor === null || valor === undefined || valor === '') return '—';
		const numero = Number(valor);
		return Number.isFinite(numero) ? numero.toFixed(decimales) : '—';
	}

	/** @param {unknown} estado */
	function tendencia(estado) {
		if (estado === 1) return 'Alcista';
		if (estado === -1) return 'Bajista';
		if (estado === 0) return 'EMAs mezcladas';
		return 'Sin datos';
	}

	/** @param {unknown} direccion */
	function direccionRSI(direccion) {
		if (direccion === 1) return 'Morada sobre amarilla';
		if (direccion === -1) return 'Morada bajo amarilla';
		if (direccion === 0) return 'Líneas iguales';
		return 'Sin datos';
	}

	/** @param {unknown} valor */
	function separacionRSI(valor) {
		if (valor === null || valor === undefined || valor === '') return 'Sin datos';
		const numero = Number(valor);
		if (!Number.isFinite(numero)) return 'Sin datos';
		if (numero < 4) return 'Juntas';
		if (Math.abs(numero - 4) < 0.000001) return 'Normal';
		return 'Separadas';
	}

	/** @param {unknown} estado */
	function estadoATR(estado) {
		if (estado === -1) return 'Bajo';
		if (estado === 0) return 'Normal';
		if (estado === 1) return 'Expansión';
		if (estado === 2) return 'Muy alto';
		return 'Sin datos';
	}

	/** @param {unknown} valor */
	function siNo(valor) {
		if (valor === true) return 'Sí';
		if (valor === false) return 'No';
		return 'Sin datos';
	}


	/** @param {{ side?: string }} operacion
	 * @param {Record<string, any> | null | undefined} ctx
	 */
	/**
	 * Clasifica el contexto histórico de un evento.
	 * H4 y D1 determinan la dirección de fondo.
	 * @param {Record<string, any>} evento
	 */

	function analizarEvento(evento) {
		const lado = evento.side === 'BUY' ? 1 : evento.side === 'SELL' ? -1 : 0;
		const contexto = evento.context || {};
		const snapshot = evento.snapshot_context || {};
		const h4 = snapshot.H4;
		const d1 = snapshot.D1;
		const tiempoEvento = Number(evento.event_time_ms);

		/** @param {Record<string, any> | null | undefined} datos */
		const marcoValido = (datos) =>
			datos?.complete === true &&
			Number.isFinite(Number(datos.bar_time_ms)) &&
			Number(datos.bar_time_ms) <= tiempoEvento &&
			[1, -1, 0].includes(Number(datos.trend_state));

		/** @param {string} detalle */
		const incompleto = (detalle) => ({
			titulo: 'Contexto incompleto',
			clasificacion: 'Sin clasificar',
			detalle,
			clase: 'mixed'
		});

		if (!lado) {
			return incompleto('El evento no contiene una dirección BUY o SELL válida.');
		}

		if (!marcoValido(h4) || !marcoValido(d1)) {
			return incompleto('Falta H4 o D1 válido en el snapshot histórico de este evento.');
		}

		const estados = {
			H4: Number(h4.trend_state),
			D1: Number(d1.trend_state),
			M1: Number(contexto.M1?.trend_state),
			M5: Number(contexto.M5?.trend_state),
			M15: Number(contexto.M15?.trend_state),
			M30: Number(contexto.M30?.trend_state)
		};

		const faltantes = Object.entries(estados)
			.filter(([, valor]) => ![1, -1, 0].includes(valor))
			.map(([tf]) => tf);

		if (faltantes.length) {
			return incompleto(`No hay lectura válida para: ${faltantes.join(', ')}.`);
		}

		/** @param {'H4' | 'D1' | 'M1' | 'M5' | 'M15' | 'M30'} tf */
		const contradice = (tf) => estados[tf] !== 0 && estados[tf] === -lado;
		const fondoDefinido = estados.H4 !== 0 && estados.D1 !== 0;
		const fondoContrario = fondoDefinido &&
			contradice('H4') && contradice('D1');

		const cuidado = fondoContrario &&
			contradice('M1') && contradice('M5');

		const precaucion = contradice('M15') && contradice('M30');

		let clasificacion;
		let clase;
		let detalle;

		if (cuidado) {
			clasificacion = 'CUIDADO';
			clase = 'warning';
			detalle = `H4, D1, M1 y M5 contradicen la operación ${evento.side}. La oposición alcanza el fondo estructural y los marcos menores.`;
		} else if (precaucion) {
			clasificacion = 'PRECAUCIÓN';
			clase = 'warning';
			detalle = `M15 y M30 contradicen simultáneamente la operación ${evento.side}. Conviene vigilar su evolución.`;
		} else {
			clasificacion = 'ACEPTABLE';
			clase = 'favorable';
			detalle = 'No se presenta una contradicción estructural generalizada ni oposición simultánea en M15 y M30.';
		}

		const fondo = estados.H4 === 0 || estados.D1 === 0
			? `Fondo: H4 ${tendencia(estados.H4)} · D1 ${tendencia(estados.D1)}.`
			: `Fondo H4/D1: ${tendencia(estados.H4)} / ${tendencia(estados.D1)}.`;

		return {
			titulo: clasificacion,
			clasificacion,
			detalle: `${detalle} ${fondo}`,
			clase
		};
	}


	/** @param {Record<string, any>} evento */
	function evaluarEstrategiaIntradia(evento) {
		const base = analizarEvento(evento);
		const snapshot = snapshots.find(item => item.market === evento.market)?.snapshot;
		const m1 = snapshot?.continuidad?.M1;
		const m5 = snapshot?.continuidad?.M5;
		const tf5 = snapshot?.timeframes?.M5;
		const recibido = Date.parse(snapshot?.received_at || '');

		if (!['BUY', 'SELL'].includes(evento.side) ||
			!m1 || !m5 || !tf5?.complete ||
			!Number.isFinite(recibido) ||
			Date.now() - recibido > 5 * 60 * 1000 ||
			!Number.isFinite(Number(tf5.ema?.['200'])) ||
			!Number.isFinite(Number(tf5.close))) {
			return {
				titulo: 'DATOS INSUFICIENTES',
				clase: 'mixed',
				detalle: 'Falta continuidad M1/M5, EMA 200 o datos recientes para evaluar la estrategia intradía.'
			};
		}

		const lado = evento.side;
		/** @param {string} direccion */
		const contrario = direccion =>
			direccion !== 'NEUTRAL' &&
			direccion !== (lado === 'BUY' ? 'ALCISTA' : 'BAJISTA');

		const contraM1 = contrario(m1.direccion);
		const contraM5 = contrario(m5.direccion);
		const cruceContrario = [m1, m5].some(dato =>
			dato.cruce === (lado === 'BUY' ? 'BAJISTA' : 'ALCISTA')
		);

		const precio = Number(tf5.close);
		const ema200 = Number(tf5.ema['200']);
		const contraEMA200 = lado === 'BUY'
			? precio < ema200
			: precio > ema200;

		const tz = evaluarTradingZone(evento);
		const tzDescarta = tz.titulo === 'DESCARTAR';
		const tzEspera = tz.titulo.includes('ESPERAR');

		let titulo = 'ACEPTABLE';
		let clase = 'favorable';
		let detalle = 'Continuidad M1/M5 alineada con la operación y precio del lado favorable de EMA 200.';

		if (base.clasificacion === 'CUIDADO' || tzDescarta ||
			(contraEMA200 && (contraM1 || contraM5)) ||
			(contraM1 && contraM5)) {
			titulo = 'CUIDADO';
			clase = 'warning';
			detalle = 'La estructura, la tendencia o la continuidad presentan oposición importante.';
		} else if (base.clasificacion !== 'ACEPTABLE' ||
			contraEMA200 || contraM1 || contraM5 ||
			cruceContrario || tzEspera) {
			titulo = 'PRECAUCIÓN';
			clase = 'warning';
			detalle = 'Hay alguna contradicción, cruce contrario o confirmación pendiente. Conviene esperar evolución.';
		}

		return {
			titulo,
			clase,
			detalle: `${detalle} M1: ${m1.direccion} · M5: ${m5.direccion} · EMA 200: ${contraEMA200 ? 'En contra' : 'A favor'}.`
		};
	}

	/**
	 * Estima el desfase del reloj MT5 respecto a UTC usando BTCUSD.
	 * Es una aproximación; no modifica los timestamps originales.
	 * @returns {number | null}
	 */
	function calcularDesfaseServidorMs() {
		const btc = snapshots.find((item) => item.market === 'BTCUSD')?.snapshot;
		if (!btc) return null;

		const barTime = Number(btc.timeframes?.M1?.bar_time_ms ?? btc.bar_time_ms);
		const receivedAt = Date.parse(btc.received_at || '');

		if (!Number.isFinite(barTime) || barTime <= 0 || !Number.isFinite(receivedAt)) return null;

		const edadRecepcion = ahora - receivedAt;
		if (edadRecepcion < -5 * 60000 || edadRecepcion > 24 * 60 * 60000) return null;

		const diferencia = barTime - receivedAt;
		const intervaloZona = 30 * 60000;
		const desfase = Math.round(diferencia / intervaloZona) * intervaloZona;

		if (Math.abs(desfase) > 14 * 60 * 60000) return null;
		if (Math.abs(diferencia - desfase) > 15 * 60000) return null;

		return desfase;
	}

	/** @param {number} minutos */
	function formatoAntiguedad(minutos) {
		if (minutos < 1) return 'menos de 1 min';
		const total = Math.floor(minutos);
		if (total < 60) return `${total} min`;

		const horas = Math.floor(total / 60);
		const resto = total % 60;
		if (horas < 24) return resto ? `${horas} h ${resto} min` : `${horas} h`;

		const dias = Math.floor(horas / 24);
		const horasRestantes = horas % 24;
		return horasRestantes ? `${dias} d ${horasRestantes} h` : `${dias} d`;
	}

	/** @param {string} market */
	function calcularEstadoMercado(market) {
		const snapshot = snapshots.find((item) => item.market === market)?.snapshot;
		const barTime = Number(snapshot?.timeframes?.M1?.bar_time_ms ?? snapshot?.bar_time_ms);
		const recepcion = snapshot?.received_at || null;

		if (!snapshot || !Number.isFinite(barTime) || barTime <= 0) {
			return { codigo: 'sin-datos', etiqueta: 'SIN DATOS', detalle: 'No hay snapshot M1 disponible', recepcion };
		}

		if (desfaseServidorMs === null) {
			return {
				codigo: 'reloj-sin-validar',
				etiqueta: 'RELOJ SIN VALIDAR',
				detalle: 'Esperando una referencia horaria fiable de BTCUSD',
				recepcion
			};
		}

		const edadMs = ahora - (barTime - desfaseServidorMs);
		if (edadMs < -2 * 60000) {
			return {
				codigo: 'reloj-sin-validar',
				etiqueta: 'RELOJ SIN VALIDAR',
				detalle: 'La vela aparece en el futuro tras normalizar el reloj',
				recepcion
			};
		}

		const edad = Math.max(0, edadMs) / 60000;
		const detalle = `Última vela M1: hace ${formatoAntiguedad(edad)}`;

		if (edad <= 5) return { codigo: 'actualizado', etiqueta: 'ACTUALIZADO', detalle, recepcion };
		if (edad <= 10) return { codigo: 'demora', etiqueta: 'DEMORA', detalle, recepcion };
		if (edad <= 15) return { codigo: 'desactualizado', etiqueta: 'DESACTUALIZADO', detalle, recepcion };
		if (edad <= 30) return { codigo: 'posible-cerrado', etiqueta: 'POSIBLE CERRADO', detalle, recepcion };

		return {
			codigo: 'sin-datos',
			etiqueta: 'SIN DATOS',
			detalle: `${detalle} · sesión no verificada`,
			recepcion
		};
	}

	function etiquetaDesfaseServidor() {
		if (desfaseServidorMs === null) return 'Reloj del bróker sin validar';
		if (desfaseServidorMs === 0) return 'Reloj del bróker estimado: UTC';

		const minutos = Math.round(Math.abs(desfaseServidorMs) / 60000);
		const horas = Math.floor(minutos / 60);
		const resto = minutos % 60;
		const zona = resto ? `${horas}:${String(resto).padStart(2, '0')}` : `${horas}`;
		return `Reloj del bróker estimado: UTC${desfaseServidorMs > 0 ? '+' : '-'}${zona}`;
	}

	/** @param {string | number | null | undefined} valor */
	function fecha(valor) {
		if (!valor) return 'Sin recepción';
		return new Date(valor).toLocaleString('es-HN');
	}
</script>

<svelte:head>
	<title>Trading | Estancia Comercial</title>
	<meta
		name="description"
		content="Centro de análisis, seguimiento y registro de operaciones de trading."
	/>
</svelte:head>

<main class="trading-page">
	<header class="page-header">
		<div>
			<div class="eyebrow">
				<span class="status-dot"></span>
				CENTRO DE ANÁLISIS
			</div>
			<h1>Trading</h1>
			<p>Seguimiento de mercados, eventos y rendimiento operativo.</p>
		</div>

		<div class="header-status">
			<span class="status-label">TradingView</span>
			<span class="pending">Conexión pendiente</span>
		</div>
	</header>

	<section class="market-section">
		<div class="section-heading">
			<div>
				<h2>Mercados vigilados</h2>
				<p>Antigüedad de velas M1 · {etiquetaDesfaseServidor()} · sesión no confirmada.</p>
			</div>
			<span class="section-count">04 MERCADOS</span>
		</div>

		<div class="market-grid">
			{#each mercados as mercado, i}
				{@const estado = estadosMercados[i]}
				<article class={`market-card ${mercado.color} estado-${estado.codigo}`}>
					<div class="market-top">
						<div class="market-symbol">{mercado.inicial}</div>
						<span class="market-state">{estado.etiqueta}</span>
					</div>
					<h3>{mercado.nombre}</h3>
					<p>{mercado.descripcion}</p>
					<div class="market-freshness">
						<span>{estado.detalle}</span>
						{#if estado.recepcion}
							<small>Última recepción: {fecha(estado.recepcion)}</small>
						{/if}
					</div>
					<div class="market-footer">
						<span>{mercado.simbolo}</span>
						<span class="market-arrow">↗</span>
					</div>
				</article>
			{/each}
		</div>
	</section>


	<section class="mt5-section">
		<div class="section-heading">
			<div>
				<h2>Lectura multitemporal MT5</h2>
				<p>Datos recibidos desde el EA · Análisis contextual, sin señales automáticas.</p>
			</div>
			<button class="refresh-button" on:click={actualizarTodo} disabled={cargandoSnapshots || cargandoEventos}>
				{cargandoSnapshots || cargandoEventos ? 'Actualizando…' : '↻ Actualizar'}
			</button>
		</div>

		<div class="mt5-toolbar">
			<label>
				<span>Mercado</span>
				<select bind:value={mercadoSeleccionado}>
					<option value="BTCUSD">BTCUSD · Bitcoin</option>
					<option value="US100Cash">US100Cash · Nasdaq 100</option>
					<option value="GOLD">GOLD · Oro</option>
					<option value="US30Cash">US30Cash · Dow Jones</option>
				</select>
			</label>
			<label>
				<span>Temporalidad</span>
				<select bind:value={temporalidadSeleccionada}>
					<option value="M1">M1</option>
					<option value="M5">M5</option>
					<option value="M15">M15</option>
					<option value="M30">M30</option>
					<option value="H4">H4</option>
					<option value="D1">D1</option>
				</select>
			</label>
			<div class="mt5-version">
				<span>EA</span>
				<strong>{snapshotActual?.script_version || '—'}</strong>
			</div>
		</div>

		{#if errorSnapshots}
			<div class="mt5-message error">{errorSnapshots}</div>
		{:else if cargandoSnapshots && !snapshotActual}
			<div class="mt5-message">Consultando los últimos datos recibidos…</div>
		{:else if !snapshotActual}
			<div class="mt5-message">Todavía no hay snapshots disponibles para este mercado.</div>
		{:else}
			<div class="mt5-meta">
				<span>Última recepción: {fecha(snapshotActual.received_at)}</span>
				<span>Vela: {fecha(snapshotActual.bar_time_ms)}</span>
			</div>

			{#if datosTF}
				<div class="mt5-overview">
					<div class="mt5-metric">
						<span>Precio de cierre</span>
						<strong>{formato(datosTF.close, 2)}</strong>
					</div>
					<div class="mt5-metric">
						<span>Orden de EMAs</span>
						<strong>{tendencia(datosTF.trend_state)}</strong>
					</div>
					<div class="mt5-metric">
						<span>Dirección RSI</span>
						<strong>{datosTF.rsi_direction === 1 ? 'Alcista' : datosTF.rsi_direction === -1 ? 'Bajista' : 'Neutral'}</strong>
					</div>
				</div>

				<div class="mt5-data-grid">
					<article class="mt5-card">
						<h3>Medias móviles exponenciales</h3>
						<div class="mt5-values">
							<div><span>EMA 20</span><strong>{formato(datosTF.ema?.['20'], 2)}</strong></div>
							<div><span>EMA 50</span><strong>{formato(datosTF.ema?.['50'], 2)}</strong></div>
							<div><span>EMA 100</span><strong>{formato(datosTF.ema?.['100'], 2)}</strong></div>
							<div><span>EMA 200</span><strong>{formato(datosTF.ema?.['200'], 2)}</strong></div>
						</div>
					</article>

					<article class="mt5-card">
						<h3>RSI · 14</h3>
						<div class="mt5-values">
							<div><span>RSI morado</span><strong>{formato(datosTF.rsi)}</strong></div>
							<div><span>Media amarilla</span><strong>{formato(datosTF.rsi_ma)}</strong></div>
							<div><span>Separación</span><strong>{formato(datosTF.rsi_separation)}</strong></div>
							<div><span>Lectura</span><strong>{separacionRSI(datosTF.rsi_separation)}</strong></div>
						</div>
						<p class="mt5-note">{direccionRSI(datosTF.rsi_direction)}</p>
					</article>
				</div>

				{#if continuidadTF}
					<article class="mt5-card">
						<h3>Continuidad intradía · EMA 9 / ATR 14</h3>
						<div class="mt5-values">
							<div><span>EMA 9</span><strong>{formato(continuidadTF.ema9, 2)}</strong></div>
							<div><span>EMA 20</span><strong>{formato(continuidadTF.ema20, 2)}</strong></div>
							<div><span>Cruce 9/20</span><strong>{continuidadTF.cruce}</strong></div>
							<div><span>Dirección 9/20</span><strong>{continuidadTF.direccion}</strong></div>
							<div><span>ATR 14</span><strong>{formato(continuidadTF.atr14, 4)}</strong></div>
							<div><span>Velas analizadas</span><strong>{continuidadTF.velasDisponibles}</strong></div>
							<div><span>Stop referencia BUY</span><strong>{formato(continuidadTF.stopReferenciaCompra, 2)}</strong></div>
							<div><span>Stop referencia SELL</span><strong>{formato(continuidadTF.stopReferenciaVenta, 2)}</strong></div>
						</div>
						<p class="mt5-note">
							{datosTF.close > datosTF.ema?.['200']
								? 'Precio sobre EMA 200: contexto de tendencia alcista.'
								: 'Precio bajo EMA 200: contexto de tendencia bajista.'}
							El stop ATR es una referencia dinámica, no una orden automática.
						</p>
					</article>
				{:else}
					<div class="mt5-message">Histórico insuficiente para calcular continuidad en {temporalidadSeleccionada}; se requieren al menos 15 velas válidas.</div>
				{/if}

				<article class="mt5-card atr-card">
					<div>
						<h3>Volatilidad · ATR M5</h3>
						<p>Contexto de volatilidad del mercado, independiente de la temporalidad seleccionada.</p>
					</div>
					<div class="atr-values">
						<div><span>ATR actual</span><strong>{formato(snapshotActual.atr_m5?.value, 4)}</strong></div>
						<div><span>Promedio</span><strong>{formato(snapshotActual.atr_m5?.average, 4)}</strong></div>
						<div><span>Relación</span><strong>{formato(snapshotActual.atr_m5?.ratio, 2)}×</strong></div>
						<div><span>Estado</span><strong>{estadoATR(snapshotActual.atr_m5?.state)}</strong></div>
					</div>
				</article>
			{:else}
				<div class="mt5-message">No hay datos para la temporalidad seleccionada.</div>
			{/if}
		{/if}
	</section>

	<section class="autonomous-section">
		<div class="section-heading">
			<div>
				<h2>Oportunidades autónomas · TradingZone</h2>
				<p>Detección y seguimiento independientes del motor tradicional.</p>
			</div>
			<div class="autonomous-controls">
					<span class="autonomous-count">
						{oportunidadesAutonomas.filter((o) => ['ACTIVE', 'CONFIRMED'].includes(o.estado)).length} activas
					</span>
					<button class="secondary-button" on:click={() => mostrarAuditoriaTradingZone = !mostrarAuditoriaTradingZone}>
						{mostrarAuditoriaTradingZone ? 'Ocultar auditoría' : 'Mostrar auditoría'}
					</button>
					<button class="secondary-button" on:click={() => {
						mostrarOcultasTradingZone = !mostrarOcultasTradingZone;
						seleccionOportunidadesTradingZone = [];
					}}>
						{mostrarOcultasTradingZone ? 'Volver a oportunidades' : `Mostrar ocultas (${oportunidadesOcultas.length})`}
					</button>
					{#if !mostrarOcultasTradingZone}
						<button class="secondary-button"
							disabled={seleccionOportunidadesTradingZone.length === 0}
							on:click={ocultarSeleccionadasTradingZone}>
							Ocultar seleccionadas ({seleccionOportunidadesTradingZone.length})
						</button>
					{/if}
				</div>
		</div>

		{#if errorOportunidadesAutonomas}
			<div class="mt5-message">{errorOportunidadesAutonomas}</div>
		{:else if oportunidadesAutonomas.length === 0}
			<div class="autonomous-empty">
				<strong>Esperando oportunidades autónomas</strong>
				<p>TradingZone mostrará aquí sus detecciones BUY y SELL cuando encuentre condiciones.</p>
			</div>
		{:else}
			<div class="autonomous-grid">
				{#each oportunidadesAutonomas.filter((o) => (mostrarAuditoriaTradingZone || ['ACTIVE', 'CONFIRMED'].includes(o.estado)) && (mostrarOcultasTradingZone ? oportunidadesOcultas.includes(o.id) : !oportunidadesOcultas.includes(o.id))) as oportunidad (oportunidad.id)}
					{@const contextoTZ = oportunidad.contexto || {}}
					{@const contextoAuxiliarTZ = oportunidad.contexto_auxiliar || {}}
					<article class="autonomous-card">
						<div class="autonomous-card-top">
							{#if !mostrarOcultasTradingZone}
								<label class="autonomous-select">
									<input
										type="checkbox"
										checked={seleccionOportunidadesTradingZone.includes(oportunidad.id)}
										on:change={(event) => seleccionarOportunidadTradingZone(oportunidad.id, event.currentTarget.checked)}
									/>
									<span>Seleccionar</span>
								</label>
							{/if}
							<div>
								<strong>{oportunidad.market}</strong>
								<span class:autonomous-buy={oportunidad.side === 'BUY'} class:autonomous-sell={oportunidad.side === 'SELL'} class="autonomous-side">
									{oportunidad.side || '—'}
								</span>
							</div>
							<span class="autonomous-status">{oportunidad.estado || '—'}</span>
						</div>

						<div class="autonomous-opinion">
							Opinión de TradingZone: <strong>{oportunidad.opinion || 'ESPERAR'}</strong>
						</div>

						<div class="autonomous-auxiliary">
							<div class="autonomous-auxiliary-heading">
								<strong>Opinión auxiliar</strong>
								<span>Evaluación independiente</span>
							</div>

							{#if oportunidad.opinion_auxiliar || oportunidad.detalle_auxiliar || oportunidad.last_evaluated_at_auxiliar}
								<div class="autonomous-auxiliary-opinion">
									{ oportunidad.opinion_auxiliar || 'EVALUACIÓN SIN OPINIÓN' }
								</div>

								{#if oportunidad.detalle_auxiliar}
									<p>{typeof oportunidad.detalle_auxiliar === 'string' ? oportunidad.detalle_auxiliar : JSON.stringify(oportunidad.detalle_auxiliar)}</p>
								{/if}

								{#if Object.keys(contextoAuxiliarTZ).length > 0}
									<details>
										<summary>Ver contexto de la evaluación auxiliar</summary>
										<pre>{JSON.stringify(contextoAuxiliarTZ, null, 2)}</pre>
									</details>
								{/if}

								<div class="autonomous-auxiliary-time">
									Última evaluación auxiliar:
									{oportunidad.last_evaluated_at_auxiliar
										? new Date(oportunidad.last_evaluated_at_auxiliar).toLocaleString()
										: 'Fecha no disponible'}
								</div>
							{:else}
								<p class="autonomous-auxiliary-pending">Pendiente de primera evaluación auxiliar.</p>
							{/if}
						</div>

						<div class="autonomous-trends">
							<div>
								<span>Tendencia H4</span>
								<strong>{oportunidad.tendencia_h4 || 'SIN DATO'}</strong>
							</div>
							<div>
								<span>Tendencia M30</span>
								<strong>{oportunidad.tendencia_m30 || 'SIN DATO'}</strong>
							</div>
						</div>

						<details class="autonomous-more">
							<summary>⌄ Ver detalles del escenario y precios</summary>
						<div class="autonomous-structure">
							<div class="autonomous-structure-heading">
								<strong>Lectura autónoma del escenario</strong>
								<span>{contextoTZ.direccion_probable || (oportunidad.side === 'BUY' ? 'ALCISTA' : 'BAJISTA')}</span>
							</div>
							<div class="autonomous-levels">
								<div>
									<span>Etapa</span>
									<strong>{(contextoTZ.etapa || 'SEGUIMIENTO_INICIAL').replaceAll('_', ' ')}</strong>
								</div>
								<div>
									<span>Puntaje contextual</span>
									<strong>{contextoTZ.puntaje_contextual ?? '—'}</strong>
								</div>
								<div>
									<span>Soporte</span>
									<strong>{contextoTZ.estado_soporte || 'SIN DATO'}</strong>
								</div>
								<div>
									<span>Resistencia</span>
									<strong>{contextoTZ.estado_resistencia || 'SIN DATO'}</strong>
								</div>
							</div>
							<p>{contextoTZ.rumbo_niveles || 'Esperando lectura estructural de los niveles.'}</p>
						</div>

						<div class="autonomous-prices">
							<div><span>Entrada</span><strong>{formato(oportunidad.entry_price, 4)}</strong></div>
							<div><span>Stop loss</span><strong>{formato(oportunidad.stop_loss, 4)}</strong></div>
							<div><span>Take profit</span><strong>{formato(oportunidad.take_profit, 4)}</strong></div>
							<div><span>Riesgo/beneficio</span><strong>{oportunidad.risk_reward == null ? '—' : `${formato(oportunidad.risk_reward, 2)}:1`}</strong></div>
						</div>
						</details>

						{#if true}
							{@const historialTZ = /** @type {Array<{movimiento_favorable?: number|string|null, movimiento_adverso?: number|string|null, bar_time_ms: number, precio_observado: number, precio_referencia: number}>} */ (oportunidad.seguimiento || [])}
							{@const primerRegistroTZ = historialTZ[0] || null}
							{@const ultimoRegistroTZ = historialTZ[historialTZ.length - 1] || null}
							{@const maxFavorableTZ = Math.max(0, ...historialTZ.map(r => Number(r.movimiento_favorable) || 0))}
							{@const maxAdversoTZ = Math.max(0, ...historialTZ.map(r => Number(r.movimiento_adverso) || 0))}
							{@const preciosGraficaTZ = historialTZ.map(registro => Number(registro.precio_observado)).filter(Number.isFinite)}
							{@const referenciaGraficaTZ = Number(primerRegistroTZ?.precio_referencia)}
							{@const minimoGraficaTZ = Math.min(...preciosGraficaTZ, Number.isFinite(referenciaGraficaTZ) ? referenciaGraficaTZ : 0)}
							{@const maximoGraficaTZ = Math.max(...preciosGraficaTZ, Number.isFinite(referenciaGraficaTZ) ? referenciaGraficaTZ : 0)}
							{@const rangoGraficaTZ = Math.max(maximoGraficaTZ - minimoGraficaTZ, 0.000001)}
							{@const puntosGraficaTZ = historialTZ.map((registro, indice) => `${24 + indice * 552 / Math.max(historialTZ.length - 1, 1)},${126 - ((Number(registro.precio_observado) - minimoGraficaTZ) / rangoGraficaTZ) * 102}`).join(' ')}
							{@const referenciaYGraficaTZ = 126 - ((referenciaGraficaTZ - minimoGraficaTZ) / rangoGraficaTZ) * 102}
							{@const indiceMaximoGraficaTZ = preciosGraficaTZ.indexOf(Math.max(...preciosGraficaTZ))}
							{@const indiceMinimoGraficaTZ = preciosGraficaTZ.indexOf(Math.min(...preciosGraficaTZ))}
							{@const xMaximoGraficaTZ = 24 + indiceMaximoGraficaTZ * 552 / Math.max(historialTZ.length - 1, 1)}
							{@const xMinimoGraficaTZ = 24 + indiceMinimoGraficaTZ * 552 / Math.max(historialTZ.length - 1, 1)}
							{@const yMaximoGraficaTZ = 126 - ((Math.max(...preciosGraficaTZ) - minimoGraficaTZ) / rangoGraficaTZ) * 102}
							{@const yMinimoGraficaTZ = 126 - ((Math.min(...preciosGraficaTZ) - minimoGraficaTZ) / rangoGraficaTZ) * 102}

							{@const historialRecienteTZ = historialTZ.slice(-5)}
							{@const primerRecienteTZ = historialRecienteTZ[0] || null}
							{@const ladoTZ = String(oportunidad.side || '').toUpperCase()}
							{@const referenciaTZ = Number(primerRegistroTZ?.precio_referencia)}
							{@const precioActualTZ = Number(ultimoRegistroTZ?.precio_observado)}
							{@const precioInicioRecienteTZ = Number(primerRecienteTZ?.precio_observado)}
							{@const distanciaFavorableTZ = ladoTZ === 'BUY' ? precioActualTZ - referenciaTZ : referenciaTZ - precioActualTZ}
							{@const cambioRecienteTZ = ladoTZ === 'BUY' ? precioActualTZ - precioInicioRecienteTZ : precioInicioRecienteTZ - precioActualTZ}
							{@const promedioMovimientoTZ = historialRecienteTZ.length > 1 ? historialRecienteTZ.slice(1).reduce((total, registro, indice) => total + Math.abs(Number(registro.precio_observado) - Number(historialRecienteTZ[indice].precio_observado)), 0) / (historialRecienteTZ.length - 1) : 0}
							{@const movimientoLeveTZ = Math.abs(cambioRecienteTZ) <= promedioMovimientoTZ}
							{@const estadoEvolucionTZ = !primerRegistroTZ || historialRecienteTZ.length < 2 || !Number.isFinite(distanciaFavorableTZ) || !Number.isFinite(cambioRecienteTZ) || cambioRecienteTZ === 0 || distanciaFavorableTZ === 0
								? 'OBSERVANDO'
								: distanciaFavorableTZ > 0
									? (cambioRecienteTZ > 0 ? (movimientoLeveTZ ? 'AVANCE LEVE' : 'AVANCE FAVORABLE') : (movimientoLeveTZ ? 'RETROCESO LEVE' : 'RETROCESO'))
									: (cambioRecienteTZ > 0 ? (movimientoLeveTZ ? 'RECUPERACIÓN LEVE' : 'RECUPERACIÓN PARCIAL') : (movimientoLeveTZ ? 'DETERIORO LEVE' : 'DETERIORO'))}
							{@const contextoEvolucionTZ = distanciaFavorableTZ > 0 ? 'En terreno favorable respecto al inicio' : distanciaFavorableTZ < 0 ? 'Aún en terreno adverso respecto al inicio' : 'En el precio de referencia'}
							<div class="autonomous-history">
							<strong>Evolución histórica LONG / SHORT</strong>
							{#if primerRegistroTZ}
								<div class="autonomous-evolution-summary">
									<div>
										<span>Estado actual</span>
										<strong>{estadoEvolucionTZ}</strong>
									</div>
									<div>
										<span>Situación frente al inicio</span>
										<strong>{contextoEvolucionTZ}</strong>
									</div>
									<div>
										<span>Distancia al inicio</span>
										<strong>{formato(Math.abs(distanciaFavorableTZ), 4)} puntos {distanciaFavorableTZ > 0 ? 'a favor' : distanciaFavorableTZ < 0 ? 'en contra' : ''}</strong>
									</div>
								</div>
								<details class="autonomous-history-more">
									<summary>⌄ Ver gráfica y registros históricos</summary>
								<div class="autonomous-prices">
									<div><span>Precio inicial</span><strong>{formato(primerRegistroTZ.precio_referencia, 4)}</strong></div>
									<div><span>Último precio</span><strong>{formato(ultimoRegistroTZ.precio_observado, 4)}</strong></div>
									<div><span>Máximo avance</span><strong>{formato(maxFavorableTZ, 4)}</strong></div>
									<div><span>Máximo retroceso</span><strong>{formato(maxAdversoTZ, 4)}</strong></div>
								</div>
								<div class="autonomous-chart">
									<div class="autonomous-chart-heading">
										<strong>Trayectoria del precio</strong>
										<span>Desde el inicio del seguimiento</span>
									</div>
									<svg viewBox="0 0 600 150" preserveAspectRatio="none" role="img" aria-label="Gráfica histórica del precio y referencia inicial">
										<line class="chart-grid" x1="24" y1="24" x2="576" y2="24" />
										<line class="chart-grid" x1="24" y1="75" x2="576" y2="75" />
										<line class="chart-grid" x1="24" y1="126" x2="576" y2="126" />
										<line class="chart-reference" x1="24" y1={referenciaYGraficaTZ} x2="576" y2={referenciaYGraficaTZ} />
										<polyline class="chart-price-line" points={puntosGraficaTZ} />
										<circle class="chart-start-point" cx="24" cy={126 - ((Number(historialTZ[0].precio_observado) - minimoGraficaTZ) / rangoGraficaTZ) * 102} r="4" />
										<circle class="chart-current-point" cx={24 + (historialTZ.length - 1) * 552 / Math.max(historialTZ.length - 1, 1)} cy={126 - ((Number(ultimoRegistroTZ.precio_observado) - minimoGraficaTZ) / rangoGraficaTZ) * 102} r="5" />
										<circle class="chart-extreme-high" cx={xMaximoGraficaTZ} cy={yMaximoGraficaTZ} r="4" />
										<circle class="chart-extreme-low" cx={xMinimoGraficaTZ} cy={yMinimoGraficaTZ} r="4" />
									</svg>
									<div class="autonomous-chart-legend">
										<span><i class="legend-price"></i> Precio</span>
										<span><i class="legend-reference"></i> Referencia inicial</span>
										<span><i class="legend-high"></i> Máximo</span>
										<span><i class="legend-low"></i> Mínimo</span>
									</div>
								</div>
								<div class="autonomous-history-list">
									{#each historialTZ.slice(-8) as registro (registro.bar_time_ms)}
										<div>
										<span>{new Date(Number(registro.bar_time_ms)).toLocaleString()}</span>
										<strong>{formato(registro.precio_observado, 4)}</strong>
										<small>+{formato(registro.movimiento_favorable, 4)} / -{formato(registro.movimiento_adverso, 4)}</small>
										</div>
									{/each}
								</div>
								</details>
							{:else}
								<p>Sin registros de evolución todavía. Se mostrarán al comenzar el seguimiento M5.</p>
							{/if}
							</div>
						{/if}

						<details class="autonomous-more">
							<summary>⌄ Ver explicación y horarios</summary>
						{#if oportunidad.detalle}
							<p class="autonomous-detail">{oportunidad.detalle}</p>
						{/if}

						<div class="autonomous-times">
							<span>Inicio: {oportunidad.started_at ? new Date(oportunidad.started_at).toLocaleString() : '—'}</span>
							<span>Evaluación: {oportunidad.last_evaluated_at ? new Date(oportunidad.last_evaluated_at).toLocaleString() : '—'}</span>
						</div>
						</details>
						{#if mostrarOcultasTradingZone}
							<div class="autonomous-card-actions">
								<button class="secondary-button" on:click={() => restaurarOportunidadTradingZone(oportunidad.id)}>Restaurar</button>
							</div>
						{/if}
					</article>
				{/each}
			</div>
		{/if}
	</section>

	<section class="stats-section">
		<div class="section-heading">
			<div>
				<h2>Resumen operativo</h2>
				<p>Indicadores basados en registros reales.</p>
			</div>
		</div>

		<div class="stats-grid">
			<article class="stat-card">
				<span>Operaciones positivas</span>
				<strong>{rendimiento.positivas}</strong>
				<small>Salida favorable según BUY / SELL</small>
			</article>

			<article class="stat-card">
				<span>Operaciones negativas</span>
				<strong>{rendimiento.negativas}</strong>
				<small>Salida desfavorable según BUY / SELL</small>
			</article>

			<article class="stat-card">
				<span>Break even (BE)</span>
				<strong>{rendimiento.be}</strong>
				<small>Entrada y salida al mismo precio</small>
			</article>

			<article class="stat-card">
				<span>Porcentaje de acierto</span>
				<strong>{rendimiento.tasa === null ? '—' : `${rendimiento.tasa.toFixed(1)}%`}</strong>
				<small>Positivas / (positivas + negativas)</small>
			</article>
		</div>
		<p class="stats-note">Solo operaciones cerradas. Los BE y las operaciones abiertas no entran en el porcentaje de acierto.</p>
	</section>

	<section class="records-section">
		<div class="trading-tabs" role="tablist" aria-label="Gestión de trading">
			<button
				class:active={pestanaTrading === 'oportunidades'}
				class="trading-tab"
				role="tab"
				aria-selected={pestanaTrading === 'oportunidades'}
				on:click={() => pestanaTrading = 'oportunidades'}
			>
				Oportunidades
				<span>{oportunidades.length}</span>
			</button>
			<button
				class:active={pestanaTrading === 'registros'}
				class="trading-tab"
				role="tab"
				aria-selected={pestanaTrading === 'registros'}
				on:click={() => pestanaTrading = 'registros'}
			>
				Registros
				<span>{eventos.length}</span>
			</button>
			<button
				class:active={pestanaTrading === 'ejecuciones'}
				class="trading-tab"
				role="tab"
				aria-selected={pestanaTrading === 'ejecuciones'}
				on:click={() => pestanaTrading = 'ejecuciones'}
			>
				Ejecuciones
				<span>{operaciones.length}</span>
			</button>
			<button
				class:active={pestanaTrading === 'early'}
				class="trading-tab"
				role="tab"
				aria-selected={pestanaTrading === 'early'}
				on:click={() => pestanaTrading = 'early'}
			>
				ORIGINAL D1 EARLY
				<span>{resumenOriginalD1Early.total}</span>
			</button>
		</div>

		{#if pestanaTrading === 'registros' || pestanaTrading === 'oportunidades'}
			<div class="tab-content">
				<div class="panel">
					<div class="panel-heading">
						<div>
							<h2>{pestanaTrading === 'oportunidades' ? 'Actividad ORIGINAL D1' : 'Actividad reciente'}</h2>
							<p>{pestanaTrading === 'oportunidades'
								? 'Señales, alertas y pruebas del motor ORIGINAL_D1.'
								: 'Últimas transiciones recibidas y guardadas desde MT5.'}</p>
						</div>
						{#if pestanaTrading === 'registros'}
						<div class="panel-actions">
							<button class="secondary-button" on:click={seleccionarEventosDisponibles}>
								{#if eventos.filter((evento) => !evento.operacion_vinculada).length > 0 && eventos.filter((evento) => !evento.operacion_vinculada).every((evento) => seleccionEventos.includes(evento.id))}
									Desmarcar todas
								{:else}
									Seleccionar todas
								{/if}
							</button>
							{#if seleccionEventos.length > 0}
								<button class="danger-button" on:click={borrarEventosSeleccionados}>
									Eliminar ({seleccionEventos.length})
								</button>
							{/if}
							<button
								class="secondary-button"
								on:click={ejecutarWorker}
								disabled={workerEnCurso}
							>
								{workerEnCurso ? 'Procesando cola…' : 'Procesar cola'}
							</button>
							<span class="panel-icon">◷</span>
						</div>
						{:else}
							<span class="panel-icon">◎</span>
						{/if}
					</div>

					{#if pestanaTrading === 'registros' && workerError}
						<div class="mt5-message error">{workerError}</div>
					{:else if pestanaTrading === 'registros' && workerResumen}
						<div class="mt5-message success">
							<strong>Resultado del procesamiento:</strong>
							{workerResumen.reclamadas} reclamadas ·
							{workerResumen.completadas} completadas ·
							{workerResumen.reintentadas} reintentadas ·
							{workerResumen.dead} DEAD ·
							{workerResumen.pendientes_confirmacion} pendientes de confirmación ·
							{workerResumen.tiempo_ms} ms
							{#if workerResumen.limite_tiempo_alcanzado}
								· Límite de tiempo alcanzado.
							{/if}
						</div>
					{/if}

					{#if errorEventos}
						<div class="mt5-message error">{errorEventos}</div>
					{:else if mensajeEventos}
						<div class="mt5-message success">{mensajeEventos}</div>
					{:else if cargandoEventos && (pestanaTrading === 'oportunidades' ? oportunidades.length : eventos.length) === 0}
						<div class="empty-state"><strong>{pestanaTrading === 'oportunidades' ? 'Cargando actividad ORIGINAL D1…' : 'Cargando historial MT5…'}</strong></div>
					{:else if (pestanaTrading === 'oportunidades' ? oportunidades : eventos).length > 0}
						<div class="event-list">
							{#each (pestanaTrading === 'oportunidades' ? oportunidades : eventos) as evento (evento.id)}
								{@const esOriginalD1 = evento.raw_event?.engine === 'ORIGINAL_D1'}
								{@const esPruebaEA = evento.event_type === 'EA_CONNECTION_TEST'}
								{@const datosD1 = esOriginalD1 ? evento.raw_event : null}
								{@const contextoD1 = datosD1?.context?.D1 || null}
								{@const continuidadEvento = esOriginalD1 || esPruebaEA ? null : snapshots.find((item) => item.market === evento.market)?.snapshot?.continuidad?.M1}
								{@const precioEvento = Number(evento.event_price)}
								{@const stopEvento = esOriginalD1
									? datosD1?.stop_loss ?? null
									: !esPruebaEA && continuidadEvento?.atr14 > 0 && precioEvento > 0
										? precioEvento + (evento.side === 'BUY' ? -1 : 1) * continuidadEvento.atr14 * 1.6
										: null}
								<div class="event-row">
									{#if pestanaTrading === 'registros'}
										<input
										class="row-check"
										type="checkbox"
										checked={seleccionEventos.includes(evento.id)}
										disabled={evento.operacion_vinculada}
										on:change={() => alternarSeleccion(evento.id, 'evento')}
										aria-label="Seleccionar evento"
										/>
									{/if}
									<div class="event-main">
										<strong>{nombreEvento(evento.event_type)}</strong>
										<span>{evento.market} · {evento.side || '—'} · {evento.route || '—'}</span>
										{#if esOriginalD1}
											<div class="context-reading event-context-reading">
											<details class="reading-collapse">
												<summary class="reading-group mixed">
													<strong>{evento.event_type === 'ORIGINAL_D1_ENTRY_SIGNAL' ? 'Estrategia ORIGINAL D1 · Entrada detectada' : 'Estrategia ORIGINAL D1 · Cruce contrario'}</strong>
												</summary>
												<div class="reading-hidden-content">
													{#if contextoD1}
														<span>Cierre D1: {formato(contextoD1.close, 2)}</span>
													<span>EMA 9: {formato(contextoD1.ema9, 2)} · EMA 20: {formato(contextoD1.ema20, 2)}</span>
													<span>EMA 200: {formato(contextoD1.ema200, 2)}</span>
													<span>ATR 14: {formato(datosD1.atr14, 2)} · Multiplicador: {formato(datosD1.atr_multiplier, 1)}</span>
													{#if datosD1.stop_loss != null}
														<span>Stop loss inicial fijo: {formato(datosD1.stop_loss, 2)}</span>
														<span>Distancia al stop: {formato(Math.abs(precioEvento - Number(datosD1.stop_loss)), 2)}</span>
													{:else}
														<span>Alerta de contexto: cruce contrario. No genera un stop nuevo ni cierra la operación.</span>
													{/if}
												{:else}
													<span>El evento no contiene contexto D1 completo.</span>
												{/if}
												<small class="reading-note">Estrategia independiente basada en vela D1 cerrada. El stop inicial permanece fijo; las alertas no ejecutan operaciones ni cierran posiciones.</small>
												</div>
											</details>
										</div>
										{:else if esPruebaEA}
											<div class="context-reading event-context-reading">
												<details class="reading-collapse" open>
													<summary class="reading-group mixed">
														<strong>Prueba de conexión del EA · TEST</strong>
													</summary>
													<div class="reading-hidden-content">
														<span>El EA envió correctamente este evento a la API y fue registrado en Supabase.</span>
														<span>Ruta verificada: EA MT5 → WebRequest → API → Supabase → CRM.</span>
														<small class="reading-note">Evento de diagnóstico. No representa una señal, oportunidad ni operación de trading.</small>
													</div>
												</details>
											</div>
										{:else}
											{@const lecturaTZ = evaluarTradingZone(evento)}
											{@const estrategia = evaluarEstrategiaIntradia(evento)}
											{@const rumboAutonomo = evaluarRumboAutonomo(evento.market)}
										{#if evento.event_type === 'ENTRY_SETUP_STARTED' || evento.event_type === 'ENTRY_SETUP_CONFIRMED'}
											{@const lecturaEvento = analizarEvento(evento)}
											<div class="context-reading event-context-reading">
												<details class="reading-collapse">
								<summary class={`reading-group ${lecturaEvento.clase}`}>
									<strong>{lecturaEvento.titulo}</strong>
								</summary>
								<div class="reading-hidden-content">
									<span>{lecturaEvento.detalle}</span>
									<small class="reading-note">Evaluación contextual de la oportunidad antes de tomarla. No modifica la señal BUY/SELL ni decide automáticamente la entrada.</small>
								</div>
							</details>
											</div>
										{/if}
										<div class="context-reading intraday-reading">
	<details class="reading-collapse">
							<summary class={`reading-group ${estrategia.clase}`}>
								<strong>Estrategia intradía · {estrategia.titulo}</strong>
							</summary>
							<div class="reading-hidden-content">
								<span>{estrategia.detalle}</span>
								<small class="reading-note">Evaluación auxiliar con tendencia, EMA 9/20, EMA 200 y TradingZone. No ejecuta operaciones ni modifica la señal original.</small>
							</div>
						</details>
</div>
<div class="context-reading tradingzone-reading">
											<details class="reading-collapse">
								<summary class={`reading-group ${rumboAutonomo?.clase || 'mixed'}`}>
									<strong>TradingZone autónomo · {rumboAutonomo?.rumbo || 'ESPERAR'}</strong>
								</summary>
								<div class="reading-hidden-content">
												<strong>TradingZone autónomo · {rumboAutonomo?.rumbo || 'ESPERAR'}</strong>
												{#if rumboAutonomo}
													<span>Etapa: {rumboAutonomo.etapa.replaceAll('_', ' ')} · Puntaje: {rumboAutonomo.puntaje ?? '—'}</span>
													<span>Tendencia H4: {rumboAutonomo.h4} · Tendencia M30: {rumboAutonomo.m30}</span>
													<span>Soporte: {rumboAutonomo.soporte} · Resistencia: {rumboAutonomo.resistencia}</span>
													<span>{rumboAutonomo.lectura}</span>
													<span>Opinión autónoma: {rumboAutonomo.oportunidad.opinion || 'ESPERAR'} · Estado: {rumboAutonomo.oportunidad.estado}</span>
												{:else}
													<span>No hay un escenario autónomo activo para este mercado. TradingZone continúa observando.</span>
												{/if}
								</div>
							</details>
											<details class="reading-collapse">
								<summary class={`reading-group ${lecturaTZ.clase}`}>
									<strong>TradingZone · {lecturaTZ.titulo}</strong>
								</summary>
								<div class="reading-hidden-content">
												<span>{lecturaTZ.detalle}</span>
												{#if lecturaTZ.evaluacion}
													{@const tz = lecturaTZ.evaluacion}
													{@const niveles = lecturaTZ.niveles}
													<span>Setup: {tz.setup} · Dirección: {tz.signal_side}</span>
													<span>Entrada: {formato(tz.entry_price, 2)} · SL: {formato(tz.stop_loss, 2)} · TP: {formato(tz.take_profit, 2)} · RR: {formato(tz.risk_reward, 2)}</span>
													{#if niveles}
														<div class="context-grid">
															<section class="context-block">
																<strong>RESISTENCIA SUPERIOR</strong>
																<span>{niveles.superior.min != null ? `${formato(niveles.superior.min, 2)} – ${formato(niveles.superior.max, 2)}` : 'Sin nivel activo'}</span>
																<span>{niveles.superior.estado} · {niveles.superior.funcion || 'Sin función'}</span>
																<span>Distancia: {formato(niveles.superior.distancia, 2)} ATR</span>
										{#if niveles.superior.estructura}
											{@const e = niveles.superior.estructura}
											<strong>Lectura: {e.lectura_estructura || 'SIN DATO'}</strong>
											<span>Contactos: {e.contactos_recientes ?? 0} · Defensas fuertes: {e.defensas_fuertes ?? 0} · Débiles: {e.defensas_debiles ?? 0}</span>
											<span>Barridas falsas: {e.barridas_falsas ?? 0} · Presiones de ruptura: {e.presiones_ruptura ?? 0}</span>
											<span>Penetración: {formato(e.penetracion_atr, 2)} ATR · Reacción: {formato(e.reaccion_atr, 2)} ATR</span>
											<span>Ancho de zona: {formato(e.ancho_atr, 2)} ATR</span>
										{:else}
											<span>Métricas estructurales pendientes.</span>
										{/if}
															
										{#if niveles.v2.resistencia}
											{@const v2 = niveles.v2.resistencia}
											<strong>TradingZone V2 · {v2.jerarquia_calculada}</strong>
											<span>Distancia estructural: {formato(v2.distancia_atr, 2)} ATR · {v2.proximidad}</span>
<span>Zona V2: {formato(v2.zone_low, 2)} – {formato(v2.zone_high, 2)}</span>
											<span>Pivotes: {v2.pivot_count} · Contactos: {v2.touch_count} · Defensas: {v2.defense_count} · Rechazos: {v2.rejection_count}</span>
											<span>Rupturas: {v2.breakout_count} · Retesteos: {v2.retest_count}</span>
											<span>{v2.lectura_presion} · Presión: {v2.pressure_side}</span>
											<span>ATR: {v2.lectura_atr} · Ratio: {formato(v2.atr_ratio, 2)}</span>
											<span>{v2.capacidad_ruptura}</span>
										{:else}
											<span>TradingZone V2: no hay resistencia activa aplicable al precio actual.</span>
										{/if}
</section>
															<section class="context-block">
																<strong>SOPORTE INFERIOR</strong>
																<span>{niveles.inferior.min != null ? `${formato(niveles.inferior.min, 2)} – ${formato(niveles.inferior.max, 2)}` : 'Sin nivel activo'}</span>
																<span>{niveles.inferior.estado} · {niveles.inferior.funcion || 'Sin función'}</span>
																<span>Distancia: {formato(niveles.inferior.distancia, 2)} ATR</span>
										{#if niveles.inferior.estructura}
											{@const e = niveles.inferior.estructura}
											<strong>Lectura: {e.lectura_estructura || 'SIN DATO'}</strong>
											<span>Contactos: {e.contactos_recientes ?? 0} · Defensas fuertes: {e.defensas_fuertes ?? 0} · Débiles: {e.defensas_debiles ?? 0}</span>
											<span>Barridas falsas: {e.barridas_falsas ?? 0} · Presiones de ruptura: {e.presiones_ruptura ?? 0}</span>
											<span>Penetración: {formato(e.penetracion_atr, 2)} ATR · Reacción: {formato(e.reaccion_atr, 2)} ATR</span>
											<span>Ancho de zona: {formato(e.ancho_atr, 2)} ATR</span>
										{:else}
											<span>Métricas estructurales pendientes.</span>
										{/if}
															
										{#if niveles.v2.soporte}
											{@const v2 = niveles.v2.soporte}
											<strong>TradingZone V2 · {v2.jerarquia_calculada}</strong>
											<span>Distancia estructural: {formato(v2.distancia_atr, 2)} ATR · {v2.proximidad}</span>
<span>Zona V2: {formato(v2.zone_low, 2)} – {formato(v2.zone_high, 2)}</span>
											<span>Pivotes: {v2.pivot_count} · Contactos: {v2.touch_count} · Defensas: {v2.defense_count} · Rechazos: {v2.rejection_count}</span>
											<span>Rupturas: {v2.breakout_count} · Retesteos: {v2.retest_count}</span>
											<span>{v2.lectura_presion} · Presión: {v2.pressure_side}</span>
											<span>ATR: {v2.lectura_atr} · Ratio: {formato(v2.atr_ratio, 2)}</span>
											<span>{v2.capacidad_ruptura}</span>
										{:else}
											<span>TradingZone V2: no hay soporte activa aplicable al precio actual.</span>
										{/if}
</section>
															<section class="context-block">
																<strong>RESISTENCIA ROTA</strong>
																{#if niveles.rotoSuperior}
																	<span>{formato(niveles.rotoSuperior.zona_min, 2)} – {formato(niveles.rotoSuperior.zona_max, 2)}</span>
																	<span>ROTA · Función confirmada: {niveles.rotoSuperior.funcion_confirmada || 'Sin confirmar'}</span>
																{:else}
																	<span>No hay resistencia rota cercana.</span>
																{/if}
															</section>
															<section class="context-block">
																<strong>SOPORTE ROTO</strong>
																{#if niveles.rotoInferior}
																	<span>{formato(niveles.rotoInferior.zona_min, 2)} – {formato(niveles.rotoInferior.zona_max, 2)}</span>
																	<span>ROTA · Función confirmada: {niveles.rotoInferior.funcion_confirmada || 'Sin confirmar'}</span>
																{:else}
																	<span>No hay soporte roto cercano.</span>
																{/if}
															</section>
														</div>
													{/if}
													{#if niveles.confluenciaTradicional}
							<div class="context-block">
								<strong>CONFLUENCIA · NIVELES TRADICIONALES</strong>
								<span>El soporte y la resistencia tradicionales se superponen.</span>
								<span>Zona compartida: {formato(niveles.confluenciaTradicional.min, 2)} – {formato(niveles.confluenciaTradicional.max, 2)}</span>
								<span>Ancho compartido: {formato(niveles.confluenciaTradicional.ancho, 2)} puntos.</span>
							</div>
						{/if}

						{#if niveles.v2.confluencia}
							<div class="context-block">
								<strong>CONFLUENCIA · ESTRUCTURAS V2</strong>
								<span>Las zonas estructurales V2 de soporte y resistencia se superponen.</span>
								<span>Zona compartida: {formato(niveles.v2.confluencia.min, 2)} – {formato(niveles.v2.confluencia.max, 2)}</span>
								<span>Ancho compartido: {formato(niveles.v2.confluencia.ancho, 2)} puntos.</span>
							</div>
						{:else if niveles.v2.resistencia && niveles.v2.soporte}
							<div class="context-block">
								<strong>ESTRUCTURAS V2 · SIN SOLAPAMIENTO</strong>
								<span>Soporte y resistencia V2 son zonas independientes.</span>
								<span>Separación entre zonas: {formato(niveles.v2.separacion, 2)} puntos.</span>
							</div>
						{/if}

						{#if tz.motivo}<span>Motivo: {tz.motivo}</span>{/if}
													<small class="reading-note">Evaluación independiente. No modifica la señal original ni ejecuta operaciones.</small>
												{/if}
											</div>
							</details>
										</div>
										{/if}
									</div>
									<div class="event-detail">
										{#if esPruebaEA}
											<strong>OK · EA</strong>
											<small>{fecha(evento.event_time_ms)}</small>
											<small>Prueba de conexión</small>
										{:else}
											<strong>{formato(evento.event_price, 2)}</strong>
											<small>{fecha(evento.event_time_ms)}</small>
										{/if}
										{#if stopEvento != null}
											<small>{esOriginalD1 ? 'STOP FIJO ORIGINAL D1:' : 'STOP ATR 1.6:'} <strong>{formato(stopEvento, 2)}</strong></small>
											<small>Distancia: {formato(Math.abs(precioEvento - stopEvento), 2)}</small>
										{:else}
											<small>{esOriginalD1 ? 'SIN STOP · ALERTA DE CONTEXTO' : 'STOP ATR: sin datos'}</small>
										{/if}
									</div>
									{#if evento.event_type === 'ORIGINAL_D1_ENTRY_SIGNAL' ||
										(pestanaTrading === 'registros' &&
											['ENTRY_SETUP_STARTED', 'ENTRY_SETUP_CONFIRMED'].includes(evento.event_type))}
										{#if evento.operacion_vinculada || operaciones.some((op) => op.evento_id === evento.id)}
											<span class="taken-label">Tomada</span>
										{:else}
											<button class="take-button" on:click={() => tomarEvento(evento)}>Tomar</button>
										{/if}
									{/if}
								</div>
							{/each}
						</div>
					{:else}
						<div class="empty-state">
							<div class="empty-icon">⌁</div>
							<strong>{pestanaTrading === 'oportunidades' ? 'Sin actividad ORIGINAL D1 todavía' : 'Sin eventos registrados todavía'}</strong>
							<p>{pestanaTrading === 'oportunidades'
								? 'Cuando ORIGINAL_D1 envíe señales, alertas o pruebas, aparecerán aquí.'
								: 'Cuando el EA registre una transición, aparecerá aquí.'}</p>
						</div>
					{/if}
				</div>

				{#if errorOperaciones}
					<div class="mt5-message error">{errorOperaciones}</div>
				{/if}
				{#if mensajeOperaciones}
					<div class="mt5-message success">{mensajeOperaciones}</div>
				{/if}

				{#if pestanaTrading === 'registros'}
				<div class="panel system-panel">
					<div class="panel-heading">
						<div>
							<h2>Estado del sistema</h2>
							<p>Componentes de la integración.</p>
						</div>
						<span class="panel-icon">⚙</span>
					</div>
					<div class="system-list">
						<div class="system-row">
							<div><strong>Indicador Pine Script</strong><small>Versión 5.8</small></div>
							<span class="system-badge ready">Compilado</span>
						</div>
						<div class="system-row">
							<div><strong>API de recepción</strong><small>Webhook MT5</small></div>
							<span class="system-badge pending">Pendiente</span>
						</div>
						<div class="system-row">
							<div><strong>Base de datos</strong><small>Historial de eventos</small></div>
							<span class="system-badge pending">Pendiente</span>
						</div>
						<div class="system-row">
							<div><strong>Historial y análisis</strong><small>Estadísticas y resultados</small></div>
							<span class="system-badge pending">Pendiente</span>
						</div>
					</div>
				</div>
				{/if}
			</div>
		{:else if pestanaTrading === 'early'}
			<div class="tab-content">
				<div class="panel">
					<div class="panel-heading">
						<div>
							<h2>ORIGINAL D1 EARLY</h2>
							<p>Avisos anticipados independientes. No son entradas ni órdenes de operación.</p>
						</div>
						<button class="secondary-button" on:click={cargarOriginalD1Early} disabled={cargandoOriginalD1Early}>
							{cargandoOriginalD1Early ? 'Actualizando…' : 'Actualizar'}
						</button>
					</div>

					{#if errorOriginalD1Early}
						<div class="mt5-message error">{errorOriginalD1Early}</div>
					{/if}

					<div class="early-summary">
						<div class="early-stat"><span>En aproximación</span><strong>{resumenOriginalD1Early.approaching}</strong></div>
						<div class="early-stat"><span>Cruce provisional</span><strong>{resumenOriginalD1Early.cross_provisional}</strong></div>
						<div class="early-stat"><span>Cruce descartado</span><strong>{resumenOriginalD1Early.cross_discarded}</strong></div>
						<div class="early-stat"><span>Confirmados</span><strong>{resumenOriginalD1Early.confirmed}</strong></div>
						<div class="early-stat"><span>Expirados</span><strong>{resumenOriginalD1Early.expired}</strong></div>
					</div>
				</div>

				<div class="panel">
					<div class="panel-heading">
						<div>
							<h2>Estado actual por oportunidad</h2>
							<p>Último estado persistido de cada oportunidad EARLY.</p>
						</div>
						<div class="autonomous-controls">
							<span class="autonomous-count">{alertasOriginalD1Early.filter((a) => ['APPROACHING', 'CROSS_PROVISIONAL'].includes(a.status)).length} activas</span>
							<button class="secondary-button" on:click={() => mostrarAuditoriaEarly = !mostrarAuditoriaEarly}>
								{mostrarAuditoriaEarly ? 'Ocultar auditoría' : 'Mostrar auditoría'}
							</button>
							<button class="secondary-button" on:click={() => { mostrarOcultasEarly = !mostrarOcultasEarly; seleccionEarly = []; }}>
								{mostrarOcultasEarly ? 'Volver a oportunidades' : `Mostrar ocultas (${oportunidadesEarlyOcultas.length})`}
							</button>
							{#if !mostrarOcultasEarly}
								<button class="secondary-button" disabled={seleccionEarly.length === 0} on:click={ocultarSeleccionadasEarly}>
									Ocultar seleccionadas ({seleccionEarly.length})
								</button>
							{/if}
						</div>
						<span class="panel-icon">◷</span>
					</div>

					{#if cargandoOriginalD1Early && alertasOriginalD1Early.length === 0}
						<div class="empty-state"><strong>Cargando avisos EARLY…</strong></div>
					{:else if alertasOriginalD1Early.length > 0}
						<div class="early-list">
							{#each alertasOriginalD1Early.filter((a) => (mostrarAuditoriaEarly || mostrarOcultasEarly || ['APPROACHING', 'CROSS_PROVISIONAL'].includes(a.status)) && (mostrarOcultasEarly ? oportunidadesEarlyOcultas.includes(a.id) : !oportunidadesEarlyOcultas.includes(a.id))) as alerta (alerta.id)}
								<article class="early-card">
									<div class="early-card-heading">
										{#if mostrarOcultasEarly}
											<button class="secondary-button" on:click={() => restaurarEarly(alerta.id)}>Restaurar</button>
										{:else}
											<label class="autonomous-select">
											<input type="checkbox" checked={seleccionEarly.includes(alerta.id)} on:change={(event) => seleccionarEarly(alerta.id, event.currentTarget.checked)} />
											<span>Seleccionar</span>
										</label>
										{/if}
										<div>
											<strong>{alerta.market} · {etiquetaLadoEarly(alerta.side)}</strong>
											<small>{alerta.tv_symbol} · Oportunidad {alerta.opportunity_id}</small>
										</div>
										<span class="early-status">{etiquetaEstadoEarly(alerta.status, alerta.side, alerta.raw_event?.reason || alerta.reason)}</span>
									</div>
									<div class="early-values">
										<span>Precio: <strong>{alerta.event_price ?? '—'}</strong></span>
										<span>EMA 9: <strong>{alerta.ema9 ?? '—'}</strong></span>
										<span>EMA 20: <strong>{alerta.ema20 ?? '—'}</strong></span>
										<span>EMA 200: <strong>{alerta.ema200 ?? '—'}</strong></span>
										<span>ATR 14: <strong>{alerta.atr14 ?? '—'}</strong></span>
										<span>Distancia / ATR: <strong>{alerta.distance_atr_ratio ?? '—'}</strong></span>
									</div>
									<div class="early-card-footer">
										<span>Inicio D1: {Number.isFinite(Number(alerta.d1_open_time_ms)) ? new Date(Number(alerta.d1_open_time_ms)).toLocaleString('es-HN') : '—'}</span>
										<span>Transición #{alerta.last_transition_seq}</span>
										<span>Actualizado: {new Date(alerta.last_transition_at).toLocaleString('es-HN')}</span>
									</div>
									{#if alerta.raw_event?.early_label || alerta.raw_event?.counter_signal_side}
										<p class="early-note">
											{alerta.raw_event?.early_label || ''}
											{#if alerta.raw_event?.counter_signal_side}
												· Giro contrario: {alerta.raw_event.counter_signal_side}
											{/if}
										</p>
									{/if}
								</article>
							{/each}
						</div>
					{:else}
						<div class="empty-state">
							<div class="empty-icon">◷</div>
							<strong>Sin avisos ORIGINAL D1 EARLY</strong>
							<p>Cuando el EA envíe una transición anticipada, aparecerá aquí.</p>
						</div>
					{/if}
				</div>

				<div class="panel">
					<div class="panel-heading">
						<div>
							<h2>Historial de transiciones</h2>
							<p>Registro cronológico inmutable de los cambios de estado recibidos.</p>
						</div>
						<span class="panel-icon">≋</span>
					</div>

					{#if historialOriginalD1Early.length > 0}
						<div class="early-history">
							{#each historialOriginalD1Early as transicion (transicion.id)}
								<div class="early-history-row">
									<div>
										<strong>{alertasOriginalD1Early.find((item) => item.id === transicion.early_alert_id)?.market || 'Oportunidad EARLY'} · {etiquetaEstadoEarly(transicion.to_status, alertasOriginalD1Early.find((item) => item.id === transicion.early_alert_id)?.side, transicion.reason)}</strong>
										<small>{transicion.from_status ? etiquetaEstadoEarly(transicion.from_status, alertasOriginalD1Early.find((item) => item.id === transicion.early_alert_id)?.side) : 'Estado inicial'} → {etiquetaEstadoEarly(transicion.to_status, alertasOriginalD1Early.find((item) => item.id === transicion.early_alert_id)?.side, transicion.reason)}</small>
										{#if transicion.reason}<small>{etiquetaMotivoEarly(transicion.reason)}</small>{/if}
									</div>
									<div class="early-history-meta">
										<span>Secuencia #{transicion.transition_seq}</span>
										<span>{new Date(transicion.created_at).toLocaleString('es-HN')}</span>
									</div>
								</div>
							{/each}
						</div>
					{:else}
						<div class="empty-state"><strong>Sin transiciones registradas</strong><p>El historial aparecerá cuando se reciban los primeros avisos.</p></div>
					{/if}
				</div>
			</div>
		{:else}
			<div class="tab-content">
				<div class="panel">
					<div class="panel-heading">
						<div>
							<h2>Nueva operación manual</h2>
							<p>Registra una operación que no provenga de una oportunidad MT5.</p>
						</div>
					</div>

					<form class="operation-form" on:submit|preventDefault={registrarOperacion}>
						<label>
							<span>Mercado</span>
							<select bind:value={nuevoMercado}>
								<option value="BTCUSD">BTCUSD</option>
								<option value="US100Cash">US100Cash</option>
								<option value="GOLD">GOLD</option>
								<option value="US30Cash">US30Cash</option>
							</select>
						</label>
						<label>
							<span>Dirección</span>
							<select bind:value={nuevoLado}>
								<option value="BUY">BUY</option>
								<option value="SELL">SELL</option>
							</select>
						</label>
						<label>
							<span>Precio de entrada</span>
							<input type="number" min="0" step="any" bind:value={nuevoPrecio} placeholder="Precio de entrada" required />
						</label>
						<label class="notes-field">
							<span>Nota (opcional)</span>
							<input type="text" bind:value={nuevoComentario} placeholder="Contexto de la operación" />
						</label>
						<button class="take-button form-submit" type="submit">Registrar operación</button>
					</form>
				</div>

				{#if errorOperaciones}
					<div class="mt5-message error">{errorOperaciones}</div>
				{/if}
				{#if mensajeOperaciones}
					<div class="mt5-message success">{mensajeOperaciones}</div>
				{/if}

				<div class="panel">
					<div class="panel-heading">
						<div>
							<h2>Operaciones</h2>
							<p>Entradas tomadas desde Registros y operaciones manuales.</p>
						</div>
						{#if seleccionOperaciones.length > 0}
							<button class="danger-button" on:click={borrarOperacionesSeleccionadas}>
								Eliminar ({seleccionOperaciones.length})
							</button>
						{/if}
					</div>

					{#if cargandoOperaciones && operaciones.length === 0}
						<div class="empty-state"><strong>Cargando operaciones…</strong></div>
					{:else if operaciones.length > 0}
						<div class="operation-list">
							{#each operaciones as operacion (operacion.id)}
								<div class="operation-row">
									<input
										class="row-check"
										type="checkbox"
										checked={seleccionOperaciones.includes(operacion.id)}
										on:change={() => alternarSeleccion(operacion.id, 'operacion')}
										aria-label="Seleccionar operación"
									/>
									<div class="operation-main">
										<strong>{operacion.market} · {operacion.side}</strong>
										<span>Entrada: {formato(operacion.entry_price, 2)} · {fecha(operacion.opened_at)}</span>
										{#if operacion.notes}
											<small>{operacion.notes}</small>
										{/if}
										{#if operacion.contexto_evento?.context}
											{@const ctx = operacion.contexto_evento.context}
											<details class="context-details">
												<summary>Ver contexto técnico de entrada</summary>
												<div class="context-grid">
													<section class="context-block">
														<strong>M1 · EMAs y RSI</strong>
														<span>Tendencia: {tendencia(ctx.M1?.trend_state)}</span>
														<span>RSI: {formato(ctx.M1?.rsi)} · Media: {formato(ctx.M1?.rsi_ma)}</span>
														<span>Separación: {separacionRSI(ctx.M1?.rsi_separation)} · {direccionRSI(ctx.M1?.rsi_direction)}</span>
														<span>EMA 20: {formato(ctx.M1?.ema?.['20'])} · 50: {formato(ctx.M1?.ema?.['50'])}</span>
														<span>EMA 100: {formato(ctx.M1?.ema?.['100'])} · 200: {formato(ctx.M1?.ema?.['200'])}</span>
													</section>
													<section class="context-block">
														<strong>M5 · Estructura y ATR</strong>
														<span>Tendencia: {tendencia(ctx.M5?.trend_state)}</span>
														<span>RSI: {formato(ctx.M5?.rsi)} · Media: {formato(ctx.M5?.rsi_ma)}</span>
														<span>Separación: {separacionRSI(ctx.M5?.rsi_separation)} · {direccionRSI(ctx.M5?.rsi_direction)}</span>
														<span>Velas rojas: {ctx.M5?.red_count ?? '—'} · Verdes: {ctx.M5?.green_count ?? '—'}</span>
														<span>Reacción EMA200: {ctx.M5?.ema200_reaction ?? '—'} · Antigüedad: {ctx.M5?.ema200_reaction_age ?? '—'}</span>
														<span>ATR: {formato(ctx.M5?.atr_value)} · Ratio: {formato(ctx.M5?.atr_ratio)} · {estadoATR(ctx.M5?.atr_state)}</span>
													</section>
													<section class="context-block">
														<strong>M15 · Velas y liquidez</strong>
														<span>Tendencia: {tendencia(ctx.M15?.trend_state)}</span>
														<span>RSI: {formato(ctx.M15?.rsi)} · Media: {formato(ctx.M15?.rsi_ma)}</span>
														<span>Separación: {separacionRSI(ctx.M15?.rsi_separation)} · {direccionRSI(ctx.M15?.rsi_direction)}</span>
														<span>Mecha superior: {formato(ctx.M15?.upper_wick)} · Inferior: {formato(ctx.M15?.lower_wick)}</span>
														<span>Barrido máximo: {siNo(ctx.M15?.sweep_high)} · mínimo: {siNo(ctx.M15?.sweep_low)}</span>
														<span>Rojas: {ctx.M15?.red_closed ?? '—'} · Verdes: {ctx.M15?.green_closed ?? '—'} · Impulso: {siNo(ctx.M15?.impulse)}</span>
														<span>Corona: {ctx.M15?.crown ?? '—'}</span>
													</section>
													<section class="context-block">
														<strong>M30 · Transición</strong>
														<span>Tendencia: {tendencia(ctx.M30?.trend_state)}</span>
														<span>RSI: {formato(ctx.M30?.rsi)} · Media: {formato(ctx.M30?.rsi_ma)}</span>
														<span>Separación: {separacionRSI(ctx.M30?.rsi_separation)} · {direccionRSI(ctx.M30?.rsi_direction)}</span>
														<span>Transición: {ctx.M30?.transition ?? '—'}</span>
														<span>EMA20 bajo EMA100: {siNo(ctx.M30?.ema20_below100)} · Cerca: {siNo(ctx.M30?.ema20_near100)}</span>
														<span>EMA20 cayendo: {siNo(ctx.M30?.ema20_falling)} · RSI cayendo: {siNo(ctx.M30?.rsi_falling)}</span>
														<span>Cruce EMA100 abajo: {siNo(ctx.M30?.cross_down100)} · arriba: {siNo(ctx.M30?.cross_up100)}</span>
													</section>
												</div>
											</details>
										{/if}
									</div>
									{#if operacion.status === 'OPEN'}
										<div class="exit-control">
											<input
												type="number"
												min="0"
												step="any"
												bind:value={preciosSalida[operacion.id]}
												placeholder="Precio salida"
												aria-label="Precio de salida"
											/>
											<button class="close-button" on:click={() => cerrarOperacion(operacion.id)}>Cerrar</button>
										</div>
									{:else}
										<div class="operation-closed">
											<strong>Salida: {formato(operacion.exit_price, 2)}</strong>
											<span>Cerrada · {fecha(operacion.closed_at)}</span>
										</div>
									{/if}
								</div>
							{/each}
						</div>
					{:else}
						<div class="empty-state">
							<div class="empty-icon">↗</div>
							<strong>Sin operaciones registradas</strong>
							<p>Toma una oportunidad desde Registros o agrega una operación manual.</p>
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</section>

	<footer>
		ESTANCIA TRADING <span>·</span> HERRAMIENTA DE ANÁLISIS Y SEGUIMIENTO
	</footer>
</main>

<style>
	.trading-page {
		width: 100%;
		max-width: 1500px;
		margin: 0 auto;
		padding: 8px 4px 28px;
		color: #111827;
	}

	.page-header {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 20px;
		margin-bottom: 34px;
	}

	.eyebrow {
		display: flex;
		align-items: center;
		gap: 8px;
		color: #64748b;
		font-size: 10px;
		font-weight: 800;
		letter-spacing: 1.5px;
	}

	.status-dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: #16a34a;
	}

	h1 {
		margin: 9px 0 5px;
		font-size: clamp(28px, 4vw, 36px);
		font-weight: 800;
		letter-spacing: -1.5px;
	}

	.page-header p,
	.section-heading p,
	.panel-heading p {
		margin: 0;
		color: #64748b;
		font-size: 13px;
	}

	.header-status {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 7px;
	}

	.status-label {
		font-size: 11px;
		color: #64748b;
		font-weight: 600;
	}

	.pending {
		padding: 7px 11px;
		border: 1px solid #fde68a;
		background: #fffbeb;
		border-radius: 20px;
		color: #92400e;
		font-size: 11px;
		font-weight: 700;
	}

	.market-section,
	.stats-section {
		margin-bottom: 32px;
	}

	.section-heading {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
		margin-bottom: 16px;
	}

	.section-heading h2,
	.panel-heading h2 {
		margin: 0 0 5px;
		font-size: 17px;
		font-weight: 750;
		letter-spacing: -0.4px;
	}

	.section-count {
		color: #64748b;
		font-size: 10px;
		font-weight: 800;
		letter-spacing: 1px;
	}

	.market-grid {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 15px;
	}

	.market-card {
		min-width: 0;
		padding: 19px;
		background: white;
		border: 1px solid #e5e7eb;
		border-radius: 13px;
		box-shadow: 0 2px 5px rgba(15, 23, 42, 0.025);
		transition: transform 0.2s, box-shadow 0.2s;
	}

	.market-card:hover {
		transform: translateY(-2px);
		box-shadow: 0 8px 20px rgba(15, 23, 42, 0.07);
	}

	.market-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 19px;
	}

	.market-symbol {
		display: grid;
		place-items: center;
		width: 39px;
		height: 39px;
		border-radius: 11px;
		font-size: 17px;
		font-weight: 800;
		background: #eff6ff;
		color: #2563eb;
	}

	.market-state {
		font-size: 8px;
		font-weight: 800;
		letter-spacing: 0.6px;
		color: #64748b;
		text-align: right;
	}

	.market-freshness {
		display: flex;
		flex-direction: column;
		gap: 5px;
		min-height: 36px;
		margin-top: 12px;
		font-size: 10px;
		line-height: 1.45;
		color: #475569;
		overflow-wrap: anywhere;
	}

	.market-freshness small {
		font-size: 9px;
		color: #94a3b8;
	}

	.estado-actualizado .market-state { color: #15803d; }
	.estado-demora .market-state { color: #b45309; }
	.estado-desactualizado .market-state { color: #c2410c; }
	.estado-posible-cerrado .market-state { color: #7c3aed; }
	.estado-sin-datos .market-state { color: #b91c1c; }
	.estado-reloj-sin-validar .market-state { color: #64748b; }

	.market-card h3 {
		margin: 0 0 4px;
		font-size: 17px;
		font-weight: 800;
	}

	.market-card > p {
		margin: 0;
		font-size: 12px;
		color: #64748b;
	}

	.market-footer {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 5px;
		margin-top: 19px;
		padding-top: 12px;
		border-top: 1px solid #f1f5f9;
		color: #94a3b8;
		font-size: 9px;
		overflow-wrap: anywhere;
	}

	.market-arrow {
		color: #64748b;
		font-size: 16px;
	}

	.purple .market-symbol {
		background: #f5f3ff;
		color: #7c3aed;
	}

	.gold .market-symbol {
		background: #fffbeb;
		color: #b45309;
	}

	.orange .market-symbol {
		background: #fff7ed;
		color: #ea580c;
	}

	.stats-grid {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 15px;
	}

	.stat-card {
		display: flex;
		flex-direction: column;
		padding: 19px;
		background: white;
		border: 1px solid #e5e7eb;
		border-radius: 12px;
	}

	.stat-card > span {
		color: #64748b;
		font-size: 12px;
		font-weight: 600;
	}

	.stat-card strong {
		margin: 12px 0 5px;
		font-size: 30px;
		letter-spacing: -1px;
	}

	.stat-card small {
		color: #94a3b8;
		font-size: 11px;
	}

	.stats-note {
		margin: 10px 2px 0;
		color: #64748b;
		font-size: 11px;
	}

	.bottom-grid {
		display: grid;
		grid-template-columns: 1.15fr 0.85fr;
		gap: 16px;
	}

	.panel {
		min-width: 0;
		padding: 21px;
		background: white;
		border: 1px solid #e5e7eb;
		border-radius: 13px;
	}

	.panel-heading {
		display: flex;
		justify-content: space-between;
		align-items: flex-start;
		gap: 12px;
	}

	.panel-icon {
		font-size: 22px;
		color: #64748b;
	}

	.empty-state {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		padding: 33px 15px 24px;
	}

	.empty-icon {
		display: grid;
		place-items: center;
		width: 45px;
		height: 45px;
		margin-bottom: 13px;
		border-radius: 50%;
		background: #f1f5f9;
		color: #64748b;
		font-size: 27px;
	}

	.empty-state strong {
		font-size: 13px;
	}

	.empty-state p {
		max-width: 310px;
		margin: 7px 0 0;
		color: #94a3b8;
		font-size: 11px;
		line-height: 1.6;
	}

	.event-list { margin-top: 15px; }
	.event-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 13px 0; border-bottom: 1px solid #f1f5f9; }
	.event-row:last-child { border-bottom: 0; }
	.event-main, .event-detail { display: grid; gap: 5px; min-width: 0; }
	.event-main strong, .event-detail strong { color: #0f172a; font-size: 12px; }
	.event-main span, .event-detail small { color: #64748b; font-size: 10px; }
	.event-detail { flex-shrink: 0; text-align: right; }

	.system-list {
		margin-top: 17px;
	}

	.system-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 8px;
		padding: 12px 0;
		border-bottom: 1px solid #f1f5f9;
	}

	.system-row:last-child {
		border-bottom: 0;
	}

	.system-row strong,
	.system-row small {
		display: block;
	}

	.system-row strong {
		font-size: 12px;
	}

	.system-row small {
		margin-top: 4px;
		color: #94a3b8;
		font-size: 10px;
	}

	.system-badge {
		flex-shrink: 0;
		padding: 5px 8px;
		border-radius: 20px;
		font-size: 9px;
		font-weight: 750;
	}

	.system-badge.ready {
		background: #dcfce7;
		color: #166534;
	}

	.system-badge.pending {
		background: #f1f5f9;
		color: #64748b;
	}

	footer {
		margin-top: 30px;
		color: #94a3b8;
		font-size: 9px;
		font-weight: 700;
		letter-spacing: 1.2px;
		text-align: right;
	}

	footer span {
		padding: 0 5px;
	}

	@media (max-width: 1050px) {
		.market-grid,
		.stats-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	@media (max-width: 760px) {
		.page-header {
			align-items: flex-start;
			flex-direction: column;
		}

		.header-status {
			align-items: flex-start;
		}

		.bottom-grid {
			grid-template-columns: 1fr;
		}
	}

	@media (max-width: 460px) {
		.market-grid,
		.stats-grid {
			grid-template-columns: 1fr;
		}
	}

	.mt5-section {
		margin-bottom: 32px;
		padding: 22px;
		background: #f8fafc;
		border: 1px solid #e2e8f0;
		border-radius: 14px;
	}
	.refresh-button {
		padding: 9px 13px;
		border: 1px solid #cbd5e1;
		border-radius: 8px;
		background: white;
		color: #334155;
		font-size: 11px;
		font-weight: 700;
		cursor: pointer;
	}
	.refresh-button:disabled { opacity: .6; cursor: wait; }
	.mt5-toolbar {
		display: flex;
		align-items: end;
		gap: 14px;
		flex-wrap: wrap;
		margin: 20px 0 14px;
	}
	.mt5-toolbar label { display: grid; gap: 6px; min-width: 170px; }
	.mt5-toolbar label span, .mt5-version span {
		color: #64748b; font-size: 10px; font-weight: 700;
	}
	.mt5-toolbar select {
		min-height: 38px; padding: 0 10px; border: 1px solid #cbd5e1;
		border-radius: 8px; background: white; color: #0f172a; font-size: 12px;
	}
	.mt5-version { display: grid; gap: 5px; padding: 0 4px 7px; }
	.mt5-version strong { font-size: 12px; }
	.mt5-meta {
		display: flex; flex-wrap: wrap; justify-content: space-between;
		gap: 8px; margin: 12px 0; color: #64748b; font-size: 10px;
	}
	.mt5-message {
		padding: 22px; border: 1px dashed #cbd5e1; border-radius: 10px;
		color: #64748b; background: white; font-size: 12px;
	}
	.mt5-message.error { color: #b91c1c; border-color: #fecaca; }
	.mt5-overview {
		display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 12px; margin-bottom: 14px;
	}
	.mt5-metric, .mt5-card {
		padding: 16px; border: 1px solid #e2e8f0;
		border-radius: 10px; background: white; min-width: 0;
	}
	.mt5-metric span, .mt5-values span, .atr-values span {
		display: block; color: #64748b; font-size: 10px;
	}
	.mt5-metric strong {
		display: block; margin-top: 8px; color: #0f172a;
		font-size: 17px; overflow-wrap: anywhere;
	}
	.mt5-data-grid {
		display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 14px; margin-bottom: 14px;
	}
	.mt5-card h3 { margin: 0 0 15px; font-size: 13px; }
	.mt5-values, .atr-values {
		display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 14px;
	}
	.mt5-values strong, .atr-values strong {
		display: block; margin-top: 5px; color: #0f172a;
		font-size: 13px; overflow-wrap: anywhere;
	}
	.mt5-note {
		margin: 14px 0 0; padding-top: 10px; border-top: 1px solid #f1f5f9;
		color: #64748b; font-size: 10px;
	}
	.atr-card {
		display: flex; align-items: center; justify-content: space-between;
		gap: 20px; flex-wrap: wrap;
	}
	.atr-card h3 { margin-bottom: 5px; }
	.atr-card p { margin: 0; color: #64748b; font-size: 10px; }
	.atr-values { min-width: min(100%, 390px); flex: 1; }
	@media (max-width: 760px) {
		.mt5-overview, .mt5-data-grid { grid-template-columns: 1fr; }
		.atr-card { align-items: stretch; }
	}


	.records-section {
		margin: 28px 0 32px;
		border: 1px solid #e2e8f0;
		border-radius: 14px;
		background: #f8fafc;
		overflow: hidden;
	}
	.trading-tabs {
		display: flex;
		gap: 6px;
		padding: 10px 14px 0;
		border-bottom: 1px solid #e2e8f0;
		background: #fff;
	}
	.trading-tab {
		display: inline-flex;
		align-items: center;
		gap: 9px;
		padding: 12px 16px;
		border: 0;
		border-bottom: 2px solid transparent;
		background: transparent;
		color: #64748b;
		font-size: 12px;
		font-weight: 700;
		cursor: pointer;
	}
	.trading-tab.active {
		border-bottom-color: #2563eb;
		color: #1d4ed8;
	}
	.trading-tab span {
		padding: 2px 7px;
		border-radius: 20px;
		background: #f1f5f9;
		font-size: 10px;
	}
	.tab-content {
		display: grid;
		gap: 14px;
		padding: 16px;
	}
	.tab-content .panel {
		min-width: 0;
		padding: 18px;
		border: 1px solid #e2e8f0;
		border-radius: 10px;
		background: #fff;
	}
	.panel-actions {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.row-check {
		width: 15px;
		height: 15px;
		flex: 0 0 auto;
		accent-color: #2563eb;
		cursor: pointer;
	}
	.take-button, .close-button, .danger-button {
		padding: 8px 12px;
		border: 0;
		border-radius: 7px;
		font-size: 11px;
		font-weight: 700;
		cursor: pointer;
		white-space: nowrap;
	}
	.take-button {
		background: #dbeafe;
		color: #1d4ed8;
	}
	.close-button {
		background: #dcfce7;
		color: #166534;
	}
	.danger-button {
		background: #fee2e2;
		color: #b91c1c;
	}
	.taken-label {
		color: #64748b;
		font-size: 10px;
		font-weight: 700;
	}
	.operation-form {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 12px;
		align-items: end;
	}
	.operation-form label, .exit-control {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.operation-form label span {
		color: #64748b;
		font-size: 10px;
		font-weight: 700;
	}
	.operation-form input, .operation-form select, .exit-control input {
		width: 100%;
		min-width: 0;
		min-height: 38px;
		padding: 0 10px;
		border: 1px solid #cbd5e1;
		border-radius: 7px;
		background: #fff;
		color: #0f172a;
		font-size: 12px;
	}
	.notes-field { grid-column: span 2; }
	.form-submit { min-height: 38px; }
	.operation-list { display: grid; }
	.operation-row {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) minmax(150px, auto);
		align-items: center;
		gap: 14px;
		padding: 13px 0;
		border-bottom: 1px solid #f1f5f9;
	}
	.operation-row:last-child { border-bottom: 0; }
	.operation-main { display: grid; gap: 5px; min-width: 0; }
	.operation-main strong { color: #0f172a; font-size: 12px; }
	.operation-main span, .operation-main small,
	.operation-closed span {
		color: #64748b;
		font-size: 10px;
		overflow-wrap: anywhere;
	}
	.exit-control { grid-template-columns: minmax(100px, 1fr) auto; align-items: center; }
	.operation-closed { display: grid; gap: 5px; text-align: right; }
	.operation-closed strong { color: #166534; font-size: 11px; }


	.event-context-reading {
		margin-top: 8px;
		max-width: 100%;
	}

	.event-context-reading .reading-group {
		gap: 4px;
	}

	.event-context-reading .reading-group strong {
		font-size: 0.82rem;
	}

	.event-context-reading .reading-group span,
	.event-context-reading .reading-note {
		font-size: 0.75rem;
		line-height: 1.4;
	}


	.tradingzone-reading {
		margin-top: 7px;
		max-width: 100%;
	}
	.tradingzone-reading .reading-group {
		gap: 4px;
	}
	.tradingzone-reading .reading-group strong {
		font-size: 0.82rem;
	}
	.tradingzone-reading .reading-group span,
	.tradingzone-reading .reading-note {
		font-size: 0.75rem;
		line-height: 1.4;
	}

	.context-reading {
		display: grid;
		gap: 6px;
		margin-top: 5px;
	}
	.reading-group {
		display: grid;
		gap: 3px;
		padding: 7px 9px;
		border-left: 3px solid #94a3b8;
		border-radius: 5px;
		background: #f8fafc;
	}
	.reading-group strong {
		font-size: 10px;
	}
	.reading-group span {
		font-size: 10px;
		color: #475569;
	}
	.reading-group.favorable {
		border-left-color: #16a34a;
		background: #f0fdf4;
	}
	.reading-group.favorable strong {
		color: #166534;
	}
	.reading-group.warning {
		border-left-color: #d97706;
		background: #fffbeb;
	}
	.reading-group.warning strong {
		color: #92400e;
	}
	.reading-group.mixed {
		border-left-color: #64748b;
		background: #f1f5f9;
	}
	.reading-group.mixed strong {
		color: #334155;
	}
	.reading-note {
		color: #64748b;
		font-size: 9px;
	}

	.context-details {
		margin-top: 7px;
		padding: 8px 10px;
		border: 1px solid #e2e8f0;
		border-radius: 8px;
		background: #f8fafc;
	}
	.context-details summary {
		color: #334155;
		font-size: 10px;
		font-weight: 700;
		cursor: pointer;
	}
	.context-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 9px;
		margin-top: 10px;
	}
	.context-block {
		display: grid;
		gap: 4px;
		min-width: 0;
		padding: 8px;
		border: 1px solid #e2e8f0;
		border-radius: 6px;
		background: white;
	}
	.context-block strong {
		color: #0f172a;
		font-size: 10px;
	}
	.context-block span {
		color: #64748b;
		font-size: 9px;
		overflow-wrap: anywhere;
	}
	.mt5-message.success {
		color: #166534;
		border-color: #bbf7d0;
		background: #f0fdf4;
	}
	@media (max-width: 760px) {
		.operation-form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
		.operation-row { grid-template-columns: auto minmax(0, 1fr); }
		.exit-control, .operation-closed { grid-column: 2; text-align: left; }
	}
	@media (max-width: 460px) {
		.tab-content { padding: 10px; }
		.tab-content .panel { padding: 13px; }
		.operation-form { grid-template-columns: 1fr; }
		.notes-field { grid-column: auto; }
		.event-row { flex-wrap: wrap; }
		.event-detail { margin-left: auto; }
	}


	.autonomous-section {
		margin: 24px 0;
		padding: 22px;
		border: 1px solid var(--border-color, #303746);
		border-radius: 16px;
		background: var(--card-background, #151a23);
	}

	.autonomous-count,
	.autonomous-status {
		font-size: 0.78rem;
		padding: 6px 10px;
		border-radius: 999px;
		background: rgba(148, 163, 184, 0.12);
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
		gap: 14px;
		margin-top: 18px;
	}

	.autonomous-card {
		min-width: 0;
		padding: 17px;
		border: 1px solid var(--border-color, #303746);
		border-radius: 12px;
		background: rgba(255, 255, 255, 0.025);
	}

	.autonomous-card-top,
	.autonomous-card-top > div {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}

	.autonomous-side {
		font-size: 0.75rem;
		font-weight: 700;
		padding: 5px 9px;
		border-radius: 7px;
	}

	.autonomous-buy {
		color: #34d399;
		background: rgba(16, 185, 129, 0.12);
	}

	.autonomous-sell {
		color: #fb7185;
		background: rgba(244, 63, 94, 0.12);
	}

	.autonomous-opinion {
		margin-top: 14px;
		font-size: 0.85rem;
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-auxiliary {
		margin-top: 12px;
		padding: 12px;
		border: 1px solid var(--border-color, #303746);
		border-radius: 9px;
		background: var(--card-secondary, rgba(100, 116, 139, 0.06));
		color: var(--text-primary);
	}

	.autonomous-auxiliary-heading {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 0.82rem;
	}

	.autonomous-auxiliary-heading span,
	.autonomous-auxiliary-time {
		font-size: 0.75rem;
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-auxiliary-opinion {
		margin-top: 8px;
		font-weight: 700;
	}

	.autonomous-auxiliary p {
		margin: 8px 0 0;
		font-size: 0.82rem;
	}

	.autonomous-auxiliary-pending {
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-auxiliary details {
		margin-top: 8px;
		font-size: 0.8rem;
	}

	.autonomous-auxiliary pre {
		max-width: 100%;
		overflow-x: auto;
		white-space: pre-wrap;
		word-break: break-word;
		font-size: 0.75rem;
	}

	.autonomous-auxiliary-time {
		margin-top: 8px;
	}

	.autonomous-structure {
		margin-top: 14px;
		padding: 12px;
		border: 1px solid var(--border-color, #303746);
		border-radius: 9px;
		background: var(--card-secondary, rgba(100, 116, 139, 0.06));
	}

	.autonomous-structure-heading {
		display: flex;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
		font-size: 0.82rem;
	}

	.autonomous-structure-heading span {
		font-weight: 700;
		color: var(--text-primary);
	}

	.autonomous-levels {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
		margin-top: 12px;
	}

	.autonomous-levels div {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
	}

	.autonomous-levels span {
		font-size: 0.7rem;
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-levels strong {
		font-size: 0.82rem;
		overflow-wrap: anywhere;
	}

	.autonomous-structure p {
		margin: 12px 0 0;
		font-size: 0.78rem;
		line-height: 1.5;
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-prices {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
		margin-top: 16px;
	}

	.autonomous-prices div {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 0;
	}

	.autonomous-prices span,
	.autonomous-times {
		font-size: 0.72rem;
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-prices strong {
		font-size: 0.9rem;
		overflow-wrap: anywhere;
	}

	.autonomous-detail {
		margin: 14px 0 0;
		font-size: 0.82rem;
		line-height: 1.5;
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-times {
		display: flex;
		flex-direction: column;
		gap: 5px;
		margin-top: 14px;
		padding-top: 12px;
		border-top: 1px solid var(--border-color, #303746);
	}

	.autonomous-empty {
		margin-top: 16px;
		padding: 22px;
		border: 1px dashed var(--border-color, #465064);
		border-radius: 12px;
	}

	.autonomous-empty p {
		margin-bottom: 0;
		color: var(--text-secondary, #aab4c3);
		font-size: 0.85rem;
	}


	/* Mayor contraste en la lectura autónoma TradingZone */
	.autonomous-structure,
	.autonomous-structure *,
	.autonomous-opinion,
	.autonomous-opinion strong {
		color: #ffffff !important;
	}


/* Contraste definitivo del contenido de las tarjetas TradingZone */
:global(.autonomous-section .autonomous-card .autonomous-structure),
:global(.autonomous-section .autonomous-card .autonomous-structure strong),
:global(.autonomous-section .autonomous-card .autonomous-structure span),
:global(.autonomous-section .autonomous-card .autonomous-structure p),
:global(.autonomous-section .autonomous-card .autonomous-structure div) {
    color: #f8fafc !important;
}

:global(.autonomous-section .autonomous-card .autonomous-prices span),
:global(.autonomous-section .autonomous-card .autonomous-prices strong),
:global(.autonomous-section .autonomous-card .autonomous-trends span),
:global(.autonomous-section .autonomous-card .autonomous-trends strong),
:global(.autonomous-section .autonomous-card .autonomous-detail),
:global(.autonomous-section .autonomous-card .autonomous-times span) {
    color: #f8fafc !important;
}


/* Contraste de la primera fila de tarjetas autónomas */
.autonomous-section .autonomous-card-top strong {
    color: #f8fafc !important;
}

.autonomous-section .autonomous-card-top .autonomous-buy {
    color: #34d399 !important;
}

.autonomous-section .autonomous-card-top .autonomous-sell {
    color: #fb7185 !important;
}

.autonomous-section .autonomous-card-top .autonomous-status {
    color: #f8fafc !important;
}


/* Contraste del encabezado de la sección autónoma */
.autonomous-section > .section-heading h2,
.autonomous-section > .section-heading p,
.autonomous-section > .section-heading .autonomous-count {
    color: #f8fafc !important;
}



	.autonomous-section > .section-heading .autonomous-controls .secondary-button {
		color: #60a5fa !important;
	}

	.autonomous-history {
		margin-top: 18px;
		padding: 14px;
		border: 1px solid var(--border-color, #303746);
		border-radius: 12px;
		background: var(--surface-secondary, rgba(120, 130, 150, 0.06));
	}

	.autonomous-history > strong {
		display: block;
		margin-bottom: 12px;
		font-size: 0.88rem;
	}

	.autonomous-history-list {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin-top: 12px;
	}

	.autonomous-history-list > div {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 3px 12px;
		padding: 9px 10px;
		border-radius: 8px;
		background: var(--surface-primary, rgba(120, 130, 150, 0.08));
	}

	.autonomous-history-list span {
		font-size: 0.70rem;
		color: var(--text-secondary, #aab4c3);
	}

	.autonomous-history-list strong {
		font-size: 0.84rem;
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	.autonomous-history-list small {
		grid-column: 1 / -1;
		font-size: 0.70rem;
		color: var(--text-secondary, #aab4c3);
		font-variant-numeric: tabular-nums;
	}


.autonomous-evolution-summary {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px;
    margin: 12px 0;
}

.autonomous-evolution-summary > div {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 10px;
    border-radius: 8px;
    background: var(--surface-primary, rgba(120, 130, 150, 0.08));
}

.autonomous-evolution-summary span {
    font-size: 0.70rem;
    color: var(--text-secondary, #aab4c3);
}

.autonomous-evolution-summary strong {
    font-size: 0.82rem;
}


.autonomous-chart {
    margin: 14px 0;
    padding: 12px;
    border: 1px solid var(--border-color, #303746);
    border-radius: 10px;
    background: var(--surface-primary, rgba(120, 130, 150, 0.05));
}

.autonomous-chart-heading {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 8px;
}

.autonomous-chart-heading strong {
    font-size: 0.82rem;
}

.autonomous-chart-heading span,
.autonomous-chart-legend {
    font-size: 0.72rem;
    color: #d1d9e6;
}

.autonomous-chart svg {
    display: block;
    width: 100%;
    height: 155px;
    overflow: visible;
}

.autonomous-chart .chart-grid {
    stroke: #8492a6;
    stroke-width: 1;
    opacity: 0.45;
}

.autonomous-chart .chart-reference {
    stroke: #d1d9e6;
    stroke-width: 2;
    stroke-dasharray: 7 5;
}

.autonomous-chart .chart-price-line {
    fill: none;
    stroke: #38bdf8;
    stroke-width: 3;
    stroke-linecap: round;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
}

.autonomous-chart .chart-start-point {
    fill: #d1d9e6;
}

.autonomous-chart .chart-current-point {
    fill: #38bdf8;
    stroke: #172033;
    stroke-width: 2;
}

.autonomous-chart .chart-extreme-high {
    fill: #4ade80;
}

.autonomous-chart .chart-extreme-low {
    fill: #fb923c;
}

.autonomous-chart-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin-top: 8px;
}

.autonomous-chart-legend span {
    display: inline-flex;
    align-items: center;
    gap: 5px;
}

.autonomous-chart-legend i {
    display: inline-block;
    width: 13px;
    height: 3px;
    border-radius: 3px;
}

.legend-price { background: #38bdf8; }
.legend-reference { background: #d1d9e6; }
.legend-high { background: #4ade80; }
.legend-low { background: #fb923c; }

/* ESTILOS DE EVOLUCION HISTORICA */

.autonomous-history {
    margin-top: 20px;
    padding: 16px;
    border: 1px solid #46536a;
    border-radius: 13px;
    background: #182233;
    color: #e5edf8;
}

.autonomous-history > strong {
    display: block;
    margin-bottom: 15px;
    color: #f1f5f9;
    font-size: 0.96rem;
    font-weight: 750;
}

.autonomous-evolution-summary > div {
    background: #25344a;
    border: 1px solid #3b4b63;
    border-radius: 9px;
}

.autonomous-evolution-summary span {
    color: #b8c6d9;
}

.autonomous-evolution-summary strong {
    color: #f8fafc;
    line-height: 1.4;
}

.autonomous-history .autonomous-prices {
    margin-top: 12px;
}

.autonomous-history .autonomous-prices > div {
    padding: 10px;
    border: 1px solid #34445c;
    border-radius: 8px;
    background: #202e42;
}

.autonomous-history .autonomous-prices span {
    color: #b8c6d9;
}

.autonomous-history .autonomous-prices strong {
    color: #f8fafc;
    font-variant-numeric: tabular-nums;
}

.autonomous-history-list {
    gap: 6px;
    margin-top: 14px;
}

.autonomous-history-list > div {
    background: #25344a;
    border: 1px solid #35465e;
    border-radius: 7px;
}

.autonomous-history-list > div:nth-child(even) {
    background: #1e2b3e;
}

.autonomous-history-list span {
    color: #c2cede;
}

.autonomous-history-list strong {
    color: #f8fafc;
}

.autonomous-history-list small {
    color: #aebed2;
}

.autonomous-history .autonomous-chart {
    background: #111c2d;
    border-color: #46536a;
}

.autonomous-chart-heading strong {
    color: #f1f5f9;
}

.autonomous-chart-heading span,
.autonomous-chart-legend {
    color: #c2cede;
}

.autonomous-times {
    margin-top: 15px;
}

/* FIN ESTILOS DE EVOLUCION HISTORICA */

	.autonomous-more,
	.autonomous-history-more {
		margin: 10px 0;
		border: 1px solid var(--border-color, #303746);
		border-radius: 9px;
		background: rgba(96, 165, 250, 0.045);
	}

	.autonomous-more > summary,
	.autonomous-history-more > summary {
		padding: 10px 12px;
		color: #60a5fa;
		font-size: 0.82rem;
		font-weight: 600;
		cursor: pointer;
		list-style: none;
	}

	.autonomous-more > summary::-webkit-details-marker,
	.autonomous-history-more > summary::-webkit-details-marker {
		display: none;
	}

	.autonomous-more > summary::before,
	.autonomous-history-more > summary::before {
		content: "＋";
		margin-right: 8px;
	}

	.autonomous-more[open] > summary::before,
	.autonomous-history-more[open] > summary::before {
		content: "−";
	}

	.autonomous-more[open],
	.autonomous-history-more[open] {
		padding-bottom: 10px;
	}


	.reading-collapse {
		margin: 5px 0;
		border: 1px solid var(--border-color, #303746);
		border-radius: 9px;
		overflow: hidden;
	}

	.reading-collapse > summary {
		display: block;
		padding: 10px 12px;
		cursor: pointer;
		list-style: none;
	}

	.reading-collapse > summary::-webkit-details-marker {
		display: none;
	}

	.reading-collapse > summary::after {
		content: "＋";
		float: right;
		color: #60a5fa;
		font-weight: 700;
	}

	.reading-collapse[open] > summary::after {
		content: "−";
	}

	.reading-hidden-content {
		padding: 8px 12px 12px;
	}

	.reading-hidden-content > span,
	.reading-hidden-content > small {
		display: block;
		margin-top: 5px;
	}


	.early-summary {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
		gap: 10px;
		margin-top: 18px;
	}
	.early-stat {
		display: grid;
		gap: 7px;
		padding: 13px;
		border: 1px solid #e2e8f0;
		border-radius: 9px;
		background: #f8fafc;
	}
	.early-stat span, .early-card small, .early-card-footer, .early-history small, .early-history-meta {
		color: #64748b;
		font-size: 11px;
	}
	.early-stat strong { color: #0f172a; font-size: 21px; }
	.early-list, .early-history { display: grid; gap: 10px; margin-top: 15px; }
	.early-card {
		padding: 14px;
		border: 1px solid #e2e8f0;
		border-radius: 9px;
		background: #fff;
	}
	.early-card-heading, .early-card-footer, .early-history-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
	}
	.early-card-heading > div, .early-history-row > div:first-child {
		display: grid;
		gap: 5px;
		min-width: 0;
	}
	.early-card-heading strong, .early-history-row strong {
		color: #0f172a;
		font-size: 12px;
	}
	.early-status {
		padding: 5px 9px;
		border-radius: 20px;
		background: #eff6ff;
		color: #1d4ed8;
		font-size: 10px;
		font-weight: 700;
		white-space: nowrap;
	}
	.early-values {
		display: flex;
		flex-wrap: wrap;
		gap: 8px 18px;
		margin-top: 13px;
		color: #64748b;
		font-size: 11px;
	}
	.early-values strong { color: #0f172a; }
	.early-card-footer {
		flex-wrap: wrap;
		margin-top: 12px;
		padding-top: 10px;
		border-top: 1px solid #f1f5f9;
	}
	.early-note {
		margin: 10px 0 0;
		color: #92400e;
		font-size: 11px;
	}
	.early-history-row {
		padding: 12px 0;
		border-bottom: 1px solid #f1f5f9;
	}
	.early-history-row:last-child { border-bottom: 0; }
	.early-history-meta {
		display: grid;
		gap: 5px;
		text-align: right;
		white-space: nowrap;
	}
	@media (max-width: 640px) {
		.early-card-heading, .early-history-row { align-items: flex-start; }
		.early-card-footer { display: grid; gap: 5px; }
		.early-history-row { flex-direction: column; }
		.early-history-meta { text-align: left; }
	}

</style>
