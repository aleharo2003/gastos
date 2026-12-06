"""Corregir cuotas fijas con un pago parcial sin modificar el pago."""

from alembic import op

revision = '0058'
down_revision = '0057'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE FUNCTION public.validar_importe_cuota_con_pagos() RETURNS trigger
        LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
        DECLARE
            pagado numeric;
        BEGIN
            SELECT SUM(g.importe) INTO pagado
            FROM public.pagos_cuota p
            JOIN public.gastos g ON g.espacio_id=p.espacio_id AND g.id=p.id
            WHERE p.espacio_id=OLD.espacio_id AND p.cuota_id=OLD.id;

            IF pagado IS NOT NULL AND (
                NEW.no_aplica OR OLD.estimado OR pagado >= OLD.importe OR NEW.importe < pagado
            ) THEN
                RETURN NULL;
            END IF;
            RETURN NEW;
        END
        $fn$;
        REVOKE ALL ON FUNCTION public.validar_importe_cuota_con_pagos()
            FROM PUBLIC, anon, authenticated, service_role, app_runtime;
        CREATE TRIGGER validar_importe_cuota_con_pagos BEFORE UPDATE ON public.cuotas
            FOR EACH ROW WHEN (current_user = 'app_runtime')
            EXECUTE FUNCTION public.validar_importe_cuota_con_pagos();
        ALTER POLICY cuotas_confirmacion ON public.cuotas USING (NOT no_aplica);
    """)


def downgrade():
    op.execute("""
        ALTER POLICY cuotas_confirmacion ON public.cuotas
            USING (NOT no_aplica AND NOT EXISTS (
                SELECT 1 FROM public.pagos_cuota p
                WHERE p.espacio_id=cuotas.espacio_id AND p.cuota_id=cuotas.id
            ));
        DROP TRIGGER validar_importe_cuota_con_pagos ON public.cuotas;
        DROP FUNCTION public.validar_importe_cuota_con_pagos();
    """)
