import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

export async function GET({ request }) {
	try {
		const authorization = request.headers.get('authorization');

		if (!authorization?.startsWith('Bearer ')) {
			return json(
				{ success: false, error: 'No autorizado.' },
				{ status: 401 }
			);
		}

		const accessToken = authorization.slice(7);
		const { data: { user }, error: authError } =
			await supabaseServer.auth.getUser(accessToken);

		if (authError || !user) {
			return json(
				{ success: false, error: 'Sesión no válida.' },
				{ status: 401 }
			);
		}

		const ownerId = env.TRADING_SIGNAL_OWNER_ID;

		if (!ownerId || user.id !== ownerId) {
			return json(
				{ success: false, error: 'Sin permiso para consultar estos datos.' },
				{ status: 403 }
			);
		}

		const [
			{ data: alertas, error: alertasError },
			{ data: historial, error: historialError }
		] = await Promise.all([
			supabaseServer
				.from('trading_original_d1_early')
				.select(`
					id,
					opportunity_id,
					market,
					tv_symbol,
					side,
					status,
					d1_open_time_ms,
					event_price,
					ema9,
					ema20,
					ema200,
					atr14,
					distance_atr_ratio,
					threshold_atr_ratio,
					confirmed_event_id,
					raw_event,
					created_at,
					updated_at,
					last_transition_at,
					last_transition_event_time_ms,
					last_transition_seq
				`)
				.eq('owner_id', ownerId)
				.order('updated_at', { ascending: false })
				.limit(100),

			supabaseServer
				.from('trading_original_d1_early_history')
				.select(`
					id,
					early_alert_id,
					from_status,
					to_status,
					reason,
					event_time_ms,
					market_values,
					created_at,
					transition_id,
					transition_seq
				`)
				.eq('owner_id', ownerId)
				.order('created_at', { ascending: false })
				.limit(200)
		]);

		if (alertasError) throw alertasError;
		if (historialError) throw historialError;

		return json(
			{
				success: true,
				alertas: alertas || [],
				historial: historial || [],
				resumen: {
					total: alertas?.length || 0,
					approaching: alertas?.filter((item) => item.status === 'APPROACHING').length || 0,
					cross_provisional: alertas?.filter((item) => item.status === 'CROSS_PROVISIONAL').length || 0,
					cross_discarded: alertas?.filter((item) => item.status === 'CROSS_DISCARDED').length || 0,
					confirmed: alertas?.filter((item) => item.status === 'CONFIRMED').length || 0,
					expired: alertas?.filter((item) => item.status === 'EXPIRED').length || 0
				}
			},
			{
				headers: {
					'Cache-Control': 'no-store'
				}
			}
		);
	} catch (error) {
		console.error('[ORIGINAL_D1_EARLY GET]', error);

		return json(
			{
				success: false,
				error: 'No se pudieron consultar los avisos ORIGINAL D1 EARLY.'
			},
			{ status: 500 }
		);
	}
}
