from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import os
from pathlib import Path
import subprocess
import sys
from unittest import TestCase
from unittest.mock import patch

from notify_daily_failure import main
from resend_sender import DeliveryOutcome

ENV = {
    'PIGGO_DAILY_ALERT_EMAIL': 'operator@example.com', 'RESEND_API_KEY': 'private-key',
    'PIGGO_DAILY_FROM_EMAIL': 'piggo@example.com', 'GITHUB_SERVER_URL': 'https://github.com',
    'GITHUB_REPOSITORY': 'owner/repo', 'GITHUB_RUN_ID': '42',
}


class DailyFailureNoticeTests(TestCase):
    def test_starts_without_installed_postgres_dependencies(self):
        script = Path(__file__).with_name('notify_daily_failure.py')
        result = subprocess.run(
            [sys.executable, '-S', str(script)],
            env=os.environ | {'PIGGO_DAILY_ALERT_TEST': 'true', 'PIGGO_DAILY_ALERT_EMAIL': ''},
            capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn('falta configurar el destinatario', result.stderr)

    def test_without_a_recipient_uses_only_the_actions_result(self):
        with patch.dict('os.environ', {}, clear=True), patch('notify_daily_failure.ResendSender') as sender, \
                redirect_stdout(StringIO()):
            self.assertEqual(main(), 0)
        sender.assert_not_called()

    def test_test_alert_requires_a_recipient(self):
        output = StringIO()
        with patch.dict('os.environ', {'PIGGO_DAILY_ALERT_TEST': 'true'}, clear=True), \
                patch('notify_daily_failure.ResendSender') as sender, redirect_stderr(output):
            self.assertEqual(main(), 1)
        sender.assert_not_called()
        self.assertIn('falta configurar el destinatario', output.getvalue())

    def test_test_alert_uses_the_same_channel_but_distinguishes_it_from_a_failure(self):
        output = StringIO()
        with patch.dict('os.environ', ENV | {'PIGGO_DAILY_ALERT_TEST': 'true'}, clear=True), \
                patch('notify_daily_failure.ResendSender') as sender, redirect_stdout(output), redirect_stderr(output):
            send = sender.return_value.send
            send.side_effect = [DeliveryOutcome('incierta'), DeliveryOutcome('aceptada'), DeliveryOutcome('aceptada')]
            self.assertEqual(main(), 1)
            self.assertEqual(main(), 0)
            with patch.dict('os.environ', {'PIGGO_DAILY_ALERT_TEST': 'false'}):
                self.assertEqual(main(), 0)
        first, retry, real = (call.args for call in send.call_args_list)
        self.assertEqual(first[0], retry[0])
        self.assertNotEqual(retry[0], real[0])
        self.assertEqual(retry[1], real[1])
        self.assertEqual(retry[2].asunto, 'Prueba de alerta operativa de Piggo')
        self.assertIn('https://github.com/owner/repo/actions/runs/42', retry[2].texto)
        self.assertIn('El proveedor aceptó la alerta de prueba.', output.getvalue())
        self.assertNotIn(ENV['PIGGO_DAILY_ALERT_EMAIL'], output.getvalue())

    def test_retries_use_the_same_delivery_key(self):
        output = StringIO()
        with patch.dict('os.environ', ENV, clear=True), patch('notify_daily_failure.ResendSender') as sender, \
                redirect_stdout(output), redirect_stderr(output):
            send = sender.return_value.send
            send.side_effect = [RuntimeError('private-key'), DeliveryOutcome('aceptada')]
            self.assertEqual(main(), 1)
            self.assertEqual(main(), 0)
        first, second = (call.args for call in send.call_args_list)
        self.assertEqual(first[0], second[0])
        self.assertEqual(second[1], 'operator@example.com')
        self.assertIn('https://github.com/owner/repo/actions/runs/42', second[2].texto)
        self.assertNotIn('private-key', output.getvalue())
