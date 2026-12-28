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

    def test_people_table_starts_in_revision_0066(self):
        self.assertNotIn('personas_gastos', tables_for(['0065']))
        tables = tables_for(['0066'])
        self.assertIn('personas_gastos', tables)
        self.assertLess(tables.index('personas_gastos'), tables.index('gastos'))

    def test_check_does_not_export_or_encrypt(self):
        key = Fernet.generate_key()
        with TemporaryDirectory() as directory, redirect_stdout(StringIO()) as stdout:
            ca = Path(directory, 'fixture-ca.pem')
            ca.touch()
            with patch.dict('os.environ', {
                'PIGGO_BACKUP_KEY': key.decode('ascii'),
                'PIGGO_BACKUP_SPACE_ID': self.space,
                'PIGGO_BACKUP_DATABASE_URL': 'postgresql://fixture@127.0.0.1/fixture',
                'PGSSLROOTCERT': str(ca),
                'GITHUB_STEP_SUMMARY': '',
            }), patch('backup_space.connect') as connect, \
                    patch('backup_space.check_access', return_value=22) as check, \
                    patch('backup_space.snapshot') as snapshot, \
                    patch('backup_space.encrypt_archive') as encrypt:
                main(['check'])
            check.assert_called_once()
            self.assertEqual(str(check.call_args.args[1]), self.space)
            self.assertEqual(connect.call_args.kwargs['sslmode'], 'verify-full')
            snapshot.assert_not_called()
            encrypt.assert_not_called()
            self.assertIn('No se generó ninguna copia', stdout.getvalue())
            self.assertEqual(list(Path(directory).iterdir()), [ca])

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
