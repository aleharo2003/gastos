"""Verifica que los cambios en OpenAPI se registren explícitamente en el PR."""

import argparse
from hashlib import sha256
import json
from pathlib import Path

from app.main import app


CHECKSUM = Path(__file__).resolve().parents[1] / 'openapi.sha256'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--update', action='store_true', help='Guardar la huella del contrato actual.')
    mode.add_argument('--export', type=Path, help='Exportar el contrato actual como JSON.')
    args = parser.parse_args()
    schema = json.dumps(app.openapi(), sort_keys=True, separators=(',', ':'), ensure_ascii=False)
    if args.export:
        args.export.write_text(schema + '\n', encoding='utf-8')
        return 0
    digest = sha256(schema.encode('utf-8')).hexdigest()
    if args.update:
        CHECKSUM.write_text(digest + '\n', encoding='ascii')
        print('Huella del contrato OpenAPI actualizada.')
        return 0
    if not CHECKSUM.is_file() or CHECKSUM.read_text(encoding='ascii').strip() != digest:
        print('Cambió el contrato OpenAPI. Revisá los consumidores y ejecutá '
              'python -m scripts.check_openapi --update desde apps/api.')
        print(f'Huella del contrato generado: {digest}')
        return 1
    print('Contrato OpenAPI verificado.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
