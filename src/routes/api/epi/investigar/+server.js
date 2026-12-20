import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { supabaseServer } from '$lib/server/supabase.js';

export async function POST({ request }) {
    try {
        // Validar sesión de Supabase
        const authorization = request.headers.get('authorization');
        const token = authorization?.startsWith('Bearer ')
            ? authorization.slice(7)
            : null;

        if (!token) {
            return json({ error: 'Sesión requerida.' }, { status: 401 });
        }

        const { data: authData, error: authError } =
            await supabaseServer.auth.getUser(token);

        if (authError || !authData?.user) {
            return json({ error: 'Sesión no válida.' }, { status: 401 });
        }

        // Leer configuración privada
        const webhookUrl = env.EPI_N8N_WEBHOOK_URL;
        const headerName = env.EPI_N8N_HEADER_NAME;
        const headerValue = env.EPI_N8N_HEADER_VALUE;

        if (!webhookUrl || !headerName || !headerValue) {
            console.error('Configuración privada de EPI incompleta.');
            return json(
                { error: 'La conexión de investigación no está configurada.' },
                { status: 500 }
            );
        }

        const url = new URL(webhookUrl);

        if (url.protocol !== 'https:') {
            return json(
                { error: 'El webhook debe utilizar HTTPS.' },
                { status: 500 }
            );
        }

        // Enviar solicitud autenticada a n8n
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                [headerName]: headerValue,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                source: 'estancia-commercial-crm',
                user_id: authData.user.id
            }),
            signal: AbortSignal.timeout(10000)
        });

        if (!response.ok) {
            console.error('n8n rechazó la solicitud EPI:', response.status);

            return json(
                { error: 'n8n no aceptó la solicitud de investigación.' },
                { status: 502 }
            );
        }

        return json({
            success: true,
            message: 'Investigación enviada a n8n.'
        });

    } catch (error) {
        console.error('Error iniciando investigación EPI:', error);

        return json(
            { error: 'No fue posible conectar con n8n. Comprueba que esté encendido.' },
            { status: 502 }
        );
    }
}
