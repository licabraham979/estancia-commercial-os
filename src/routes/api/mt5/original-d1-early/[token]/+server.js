import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { supabaseServer } from '$lib/server/supabase';

const MAX_BODY_SIZE = 64 * 1024;

const UUID_REGEX =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** @param {unknown} recibido
 * @param {unknown} esperado
 */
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

export async function POST({ request, params }) {
	const requestId = randomUUID();

	try {
		const expectedToken = env.MT5_WEBHOOK_TOKEN;
		const ownerId = env.TRADING_SIGNAL_OWNER_ID;

		if (!expectedToken || !ownerId) {
			return json(
				{ success: false, error: 'SERVER_CONFIGURATION_ERROR', request_id: requestId },
				{ status: 500 }
			);
		}

		if (!tokenValido(params.token, expectedToken)) {
			return json(
				{ success: false, error: 'UNAUTHORIZED', request_id: requestId },
				{ status: 401 }
			);
		}

		if (!UUID_REGEX.test(ownerId)) {
			return json(
				{ success: false, error: 'INVALID_OWNER_CONFIGURATION', request_id: requestId },
				{ status: 500 }
			);
		}

		const rawBody = await request.text();

		if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_SIZE) {
			return json(
				{ success: false, error: 'BODY_TOO_LARGE', request_id: requestId },
				{ status: 413 }
			);
		}

		let payload;

		try {
			payload = JSON.parse(rawBody);
		} catch {
			return json(
				{ success: false, error: 'INVALID_JSON', request_id: requestId },
				{ status: 400 }
			);
		}

		if (
			!payload ||
			typeof payload !== 'object' ||
			Array.isArray(payload) ||
			payload.engine !== 'ORIGINAL_D1_EARLY' ||
			payload.message_type !== 'original_d1_early' ||
			payload.schema_version !== 1
		) {
			return json(
				{ success: false, error: 'INVALID_PAYLOAD', request_id: requestId },
				{ status: 400 }
			);
		}

		const { data, error } = await supabaseServer.rpc(
			'procesar_original_d1_early',
			{
				p_owner_id: ownerId,
				p_payload: payload
			}
		);

		if (error) {
			console.error('[ORIGINAL_D1_EARLY]', {
				requestId,
				code: error.code,
				message: error.message
			});

			return json(
				{
					success: false,
					retry: true,
					error: 'DATABASE_PROCESSING_ERROR',
					request_id: requestId
				},
				{ status: 503 }
			);
		}

		if (!data || data.success !== true) {
			const retry = data?.retry === true;

			return json(
				{
					...data,
					request_id: requestId
				},
				{ status: retry ? 409 : 400 }
			);
		}

		return json(
			{
				...data,
				request_id: requestId
			},
			{ status: 200 }
		);
	} catch (error) {
		console.error('[ORIGINAL_D1_EARLY] Error inesperado:', {
			requestId,
			message: error instanceof Error ? error.message : 'Unknown error'
		});

		return json(
			{
				success: false,
				retry: true,
				error: 'INTERNAL_SERVER_ERROR',
				request_id: requestId
			},
			{ status: 500 }
		);
	}
}
