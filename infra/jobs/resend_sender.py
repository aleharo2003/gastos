"""Transporte de correo mediante Resend."""
from __future__ import annotations

from dataclasses import dataclass
from email.headerregistry import Address
from http.client import HTTPException, HTTPSConnection
import json
from typing import TYPE_CHECKING, Literal
from uuid import UUID

if TYPE_CHECKING:
    from reminder_email import ReminderEmail


MAX_RESPONSE_BYTES = 4096


@dataclass(frozen=True, slots=True)
class EmailContent:
    asunto: str
    texto: str


@dataclass(frozen=True, slots=True)
class DeliveryOutcome:
    estado: Literal['aceptada', 'reintento', 'incierta']
    referencia: str | None = None


def mailbox(value: str) -> str:
    address = Address(addr_spec=value)
    if not address.username or not address.domain:
        raise ValueError('Se requiere una dirección de correo completa')
    return address.addr_spec


class ResendSender:
    def __init__(self, api_key: str, from_address: str):
        if not api_key or any(not 33 <= ord(char) <= 126 for char in api_key):
            raise ValueError('Clave de Resend inválida')
        self._api_key = api_key
        self._from = mailbox(from_address)

    def send(self, attempt: UUID, recipient: str, message: EmailContent | ReminderEmail) -> DeliveryOutcome:
        body = json.dumps({
            'from': self._from,
            'to': [recipient],
            'subject': message.asunto,
            'text': message.texto,
        }).encode('utf-8')
        connection = HTTPSConnection('api.resend.com', timeout=10)
        try:
            connection.request('POST', '/emails', body=body, headers={
                'Authorization': 'Bearer ' + self._api_key,
                'Content-Type': 'application/json',
                'Idempotency-Key': str(attempt),
            })
            response = connection.getresponse()
            raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                return DeliveryOutcome('incierta')
            result = json.loads(raw)
            if isinstance(result, dict):
                if response.status in (200, 201):
                    reference = result.get('id')
                    if (isinstance(reference, str) and 1 <= len(reference.strip()) <= 255
                            and len(reference) <= 255 and all(ord(char) >= 32 for char in reference)):
                        return DeliveryOutcome('aceptada', reference)
                if response.status == 429 and result.get('name') == 'rate_limit_exceeded':
                    return DeliveryOutcome('reintento')
        except (OSError, HTTPException, ValueError):
            pass
        finally:
            connection.close()
        return DeliveryOutcome('incierta')
