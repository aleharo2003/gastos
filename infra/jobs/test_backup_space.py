from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from cryptography.fernet import Fernet

from backup_space import FORMAT, encrypt_archive, main, tables_for, validate_archive


class BackupValidationTests(TestCase):
    def setUp(self):
        self.space = str(uuid4())
        self.archive = {
            'format': FORMAT,
            'space': self.space,
            'revisions': ['0057'],
            'tables': {name: [] for name in tables_for(['0057'])},
        }
        self.archive['tables']['espacios'] = [{'id': self.space}]

    def validate(self):
        return validate_archive(json.dumps(self.archive).encode('utf-8'))

    def test_accepts_a_valid_archive(self):
        self.assertEqual(self.validate()['space'], self.space)

    def test_rejects_table_objects_and_entries_that_are_not_rows(self):
        for invalid in ({}, [None]):
            with self.subTest(invalid=invalid):
                self.archive['tables']['gastos'] = invalid
                with self.assertRaisesRegex(ValueError, 'listas de filas'):
                    self.validate()

    def test_rejects_missing_or_malformed_schema_revisions(self):
        for invalid in ([], ['0057', '0057'], ['head']):
            with self.subTest(invalid=invalid):
                self.archive['revisions'] = invalid
                with self.assertRaisesRegex(ValueError, 'Revisiones'):
                    self.validate()


    def test_verify_summarizes_the_schema_without_exposing_space_or_row_values(self):
        self.archive['tables']['gastos'] = [{'espacio_id': self.space, 'descripcion': 'private description'}]
        key = Fernet.generate_key()
        with TemporaryDirectory() as directory, redirect_stdout(StringIO()) as stdout:
            archive = Path(directory, 'backup.enc')
            summary = Path(directory, 'summary.md')
            archive.write_bytes(encrypt_archive(json.dumps(self.archive).encode('utf-8'), key))
            with patch.dict('os.environ', {'PIGGO_BACKUP_KEY': key.decode('ascii'), 'GITHUB_STEP_SUMMARY': str(summary)}):
                main(['verify', str(archive)])
            self.assertEqual(summary.read_text(encoding='utf-8'), stdout.getvalue())
            self.assertIn('Revisiones: 0057.', stdout.getvalue())
            self.assertNotIn(self.space, stdout.getvalue())
            self.assertNotIn('private description', stdout.getvalue())
