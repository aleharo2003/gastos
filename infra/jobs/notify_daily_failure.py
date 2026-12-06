"""Envía al responsable una alerta de fallo o un aviso de prueba."""
from datetime import UTC, datetime
import os
import sys
from uuid import NAMESPACE_URL, UUID, uuid5

from deliver_reminder_email import ResendSender, mailbox
from reminder_email import ReminderEmail


def main():
    testing = os.environ.get('PIGGO_DAILY_ALERT_TEST') == 'true'
    try:
        recipient = os.environ.get('PIGGO_DAILY_ALERT_EMAIL')
        if not recipient:
            if testing:
                print('ERROR: falta configurar el destinatario de la alerta operativa.', file=sys.stderr)
                return 1
            print('Aviso por correo sin destinatario configurado. El fallo quedó registrado en GitHub Actions.')
            return 0
        link = '/'.join((os.environ['GITHUB_SERVER_URL'], os.environ['GITHUB_REPOSITORY'],
                         'actions/runs', os.environ['GITHUB_RUN_ID']))
        sender = ResendSender(os.environ['RESEND_API_KEY'], os.environ['PIGGO_DAILY_FROM_EMAIL'])
        if testing:
            subject = 'Prueba de alerta operativa de Piggo'
            body = 'Este mensaje verifica el canal de alertas del proceso diario. Ejecución de prueba en GitHub Actions:'
            event = 'daily-alert-test'
        else:
            subject = 'Falló el proceso diario de Piggo'
            body = 'Revisá las tareas que fallaron en GitHub Actions:'
            event = 'daily-failed'
        message = ReminderEmail(UUID(int=0), UUID(int=0), datetime.now(UTC).date(), subject, f'{body}\n{link}')
        attempt = uuid5(NAMESPACE_URL, f'{link}/{event}')
        if sender.send(attempt, mailbox(recipient), message).estado == 'aceptada':
            print('El proveedor aceptó la alerta de prueba.' if testing else 'El proveedor aceptó el aviso de fallo.')
            return 0
    except Exception:
        pass
    print('ERROR: no se confirmó la alerta operativa. Revisá la configuración del aviso.', file=sys.stderr)
    return 1


if __name__ == '__main__':
    raise SystemExit(main())
