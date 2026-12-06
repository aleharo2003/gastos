"""Ensaya la restauración del archivo cifrado antes de publicarlo."""
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time

from alembic import command
from alembic.config import Config
from psycopg import connect
from sqlalchemy.engine import URL

from backup_space import read_archive, restore, validate_archive

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'infra/postgres'))
sys.path.insert(0, str(ROOT / 'apps/api'))
from app.db.connection import create_migration_engine
from local_roles import LocalDatabase


def docker(*args, timeout=30, env=None):
    return subprocess.run(
        ['docker', *args], capture_output=True, text=True, timeout=timeout, env=env, check=True,
    ).stdout.strip()


def wait_for_postgres(container):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', timeout=3)
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            time.sleep(1)
    raise RuntimeError('PostgreSQL temporal no respondió.')


def restore_at_revision(data, revision, port, password):
    url = URL.create(
        'postgresql+psycopg', username='app_migrator', password=password,
        host='127.0.0.1', port=port, database='postgres',
    )
    config = Config(str(ROOT / 'apps/api/alembic.ini'))
    engine = create_migration_engine(url)
    try:
        with engine.begin() as connection:
            config.attributes['connection'] = connection
            command.upgrade(config, revision)
    finally:
        engine.dispose()
    with connect(host=url.host, port=url.port, dbname=url.database, user=url.username,
                 password=password, connect_timeout=10) as connection:
        restore(connection, data)


def check_archive(path):
    data = read_archive(path, os.environ['PIGGO_BACKUP_KEY'])
    archive = validate_archive(data)
    revision, = archive['revisions']
    container = 'piggo-restore-' + secrets.token_hex(8)
    # Docker recibe una contraseña de un solo uso. El puerto solo escucha en loopback.
    container_env = os.environ | {'POSTGRES_PASSWORD': secrets.token_urlsafe(32)}
    try:
        docker('run', '--detach', '--rm', '--name', container, '--publish', '127.0.0.1::5432',
               '--env', 'POSTGRES_PASSWORD', 'postgres:17', timeout=180, env=container_env)
        wait_for_postgres(container)
        port = int(docker('port', container, '5432/tcp').removeprefix('127.0.0.1:'))
        local = LocalDatabase(container)
        roles = local.psql('postgres', 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;')
        roles.check_returncode()
        passwords = {role: secrets.token_urlsafe(32) for role in ('app_migrator', 'app_runtime')}
        local.provision(passwords)
        restore_at_revision(data, revision, port, passwords['app_migrator'])
    finally:
        try:
            docker('rm', '--force', '--volumes', container)
        except subprocess.CalledProcessError:
            # El contenedor puede no haberse creado o ya haberse retirado por --rm.
            pass
    message = f"Restauración comprobada en PostgreSQL temporal. Revisión: {revision}. Tablas: {len(archive['tables'])}."
    print(message)
    if summary_path := os.environ.get('GITHUB_STEP_SUMMARY'):
        with Path(summary_path).open('a', encoding='utf-8') as summary:
            summary.write(message + '\n')


if __name__ == '__main__':
    try:
        check_archive(Path(sys.argv[1]))
    except Exception as failure:
        print(f'Falló la prueba de restauración ({type(failure).__name__}).', file=sys.stderr)
        sys.exit(1)
