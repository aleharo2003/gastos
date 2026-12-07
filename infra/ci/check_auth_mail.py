"""Validate Piggo's Auth email contract against disposable Supabase and Mailpit."""
from html.parser import HTMLParser
from http.client import HTTPConnection
import json
from pathlib import Path
import os
import re
import secrets
import socket
import subprocess
import tempfile
import time
import tomllib
from urllib.parse import parse_qs, urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[2]
CLI = ('npx', '--yes', 'supabase@2.121.0')
EXCLUDED = 'realtime,storage-api,imgproxy,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor'
PORT = re.compile(r'^(\s*(?:port|shadow_port|inspector_port)\s*=\s*)\d+', re.M)
BASE = 'http://127.0.0.1:4200/'
SIGNUP, RECOVERY = BASE + '?registro=1', BASE + '?recuperar=1'


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.hrefs = []

    def handle_starttag(self, tag, attrs):
        if tag == 'a' and (href := dict(attrs).get('href')):
            self.hrefs.append(href)


def request(port, path, *, method='GET', payload=None, headers=None):
    conn = HTTPConnection('127.0.0.1', port, timeout=10)
    try:
        conn.request(method, path, body=None if payload is None else json.dumps(payload),
                     headers=headers or {})
        reply = conn.getresponse()
        data = reply.read()
        return reply.status, json.loads(data) if data else {}
    finally:
        conn.close()


def token_from_email(port, email, subject, redirect):
    for _ in range(30):
        code, listing = request(port, '/api/v1/messages')
        require(code == 200, f'Mailpit listado: HTTP {code}')
        for item in listing['messages']:
            if item['Subject'] != subject or not any(a['Address'] == email for a in item['To']):
                continue
            ident = item['ID']
            require(re.fullmatch(r'[A-Za-z0-9_-]+', ident), 'Identificador inesperado de Mailpit')
            code, message = request(port, '/api/v1/message/' + ident)
            require(code == 200, f'Mailpit mensaje: HTTP {code}')
            parsed = Links()
            parsed.feed(message['HTML'])
            for href in parsed.hrefs:
                destination, _, fragment = href.partition('#')
                if destination == redirect:
                    token = parse_qs(fragment).get('token_hash', [''])[0]
                    require(token, f'{subject}: falta token_hash')
                    return token
            raise RuntimeError(f'{subject}: no llegó el enlace con la ruta de Piggo')
        time.sleep(1)
    raise RuntimeError(f'Mailpit no capturó el correo: {subject}')


def set_fixture_recovery_age(project, email, elapsed_seconds):
    """Move only the synthetic user's recovery timestamp, never the Docker clock."""
    require(re.fullmatch(r'piggo-auth-ci-[0-9a-f]{16}', project), 'El proyecto no es desechable')
    require(re.fullmatch(r'piggo-[0-9a-f]{10}@example\.test', email), 'El usuario no es sintético')
    result = subprocess.run(
        ['docker', 'exec', '-i', 'supabase_db_' + project,
         'psql', '-XqAt', '--no-password', '--username=postgres', '--dbname=postgres',
         '--set=ON_ERROR_STOP=1', '--set=fixture_email=' + email,
         '--set=elapsed_seconds=' + str(elapsed_seconds)],
        input="""
            UPDATE auth.users
            SET recovery_sent_at = clock_timestamp() - make_interval(secs => :'elapsed_seconds'::integer)
            WHERE email = :'fixture_email' AND COALESCE(recovery_token, '') <> ''
            RETURNING 1;
        """,
        capture_output=True, text=True, timeout=20,
    )
    require(result.returncode == 0 and result.stdout.strip() == '1',
            'No se pudo ajustar exactamente un enlace sintético de recuperación')


def validate(api_port, mail_port, key, project, recovery_ttl):
    email = 'piggo-' + secrets.token_hex(5) + '@example.test'
    old = 'Test-a1-' + secrets.token_hex(8)
    new = 'Test-b2-' + secrets.token_hex(8)

    def auth(path, expect, payload=None, *, method='POST', token=None):
        headers = {'apikey': key, 'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        status, data = request(api_port, '/auth/v1/' + path, method=method,
                               payload=payload, headers=headers)
        require(status in expect, f'Supabase Auth {path.split("?")[0]}: HTTP {status}')
        return data

    original = {'email': email, 'password': old}
    result = auth('signup?' + urlencode({'redirect_to': SIGNUP}), {200}, original)
    require(not result.get('access_token'), 'El alta no esperó confirmación de correo')
    auth('token?grant_type=password', {400, 403, 422}, original)
    confirmation = token_from_email(mail_port, email, 'Piggo CI confirmación', SIGNUP)
    result = auth('verify', {200}, {'type': 'email', 'token_hash': confirmation})
    require(result.get('access_token') and result['user']['email'] == email,
            'Confirmar correo no devolvió la sesión de la cuenta nueva')
    unknown = 'unknown-' + secrets.token_hex(5) + '@example.test'
    path = 'recover?' + urlencode({'redirect_to': RECOVERY})
    unknown_result = auth(path, {200}, {'email': unknown})
    known_result = auth(path, {200}, {'email': email})
    require(known_result == unknown_result, 'Recuperación distingue correos registrados y desconocidos')
    recovery = token_from_email(mail_port, email, 'Piggo CI recuperación', RECOVERY)
    status, inbox = request(mail_port, '/api/v1/messages')
    require(status == 200 and not any(
        address['Address'] == unknown for message in inbox['messages'] for address in message['To']
    ), 'Mailpit recibió correo de recuperación para una dirección desconocida')
    payload = {'type': 'recovery', 'token_hash': recovery}

    # Keep the real 3600 s configuration. The exact same unconsumed link must
    # fail after that limit and work when timestamped safely inside it.
    set_fixture_recovery_age(project, email, recovery_ttl + 1)
    expired = auth('verify', {403}, payload)
    require(expired.get('error_code') == 'otp_expired' and not expired.get('access_token'),
            'Auth no rechazó el enlace vencido con otp_expired')
    set_fixture_recovery_age(project, email, recovery_ttl - 60)
    result = auth('verify', {200}, payload)
    require(result.get('access_token') and result['user']['email'] == email,
            'El enlace de recuperación no devolvió la sesión esperada')
    auth('user', {200}, {'password': new}, method='PUT', token=result['access_token'])
    auth('verify', {400, 403, 422}, payload)
    auth('token?grant_type=password', {400, 403, 422}, original)
    login = auth('token?grant_type=password', {200}, {'email': email, 'password': new})
    require(login.get('access_token'), 'No se pudo ingresar con la contraseña nueva')


def run():
    project = 'piggo-auth-ci-' + secrets.token_hex(8)
    source = (ROOT / 'supabase/config.toml').read_text(encoding='utf-8')
    # Random loopback ports, independent of any developer database or SMTP server.
    with tempfile.TemporaryDirectory(prefix='piggo-auth-ci-') as name:
        work = Path(name)
        target = work / 'supabase'
        target.mkdir()
        reservations = []
        try:
            for _ in PORT.findall(source):
                sock = socket.socket()
                reservations.append(sock)
                sock.bind(('127.0.0.1', 0))
            ports = iter(sock.getsockname()[1] for sock in reservations)
            source = PORT.sub(lambda m: m[1] + str(next(ports)), source)
        finally:
            for sock in reservations:
                sock.close()
        source = re.sub(r'^project_id\s*=\s*"[^"]+"', f'project_id = "{project}"', source, flags=re.M)
        source = re.sub(r'^site_url\s*=.*', f'site_url = "{BASE}"', source, flags=re.M)
        source = re.sub(r'^additional_redirect_urls\s*=.*',
                        'additional_redirect_urls = ' + json.dumps([SIGNUP, RECOVERY]), source, flags=re.M)
        source, count = re.subn(r'(\[auth\.email\][^\[]*?^enable_confirmations\s*=\s*)false',
                                r'\g<1>true', source, count=1, flags=re.M)
        require(count == 1, 'Revisar activación de confirmación en la fixture')
        source = re.sub(r'(\[db\.seed\][^\[]*?^enabled\s*=\s*)true',
                        r'\g<1>false', source, count=1, flags=re.M)
        (target / 'auth-ci.html').write_text(
            '<a href="{{ .RedirectTo }}#token_hash={{ .TokenHash }}">Abrir Piggo</a>\n',
            encoding='utf-8')
        for kind, title in [('confirmation', 'confirmación'), ('recovery', 'recuperación')]:
            source += (f'\n[auth.email.template.{kind}]\nsubject = "Piggo CI {title}"\n'
                       'content_path = "./supabase/auth-ci.html"\n')
        config = tomllib.loads(source)
        require(config['project_id'] == project and config['auth']['email']['otp_expiry'] == 3600,
                'Fixture inesperada o vigencia OTP distinta a 3600 s')
        require('smtp' not in config['auth']['email'] and config['local_smtp']['enabled'],
                'La prueba debe usar exclusivamente el SMTP local')
        require(not config['db']['seed']['enabled'], 'La fixture no puede incluir datos semilla')
        (target / 'config.toml').write_text(source, encoding='utf-8')
        env = {k: v for k, v in os.environ.items() if not k.startswith('SUPABASE_')}
        cli = (*CLI, '--workdir', str(work))

        def command(label, *arguments, timeout):
            out = subprocess.run((*cli, *arguments), cwd=work, env=env, capture_output=True,
                                 text=True, timeout=timeout, check=False)
            codes = sorted(set(re.findall(r'\b(?:EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ENOTFOUND|ETIMEDOUT|ETARGET|E401|E403|E404|E429|E500|E502|E503)\b', out.stderr)))
            require(out.returncode == 0, f'{label}: código {out.returncode}' + (' (' + ', '.join(codes) + ')' if codes else ''))
            return out.stdout

        try:
            command('Iniciar Supabase/Auth/Mailpit temporal', 'start', '--exclude', EXCLUDED, timeout=780)
            state = json.loads(command('Consultar estado Supabase', 'status', '--output', 'json', timeout=90))
            api = urlsplit(state['API_URL'])
            require(api.scheme == 'http' and api.hostname == '127.0.0.1'
                    and api.port == config['api']['port'], 'La API no pertenece a la fixture local')
            validate(config['api']['port'], config['local_smtp']['port'],
                     state.get('PUBLISHABLE_KEY') or state['ANON_KEY'], project,
                     config['auth']['email']['otp_expiry'])
        except Exception:
            try:
                command('Retirar fixture temporal', 'stop', '--no-backup', timeout=180)
            except Exception:
                print('No se pudo retirar la fixture después de fallar la prueba.', flush=True)
            raise
        else:
            command('Retirar fixture temporal', 'stop', '--no-backup', timeout=180)
    print('OK: alta, confirmación, recuperación indistinguible, expiración e ingreso con enlace de un solo uso.')


if __name__ == '__main__':
    try:
        run()
    except RuntimeError as error:
        raise SystemExit('ERROR: ' + str(error)) from None
    except Exception as error:
        # No imprimir credenciales, contenido del correo, enlaces ni tokens.
        raise SystemExit('ERROR en fixture Auth: ' + type(error).__name__) from None
