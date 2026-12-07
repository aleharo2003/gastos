"""CTAS-14/28: signup and quick expense with a disposable local stack."""
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import UUID
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import tomllib

from check_database import (ROOT, PORT_SETTING, Fixture, LocalDatabase, checked,
                            free_ports, make_config, require_alembic, verify_container)
from sqlalchemy.engine import URL

SUBJECT = 'Piggo CI alta web'
APP = 'http://127.0.0.1'
EXCLUDE = 'realtime,storage-api,imgproxy,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'


def require(condition, detail):
    if not condition:
        raise RuntimeError(detail)


def provision(work, config, project):
    fixture = Fixture(work, project, config['db']['port'])
    fixture.guard()
    verify_container(fixture)
    local = LocalDatabase(fixture.container)
    passwords = {role: secrets.token_urlsafe(32) for role in ('app_migrator', 'app_runtime')}
    local.provision(passwords)
    local.check(passwords)
    urls = {
        role: URL.create('postgresql+psycopg', username=role, password=passwords[role],
                         host='127.0.0.1', port=config['db']['port'], database='postgres',
                         query={'sslmode': 'disable'})
        for role in passwords
    }
    require_alembic(['upgrade', 'head'], urls['app_migrator'])
    return urls['app_runtime'], urls['app_migrator']


def serve_api(env):
    from app import auth
    from app.db.connection import create_runtime_engine, validate_connection
    from app.main import app
    import uvicorn

    address = env['PIGGO_FIXTURE_AUTH']
    require(re.fullmatch(r'http://127\.0\.0\.1:[0-9]+', address), 'Auth fuera de loopback')
    url = env['PIGGO_FIXTURE_DB']
    from sqlalchemy.engine import make_url
    require(make_url(url).host == '127.0.0.1', 'PostgreSQL fuera de loopback')

    class FixtureVerifier:
        def verify(self, token):
            # GoTrue valida el bearer en el proyecto local; no se acepta JWT inventado.
            headers = {'apikey': env['PIGGO_FIXTURE_KEY'], 'Authorization': 'Bearer ' + token}
            try:
                with urlopen(Request(address + '/auth/v1/user', headers=headers), timeout=5) as reply:
                    user = json.load(reply)
                if not user.get('email_confirmed_at') or user.get('is_anonymous'):
                    raise auth.InvalidToken()
                return str(UUID(user['id']))
            except HTTPError as error:
                if error.code in (400, 401, 403, 422):
                    raise auth.InvalidToken() from None
                raise auth.AuthUnavailable() from None
            except (ValueError, KeyError, OSError):
                raise auth.AuthUnavailable() from None

    auth.verifier_for = lambda _project: FixtureVerifier()
    engine = create_runtime_engine(url)
    try:
        with engine.connect() as conn:
            validate_connection(conn, 'app_runtime')
        app.state.runtime_engine = engine
        uvicorn.run(app, host='127.0.0.1', port=int(env['PIGGO_FIXTURE_API_PORT']),
                    lifespan='off', access_log=False, log_level='warning')
    finally:
        engine.dispose()


def run():
    require(sys.platform == 'linux', 'Usar Linux con Docker')
    source = (ROOT / 'supabase/config.toml').read_text(encoding='utf-8')
    web_port, api_port, bff_port, *ports = free_ports(3 + len(PORT_SETTING.findall(source)))
    web = f'{APP}:{web_port}'
    redirect = web + '/?registro=1'
    project = 'gastos-ci-' + secrets.token_hex(8)
    config_source, _ = make_config(source, project, iter(ports))
    config_source = re.sub(r'^site_url\s*=.*', f'site_url = "{web}"', config_source, flags=re.M)
    config_source = re.sub(r'^additional_redirect_urls\s*=.*',
                           'additional_redirect_urls = ' + json.dumps([redirect]), config_source, flags=re.M)
    config_source = re.sub(r'(\[auth\.email\][^\[]*?^enable_confirmations\s*=\s*)false',
                           r'\g<1>true', config_source, count=1, flags=re.M)
    config_source += ('\n[auth.email.template.confirmation]\n'
                      f'subject = "{SUBJECT}"\n'
                      'content_path = "./supabase/registration-ci.html"\n')
    config = tomllib.loads(config_source)
    require(config['auth']['email']['enable_confirmations'] and
            'smtp' not in config['auth']['email'] and config['local_smtp']['enabled'],
            'La fixture requiere confirmación y un buzón exclusivamente local')
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(('SUPABASE_', 'APP_DB_', 'AUTH_SUPABASE_'))}
    with tempfile.TemporaryDirectory(prefix='gastos-db-ci-') as directory:
        work = Path(directory).resolve()
        (work / 'supabase').mkdir()
        (work / 'supabase/config.toml').write_text(config_source, encoding='utf-8')
        (work / 'supabase/registration-ci.html').write_text(
            '<a href="{{ .RedirectTo }}#token_hash={{ .TokenHash }}">Confirmar</a>', encoding='utf-8')
        fixture = Fixture(work, project, config['db']['port'])
        fixture.guard()
        matches = checked('Inventario de la fixture', ['docker', 'ps', '-aq', '--filter',
                          f'label=com.supabase.cli.project={project}']).stdout
        require(not matches.strip(), 'No se reutilizan contenedores de otro proyecto')
        try:
            print('Iniciar Auth, Mailpit y PostgreSQL desechables', flush=True)
            checked('Iniciar Supabase', fixture.cli('start', '--exclude', EXCLUDE),
                    cwd=work, env=env, timeout=780)
            runtime, migration = provision(work, config, project)
            status = checked('Consultar credencial local',
                             fixture.cli('status', '--output', 'json'), cwd=work, env=env)
            state = json.loads(status.stdout)
            auth_url = f"{APP}:{config['api']['port']}"
            require(state.get('API_URL', '').rstrip('/') == auth_url, 'Auth fuera de la fixture')
            key = state.get('PUBLISHABLE_KEY', '')
            require(key.startswith('sb_publishable_'), 'Falta la clave publicable local')
            env.update({
                'PIGGO_FIXTURE_AUTH': auth_url, 'PIGGO_FIXTURE_KEY': key,
                'PIGGO_FIXTURE_DB': runtime.render_as_string(hide_password=False),
                'PIGGO_FIXTURE_API_PORT': str(api_port), 'PIGGO_FIXTURE_BFF_PORT': str(bff_port),
                'PIGGO_FIXTURE_WEB_PORT': str(web_port), 'PIGGO_FIXTURE_MAIL_PORT': str(config['local_smtp']['port']),
                'PIGGO_FIXTURE_EMAIL': 'alta-' + secrets.token_hex(5) + '@example.test',
                'PIGGO_FIXTURE_PASSWORD': 'Test-a1-' + secrets.token_hex(8),
            })
            print('Migraciones aplicadas. Comprobar alta y Gasto rápido desde Chromium', flush=True)
            process = subprocess.Popen([sys.executable, __file__, '--api-fixture'], env=env,
                                       cwd=ROOT, start_new_session=True)
            try:
                child = subprocess.run(['node', str(ROOT / 'infra/ci/registration-web.mjs')],
                                       cwd=ROOT, env=env, check=False, timeout=210)
                require(child.returncode == 0, 'Falló la prueba web de alta o Gasto rápido')
            finally:
                process.terminate()
                process.wait(timeout=15)
            from app.db.connection import create_migration_engine
            engine = create_migration_engine(migration)
            try:
                with engine.connect() as connection:
                    space, profile, membership = connection.exec_driver_sql(
                        """SELECT (SELECT count(*) FROM public.espacios WHERE nombre='Mi espacio'),
                                  (SELECT count(*) FROM public.perfiles),
                                  (SELECT count(*) FROM public.miembros_espacio)"""
                    ).one()
                    require((space, profile, membership) == (1, 1, 1),
                            'El espacio, perfil y membresía no se persistieron una vez')
                    expenses = connection.exec_driver_sql(
                        """SELECT c.nombre, g.moneda, g.importe = 125.50, g.categoria,
                                  g.anulado_en IS NOT NULL
                           FROM public.gastos AS g
                           JOIN public.cuentas AS c
                             ON c.id = g.cuenta_id AND c.espacio_id = g.espacio_id"""
                    ).all()
                    require(expenses == [('Efectivo habitual CI', 'ARS', True, 'alimentos', True)],
                            'El gasto pagado no quedó registrado y anulado una sola vez')
                    pending = connection.exec_driver_sql(
                        'SELECT count(*) FROM public.gastos_pendientes'
                    ).scalar_one()
                    require(pending == 0, 'Gasto rápido no debe crear una deuda pendiente')
                print('OK: alta, gasto pagado y anulación persistieron en PostgreSQL.', flush=True)
            finally:
                engine.dispose()
        finally:
            fixture.guard()
            checked('Retirar la fixture', fixture.cli('stop', '--no-backup'),
                    cwd=work, env=env, timeout=180)


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['--api-fixture']:
            serve_api(os.environ)
        else:
            require(not sys.argv[1:], 'Esta prueba no admite URL ni destino externo')
            run()
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
    except Exception as error:
        raise SystemExit('Error de fixture de registro: ' + type(error).__name__) from None
