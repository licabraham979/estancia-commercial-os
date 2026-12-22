import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

const MERCADOS = ['BTCUSD', 'US100Cash', 'GOLD', 'US30Cash'];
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
			const [fila, continuidad] = await Promise.all([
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

				supabaseServer.rpc('mt5_continuidad_calculada', {
					p_owner_id: ownerId,
					p_market: market
				})
			]);

			if (fila.error) throw fila.error;
			if (continuidad.error) throw continuidad.error;
			if (!fila.data) return { market, snapshot: null };

			return {
				market,
				snapshot: {
					script_version: fila.data.script_version,
					bar_time_ms: fila.data.bar_time_ms,
					received_at: fila.data.received_at,
					timeframes: fila.data.timeframes,
					atr_m5: fila.data.atr_m5,
					continuidad: continuidad.data || {}
				}
			};
		}));

		return json({ success: true, snapshots: resultados });
	} catch (error) {
		console.error('[MT5 snapshots]', error);
		return json({ error: 'No se pudieron consultar los snapshots MT5.' }, { status: 500 });
	}
}
