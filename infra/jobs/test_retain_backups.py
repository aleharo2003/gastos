import unittest

from retain_backups import deletion_ids


class RetentionTests(unittest.TestCase):
    def test_preserves_eight_distinct_weeks_and_newest_retry(self):
        copies = [{'id': week, 'name': f'piggo-postgres-2026-W{week:02d}-r1', 'expired': False, 'created_at': '2026-01-01T10:00:00Z'}
                  for week in range(1, 11)]
        copies += [
            {'id': 11, 'name': 'piggo-postgres-2026-W10-r2', 'expired': False, 'created_at': '2026-03-05T08:00:00Z'},
            {'id': 12, 'name': 'otro-workflow', 'expired': False},
            {'id': 13, 'name': 'piggo-postgres-2025-W52-r1', 'expired': True},
        ]
        self.assertCountEqual(deletion_ids(copies, 11), [1, 2, 10])

    def test_keeps_existing_backups_if_upload_cannot_be_confirmed(self):
        copies = [{'id': 1, 'name': 'piggo-postgres-2026-W01-r1', 'expired': False, 'created_at': '2026-01-01T10:00:00Z'}]
        with self.assertRaises(ValueError):
            deletion_ids(copies, 2)


    def test_keeps_the_newest_copy_even_if_its_identifier_is_lower(self):
        copies = [
            {'id': 45, 'name': 'piggo-postgres-2026-W01-r1', 'expired': False,
             'created_at': '2026-01-01T10:00:00Z'},
            {'id': 21, 'name': 'piggo-postgres-2026-W01-r2', 'expired': False,
             'created_at': '2026-01-01T12:00:00Z'},
        ]
        self.assertEqual(deletion_ids(copies, 21), [45])
