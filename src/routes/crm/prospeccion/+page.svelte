<script>
    import { onMount } from 'svelte';
    import { goto } from '$app/navigation';
    import { supabase } from '$lib/supabase/client';

    let cargando = $state(true);
    let error = $state('');
    let filtro = $state('');
    let investigando = $state(false);
    let mensajeInvestigacion = $state('');
    let errorInvestigacion = $state('');
    /** @type {{
     * stats: { businesses: number, sources: number, findings: number, pending: number },
     * businesses: Array<{
     *   id: string, name: string, category: string | null,
     *   neighborhood: string | null, city: string | null,
     *   phone: string | null, email: string | null,
     *   website: string | null, review_status: string | null,
     *   verification_status: string | null, created_at: string | null
     * }>
     * }} */
    let datos = $state({
        stats: {
            businesses: 0,
            sources: 0,
            findings: 0,
            pending: 0
        },
        businesses: []
    });

    let negociosFiltrados = $derived(
        datos.businesses.filter((b) => {
            const q = filtro.trim().toLowerCase();
            if (!q) return true;

            return [
                b.name,
                b.category,
                b.neighborhood,
                b.city,
                b.review_status
            ].some((v) => String(v ?? '').toLowerCase().includes(q));
        })
    );

    async function cargarDatos() {
        cargando = true;
        error = '';

        try {
            const { data: sessionData } = await supabase.auth.getSession();
            const session = sessionData?.session;

            if (!session) {
                await goto('/login');
                return;
            }

            const response = await fetch('/api/epi/dashboard', {
                headers: {
                    Authorization: `Bearer ${session.access_token}`
                }
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.error || 'No se pudieron cargar los datos.');
            }

            datos = result;
        } catch (e) {
            error = e instanceof Error ? e.message : 'Error al cargar EPI.';
        } finally {
            cargando = false;
        }
    }

    async function iniciarInvestigacion() {
        if (investigando) return;

        investigando = true;
        mensajeInvestigacion = '';
        errorInvestigacion = '';

        try {
            const { data: sessionData } = await supabase.auth.getSession();
            const session = sessionData?.session;

            if (!session) {
                await goto('/login');
                return;
            }

            const response = await fetch('/api/epi/investigar', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${session.access_token}`
                }
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.error || 'No se pudo iniciar la investigación.');
            }

            mensajeInvestigacion =
                result.message || 'Solicitud enviada a n8n correctamente.';

        } catch (e) {
            errorInvestigacion = e instanceof Error
                ? e.message
                : 'Error al iniciar la investigación.';
        } finally {
            investigando = false;
        }
    }

    onMount(cargarDatos);

    /** @param {string | null | undefined} estado */
    /** @param {string | null | undefined} estado */
function estadoTexto(estado) {
        /** @type {Record<string, string>} */
const estados = {
            new: 'Nuevo',
            reviewing: 'En revisión',
            approved: 'Aprobado',
            rejected: 'Rechazado',
            contacted: 'Contactado',
            converted: 'Convertido'
        };

        return (estado ? estados[estado] : undefined) || estado || 'Sin estado';
    }
</script>

<svelte:head>
    <title>Prospección EPI | Estancia Comercial</title>
    <meta name="description" content="Inteligencia de prospección comercial de Estancia Comercial." />
</svelte:head>

<section class="epi">
    <header class="encabezado">
        <div>
            <p class="sobretitulo">ESTANCIA COMERCIAL · INTELIGENCIA</p>
            <h1>Prospección EPI</h1>
            <p class="subtitulo">Prospección e investigación comercial · La Ceiba</p>
        </div>

        <button class="secundario" onclick={cargarDatos} disabled={cargando}>
            ↻ Actualizar
        </button>
    </header>

    {#if error}
        <div class="error">{error}</div>
    {/if}

    <div class="indicadores">
        <article class="indicador">
            <span>Negocios registrados</span>
            <strong>{cargando ? '—' : datos.stats.businesses}</strong>
            <small>Prospectos en la campaña</small>
        </article>

        <article class="indicador">
            <span>Fuentes recopiladas</span>
            <strong>{cargando ? '—' : datos.stats.sources}</strong>
            <small>Referencias de investigación</small>
        </article>

        <article class="indicador">
            <span>Hallazgos de contacto</span>
            <strong>{cargando ? '—' : datos.stats.findings}</strong>
            <small>Teléfonos, correos y otros datos</small>
        </article>

        <article class="indicador pendiente">
            <span>Pendientes de revisión</span>
            <strong>{cargando ? '—' : datos.stats.pending}</strong>
            <small>Requieren validación humana</small>
        </article>
    </div>

    <section class="panel">
        <div class="panel-cabecera">
            <div>
                <h2>Directorio de prospectos</h2>
                <p>Negocios registrados en la campaña de La Ceiba.</p>
            </div>
            <span class="contador">{negociosFiltrados.length} negocios</span>
        </div>

        <input
            class="buscador"
            type="search"
            placeholder="Buscar negocio, categoría o colonia..."
            bind:value={filtro}
        />

        {#if cargando}
            <div class="vacio">Cargando prospectos...</div>
        {:else if negociosFiltrados.length === 0}
            <div class="vacio">No hay negocios que coincidan con la búsqueda.</div>
        {:else}
            <div class="tabla-contenedor">
                <table>
                    <thead>
                        <tr>
                            <th>Negocio</th>
                            <th>Categoría</th>
                            <th>Ubicación</th>
                            <th>Teléfono registrado</th>
                            <th>Estado</th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each negociosFiltrados as negocio (negocio.id)}
                            <tr>
                                <td class="nombre">{negocio.name}</td>
                                <td>{negocio.category || '—'}</td>
                                <td>{[negocio.neighborhood, negocio.city].filter(Boolean).join(', ') || '—'}</td>
                                <td>{negocio.phone || 'Sin registrar'}</td>
                                <td>
                                    <span class="estado">{estadoTexto(negocio.review_status)}</span>
                                </td>
                            </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
        {/if}
    </section>

    <section class="proxima">
        <div>
            <span class="etiqueta">SIGUIENTE ETAPA</span>
            <h2>Investigación de prospectos</h2>
            <p>Ejecutar búsquedas manuales con Serper, revisar fuentes y detectar posibles contactos.</p>
        </div>
        <div>
            <button onclick={iniciarInvestigacion} disabled={investigando || cargando}>
                {investigando ? 'Iniciando...' : 'Iniciar investigación'}
            </button>

            {#if mensajeInvestigacion}
                <p class="exito" role="status">{mensajeInvestigacion}</p>
            {/if}

            {#if errorInvestigacion}
                <p class="error" role="alert">{errorInvestigacion}</p>
            {/if}
        </div>
    </section>
</section>

<style>
    .epi {
        max-width: 1500px;
        margin: 0 auto;
        color: #172033;
    }

    .encabezado {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 16px;
        margin-bottom: 28px;
    }

    .sobretitulo, .etiqueta {
        color: #64748b;
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 1.5px;
    }

    h1 {
        font-size: clamp(25px, 4vw, 34px);
        margin: 7px 0;
    }

    .subtitulo, .panel-cabecera p, .proxima p {
        color: #64748b;
        font-size: 13px;
        margin: 0;
    }

    button {
        border: 0;
        border-radius: 8px;
        padding: 11px 16px;
        font-weight: 700;
        cursor: pointer;
    }

    button:disabled {
        opacity: .55;
        cursor: not-allowed;
    }

    .secundario {
        background: #e9eef7;
        color: #26364d;
    }

    .indicadores {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 15px;
        margin-bottom: 24px;
    }

    .indicador, .panel, .proxima {
        background: white;
        border: 1px solid #e5eaf1;
        border-radius: 12px;
        padding: 20px;
    }

    .indicador {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }

    .indicador span {
        color: #64748b;
        font-size: 12px;
    }

    .indicador strong {
        font-size: 30px;
        line-height: 1.2;
    }

    .indicador small {
        color: #94a3b8;
        font-size: 11px;
    }

    .pendiente strong {
        color: #b7791f;
    }

    .panel {
        padding: 0;
        overflow: hidden;
    }

    .panel-cabecera {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 20px;
    }

    h2 {
        font-size: 17px;
        margin: 0 0 6px;
    }

    .contador {
        color: #64748b;
        font-size: 12px;
    }

    .buscador {
        display: block;
        width: calc(100% - 40px);
        margin: 0 20px 18px;
        padding: 12px;
        border: 1px solid #dce3ec;
        border-radius: 8px;
        box-sizing: border-box;
        font-size: 13px;
    }

    .tabla-contenedor {
        overflow-x: auto;
    }

    table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
        text-align: left;
        white-space: nowrap;
    }

    th {
        background: #f7f9fc;
        color: #64748b;
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: .5px;
    }

    th, td {
        padding: 13px 16px;
        border-top: 1px solid #edf0f4;
    }

    .nombre {
        font-weight: 700;
        color: #26364d;
    }

    .estado {
        display: inline-block;
        background: #eef2f7;
        color: #475569;
        padding: 5px 8px;
        border-radius: 20px;
        font-size: 10px;
    }

    .vacio {
        padding: 35px 20px;
        text-align: center;
        color: #64748b;
        font-size: 13px;
    }

    .proxima {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 20px;
        margin-top: 20px;
        background: #f8fafc;
    }

    .proxima h2 {
        margin-top: 8px;
    }

    .proxima button {
        background: #1d4ed8;
        color: white;
        flex-shrink: 0;
    }

    .error {
        padding: 12px 15px;
        margin-bottom: 18px;
        background: #fff1f2;
        color: #be123c;
        border-radius: 8px;
        font-size: 13px;
    }

    @media (max-width: 950px) {
        .indicadores {
            grid-template-columns: repeat(2, minmax(0, 1fr));
        }
    }

    @media (max-width: 600px) {
        .encabezado, .proxima {
            align-items: flex-start;
            flex-direction: column;
        }

        .indicadores {
            gap: 9px;
        }

        .indicador {
            padding: 14px;
        }

        .indicador strong {
            font-size: 25px;
        }
    }

    .exito {
        color: #15803d;
        font-size: 13px;
        margin-top: 10px;
    }
</style>
