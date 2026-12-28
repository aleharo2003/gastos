import assert from 'node:assert/strict';

const preferredName = 'Efectivo habitual CI';
const amount = '125.50';

const postTo = (response, path) =>
  response.request().method() === 'POST' && new URL(response.url()).pathname === path;

function argentinaDate() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

async function addAccount(page, space, name, stage) {
  stage('CTAS-28: abrir formulario para ' + name);
  const panel = page.locator('#new-account-panel');
  const action = page.getByRole('button', { name: 'Nueva cuenta', exact: true });
  await action.tap();
  assert.equal(await panel.getByLabel('Nombre de la nueva cuenta').evaluate(node => node === document.activeElement), true);
  await panel.getByLabel('Nombre de la nueva cuenta').fill(name);
  await panel.getByLabel('Saldo inicial').fill('1000');
  const [response] = await Promise.all([
    page.waitForResponse(row => postTo(row, '/api/spaces/' + space + '/accounts')),
    panel.getByRole('button', { name: 'Agregar cuenta', exact: true }).tap(),
  ]);
  stage('CTAS-28: alta de ' + name + ' (HTTP ' + response.status() + ')');
  assert(response.ok(), 'No se pudo crear la cuenta de prueba');
  stage('CTAS-28: comprobar solicitud de ' + name);
  const data = response.request().postDataJSON();
  assert.equal(data.nombre, name);
  assert.match(data.id, /^[a-f0-9-]{36}$/);
  stage('CTAS-28: mostrar tarjeta de ' + name);
  await page.locator('ul.account-grid > li.account-card').getByRole('heading', { name, exact: true }).first().waitFor();
  return data.id;
}

export async function checkQuickExpense(page, space, stage) {
  stage('CTAS-28: preparar dos cuentas sintéticas');
  const accounts = page.getByRole('button', { name: 'Cuentas', exact: true });
  const menu = page.getByRole('button', { name: 'Menú de secciones' });
  const accountsActive = page.locator('#workspace-sections button[aria-current="page"]').filter({ hasText: /^Cuentas$/ });
  const collapsedMenu = menu.and(page.locator('[aria-expanded="false"]'));
  await collapsedMenu.tap();
  stage('CTAS-73: elegir Cuentas desde el menú móvil');
  await accounts.tap();
  stage('CTAS-73: verificar que el menú se cierre al elegir Cuentas');
  await collapsedMenu.waitFor();
  await accountsActive.waitFor({ state: 'attached' });
  const preferred = await addAccount(page, space, preferredName, stage);
  await addAccount(page, space, 'Efectivo alternativo CI', stage);
  const balance = page.locator('.account-card').filter({
    has: page.getByRole('heading', { name: preferredName, exact: true }),
  }).locator('.account-balance').first();
  const opening = balance.getByText('1.000,00', { exact: true });
  stage('CTAS-75: ver moneda y saldo inicial en la tarjeta');
  await balance.getByText('Saldo ARS', { exact: true }).waitFor();
  await opening.waitFor();
  const currencyTotal = page.locator('.currency-total').filter({ hasText: 'Pesos argentinos' });
  await currencyTotal.getByText('ARS 2.000,00', { exact: true }).waitFor();
  assert(await page.locator('.accounts-overview').evaluate(node => node.scrollWidth <= node.clientWidth));
  stage('CTAS-28: guardar y recuperar la preferencia');
  const quick = page.getByRole('button', { name: '+ Gasto rápido', exact: true });
  const entry = page.getByRole('dialog', { name: 'Cargar un movimiento' });
  const key = name => entry.getByRole('button', { name, exact: true });
  const chosenAccount = entry.getByRole('button', { name: 'Cuenta ' + preferredName });
  const closeEntry = key('Cerrar la carga');
  await quick.tap();
  await entry.getByText('Elegí primero la cuenta.', { exact: true }).waitFor();
  await entry.getByRole('button', { name: 'Cuenta Elegí una' }).tap();
  await entry.getByRole('button', { name: preferredName }).tap();
  await chosenAccount.waitFor();
  await closeEntry.tap();
  await entry.waitFor({ state: 'hidden' });
  await accountsActive.waitFor({ state: 'attached' });

  stage('CTAS-28: medir y guardar con cuenta habitual');
  const beforeDate = argentinaDate();
  const start = performance.now();
  await quick.tap();
  await chosenAccount.waitFor();
  const category = key('Alimentos');
  assert(await category.isDisabled(), 'Se podía guardar sin importe');
  for (const digit of amount) await key(digit === '.' ? 'Coma' : digit).tap();
  const path = '/api/spaces/' + space + '/accounts/' + preferred + '/expenses';
  const [created] = await Promise.all([
    page.waitForResponse(response => postTo(response, path)),
    category.tap(),
  ]);
  assert(created.ok(), 'El API no confirmó el guardado');
  await entry.getByRole('status').filter({ hasText: 'Guardado: Alimentos, $ 125,50' }).waitFor();
  const elapsed = Math.round(performance.now() - start);
  const row = created.request().postDataJSON();
  assert.match(row.id, /^[a-f0-9-]{36}$/);
  assert.equal(row.moneda, 'ARS');
  assert.equal(row.importe, amount);
  assert.equal(row.categoria, 'alimentos');
  assert([beforeDate, argentinaDate()].includes(row.fecha), 'No se usó el día de Buenos Aires');
  console.log('CTAS-28: ' + elapsed + ' ms (Chromium táctil emulado, stack local; no certifica <5 s en un celular).');

  stage('CTAS-75: ver el saldo actualizado tras guardar');
  await balance.getByText('874,50', { exact: true }).waitFor();

  stage('CTAS-28: anular el movimiento guardado');
  const [undone] = await Promise.all([
    page.waitForResponse(response => postTo(response, path + '/' + row.id + '/void')),
    key('Deshacer').tap(),
  ]);
  assert(undone.ok(), 'El API no confirmó la anulación');
  await entry.getByRole('status').filter({ hasText: 'no quedó guardado' }).waitFor();
  stage('CTAS-75: verificar que Deshacer restaure el saldo inicial');
  await opening.waitFor();
  console.log('OK CTAS-75: saldo visible en ARS, 1.000,00 → 874,50 → 1.000,00.');
  stage('CTAS-28: comprobar que la carga entre completa en una pantalla baja');
  const fullSize = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 640 });
  assert(await entry.evaluate(node => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth),
    'La carga necesita desplazamiento en 360 × 640');
  await page.setViewportSize(fullSize);
  stage('CTAS-28: cerrar la carga sin cambiar de sección');
  await closeEntry.tap();
  await entry.waitFor({ state: 'hidden' });
  await accountsActive.waitFor({ state: 'attached' });
  stage('CTAS-28: volver a Gastos desde el menú');
  await collapsedMenu.tap();
  await page.getByRole('button', { name: 'Gastos', exact: true }).tap();
  const editor = page.locator('app-expenses:not([hidden]) .expense-editor');
  const summary = editor.locator(':scope > summary');
  stage('CTAS-28: comprobar el acceso rápido con el editor abierto');
  await editor.waitFor();
  if (!(await editor.evaluate(node => node.open))) await summary.press('Enter');
  await editor.locator('#expense-amount').waitFor();
  await quick.waitFor({ state: 'hidden' });
  stage('CTAS-28: colapsar el editor con su control accesible');
  await summary.press('Enter');
  await editor.locator('#expense-amount').waitFor({ state: 'hidden' });
  stage('CTAS-28: mostrar el acceso rápido con el editor colapsado');
  await quick.waitFor();
  stage('CTAS-28: comprobar que los totales no tapen el acceso rápido en una pantalla baja');
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 640 });
  const covered = await quick.evaluate(async node => {
    const positions = [];
    const max = document.documentElement.scrollHeight - innerHeight;
    for (let y = 0; y <= max; y += 20) {
      scrollTo(0, y);
      await new Promise(requestAnimationFrame);
      const box = node.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!node.contains(top)) positions.push(y);
    }
    scrollTo(0, 0);
    return positions;
  });
  await page.setViewportSize(viewport);
  assert.deepEqual(covered, [], 'El acceso rápido quedó tapado al desplazar la página');
  // Los pasos anteriores comprueban los toques. Este recorrido conserva el foco por teclado.
  stage('CTAS-28: iniciar carga rápida con el teclado desde el editor colapsado');
  await quick.press('Enter');
  await entry.waitFor();
  stage('CTAS-28: recuperar el acceso al cerrar la carga rápida');
  await closeEntry.press('Enter');
  await entry.waitFor({ state: 'hidden' });
  await quick.waitFor();
  stage('CTAS-28: ocultar de nuevo el acceso al abrir el editor');
  await summary.press('Enter');
  await editor.locator('#expense-amount').waitFor();
  await quick.waitFor({ state: 'hidden' });

  console.log('OK CTAS-28: dos toques más el importe, cuenta habitual, regreso y Deshacer.');
}
