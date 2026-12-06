"""Detecta archivos de credenciales y formatos inequívocos en el árbol de Git."""

from pathlib import PurePosixPath
import os
import subprocess


CREDENTIAL_PATTERNS = (
    r'-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----',
    r'(^|[^[:alnum:]_])(gh[pousr]_[[:alnum:]]{36}|github_pat_[[:alnum:]_]{82})([^[:alnum:]_]|$)',
)


def git(*args, allowed=(0,)):
    result = subprocess.run(['git', *args], capture_output=True, check=False)
    if result.returncode not in allowed:
        raise RuntimeError('No se pudo verificar el contenido registrado en Git.')
    return {os.fsdecode(path) for path in result.stdout.split(b'\0') if path}


def private_file(path):
    file = PurePosixPath(path)
    name = file.name.lower()
    return (name == '.env' or (name.startswith('.env.') and not name.endswith('.example'))
            or file.suffix.lower() in {'.key', '.pfx', '.p12'})


def findings():
    paths = {path for path in git('ls-files', '-z') if private_file(path)}
    patterns = [arg for pattern in CREDENTIAL_PATTERNS for arg in ('-e', pattern)]
    paths.update(git('grep', '--cached', '-IlzE', *patterns, '--', allowed=(0, 1)))
    return sorted(paths)


def main():
    paths = findings()
    if paths:
        print('Se detectaron posibles credenciales en estos archivos:')
        for path in paths:
            print(repr(path))
    return int(bool(paths))


if __name__ == '__main__':
    raise SystemExit(main())
