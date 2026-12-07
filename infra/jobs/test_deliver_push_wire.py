"""Ejercita pywebpush y el formato de transporte sin contactar a un proveedor."""
from base64 import urlsafe_b64decode, urlsafe_b64encode
from json import loads
from os import urandom
from time import time
from unittest import TestCase

import http_ece
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid
from requests import Response
from requests.adapters import BaseAdapter

from deliver_push import PushHttpSession, send_push

AUDIENCE = 'https://fcm.googleapis.com'
ENDPOINT = f'{AUDIENCE}/fcm/send/piggo-offline-wire-test'
CONTACT = 'mailto:piggo@example.invalid'


def encode(value):
    return urlsafe_b64encode(value).rstrip(b'=').decode('ascii')


def decode(value):
    return urlsafe_b64decode(value + '=' * (-len(value) % 4))


class OfflinePushReceiver(BaseAdapter):
    def __init__(self, status):
        self.status = status
        self.requests = []

    def send(self, request, **kwargs):
        # Reemplaza el transporte para ambos protocolos. Ningún request sale a la red.
        if request.method != 'POST' or request.url != ENDPOINT:
            raise AssertionError('El emisor intentó usar un destino distinto del fixture')
        self.requests.append(request)
        response = Response()
        response.url = request.url
        response.request = request
        response.status_code = self.status
        response._content = b''
        return response

    def close(self):
        pass


class PushWireTests(TestCase):
    def test_signed_and_encrypted_request_without_contacting_a_provider(self):
        for estimated, status, outcome in (
            (False, 201, 'aceptado'),
            (True, 201, 'aceptado'),
            (False, 410, 'vencido'),
        ):
            with self.subTest(estimated=estimated, status=status):
                self.verify_request(estimated, status, outcome)

    def verify_request(self, estimated, status, outcome):
        device = ec.generate_private_key(ec.SECP256R1())
        device_public = device.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
        auth = urandom(16)
        vapid = Vapid()
        vapid.generate_keys()
        vapid_public = vapid.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)

        adapter = OfflinePushReceiver(status)
        with PushHttpSession() as session:
            session.trust_env = False
            session.mount('https://', adapter)
            session.mount('http://', adapter)
            actual = send_push(session, ENDPOINT, encode(device_public), encode(auth),
                               vapid, CONTACT, estimated=estimated)
        self.assertEqual(actual, outcome)
        self.assertEqual(len(adapter.requests), 1)
        request = adapter.requests[0]
        self.assertEqual(request.headers['Content-Encoding'], 'aes128gcm')
        self.assertEqual(request.headers['TTL'], '900')

        decrypted = http_ece.decrypt(request.body, private_key=device, auth_secret=auth,
                                     version='aes128gcm')
        expected = {'type': 'due', 'estimated': True} if estimated else {'type': 'due'}
        self.assertEqual(loads(decrypted), expected)

        scheme, fields = request.headers['Authorization'].split(' ', 1)
        self.assertEqual(scheme.lower(), 'vapid')
        authorization = dict(field.strip().split('=', 1) for field in fields.split(','))
        self.assertEqual(decode(authorization['k']), vapid_public)
        header, payload, signature = authorization['t'].split('.')
        self.assertEqual(loads(decode(header))['alg'], 'ES256')
        claims = loads(decode(payload))
        self.assertEqual(claims['aud'], AUDIENCE)
        self.assertEqual(claims['sub'], CONTACT)
        self.assertGreater(claims['exp'], time())
        raw_signature = decode(signature)
        self.assertEqual(len(raw_signature), 64)
        r = int.from_bytes(raw_signature[:32], 'big')
        s = int.from_bytes(raw_signature[32:], 'big')
        vapid.public_key.verify(utils.encode_dss_signature(r, s),
                                f'{header}.{payload}'.encode('ascii'), ec.ECDSA(hashes.SHA256()))
