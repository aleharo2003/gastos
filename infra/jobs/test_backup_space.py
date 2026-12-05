import json
from unittest import TestCase
from uuid import uuid4

from backup_space import FORMAT, tables_for, validate_archive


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
