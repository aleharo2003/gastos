"""Distingue los ajustes de saldo de los gastos e ingresos reales."""
from alembic import op
import sqlalchemy as sa

revision = '0064'
down_revision = '0063'
branch_labels = None
depends_on = None

def update_weekly_summary(*, exclude_adjustments):
    signature = 'public.resumen_semanal_piloto(uuid,uuid,timestamptz)'
    definition = op.get_bind().execute(sa.text(f"SELECT pg_get_functiondef('{signature}'::regprocedure)")).scalar_one()
    predicate = 'g.espacio_id=espacio AND g.anulado_en IS NULL AND g.fecha>=lunes-7'
    updated = predicate.replace('AND g.fecha', 'AND NOT g.ajuste_saldo AND g.fecha')
    previous, replacement = (predicate, updated) if exclude_adjustments else (updated, predicate)
    if definition.count(previous) != 1:
        raise RuntimeError('No se encontró el filtro de gastos del resumen semanal')
    op.get_bind().exec_driver_sql(definition.replace(previous, replacement))


def upgrade():
    for table in ('gastos', 'ingresos'):
        op.add_column(table, sa.Column('ajuste_saldo', sa.Boolean(),
                                      nullable=False, server_default=sa.false()), schema='public')

    # El editor anterior creó movimientos con este concepto exacto y sin metadatos.
    op.execute("""
        UPDATE public.gastos g SET ajuste_saldo=true
        WHERE g.descripcion='Ajuste de saldo' AND g.categoria IS NULL
          AND cardinality(g.categorias_adicionales)=0 AND g.nota IS NULL
          AND g.fecha_devengamiento IS NULL AND g.fecha_vencimiento IS NULL
          AND g.lote_importacion IS NULL AND g.tasa_pago IS NULL
          AND NOT EXISTS (SELECT FROM public.pagos_cuota p WHERE p.espacio_id=g.espacio_id AND p.id=g.id)
          AND NOT EXISTS (SELECT FROM public.gastos_pendientes p WHERE p.espacio_id=g.espacio_id AND p.gasto_id=g.id)
    """)
    op.execute("""
        UPDATE public.ingresos SET ajuste_saldo=true
        WHERE descripcion='Ajuste de saldo' AND categoria IS NULL AND lote_importacion IS NULL
    """)
    update_weekly_summary(exclude_adjustments=True)


def downgrade():
    update_weekly_summary(exclude_adjustments=False)
    for table in ('gastos', 'ingresos'):
        op.drop_column(table, 'ajuste_saldo', schema='public')
