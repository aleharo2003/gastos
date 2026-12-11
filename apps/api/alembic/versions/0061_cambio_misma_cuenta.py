"""Permite comprar y vender USD dentro de una misma cuenta compatible."""
from alembic import op

revision = '0061'
down_revision = '0060'
branch_labels = None
depends_on = None

amounts = 'usd>0 AND usd<1000000000000 AND ars>0 AND ars<1000000000000'


def set_insert_policy(allow_same):
    different = """EXISTS (SELECT FROM public.cuentas c WHERE c.espacio_id=ventas_usd.espacio_id
          AND c.id=ventas_usd.origen_id AND c.activa
          AND (c.moneda IS NULL OR c.moneda=CASE WHEN ventas_usd.tipo='compra' THEN 'ARS' ELSE 'USD' END))
        AND EXISTS (SELECT FROM public.cuentas c WHERE c.espacio_id=ventas_usd.espacio_id
          AND c.id=ventas_usd.destino_id AND c.activa
          AND (c.moneda IS NULL OR c.moneda=CASE WHEN ventas_usd.tipo='compra' THEN 'USD' ELSE 'ARS' END))"""
    compatible = different
    if allow_same:
        compatible = f"""(origen_id<>destino_id AND {different})
        OR (origen_id=destino_id AND EXISTS (
            SELECT FROM public.cuentas c WHERE c.espacio_id=ventas_usd.espacio_id
              AND c.id=ventas_usd.origen_id AND c.activa
              AND (c.moneda IS NULL OR (c.tipo='efectivo' AND c.moneda IN ('ARS','USD')))))"""
    op.execute(f"""ALTER POLICY ventas_insert ON public.ventas_usd WITH CHECK (
        espacio_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid
        AND EXISTS (SELECT FROM public.miembros_espacio m WHERE m.espacio_id=ventas_usd.espacio_id
            AND m.usuario_id=NULLIF(current_setting('app.user_id',true),'')::uuid
            AND m.rol IN ('owner','editor'))
        AND ({compatible}))""")


def replace_amount_check(condition):
    op.drop_constraint('ck_ventas_montos', 'ventas_usd', schema='public', type_='check')
    op.create_check_constraint('ck_ventas_montos', 'ventas_usd', condition, schema='public')


def upgrade():
    replace_amount_check(amounts)
    set_insert_policy(True)


def downgrade():
    replace_amount_check('origen_id<>destino_id AND ' + amounts)
    set_insert_policy(False)
