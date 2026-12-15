"""Admite efectivo bimoneda también cuando la otra cuenta es distinta."""
from alembic import op

revision = '0065'
down_revision = '0064'
branch_labels = None
depends_on = None

CASH = "(c.tipo='efectivo' AND c.moneda IN ('ARS','USD'))"


def set_insert_policy(allow_dual_currency):
    currency_exception = f' OR {CASH}' if allow_dual_currency else ''
    op.execute(f"""
        ALTER POLICY ventas_insert ON public.ventas_usd WITH CHECK (
            espacio_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid
            AND EXISTS (SELECT FROM public.miembros_espacio m WHERE m.espacio_id=ventas_usd.espacio_id
                AND m.usuario_id=NULLIF(current_setting('app.user_id',true),'')::uuid
                AND m.rol IN ('owner','editor'))
            AND (
                (origen_id=destino_id AND EXISTS (
                    SELECT FROM public.cuentas c WHERE c.espacio_id=ventas_usd.espacio_id
                      AND c.id=ventas_usd.origen_id AND c.activa
                      AND (c.moneda IS NULL OR {CASH})
                ))
                OR (origen_id<>destino_id
                    AND EXISTS (SELECT FROM public.cuentas c WHERE c.espacio_id=ventas_usd.espacio_id
                        AND c.id=ventas_usd.origen_id AND c.activa AND (
                            c.moneda IS NULL
                            OR c.moneda=CASE WHEN ventas_usd.tipo='compra' THEN 'ARS' ELSE 'USD' END
                            {currency_exception}
                        ))
                    AND EXISTS (SELECT FROM public.cuentas c WHERE c.espacio_id=ventas_usd.espacio_id
                        AND c.id=ventas_usd.destino_id AND c.activa AND (
                            c.moneda IS NULL
                            OR c.moneda=CASE WHEN ventas_usd.tipo='compra' THEN 'USD' ELSE 'ARS' END
                            {currency_exception}
                        ))
                )
            )
        )
    """)


def upgrade():
    set_insert_policy(True)


def downgrade():
    set_insert_policy(False)
