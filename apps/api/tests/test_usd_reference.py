import unittest
from datetime import date
from decimal import Decimal
from unittest.mock import Mock, patch
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import usd_reference


class ReferenceRolloutTest(unittest.TestCase):
    def test_routes_preserve_legacy_response_and_opt_in_on_both_methods(self):
        app = FastAPI()
        app.include_router(usd_reference.router)
        day = date(2026, 11, 12)
        path = f'/spaces/{uuid4()}/usd-reference'
        quote = {'fecha': '2026-11-09', 'tasa': '1600.0000'}
        market = {'fecha': date.fromisoformat(quote['fecha']), 'tasa': Decimal(quote['tasa']), 'manual': False}
        sale = {'fecha': date(2026, 11, 10), 'tasa': Decimal('1700.0040')}
        body = {'fecha': quote['fecha'], 'tasa': quote['tasa']}

        with (
            TestClient(app) as client,
            patch.object(usd_reference, 'execute', side_effect=lambda _, __, ___, action: action(Mock(), uuid4())),
            patch.object(usd_reference, 'require_member'),
            patch.object(usd_reference, 'local_today', return_value=day),
            patch.object(usd_reference, 'reference_quote', return_value=market),
            patch.object(usd_reference, 'last_sale_rate', return_value=sale) as last_sale,
        ):
            for send, args in ((client.get, {}), (client.post, {'json': body})):
                old = send(path, **args)
                self.assertEqual((old.status_code, old.json()), (200, {'cotizacion': quote}))
                unknown = send(path, headers={'X-Piggo-Quote-Options': 'unknown'}, **args)
                self.assertEqual((unknown.status_code, unknown.json()), (200, {'cotizacion': quote}))
            last_sale.assert_not_called()

            expected = {'cotizacion': quote, 'ultima_venta': {'fecha': '2026-11-10', 'tasa': '1700.0040'}}
            for send, args in ((client.get, {}), (client.post, {'json': body})):
                new = send(path, headers={'X-Piggo-Quote-Options': 'last-sale'}, **args)
                self.assertEqual((new.status_code, new.json()), (200, expected))
            self.assertEqual(last_sale.call_count, 2)

    def test_sale_today_takes_priority_over_market_quote_today(self):
        day = date(2026, 11, 12)
        market = {'fecha': day, 'tasa': Decimal('1705'), 'manual': False}
        sale = {'fecha': day, 'tasa': Decimal('1715')}
        with (
            patch.object(usd_reference, 'reference_quote', return_value=market),
            patch.object(usd_reference, 'last_sale_rate', return_value=sale),
        ):
            result = usd_reference.display_reference(Mock(), uuid4(), day)
            self.assertEqual(result['ultima_venta'], {'fecha': day.isoformat(), 'tasa': '1715.0000'})
