"""Entrega un recordatorio reservado a través de Resend."""
from collections.abc import Mapping
from datetime import datetime
from decimal import Decimal
from uuid import UUID

from psycopg import Connection
from psycopg.pq import TransactionStatus

from reminder_email import prepare_reminder_emails
from resend_sender import DeliveryOutcome, ResendSender, mailbox


def deliver_reminder_email(
    connection: Connection,
    instant: datetime,
    scope: tuple[UUID, UUID],
    recipient: str,
    app_url: str,
    sender: ResendSender,
    ars_per_usd: Mapping[UUID, Decimal] | None = None,
) -> DeliveryOutcome | None:
    """Recibe la dirección del miembro mediante el ejecutor autorizado."""
    # La reserva debe quedar confirmada antes de llamar al proveedor.
    if not connection.autocommit or connection.info.transaction_status != TransactionStatus.IDLE:
        raise ValueError('La entrega requiere autocommit y una conexión sin transacción abierta')
    if instant.utcoffset() is None:
        raise ValueError('El instante debe incluir zona horaria')
    recipient = mailbox(recipient)
    with connection.transaction():
        attempt = connection.execute(
            'SELECT public.reservar_entrega_aviso_email_piloto(%s, %s, %s)', (*scope, instant),
        ).fetchone()[0]
        if attempt is None:
            return None
        messages = prepare_reminder_emails(connection, instant, app_url, ars_per_usd, scope=scope)
        if not messages:
            connection.execute(
                'SELECT public.resolver_entrega_aviso_email_piloto(%s, %s, %s)', (attempt, 'reintento', None),
            )
            return None
        (message,) = messages

    outcome = sender.send(attempt, recipient, message)
    recorded = connection.execute(
        'SELECT public.resolver_entrega_aviso_email_piloto(%s, %s, %s)',
        (attempt, outcome.estado, outcome.referencia),
    ).fetchone()[0]
    if not recorded:
        raise RuntimeError('No se pudo registrar el resultado del intento')
    return outcome
