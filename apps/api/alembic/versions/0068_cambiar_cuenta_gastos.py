"""Permite corregir la cuenta del gasto con los mismos controles que al registrarlo."""
from alembic import op

revision = '0068'
down_revision = '0067'
branch_labels = None
depends_on = None


def upgrade():
    op.execute('GRANT UPDATE (cuenta_id) ON public.gastos TO app_runtime')
    op.execute("""
        CREATE TRIGGER verificar_cuenta_activa_al_mover_gasto
        AFTER UPDATE OF cuenta_id ON public.gastos
        FOR EACH ROW WHEN (OLD.cuenta_id IS DISTINCT FROM NEW.cuenta_id)
        EXECUTE FUNCTION public.verificar_cuentas_activas()
    """)


def downgrade():
    op.execute('DROP TRIGGER verificar_cuenta_activa_al_mover_gasto ON public.gastos')
    op.execute('REVOKE UPDATE (cuenta_id) ON public.gastos FROM app_runtime')
