"""Guarda categorías adicionales para gastos y gastos pendientes."""
from alembic import op
import sqlalchemy as sa

revision = '0060'
down_revision = '0059'
branch_labels = None
depends_on = None


def upgrade():
    for table in ('gastos', 'gastos_pendientes'):
        op.add_column(table, sa.Column('categorias_adicionales', sa.ARRAY(sa.Text()),
                                      nullable=False, server_default=sa.text("'{}'::text[]")), schema='public')
    op.execute('GRANT UPDATE (categorias_adicionales) ON public.gastos TO app_runtime')


def downgrade():
    for table in ('gastos_pendientes', 'gastos'):
        op.drop_column(table, 'categorias_adicionales', schema='public')
