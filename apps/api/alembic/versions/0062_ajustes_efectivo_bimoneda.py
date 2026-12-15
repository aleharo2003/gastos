"""Permite registrar ingresos y gastos en ARS y USD en el mismo efectivo."""
from alembic import op

revision = '0062'
down_revision = '0061'
branch_labels = None
depends_on = None

TABLES = ('gastos', 'ingresos')


def set_triggers(function):
    for table in TABLES:
        op.execute(f'DROP TRIGGER verificar_moneda_cuentas ON public.{table}')
        op.execute(f"""
            CREATE TRIGGER verificar_moneda_cuentas
            AFTER INSERT OR UPDATE OF moneda, cuenta_id ON public.{table}
            FOR EACH ROW EXECUTE FUNCTION public.{function}()
        """)


def upgrade():
    # Conserva las reglas de 0043 para transferencias, cuotas y otros registros.
    op.execute("""
        CREATE FUNCTION public.verificar_moneda_movimiento_efectivo() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog
        AS $moneda$
        BEGIN
            IF TG_OP = 'UPDATE' THEN
                IF OLD.moneda IS NOT DISTINCT FROM NEW.moneda
                    AND OLD.cuenta_id IS NOT DISTINCT FROM NEW.cuenta_id THEN
                    RETURN NULL;
                END IF;
            END IF;
            IF EXISTS (
                SELECT 1 FROM public.cuentas AS account
                WHERE account.espacio_id = NEW.espacio_id AND account.id = NEW.cuenta_id
                  AND account.moneda IS NOT NULL AND account.moneda <> NEW.moneda
                  AND NOT (account.tipo IS NOT DISTINCT FROM 'efectivo'
                           AND account.moneda IN ('ARS', 'USD') AND NEW.moneda IN ('ARS', 'USD'))
            ) THEN
                RAISE EXCEPTION 'La moneda del movimiento debe coincidir con la de la cuenta'
                    USING ERRCODE = '23514', CONSTRAINT = 'moneda_de_cuenta';
            END IF;
            RETURN NULL;
        END;
        $moneda$;
    """)
    op.execute('REVOKE ALL ON FUNCTION public.verificar_moneda_movimiento_efectivo() '
               'FROM PUBLIC, anon, authenticated, service_role')
    set_triggers('verificar_moneda_movimiento_efectivo')


def downgrade():
    set_triggers('verificar_moneda_cuentas')
    op.execute('DROP FUNCTION public.verificar_moneda_movimiento_efectivo()')
