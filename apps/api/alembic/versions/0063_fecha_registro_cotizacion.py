"""Guarda la hora de cada carga manual para compararla con las ventas del día."""
from alembic import op
import sqlalchemy as sa

revision = '0063'
down_revision = '0062'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('cotizaciones_manuales', sa.Column('registrada_en', sa.DateTime(timezone=True)),
                  schema='public')
    op.execute('GRANT UPDATE (registrada_en) ON public.cotizaciones_manuales TO app_runtime')


def downgrade():
    op.drop_column('cotizaciones_manuales', 'registrada_en', schema='public')
