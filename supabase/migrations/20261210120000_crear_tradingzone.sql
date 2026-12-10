-- ==========================================
-- TRADINGZONE
-- Evaluacion independiente de ATR y niveles
-- No modifica Estancia Trading
-- ==========================================

create table if not exists public.tradingzone_evaluaciones (
    id uuid primary key default gen_random_uuid(),

    owner_id uuid not null references auth.users(id) on delete cascade,

    mercado text not null,
    timeframe text not null default 'M5',
    bar_time_ms bigint not null,

    precio numeric(24,10),

    atr_m5 numeric(24,10),
    atr_promedio_m5 numeric(24,10),
    atr_ratio_m5 numeric(12,6),
    atr_estado integer,

    zona_superior_id uuid,
    zona_superior_tipo text,
    zona_superior_min numeric(24,10),
    zona_superior_max numeric(24,10),
    distancia_zona_superior_atr numeric(12,6),

    zona_inferior_id uuid,
    zona_inferior_tipo text,
    zona_inferior_min numeric(24,10),
    zona_inferior_max numeric(24,10),
    distancia_zona_inferior_atr numeric(12,6),

    setup text not null default 'ESPERA'
        check (setup in (
            'ESPERA',
            'RUPTURA',
            'RECHAZO',
            'RETESTEO'
        )),

    signal_side text not null default 'NEUTRAL'
        check (signal_side in ('LONG', 'SHORT', 'NEUTRAL')),

    entry_price numeric(24,10),
    stop_loss numeric(24,10),
    take_profit numeric(24,10),
    risk_reward numeric(12,4),

    motivo text,
    contexto jsonb not null default '{}'::jsonb,

    strategy_version text not null default '1.0',

    evaluated_at timestamptz not null default now(),
    created_at timestamptz not null default now(),

    constraint tradingzone_evaluacion_unica
        unique (owner_id, mercado, timeframe, bar_time_ms)
);

create index if not exists idx_tradingzone_owner_market_time
    on public.tradingzone_evaluaciones
    (owner_id, mercado, evaluated_at desc);

create index if not exists idx_tradingzone_owner_signal
    on public.tradingzone_evaluaciones
    (owner_id, signal_side, evaluated_at desc);

alter table public.tradingzone_evaluaciones
    enable row level security;

drop policy if exists tradingzone_select_own
    on public.tradingzone_evaluaciones;

create policy tradingzone_select_own
    on public.tradingzone_evaluaciones
    for select to authenticated
    using (auth.uid() = owner_id);

drop policy if exists tradingzone_insert_own
    on public.tradingzone_evaluaciones;

create policy tradingzone_insert_own
    on public.tradingzone_evaluaciones
    for insert to authenticated
    with check (auth.uid() = owner_id);

drop policy if exists tradingzone_update_own
    on public.tradingzone_evaluaciones;

create policy tradingzone_update_own
    on public.tradingzone_evaluaciones
    for update to authenticated
    using (auth.uid() = owner_id)
    with check (auth.uid() = owner_id);

drop policy if exists tradingzone_delete_own
    on public.tradingzone_evaluaciones;

create policy tradingzone_delete_own
    on public.tradingzone_evaluaciones
    for delete to authenticated
    using (auth.uid() = owner_id);

revoke all on public.tradingzone_evaluaciones from anon;

grant select, insert, update, delete
    on public.tradingzone_evaluaciones to authenticated;

grant all
    on public.tradingzone_evaluaciones to service_role;
