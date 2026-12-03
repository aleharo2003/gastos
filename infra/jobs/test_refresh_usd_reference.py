import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from psycopg.errors import InsufficientPrivilege

from refresh_usd_reference import MarketRefreshError, download_rates, normalize, refresh


class MarketRates(unittest.TestCase):
    def test_keeps_newest_valid_price_and_skips_invalid_markets(self):
        rows = [
            {'casa': 'blue', 'moneda': 'USD', 'venta': '1800.20', 'fechaActualizacion': '2024-01-02T10:00:00Z'},
            {'casa': 'blue', 'moneda': 'USD', 'venta': '1750.00', 'fechaActualizacion': '2024-01-01T10:00:00Z'},
            {'casa': 'oficial', 'moneda': 'USD', 'venta': 0, 'fechaActualizacion': '2024-01-01T10:00:00Z'},
        ]
        self.assertEqual(normalize(rows), [
            {'tipo': 'blue', 'tasa': '1800.2000', 'actualizada_en': '2024-01-02T10:00:00+00:00'},
        ])
        with self.assertRaises(ValueError):
            normalize(rows[2:])

    def test_retries_a_provider_server_error_then_uses_the_rate(self):
        payload = [{
            'casa': 'blue', 'moneda': 'USD', 'venta': '1800.20',
            'fechaActualizacion': '2024-01-02T10:00:00Z',
        }]
        with patch('refresh_usd_reference.sleep') as delay, patch(
            'refresh_usd_reference.urlopen',
            side_effect=[HTTPError(None, 503, 'private-message', None, None),
                         io.BytesIO(json.dumps(payload).encode('utf-8'))],
        ) as fetch:
            self.assertEqual(download_rates()[0]['tasa'], '1800.2000')
        self.assertEqual(fetch.call_count, 2)
        request = fetch.call_args.args[0]
        self.assertEqual(request.get_header('Accept'), 'application/json')
        self.assertEqual(request.get_header('User-agent'), 'Piggo/1.0')
        delay.assert_called_once_with(1)

    def test_reports_provider_http_status_without_retrying_a_client_error(self):
        with patch('refresh_usd_reference.urlopen', side_effect=HTTPError(
            None, 403, 'private-message', None, None,
        )) as fetch:
            with self.assertRaisesRegex(MarketRefreshError, r'^DolarApi respondió HTTP 403\.$'):
                download_rates()
        fetch.assert_called_once()

    def test_reports_missing_database_permissions_without_exposing_driver_details(self):
        with patch.dict('os.environ', {'JOBS_DATABASE_URL': 'private-dsn'}), patch(
            'refresh_usd_reference.download_rates', return_value=[{}],
        ), patch('refresh_usd_reference.verify_jobs_role'), patch('refresh_usd_reference.psycopg.connect') as connect:
            cursor = connect.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
            cursor.execute.side_effect = [None, InsufficientPrivilege('private-message')]
            with self.assertRaisesRegex(MarketRefreshError, r'^app_jobs no tiene permiso para guardar cotizaciones de mercado\.$'):
                refresh()
