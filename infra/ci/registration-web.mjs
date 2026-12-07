import assert from 'node:assert/strict';
import { checkQuickExpense } from './quick-expense-web.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const appPath = join(root, 'apps/bff');
const authUrl = process.env.PIGGO_FIXTURE_AUTH;
const api = Number(process.env.PIGGO_FIXTURE_API_PORT);
const webPort = Number(process.env.PIGGO_FIXTURE_WEB_PORT);
const bffPort = Number(process.env.PIGGO_FIXTURE_BFF_PORT);
const mail = Number(process.env.PIGGO_FIXTURE_MAIL_PORT);
const email = process.env.PIGGO_FIXTURE_EMAIL;
const password = process.env.PIGGO_FIXTURE_PASSWORD;
const key = process.env.PIGGO_FIXTURE_KEY;
assert.match(authUrl ?? '', /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.match(email ?? '', /^alta-[a-f0-9]+@example\.test$/);
assert.match(key ?? '', /^sb_publishable_/);
for (const port of [api, webPort, bffPort, mail]) assert(Number.isInteger(port) && port > 1024 && port < 65536);
const local = (port) => 'http://127.0.0.1:' + port;
const web = local(webPort);
const redirect = web + '/?registro=1';
const projectRef = 'piggotestauthlocal00';
const simulatedIssuer = 'https://' + projectRef + '.supabase.co';
const assetRoot = join(root, 'apps/web/dist/gastos-web/browser');
const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

function server() {
  return createServer(async (request, reply) => {
    try {
      const pathname = new URL(request.url, web).pathname;
      if (pathname === '/auth-config.json') {
        reply.writeHead(200, { 'content-type': 'application/json' });
        return reply.end(JSON.stringify({ projectRef, publishableKey: key }));
      }
      const name = pathname === '/' ? 'index.html' : pathname.slice(1);
      const filename = resolve(assetRoot, name);
      if (!filename.startsWith(assetRoot + '/')) {
        reply.writeHead(400);
        return reply.end();
      }
      const data = await readFile(filename);
      reply.writeHead(200, { 'content-type': types[extname(filename)] || 'application/octet-stream' });
      reply.end(data);
    } catch {
      reply.writeHead(404);
      reply.end();
    }
  });
}

async function waitForMail() {
  for (let i = 0; i < 25; i++) {
    const response = await fetch(local(mail) + '/api/v1/messages');
    assert.equal(response.status, 200);
    const { messages } = await response.json();
    const found = messages?.find(row => row.Subject === 'Piggo CI alta web' && row.To.some(to => to.Address === email));
    if (found) {
      assert.match(found.ID, /^[A-Za-z0-9_-]+$/);
      const detail = await fetch(local(mail) + '/api/v1/message/' + found.ID);
      assert.equal(detail.status, 200);
      const { HTML } = await detail.json();
      const href = /href="([^"]+)"/.exec(HTML)?.[1];
      if (!href?.startsWith(redirect + '#token_hash=')) throw new Error('Ruta de confirmación inesperada');
      return href;
    }
    await delay(1000);
  }
  throw new Error('Mailpit no capturó la confirmación');
}

async function run() {
  let stage = 'preparación';
  let bff, webServer, browser, context, mobileContext;
  let closing = false;
  let createdSpace;
  let routingFailed = false;
  try {
    const { NestFactory } = await import(join(appPath, 'node_modules/@nestjs/core/index.js'));
    const { UnauthorizedException, ServiceUnavailableException } = await import(join(appPath, 'node_modules/@nestjs/common/index.js'));
    const { AppModule } = await import(join(appPath, 'dist/app.module.js'));
    const { AuthService } = await import(join(appPath, 'dist/auth.service.js'));
    // El límite de confianza es el GoTrue efímero. No se simuló una identidad ni se
    // cambian verificadores, issuer, TLS o credenciales del código de despliegue.
    AuthService.prototype.verifyIdentity = async function (token) {
      const auth = await fetch(authUrl + '/auth/v1/user', {
        headers: { apikey: key, Authorization: 'Bearer ' + token }, redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if ([400, 401, 403, 422].includes(auth.status)) throw new UnauthorizedException();
      if (!auth.ok) throw new ServiceUnavailableException();
      const identity = await auth.json();
      if (!identity.email_confirmed_at || identity.is_anonymous ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(identity.id)) {
        throw new UnauthorizedException();
      }
      return identity.id;
    };
    process.env.API_BASE_URL = local(api);
    for (let i = 0; i < 30; i++) {
      try {
        if ((await fetch(local(api) + '/health')).ok) break;
      } catch {}
      if (i === 29) throw new Error('FastAPI no inició');
      await delay(350);
    }
    bff = await NestFactory.create(AppModule, { logger: false });
    await bff.listen(bffPort, '127.0.0.1');
    webServer = server();
    await new Promise((ready, reject) => {
      webServer.on('error', reject);
      webServer.listen(webPort, '127.0.0.1', ready);
    });
    const requisites = createRequire(join(process.env.PIGGO_PLAYWRIGHT_PREFIX, 'package.json'));
    const { chromium, devices } = requisites('playwright');
    browser = await chromium.launch({ args: ['--no-sandbox'] });
    context = await browser.newContext({ serviceWorkers: 'block' });
    // Toda solicitud queda en loopback; se conserva la respuesta real del servicio.
    const routeToFixture = async route => {
      try {
        if (closing) return await route.abort();
        const url = new URL(route.request().url());
        if (url.origin === simulatedIssuer && url.pathname.startsWith('/auth/v1/')) {
          const response = await route.fetch({ url: authUrl + url.pathname + url.search, maxRedirects: 0 });
          return await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': web } });
        }
        if (url.origin !== web) return await route.abort();
        if (url.pathname.startsWith('/api/')) {
          const response = await route.fetch({ url: local(bffPort) + url.pathname + url.search, maxRedirects: 0 });
          if (url.pathname === '/api/personal-space' && route.request().method() === 'POST' && response.ok()) {
            // Leer la respuesta real del BFF antes de entregarla al navegador.
            createdSpace = await response.json();
          }
          return await route.fulfill({ response });
        }
        return await route.continue();
      } catch {
        // Los rechazos de Playwright pueden incluir encabezados del request.
        if (!closing) routingFailed = true;
        await route.abort().catch(() => {});
      }
    };
    await context.route('**/*', routeToFixture);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    stage = 'formulario de registro';
    await page.goto(web);
    await page.getByRole('button', { name: 'Crear cuenta', exact: true }).click();
    await page.locator('#register-email').fill(email);
    await page.locator('#register-password').fill(password);
    const signup = page.waitForResponse(r => new URL(r.url()).pathname === '/auth/v1/signup');
    await page.getByRole('button', { name: 'Crear cuenta', exact: true }).click();
    assert.equal((await signup).status(), 200);
    stage = 'correo de confirmación';
    const href = await waitForMail();
    assert.equal(await page.getByRole('heading', { name: 'Mi espacio', exact: true }).count(), 0);
    // Usuario sin sesión: el enlace solo debe requerir confirmar, no volver a iniciar sesión.
    const confirm = await context.newPage();
    confirm.setDefaultTimeout(15000);
    await confirm.goto(href);
    await confirm.getByRole('heading', { name: 'Confirmá tu email' }).waitFor();
    assert.equal(new URL(confirm.url()).hash, '');
    stage = 'creación automática del espacio';
    const create = confirm.waitForResponse(r => r.request().method() === 'POST' &&
      new URL(r.url()).pathname === '/api/personal-space');
    await confirm.getByRole('button', { name: 'Confirmar email e ingresar' }).click();
    const result = await create;
    assert(result.ok());
    const space = createdSpace;
    assert(space, 'El BFF no devolvió el espacio personal');
    assert(space.usuario_id && space.usuario_id === space.espacio_id && space.nombre === 'Mi espacio');
    await confirm.getByRole('heading', { name: 'Mi espacio', exact: true }).waitFor();
    console.log('OK: el formulario y el correo reales abren automáticamente Mi espacio, sin un segundo login.');
    stage = 'CTAS-28: abrir el espacio en Chromium táctil';
    mobileContext = await browser.newContext({ ...devices['Pixel 7'],
      storageState: await context.storageState(), serviceWorkers: 'block' });
    await mobileContext.route('**/*', routeToFixture);
    const mobilePage = await mobileContext.newPage();
    mobilePage.setDefaultTimeout(15000);
    await mobilePage.goto(web);
    const spaceHeading = mobilePage.getByRole('heading', { name: 'Mi espacio', exact: true });
    const openSpace = mobilePage.getByRole('button', { name: 'Abrir mi espacio', exact: true });
    await spaceHeading.or(openSpace).first().waitFor();
    // Una sesión ya confirmada puede mostrar el acceso en vez de abrirlo automáticamente.
    if (await openSpace.isVisible()) await openSpace.tap();
    await spaceHeading.waitFor();
    await checkQuickExpense(mobilePage, space.espacio_id, label => { stage = label; });
    assert(!routingFailed, 'Falló una ruta del navegador aislado');
  } catch (error) {
    // Playwright puede incluir URL/token o un valor de formulario en sus excepciones.
    console.error('Falló la prueba web en etapa: ' + stage + ' (' + error?.name + ').');
    process.exitCode = 1;
  } finally {
    // Mantener la intercepción hasta cerrar el navegador, incluso al desmontar la vista.
    closing = true;
    await mobileContext?.close();
    await context?.close();
    await browser?.close();
    if (webServer) await new Promise(resolve => webServer.close(resolve));
    await bff?.close();
  }
}
await run();
