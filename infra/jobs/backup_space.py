"""Copias cifradas y restauración de datos PostgreSQL de un espacio de Piggo."""
from datetime import UTC, datetime
from decimal import Decimal
import gzip
from io import BytesIO
import json
import os
import re
from pathlib import Path
import sys
from uuid import UUID

from cryptography.fernet import Fernet
from psycopg import connect, sql

FORMAT = 'piggo-postgresql-v1'
MAX_BYTES = 64 * 1024 * 1024
# Orden válido para reconstruir claves foráneas. Las tablas nuevas requieren decisión explícita.
TABLES = (
    'perfiles', 'espacios', 'miembros_espacio', 'cuentas', 'categorias_movimientos', 'personas_gastos',
    'variaciones_indice', 'compromisos', 'cuotas', 'ingresos', 'gastos', 'transferencias',
    'pagos_cuota', 'metas_ahorro', 'planes_gasto', 'comprobantes', 'preferencias_avisos', 'gastos_pendientes',
    'cotizaciones_manuales', 'preferencias_cotizacion', 'ventas_usd', 'ofertas_usd',
)


def tables_for(revisions):
    head = max(revisions, default='')
    introduced = {'gastos_pendientes': '0040', 'cotizaciones_manuales': '0044', 'preferencias_cotizacion': '0045', 'ventas_usd': '0046', 'ofertas_usd': '0047', 'personas_gastos': '0066'}
    return tuple(table for table in TABLES if table not in introduced or head >= introduced[table])


class BackupConfigError(ValueError):
    """Error que puede mostrarse sin exponer configuración ni datos."""


def check_context(cursor, space: UUID) -> list[str]:
    cursor.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    cursor.execute("""
        SELECT current_user='app_backup' AND session_user=current_user
            AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit)
            AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid)
        FROM pg_roles WHERE rolname=current_user
    """)
    if cursor.fetchone() != (True,):
        raise BackupConfigError('Se requiere el rol app_backup')
    cursor.execute('SELECT version_num FROM public.alembic_version')
    revisions = sorted(row[0] for row in cursor)
    if not revisions:
        raise BackupConfigError('La base no tiene una revisión de Alembic')
    cursor.execute("""
        SELECT count(*) = 1 AND COALESCE(bool_and(id = %s), false)
        FROM (SELECT id FROM public.espacios LIMIT 2) AS visibles
    """, (space,))
    if cursor.fetchone() != (True,):
        raise BackupConfigError('El rol debe poder leer solamente el espacio configurado')
    return revisions


def check_access(connection, space: UUID) -> int:
    """Verificar acceso sin extraer filas de las tablas del respaldo."""
    with connection.transaction(), connection.cursor() as cursor:
        tables = tables_for(check_context(cursor, space))
        for table in tables:
            cursor.execute('SELECT row_security_active(%s::regclass)', ('public.' + table,))
            if cursor.fetchone() != (True,):
                raise BackupConfigError('Una tabla del respaldo no tiene RLS activa para app_backup')
            cursor.execute(sql.SQL('SELECT * FROM public.{} LIMIT 0').format(sql.Identifier(table)))
        return len(tables)


def snapshot(connection, space: UUID) -> bytes:
    """Leer una instantánea estable con un rol de solo lectura y alcance fijo."""
    with connection.transaction(), connection.cursor() as cursor:
        revisions = check_context(cursor, space)
        header = {
            'format': FORMAT, 'space': str(space), 'revisions': revisions,
            'created_at': datetime.now(UTC).isoformat(),
        }
        content = BytesIO()

        def write(value: str) -> None:
            data = value.encode('utf-8')
            if content.tell() + len(data) > MAX_BYTES:
                raise ValueError('El respaldo supera el límite de tamaño')
            content.write(data)

        write(json.dumps(header)[:-1] + ',"tables":{')
        for index, table in enumerate(tables_for(revisions)):
            write((',' if index else '') + json.dumps(table) + ':[')
            # Cursor del servidor: el límite no depende de materializar la tabla completa.
            with connection.cursor(name='piggo_backup_rows') as rows:
                rows.execute(sql.SQL('SELECT to_jsonb(t)::text FROM public.{} AS t').format(sql.Identifier(table)))
                for position, (document,) in enumerate(rows):
                    write((',' if position else '') + document)
            write(']')
        write('}}')
        return content.getvalue()


def encrypt_archive(data: bytes, key: str) -> bytes:
    return Fernet(key).encrypt(gzip.compress(data))


def decrypt_archive(token: bytes, key: str) -> bytes:
    with gzip.GzipFile(fileobj=BytesIO(Fernet(key).decrypt(token))) as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError('El respaldo excede el tamaño permitido')
    return data


def validate_archive(data: bytes) -> dict:
    archive = json.loads(data, parse_float=Decimal)
    if not isinstance(archive, dict) or archive.get('format') != FORMAT:
        raise ValueError('Formato de respaldo incompatible')
    revisions = archive.get('revisions')
    if (not isinstance(revisions, list) or not revisions
            or any(not isinstance(revision, str) or not re.fullmatch(r'[0-9]{4}', revision)
                   for revision in revisions)
            or revisions != sorted(set(revisions))):
        raise ValueError('Revisiones de esquema inválidas')
    expected_tables = tables_for(revisions)
    tables = archive.get('tables')
    if not isinstance(tables, dict) or set(tables) != set(expected_tables):
        raise ValueError('Formato de respaldo incompatible')
    if any(not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows)
           for rows in tables.values()):
        raise ValueError('Las tablas del respaldo deben contener listas de filas')
    space = str(UUID(archive['space']))
    if len(tables['espacios']) != 1 or tables['espacios'][0].get('id') != space:
        raise ValueError('El archivo debe contener un solo espacio')
    if any(row.get('espacio_id') != space for table in expected_tables if table not in ('espacios', 'perfiles')
           for row in tables[table]):
        raise ValueError('El archivo mezcla datos de espacios distintos')
    return archive


def restore(connection, data: bytes) -> None:
    """Restaurar solo en una base vacía con las mismas revisiones de esquema."""
    archive = validate_archive(data)
    expected_tables = tables_for(archive['revisions'])
    tables = archive['tables']

    with connection.transaction(), connection.cursor() as cursor:
        cursor.execute('SELECT version_num FROM public.alembic_version')
        if sorted(row[0] for row in cursor) != archive['revisions']:
            raise ValueError('La revisión de PostgreSQL no coincide con el respaldo')
        cursor.execute('LOCK TABLE public.espacios IN EXCLUSIVE MODE')
        cursor.execute('SELECT EXISTS (SELECT FROM public.espacios) OR EXISTS (SELECT FROM public.perfiles)')
        if cursor.fetchone() != (False,):
            raise ValueError('Usá una base vacía y desechable para restaurar')
        # PostgreSQL interpreta el JSON original y conserva numéricos y ACL de las filas.
        raw = data.decode('utf-8')
        for table in expected_tables:
            cursor.execute("""
                SELECT attname FROM pg_attribute
                WHERE attrelid=to_regclass(%s) AND attnum>0 AND NOT attisdropped AND attgenerated=''
                ORDER BY attnum
            """, ('public.' + table,))
            names = [row[0] for row in cursor]
            columns = sql.SQL(', ').join(map(sql.Identifier, names))
            values = sql.SQL(', ').join(sql.SQL('true') if table == 'cuentas' and name == 'activa'
                                        else sql.Identifier(name) for name in names)
            identifier = sql.Identifier('public', table)
            cursor.execute(sql.SQL("""
                INSERT INTO {} ({}) SELECT {} FROM jsonb_populate_recordset(NULL::{}, %s::jsonb->'tables'->%s)
            """).format(identifier, columns, values, identifier), (raw, table))
            if cursor.rowcount != len(tables[table]):
                raise ValueError('La cantidad de filas restauradas no coincide')
        # Los triggers de registro nuevo requieren cuentas activas. Restaurar su estado histórico al final.
        cursor.execute("""
            UPDATE public.cuentas AS c SET activa=r.activa
            FROM jsonb_populate_recordset(NULL::public.cuentas, %s::jsonb->'tables'->'cuentas') AS r
            WHERE c.espacio_id=%s AND c.id=r.id AND c.activa IS DISTINCT FROM r.activa
        """, (raw, archive['space']))


def read_archive(path: Path, key: str) -> bytes:
    with path.open('rb') as source:
        token = source.read(MAX_BYTES * 2 + 1)
    if len(token) > MAX_BYTES * 2:
        raise ValueError('El archivo excede el tamaño permitido')
    return decrypt_archive(token, key)


def check_configuration() -> None:
    required = ('PIGGO_BACKUP_SPACE_ID', 'PIGGO_BACKUP_DATABASE_URL', 'PIGGO_BACKUP_KEY', 'PGSSLROOTCERT')
    missing = [name for name in required if not os.environ.get(name, '').strip()]
    if missing:
        raise BackupConfigError('Falta configuración: ' + ', '.join(missing))
    if not Path(os.environ['PGSSLROOTCERT']).is_file():
        raise BackupConfigError('No se encontró el certificado CA de PostgreSQL')
    try:
        space = UUID(os.environ['PIGGO_BACKUP_SPACE_ID'])
        Fernet(os.environ['PIGGO_BACKUP_KEY'])
    except ValueError:
        raise BackupConfigError('Revisá el UUID del espacio y el formato de la clave Fernet') from None
    with connect(os.environ['PIGGO_BACKUP_DATABASE_URL'], sslmode='verify-full', connect_timeout=10,
                 options='-c statement_timeout=10000') as connection:
        total = check_access(connection, space)
    message = f'Configuración de respaldo verificada. Tablas accesibles: {total}. No se generó ninguna copia.'
    print(message)
    if summary_path := os.environ.get('GITHUB_STEP_SUMMARY'):
        with Path(summary_path).open('a', encoding='utf-8') as summary:
            summary.write(message + '\n')


def main(args: list[str]) -> None:
    if args == ['check']:
        check_configuration()
        return
    mode, filename = args
    path = Path(filename)
    key = os.environ['PIGGO_BACKUP_KEY']
    if mode == 'snapshot':
        with connect(os.environ['PIGGO_BACKUP_DATABASE_URL'], sslmode='verify-full', connect_timeout=10,
                     options='-c statement_timeout=60000') as connection:
            data = snapshot(connection, UUID(os.environ['PIGGO_BACKUP_SPACE_ID']))
        archive = encrypt_archive(data, key)
        with path.open('xb') as output:
            output.write(archive)
    elif mode == 'verify':
        archive = validate_archive(read_archive(path, key))
        message = (
            f"Respaldo verificado. Revisiones: {', '.join(archive['revisions'])}. "
            f"Tablas: {len(archive['tables'])}."
        )
        print(message)
        if summary_path := os.environ.get('GITHUB_STEP_SUMMARY'):
            with Path(summary_path).open('a', encoding='utf-8') as summary:
                summary.write(message + '\n')
    elif mode == 'restore':
        from psycopg.conninfo import conninfo_to_dict
        dsn = os.environ['PIGGO_RESTORE_DATABASE_URL']
        settings = conninfo_to_dict(dsn)
        if settings.get('host') not in ('127.0.0.1', '::1') or 'hostaddr' in settings:
            raise ValueError('La restauración solo admite una base local desechable')
        data = read_archive(path, key)
        with connect(dsn, connect_timeout=10) as connection:
            restore(connection, data)
    else:
        raise ValueError('Operación desconocida')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except BackupConfigError as failure:
        print(f'Falló la configuración: {failure}', file=sys.stderr)
        sys.exit(1)
    except Exception as failure:
        print(f'Falló el resguardo o la restauración ({type(failure).__name__}).', file=sys.stderr)
        sys.exit(1)
