"""Prueba el rol habilitado, el archivo cifrado y su restauración en Supabase desechable."""
from decimal import Decimal
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from uuid import uuid4

from cryptography.fernet import Fernet, InvalidToken
from psycopg import connect
from psycopg.errors import InsufficientPrivilege

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'jobs'))
from backup_space import BackupConfigError, check_access, encrypt_archive, read_archive, restore, snapshot, tables_for, validate_archive


def check_backup(migration_url, password, grant_path):
    owner, other, account, expense, commitment, installment = (uuid4() for _ in range(6))
    shared, person_a, person_b, outside_person = (uuid4() for _ in range(4))
    conninfo = dict(host=migration_url.host, port=migration_url.port, dbname=migration_url.database)
    migrator = conninfo | dict(user=migration_url.username, password=migration_url.password)
    reader = conninfo | dict(user='app_backup', password=password)
    with connect(**migrator) as connection:
        for user in (owner, other):
            connection.execute('INSERT INTO public.perfiles VALUES (%s,%s)', (user, 'Fixture'))
            connection.execute('INSERT INTO public.espacios VALUES (%s,%s)', (user, 'Fixture'))
            connection.execute("INSERT INTO public.miembros_espacio VALUES (%s,%s,'owner')", (user, user))
        connection.execute("INSERT INTO public.cuentas(id,espacio_id,nombre) VALUES (%s,%s,'Banco')", (account, owner))
        connection.execute("""
            INSERT INTO public.gastos(id,espacio_id,cuenta_id,usuario_id,fecha,descripcion,moneda,importe,nota)
            VALUES (%s,%s,%s,%s,'2026-11-01','=1+1','ARS',98765.43,'Prueba de restauración')
        """, (expense, owner, account, owner))
        connection.execute("""
            INSERT INTO public.compromisos
                (id, espacio_id, cuenta_id, usuario_id, nombre, moneda, importe, primer_vencimiento, total_cuotas)
            VALUES (%s,%s,%s,%s,'Deuda de prueba','ARS',150000,'2026-11-10',1)
        """, (commitment, owner, account, owner))
        connection.execute("""
            INSERT INTO public.cuotas (id, espacio_id, compromiso_id, numero, vencimiento, importe, version)
            VALUES (%s,%s,%s,1,'2026-11-10',140000,2)
        """, (installment, owner, commitment))
        connection.execute('INSERT INTO public.pagos_cuota (id, espacio_id, cuota_id) VALUES (%s,%s,%s)',
                           (expense, owner, installment))
        for space, person, name in [(owner, person_a, 'Persona A'), (owner, person_b, 'Persona B'),
                                    (other, outside_person, 'Otro espacio')]:
            connection.execute('INSERT INTO public.personas_gastos(espacio_id,id,nombre) VALUES (%s,%s,%s)',
                               (space, person, name))
        connection.execute("""
            INSERT INTO public.gastos(id,espacio_id,cuenta_id,usuario_id,fecha,descripcion,moneda,importe,personas)
            VALUES (%s,%s,%s,%s,'2026-11-02','Gasto compartido','ARS',11.01,%s)
        """, (shared, owner, account, owner, [person_a, person_b]))
        connection.execute('UPDATE public.cuentas SET activa=false WHERE id=%s', (account,))
        connection.execute("INSERT INTO public.cotizaciones_manuales VALUES (%s,'2026-11-01',1725.25)", (owner,))
        connection.execute("SELECT set_config('piggo.backup_space', %s, true)", (str(owner),))
        body = grant_path.read_text(encoding='utf-8').split('DO $grant$', 1)[1].rsplit('COMMIT;', 1)[0]
        connection.execute('DO $grant$' + body)

    with connect(**reader) as connection:
        accessible = check_access(connection, owner)
        try:
            check_access(connection, other)
        except BackupConfigError:
            pass
        else:
            raise AssertionError('El diagnóstico aceptó un espacio distinto')
        payload = snapshot(connection, owner)
        document = json.loads(payload)
        tables = document['tables']
        assert accessible == len(tables_for(document['revisions']))
        assert [row['usuario_id'] for row in tables['perfiles']] == [str(owner)]
        assert {(row['id'], row['nombre']) for row in tables['personas_gastos']} == {
            (str(person_a), 'Persona A'), (str(person_b), 'Persona B')}
        assert next(row['personas'] for row in tables['gastos'] if row['id'] == str(shared)) == [
            str(person_a), str(person_b)]
        with connection.transaction():
            connection.execute("SELECT set_config('piggo.backup_space', %s, true)", (str(other),))
            assert connection.execute('SELECT id FROM public.espacios').fetchall() == [(owner,)]
        try:
            with connection.transaction():
                connection.execute("UPDATE public.cuentas SET activa=true")
        except InsufficientPrivilege:
            pass
        else:
            raise AssertionError('El rol de resguardo pudo modificar datos')

    key = Fernet.generate_key()
    archive = encrypt_archive(payload, key)
    assert b'Prueba de restauraci' not in archive
    with TemporaryDirectory() as directory:
        path = Path(directory) / 'piggo-backup.enc'
        path.write_bytes(archive)
        data = read_archive(path, key)
        assert data == payload
        assert validate_archive(data)['space'] == str(owner)
        # Ejercita el mismo ensayo previo a publicar que usa el respaldo semanal.
        # La clave y los datos se generan aquí; el proceso no usa secretos del repositorio.
        subprocess.run(
            [sys.executable, str(Path(__file__).resolve().parents[1] / 'jobs' / 'check_backup_restore.py'), str(path)],
            env=os.environ | {'PIGGO_BACKUP_KEY': key.decode('ascii')}, check=True, timeout=360,
        )
        path.write_bytes(archive[:len(archive) // 2])
        try:
            read_archive(path, key)
        except InvalidToken:
            pass
        else:
            raise AssertionError('El verificador aceptó una copia cifrada truncada')
    # Solo se vacían las filas sintéticas de esta prueba, en la fixture desechable.
    def remove_test_rows(connection):
        connection.execute('DELETE FROM public.pagos_cuota WHERE id=%s', (expense,))
        connection.execute('DELETE FROM public.cuotas WHERE id=%s', (installment,))
        connection.execute('DELETE FROM public.compromisos WHERE id=%s', (commitment,))
        connection.execute('DELETE FROM public.gastos WHERE id IN (%s,%s)', (expense, shared))
        connection.execute('DELETE FROM public.personas_gastos WHERE espacio_id IN (%s,%s)', (owner, other))
        connection.execute('DELETE FROM public.cuentas WHERE id=%s', (account,))
        connection.execute('DELETE FROM public.miembros_espacio WHERE espacio_id IN (%s,%s)', (owner, other))
        connection.execute('DELETE FROM public.espacios WHERE id IN (%s,%s)', (owner, other))
        connection.execute('DELETE FROM public.perfiles WHERE usuario_id IN (%s,%s)', (owner, other))

    with connect(**migrator) as connection:
        remove_test_rows(connection)
        restore(connection, data)
        assert connection.execute('SELECT importe,descripcion,nota FROM public.gastos WHERE id=%s', (expense,)).fetchone() == (
            Decimal('98765.43'), '=1+1', 'Prueba de restauración')
        assert set(connection.execute('SELECT id,nombre FROM public.personas_gastos').fetchall()) == {
            (person_a, 'Persona A'), (person_b, 'Persona B')}
        assert connection.execute('SELECT importe,personas FROM public.gastos WHERE id=%s',
                                  (shared,)).fetchone() == (Decimal('11.01'), [person_a, person_b])
        assert connection.execute('SELECT activa FROM public.cuentas WHERE id=%s', (account,)).fetchone() == (False,)
        assert connection.execute('SELECT tasa FROM public.cotizaciones_manuales WHERE espacio_id=%s',
                                  (owner,)).fetchone() == (Decimal('1725.2500'),)
        assert connection.execute("""
            SELECT c.importe, q.importe, q.version, g.importe, q.importe - g.importe
            FROM public.compromisos c
            JOIN public.cuotas q ON q.espacio_id=c.espacio_id AND q.compromiso_id=c.id
            JOIN public.pagos_cuota p ON p.espacio_id=q.espacio_id AND p.cuota_id=q.id
            JOIN public.gastos g ON g.espacio_id=p.espacio_id AND g.id=p.id
            WHERE c.id=%s AND q.id=%s AND g.id=%s
        """, (commitment, installment, expense)).fetchone() == (
            Decimal('150000.00'), Decimal('140000.00'), 2, Decimal('98765.43'), Decimal('41234.57'))
        assert connection.execute('SELECT id FROM public.espacios').fetchall() == [(owner,)]
        remove_test_rows(connection)
    print('OK: una sola cuenta de respaldo, una sola área de datos, cifrado y restauración en PostgreSQL desechable.')
