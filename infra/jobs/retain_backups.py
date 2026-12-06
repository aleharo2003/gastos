"""Conservar ocho semanas de copias de este workflow."""
import argparse
from datetime import date, datetime
import json
import os
from pathlib import Path
import re
import subprocess

NAME = re.compile(r'piggo-postgres-(\d{4})-W(\d{2})-r\d+')


def retention_plan(artifacts, current_id: int | None, keep: int = 8) -> tuple[int, list[int]]:
    eligible = []
    for row in artifacts:
        match = NAME.fullmatch(row['name'])
        if match and not row['expired']:
            monday = date.fromisocalendar(int(match[1]), int(match[2]), 1)
            created = datetime.fromisoformat(row['created_at'])
            if created.tzinfo is None:
                raise ValueError('El respaldo no indica la zona horaria de creación.')
            eligible.append((monday, created, row['id']))
    if current_id is not None and not any(identifier == current_id for _, _, identifier in eligible):
        raise ValueError('No se confirmó el nuevo archivo. Se conserva lo existente.')
    weeks = set()
    delete = []
    for week, _, identifier in sorted(eligible, reverse=True):
        if week in weeks or len(weeks) >= keep:
            delete.append(identifier)
        else:
            weeks.add(week)
    return len(weeks), delete


def api(route, *flags):
    return subprocess.check_output(['gh', 'api', *flags, route], text=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    operation = parser.add_mutually_exclusive_group(required=True)
    operation.add_argument('artifact_id', type=int, nargs='?')
    operation.add_argument('--preview', action='store_true', help='Mostrar qué copias se conservarían.')
    args = parser.parse_args(argv)
    repo = os.environ['GITHUB_REPOSITORY']
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repo):
        raise ValueError('Repositorio inválido')
    root = f'/repos/{repo}/actions'
    route = root + '/workflows/weekly-backup.yml/runs?branch=main&per_page=100'
    runs = [row['id'] for page in json.loads(api(route, '--paginate', '--slurp')) for row in page['workflow_runs']]
    if not args.preview and int(os.environ['GITHUB_RUN_ID']) not in runs:
        raise ValueError('La ejecución no corresponde al workflow de resguardo')
    artifacts = [
        row for identifier in runs
        for page in json.loads(api(f'{root}/runs/{identifier}/artifacts?per_page=100', '--paginate', '--slurp'))
        for row in page['artifacts']
    ]
    retained, obsolete = retention_plan(artifacts, args.artifact_id)
    if args.preview:
        message = f'Vista previa de retención. Copias a conservar: {retained}. Copias a eliminar: {len(obsolete)}.'
    else:
        for identifier in obsolete:
            api(f'{root}/artifacts/{identifier}', '--method', 'DELETE')
        message = f'Retención aplicada. Copias conservadas: {retained}. Copias eliminadas: {len(obsolete)}.'
    print(message)
    if summary_path := os.environ.get('GITHUB_STEP_SUMMARY'):
        with Path(summary_path).open('a', encoding='utf-8') as summary:
            summary.write(message + '\n')


if __name__ == '__main__':
    main()
