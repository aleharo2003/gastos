"""Personas del espacio y asignación de gastos."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY

revision = '0066'
down_revision = '0065'
branch_labels = None
depends_on = None

TABLE = 'public.personas_gastos'
MEMBER = """
    espacio_id=NULLIF(current_setting('app.workspace_id',true),'')::uuid
    AND EXISTS (SELECT FROM public.miembros_espacio m
        WHERE m.espacio_id=personas_gastos.espacio_id
          AND m.usuario_id=NULLIF(current_setting('app.user_id',true),'')::uuid {role})
"""


def upgrade():
    op.create_table(
        'personas_gastos',
        sa.Column('espacio_id', sa.Uuid(), sa.ForeignKey('public.espacios.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('id', sa.Uuid(), primary_key=True),
        sa.Column('nombre', sa.Text(), nullable=False),
        schema='public',
    )
    for table in ('gastos', 'gastos_pendientes'):
        op.add_column(table, sa.Column('personas', ARRAY(sa.Uuid()), nullable=False,
                                      server_default=sa.text("'{}'::uuid[]")), schema='public')
    op.execute('GRANT UPDATE (personas) ON public.gastos TO app_runtime')
    reader = MEMBER.format(role='')
    writer = MEMBER.format(role="AND m.rol IN ('owner','editor')")
    op.execute(f'ALTER TABLE {TABLE} ENABLE ROW LEVEL SECURITY')
    op.execute(f'ALTER TABLE {TABLE} FORCE ROW LEVEL SECURITY')
    op.execute(f'CREATE POLICY personas_migrator ON {TABLE} TO app_migrator USING (true) WITH CHECK (true)')
    op.execute(f'CREATE POLICY personas_read ON {TABLE} FOR SELECT TO app_runtime USING ({reader})')
    op.execute(f'CREATE POLICY personas_insert ON {TABLE} FOR INSERT TO app_runtime WITH CHECK ({writer})')
    op.execute(f'CREATE POLICY personas_update ON {TABLE} FOR UPDATE TO app_runtime USING ({writer}) WITH CHECK ({writer})')
    op.execute(f'REVOKE ALL ON {TABLE} FROM PUBLIC, anon, authenticated, service_role')
    op.execute(f'GRANT SELECT, INSERT ON {TABLE} TO app_runtime')
    op.execute(f'GRANT UPDATE (nombre) ON {TABLE} TO app_runtime')
    op.execute("""
        DO $backup$
        BEGIN
            IF EXISTS (SELECT FROM pg_roles WHERE rolname='app_backup'
                       AND has_table_privilege(oid, 'public.espacios', 'SELECT')) THEN
                CREATE POLICY respaldo_lectura ON public.personas_gastos FOR SELECT TO app_backup
                    USING (EXISTS (SELECT FROM public.espacios e WHERE e.id=personas_gastos.espacio_id));
                GRANT SELECT ON public.personas_gastos TO app_backup;
            END IF;
        END
        $backup$
    """)


def downgrade():
    for table in ('gastos', 'gastos_pendientes'):
        op.drop_column(table, 'personas', schema='public')
    op.drop_table('personas_gastos', schema='public')
