from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from retain_backups import main, retention_plan


class RetentionTests(unittest.TestCase):
    def test_preserves_eight_distinct_weeks_and_newest_retry(self):
        copies = [{'id': week, 'name': f'piggo-postgres-2026-W{week:02d}-r1', 'expired': False, 'created_at': '2026-01-01T10:00:00Z'}
                  for week in range(1, 11)]
        copies += [
            {'id': 11, 'name': 'piggo-postgres-2026-W10-r2', 'expired': False, 'created_at': '2026-03-05T08:00:00Z'},
            {'id': 12, 'name': 'otro-workflow', 'expired': False},
            {'id': 13, 'name': 'piggo-postgres-2025-W52-r1', 'expired': True},
        ]
        retained, obsolete = retention_plan(copies, 11)
        self.assertEqual(retained, 8)
        self.assertCountEqual(obsolete, [1, 2, 10])

    def test_keeps_existing_backups_if_upload_cannot_be_confirmed(self):
        copies = [{'id': 1, 'name': 'piggo-postgres-2026-W01-r1', 'expired': False, 'created_at': '2026-01-01T10:00:00Z'}]
        with self.assertRaises(ValueError):
            retention_plan(copies, 2)


    def test_keeps_the_newest_copy_even_if_its_identifier_is_lower(self):
        copies = [
            {'id': 45, 'name': 'piggo-postgres-2026-W01-r1', 'expired': False,
             'created_at': '2026-01-01T10:00:00Z'},
            {'id': 21, 'name': 'piggo-postgres-2026-W01-r2', 'expired': False,
             'created_at': '2026-01-01T12:00:00Z'},
        ]
        self.assertEqual(retention_plan(copies, 21), (1, [45]))

    def test_preview_reports_counts_without_deleting_or_requiring_a_new_upload(self):
        copies = [
            {'id': week, 'name': f'piggo-postgres-2026-W{week:02d}-r1',
             'expired': False, 'created_at': '2026-01-01T10:00:00Z'}
            for week in range(1, 10)
        ]
        with TemporaryDirectory() as directory:
            summary = Path(directory) / 'summary.md'
            settings = {'GITHUB_REPOSITORY': 'owner/repo', 'GITHUB_STEP_SUMMARY': str(summary)}
            with patch.dict('os.environ', settings, clear=True), redirect_stdout(StringIO()), \
                    patch('retain_backups.api', side_effect=[
                        json.dumps([{'workflow_runs': [{'id': 10}]}]),
                        json.dumps([{'artifacts': copies}]),
                    ]) as api:
                main(['--preview'])
            self.assertEqual(api.call_count, 2)
            self.assertTrue(all(call.args[1:] == ('--paginate', '--slurp') for call in api.call_args_list))
            self.assertEqual(summary.read_text(), 'Vista previa de retención. Copias a conservar: 8. Copias a eliminar: 1.\n')

    def test_publication_never_deletes_when_the_new_artifact_is_missing(self):
        settings = {'GITHUB_REPOSITORY': 'owner/repo', 'GITHUB_RUN_ID': '10'}
        with patch.dict('os.environ', settings, clear=True), patch('retain_backups.api', side_effect=[
            json.dumps([{'workflow_runs': [{'id': 10}]}]),
            json.dumps([{'artifacts': []}]),
        ]) as api:
            with self.assertRaisesRegex(ValueError, 'No se confirmó el nuevo archivo'):
                main(['42'])
        self.assertEqual(api.call_count, 2)
        self.assertTrue(all(call.args[1:] == ('--paginate', '--slurp') for call in api.call_args_list))
