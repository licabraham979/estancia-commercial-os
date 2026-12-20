import { json } from '@sveltejs/kit';
import { supabaseServer } from '$lib/server/supabase.js';

const CAMPAIGN_ID = '1306d0b9-3a24-4684-bcd9-076833547be6';

export async function GET({ request }) {
    try {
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

        const db = supabaseServer.schema('epi');

        const [
            businessesResult,
            sourcesResult,
            findingsResult,
            pendingResult
        ] = await Promise.all([
            db.from('epi_businesses')
                .select('id, name, category, neighborhood, city, phone, email, website, review_status, verification_status, created_at')
                .eq('campaign_id', CAMPAIGN_ID)
                .order('name')
                .limit(200),

            db.from('epi_sources')
                .select('id', { count: 'exact', head: true })
                .eq('campaign_id', CAMPAIGN_ID),

            db.from('epi_contact_findings')
                .select('id', { count: 'exact', head: true })
                .eq('campaign_id', CAMPAIGN_ID),

            db.from('epi_contact_findings')
                .select('id', { count: 'exact', head: true })
                .eq('campaign_id', CAMPAIGN_ID)
                .eq('review_status', 'pending')
        ]);

        const error =
            businessesResult.error ||
            sourcesResult.error ||
            findingsResult.error ||
            pendingResult.error;

        if (error) {
            console.error('Error consultando EPI:', error);
            return json(
                { error: 'No se pudieron consultar los datos de EPI.' },
                { status: 500 }
            );
        }

        return json({
            success: true,
            stats: {
                businesses: businessesResult.data.length,
                sources: sourcesResult.count ?? 0,
                findings: findingsResult.count ?? 0,
                pending: pendingResult.count ?? 0
            },
            businesses: businessesResult.data
        });

    } catch (error) {
        console.error('Error en API EPI:', error);
        return json({ error: 'Error interno consultando EPI.' }, { status: 500 });
    }
}
