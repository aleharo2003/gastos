"""Registra cuándo se incorporó cada gasto a Piggo."""
from alembic import op
import sqlalchemy as sa

revision = '0067'
down_revision = '0066'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('gastos', sa.Column('registrado_en', sa.DateTime(timezone=True)), schema='public')
    op.alter_column('gastos', 'registrado_en', server_default=sa.text('clock_timestamp()'), schema='public')


def downgrade():
    op.drop_column('gastos', 'registrado_en', schema='public')
