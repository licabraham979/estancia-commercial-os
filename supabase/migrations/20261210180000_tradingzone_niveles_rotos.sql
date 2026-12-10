CREATE OR REPLACE FUNCTION public.tradingzone_agregar_niveles_rotos()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
    v_roto_superior jsonb;
    v_roto_inferior jsonb;
BEGIN
    SELECT jsonb_build_object(
        'id', n.id,
        'tipo', n.tipo,
        'estado', n.estado,
        'zona_min', n.zona_min,
        'zona_max', n.zona_max,
        'funcion_confirmada', n.funcion_confirmada,
        'ruptura_ms', n.ultima_ruptura_confirmada_ms,
        'retest_ms', n.ultimo_retest_confirmado_ms
    )
    INTO v_roto_superior
    FROM public.trading_niveles n
    WHERE n.owner_id = NEW.owner_id
      AND n.mercado = NEW.mercado
      AND n.estado = 'ROTA'
      AND n.zona_min >= NEW.precio
    ORDER BY n.zona_min - NEW.precio
    LIMIT 1;

    SELECT jsonb_build_object(
        'id', n.id,
        'tipo', n.tipo,
        'estado', n.estado,
        'zona_min', n.zona_min,
        'zona_max', n.zona_max,
        'funcion_confirmada', n.funcion_confirmada,
        'ruptura_ms', n.ultima_ruptura_confirmada_ms,
        'retest_ms', n.ultimo_retest_confirmado_ms
    )
    INTO v_roto_inferior
    FROM public.trading_niveles n
    WHERE n.owner_id = NEW.owner_id
      AND n.mercado = NEW.mercado
      AND n.estado = 'ROTA'
      AND n.zona_max <= NEW.precio
    ORDER BY NEW.precio - n.zona_max
    LIMIT 1;

    NEW.contexto :=
        COALESCE(NEW.contexto, '{}'::jsonb)
        || jsonb_build_object(
            'nivel_roto_superior', v_roto_superior,
            'nivel_roto_inferior', v_roto_inferior
        );

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_tradingzone_niveles_rotos
ON public.tradingzone_evaluaciones;

CREATE TRIGGER trg_tradingzone_niveles_rotos
BEFORE INSERT OR UPDATE OF contexto, precio
ON public.tradingzone_evaluaciones
FOR EACH ROW
EXECUTE FUNCTION public.tradingzone_agregar_niveles_rotos();
