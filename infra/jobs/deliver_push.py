"""Entrega avisos de vencimiento sin incluir datos financieros en la pantalla bloqueada."""
from base64 import urlsafe_b64encode
import os
import re
import sys
from urllib.parse import urlsplit

import psycopg
import requests
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

from generate_month import verify_jobs_role

RESERVE = 'SELECT * FROM public.reservar_aviso_push_con_estimados()'
RESERVE_LEGACY = 'SELECT *, false FROM public.reservar_aviso_push()'
HAS_ESTIMATES = """
    SELECT COALESCE(has_function_privilege(
        to_regprocedure('public.reservar_aviso_push_con_estimados()'), 'EXECUTE'
    ), false)
"""
RESOLVE = 'SELECT public.resolver_aviso_push(%s,%s,%s,%s,%s)'
PAYLOAD = '{"type":"due"}'
ESTIMATED_PAYLOAD = '{"type":"due","estimated":true}'


class PushHttpSession(requests.Session):
    def request(self, method, url, **kwargs):
        # La validación se repite en el punto de salida y se evita seguir redirecciones.
        target = urlsplit(url)
        host = target.hostname or ''
        if (target.scheme != 'https' or target.netloc != host or '\\' in url or '#' in url
                or (host not in {'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'}
                    and not host.endswith(('.push.apple.com', '.notify.windows.com')))):
            raise ValueError('Proveedor push no admitido')
        kwargs['allow_redirects'] = False
        return super().request(method, url, **kwargs)


def send_push(http, endpoint, public_key, secret, private_key, contact, send=webpush, *, estimated=False):
    try:
        response = send(
            subscription_info={'endpoint': endpoint, 'keys': {'p256dh': public_key, 'auth': secret}},
            data=ESTIMATED_PAYLOAD if estimated else PAYLOAD, vapid_private_key=private_key, vapid_claims={'sub': contact},
            ttl=900, timeout=6, requests_session=http,
        )
    except WebPushException as error:
        response = error.response
    except (requests.RequestException, ValueError):
        response = None
    code = response.status_code if response is not None else None
    if code in (404, 410):
        return 'vencido'
    if code == 429:
        return 'reintento'
    return 'aceptado' if code is not None and 200 <= code < 300 else 'incierto'


def deliver(connection, http, private_key, contact, *, limit=30, send=webpush):
    if not connection.autocommit:
        raise ValueError('Se debe confirmar cada reserva antes del envío')
    results = {key: 0 for key in ('aceptado', 'vencido', 'reintento', 'incierto', 'reserva_cambiada')}
    with connection.cursor() as cursor:
        verify_jobs_role(cursor)
        cursor.execute("SET statement_timeout='20s'")
        cursor.execute(HAS_ESTIMATES)
        reserve = RESERVE if cursor.fetchone() == (True,) else RESERVE_LEGACY
        for _ in range(limit):
            cursor.execute(reserve)
            row = cursor.fetchone()
            if row is None:
                break
            attempt, endpoint, public_key, secret, estimated = row
            outcome = send_push(http, endpoint, public_key, secret, private_key, contact, send, estimated=estimated)
            cursor.execute(RESOLVE, (attempt, outcome, endpoint, public_key, secret))
            if cursor.fetchone() == (True,):
                results[outcome] += 1
            else:
                # El dispositivo pudo desactivar o renovar la suscripción durante el envío.
                results['reserva_cambiada'] += 1
    return results


def check_delivery(connection):
    with connection.cursor() as cursor:
        verify_jobs_role(cursor)
        cursor.execute("""
            SELECT has_function_privilege(to_regprocedure('public.reservar_aviso_push()'), 'EXECUTE'),
                   has_function_privilege(
                       to_regprocedure('public.resolver_aviso_push(uuid,text,text,text,text)'), 'EXECUTE')
        """)
        return cursor.fetchone() == (True, True)


def main():
    mode = os.environ.get('PIGGO_PUSH_MODE', 'send')
    if mode not in ('check', 'send'):
        print('ERROR: modo de Web Push inválido.', file=sys.stderr)
        return 1
    required = ['PIGGO_VAPID_CONTACT', 'PIGGO_VAPID_PRIVATE_KEY', 'JOBS_DATABASE_URL']
    if mode == 'check':
        required.append('PIGGO_VAPID_PUBLIC_KEY')
    missing = [key for key in required if not os.environ.get(key, '').strip()]
    if missing:
        print('ERROR: faltan variables o secretos de Web Push: ' + ', '.join(missing), file=sys.stderr)
        return 1
    try:
        contact = os.environ['PIGGO_VAPID_CONTACT']
        if not contact.startswith('mailto:') or '@' not in contact or any(c.isspace() for c in contact):
            raise ValueError('Contacto VAPID inválido')
        private_key = os.environ['PIGGO_VAPID_PRIVATE_KEY']
        if len(private_key) != 43 or not private_key.isascii() or not all(c.isalnum() or c in '-_' for c in private_key):
            raise ValueError('Clave VAPID inválida')
        vapid = Vapid.from_raw(private_key.encode('ascii'))
        expected_public_key = os.environ.get('PIGGO_VAPID_PUBLIC_KEY', '')
        if expected_public_key:
            if not re.fullmatch(r'B[A-Za-z0-9_-]{86}', expected_public_key):
                print('ERROR: PIGGO_VAPID_PUBLIC_KEY debe estar en base64url sin relleno.', file=sys.stderr)
                return 1
            public_bytes = vapid.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
            derived_key = urlsafe_b64encode(public_bytes).rstrip(b'=').decode('ascii')
            if expected_public_key != derived_key:
                print('ERROR: las claves VAPID pública y privada no pertenecen al mismo par.', file=sys.stderr)
                return 1
        with psycopg.connect(os.environ['JOBS_DATABASE_URL'], autocommit=True, connect_timeout=10) as connection:
            if mode == 'check':
                if not check_delivery(connection):
                    print('ERROR: faltan las funciones push o sus permisos de ejecución para app_jobs.', file=sys.stderr)
                    return 1
                print('Web Push: par VAPID, rol y permisos de entrega verificados.')
                return 0
            with PushHttpSession() as http:
                http.trust_env = False
                results = deliver(connection, http, vapid, contact)
        print('Web Push: ' + ', '.join(f'{label}={count}' for label, count in results.items()))
        return int(bool(results['incierto'] or results['reintento']))
    except Exception:
        print('ERROR: no se confirmó la ejecución de Web Push. Revisá la configuración y el rol de tareas.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
