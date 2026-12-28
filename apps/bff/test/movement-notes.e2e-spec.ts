import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AuthService } from '../src/auth.service.js';

describe('Notas en Movimientos', () => {
  it('conserva las notas en el resultado y admite gastos anteriores sin notas', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthService)
      .useValue({ verifyIdentity: vi.fn().mockResolvedValue(randomUUID()) })
      .compile();
    const app = module.createNestApplication();
    await app.init();
    try {
      vi.stubEnv('API_BASE_URL', 'https://api.example');
      const expense = { id: randomUUID(), fecha: '2026-11-30', tipo: 'gasto', descripcion: 'Consulta',
        moneda: 'ARS', importe: '500.00', origen: 'Banco', destino: null };
      const report = { items: [{ ...expense, nota: 'Café de prueba' }, { ...expense, id: randomUUID() }],
        totales: [], next_cursor: null };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(report))));
      const path = `/api/spaces/${randomUUID()}/movements`;
      await request(app.getHttpServer()).get(path)
        .set('Authorization', 'Bearer token').expect(200).expect(report);
      const fetchApi = vi.mocked(fetch);
      const filters = 'tipo=gasto&informe_gastos=true&categorias_principales=ocio&categorias_principales=salud';
      fetchApi.mockResolvedValueOnce(new Response(JSON.stringify(report)));
      await request(app.getHttpServer()).get(path + '?' + filters)
        .set('Authorization', 'Bearer token').expect(200).expect(report);
      const url = new URL(fetchApi.mock.calls.at(-1)![0] as URL);
      expect(url.searchParams.getAll('categorias_principales')).toEqual(['ocio', 'salud']);
      expect(url.searchParams.get('informe_gastos')).toBe('true');
      for (const invalid of [
        'tipo=gasto&categorias_principales=ocio',
        filters + '&categoria=ocio', filters + '&categorias_principales=ocio',
        filters + '&anulados=true', 'tipo=ingreso&informe_gastos=true',
      ]) {
        await request(app.getHttpServer()).get(path + '?' + invalid)
          .set('Authorization', 'Bearer token').expect(400);
      }
      expect(fetchApi).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await app.close();
    }
  });
});
