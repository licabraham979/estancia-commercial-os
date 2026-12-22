import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

const MERCADOS = ['BTCUSD', 'US100Cash', 'GOLD', 'US30Cash'];
const TEMPORALIDADES = ['M1', 'M5', 'M15', 'M30'];

/** @param {any[]} velas */
function calcularContinuidad(velas) {
	const datos = velas
		.filter(v => v?.complete && [v.open, v.high, v.low, v.close].every(n => Number.isFinite(Number(n))))
		.sort((a, b) => a.bar_time_ms - b.bar_time_ms);

	if (datos.length < 15) return null;

	const alpha = 2 / 10;
	let ema9 = datos.slice(0, 9).reduce((s, v) => s + Number(v.close), 0) / 9;
	const serieEMA = [];

	for (let i = 9; i < datos.length; i++) {
		ema9 = Number(datos[i].close) * alpha + ema9 * (1 - alpha);
		serieEMA.push({ vela: datos[i], ema9 });
	}

	const rangos = datos.slice(1).map((v, i) => {
		const anterior = Number(datos[i].close);
		return Math.max(
			Number(v.high) - Number(v.low),
			Math.abs(Number(v.high) - anterior),
			Math.abs(Number(v.low) - anterior)
		);
	});

	if (rangos.length < 14 || serieEMA.length < 2) return null;

	let atr = rangos.slice(0, 14).reduce((s, n) => s + n, 0) / 14;
	for (let i = 14; i < rangos.length; i++) {
		atr = (atr * 13 + rangos[i]) / 14;
	}

	const actual = serieEMA[serieEMA.length - 1];
	const anterior = serieEMA[serieEMA.length - 2];
	if (serieEMA.length < 2 || !actual || !anterior) return null;
	const ema20 = Number(actual.vela.ema?.['20']);
	const ema20Anterior = Number(anterior.vela.ema?.['20']);
	const cruceAlcista = anterior.ema9 <= ema20Anterior && actual.ema9 > ema20;
	const cruceBajista = anterior.ema9 >= ema20Anterior && actual.ema9 < ema20;
	const close = Number(actual.vela.close);

	return {
		ema9: actual.ema9,
		ema20,
		atr14: atr,
		multiplicador: 1.6,
		stopReferenciaCompra: close - atr * 1.6,
		stopReferenciaVenta: close + atr * 1.6,
		cruce: cruceAlcista ? 'ALCISTA' : cruceBajista ? 'BAJISTA' : 'SIN CRUCE',
		direccion: actual.ema9 > ema20 ? 'ALCISTA' : actual.ema9 < ema20 ? 'BAJISTA' : 'NEUTRAL',
		bar_time_ms: actual.vela.bar_time_ms,
		velasDisponibles: datos.length
	};
}

export async function GET({ request }) {
	try {
		const authorization = request.headers.get('authorization');
		if (!authorization?.startsWith('Bearer ')) {
			return json({ error: 'No autorizado.' }, { status: 401 });
		}

		const { data: { user }, error: authError } =
			await supabaseServer.auth.getUser(authorization.slice(7));

		if (authError || !user) {
			return json({ error: 'Sesión no válida.' }, { status: 401 });
		}

		const ownerId = env.TRADING_SIGNAL_OWNER_ID;
		if (!ownerId || user.id !== ownerId) {
			return json({ error: 'Sin permiso para consultar estos datos.' }, { status: 403 });
		}

		const resultados = await Promise.all(MERCADOS.map(async market => {
			const [fila, velas] = await Promise.all([
				supabaseServer
					.from('trading_lotes')
					.select(`
						script_version,
						bar_time_ms,
						received_at,
						timeframes:raw_payload->timeframes,
						atr_m5:raw_payload->atr_m5
					`)
					.eq('owner_id', ownerId)
					.eq('source', 'estancia_mt5')
					.filter('raw_payload->>market', 'eq', market)
					.order('bar_time_ms', { ascending: false })
					.limit(1)
					.maybeSingle(),

				supabaseServer.rpc('mt5_velas_continuidad', {
					p_owner_id: ownerId,
					p_market: market
				})
			]);

			if (fila.error) throw fila.error;
			if (velas.error) throw velas.error;
			if (!fila.data) return { market, snapshot: null };

			/** @type {Record<string, any>} */
			const continuidad = {};

			for (const tf of TEMPORALIDADES) {
				continuidad[tf] = calcularContinuidad(
					velas.data?.[tf] || []
				);
			}

			return {
				market,
				snapshot: {
					script_version: fila.data.script_version,
					bar_time_ms: fila.data.bar_time_ms,
					received_at: fila.data.received_at,
					timeframes: fila.data.timeframes,
					atr_m5: fila.data.atr_m5,
					continuidad
				}
			};
		}));

		return json({ success: true, snapshots: resultados });
	} catch (error) {
		console.error('[MT5 snapshots]', error);
		return json({ error: 'No se pudieron consultar los snapshots MT5.' }, { status: 500 });
	}
}
