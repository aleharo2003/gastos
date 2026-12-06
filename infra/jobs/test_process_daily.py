from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from generate_month import JobsRoleError
from process_daily import DAILY_FUNCTIONS, DailyCheckError, check_permissions, main, run_tasks
from refresh_usd_reference import MarketRefreshError


class DailyProcessTests(TestCase):
    def test_continues_after_a_failure_and_keeps_the_result_without_secrets(self):
        failed = Mock(side_effect=RuntimeError('private-dsn'))
        remaining = Mock(return_value=7)
        output = StringIO()
        with TemporaryDirectory() as tmp, redirect_stdout(output):
            path = Path(tmp, 'summary.md')
            self.assertEqual(run_tasks([('Cuotas', failed), ('Vencimientos', remaining)], path), 1)
            summary = path.read_text(encoding='utf-8')
        failed.assert_called_once_with()
        remaining.assert_called_once_with()
        self.assertIn('Cuotas: Falló', summary)
        self.assertIn('Vencimientos: OK (7)', summary)
        self.assertNotIn('private-dsn', output.getvalue() + summary)

    def test_includes_the_safe_market_failure_in_the_workflow_summary(self):
        error = MarketRefreshError('DolarApi respondió HTTP 403.')
        output = StringIO()
        with TemporaryDirectory() as tmp, redirect_stdout(output):
            path = Path(tmp, 'summary.md')
            self.assertEqual(run_tasks([('Cotizaciones', Mock(side_effect=error))], path), 1)
            summary = path.read_text(encoding='utf-8')
        self.assertIn(str(error), output.getvalue())
        self.assertIn(str(error), summary)

    def test_reports_an_incorrect_jobs_role_in_the_summary(self):
        error = JobsRoleError('La conexión debe usar el rol dedicado app_jobs sin permisos administrativos.')
        with TemporaryDirectory() as tmp, redirect_stdout(StringIO()):
            path = Path(tmp, 'summary.md')
            task = Mock(side_effect=error)
            self.assertEqual(run_tasks([('Permisos', task)], path), 1)
            self.assertIn('rol dedicado app_jobs', path.read_text(encoding='utf-8'))

    def test_manual_quotes_only_does_not_run_database_maintenance(self):
        with patch('sys.argv', ['process_daily.py', 'cotizaciones']), patch('process_daily.generate') as generate, \
                patch('process_daily.mark_overdue') as mark, patch('process_daily.refresh', return_value=3) as refresh, \
                patch.dict('os.environ', {'GITHUB_STEP_SUMMARY': ''}), redirect_stdout(StringIO()):
            self.assertEqual(main(), 0)
        generate.assert_not_called()
        mark.assert_not_called()
        refresh.assert_called_once_with()


    def test_check_uses_a_read_only_transaction_and_reports_missing_permissions(self):
        with (patch.dict('os.environ', {'JOBS_DATABASE_URL': 'test-dsn'}),
              patch('process_daily.psycopg.connect') as connect,
              patch('process_daily.verify_jobs_role') as verify_role):
            cursor = connect.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
            cursor.fetchall.return_value = [(signature, True) for signature in DAILY_FUNCTIONS]
            self.assertEqual(check_permissions(), 3)
            self.assertEqual(cursor.execute.call_args_list[0].args, ('SET TRANSACTION READ ONLY',))
            verify_role.assert_called_once_with(cursor)
            self.assertEqual(cursor.execute.call_args.args[1], (list(DAILY_FUNCTIONS),))
            cursor.fetchall.return_value = [(DAILY_FUNCTIONS[1], False)]
            with self.assertRaisesRegex(DailyCheckError, 'marcar_cuotas_vencidas'):
                check_permissions()

    def test_check_mode_does_not_execute_the_daily_tasks(self):
        with (patch('sys.argv', ['process_daily.py', 'check']),
              patch('process_daily.check_permissions', return_value=3) as check,
              patch('process_daily.generate') as generate, patch('process_daily.mark_overdue') as mark,
              patch('process_daily.refresh') as refresh,
              patch.dict('os.environ', {'GITHUB_STEP_SUMMARY': ''}), redirect_stdout(StringIO())):
            self.assertEqual(main(), 0)
        check.assert_called_once_with()
        generate.assert_not_called()
        mark.assert_not_called()
        refresh.assert_not_called()
