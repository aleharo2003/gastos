import { Commitments } from './commitments';
import { By } from '@angular/platform-browser';
import { Transfers } from './transfers';
import { TestBed } from '@angular/core/testing';
import { Accounts } from './accounts';
import { Movements } from './movements';
import { ExpenseTrend } from './expense-trend';
import { AuthSession } from './auth-session';

describe('Navegación del espacio', () => {
  async function setup(withCategoryAlerts = false, withBudgetNotice = false) {
    let budgetNotice = withBudgetNotice;
    const accounts = [{id:'one',espacio_id:'s',nombre:'Efectivo'}, {id:'two',espacio_id:'s',nombre:'Banco'}];
    TestBed.configureTestingModule({imports:[Accounts],providers:[{provide:AuthSession,useValue:{
      accountRequest: async (method:string,path:string) => {
        if (path.endsWith('/spending-plan/alerts')) {
          if (method === 'POST') budgetNotice = false;
          return { items: budgetNotice ? [
            { id: 'one-notice', periodo: 'semanal', desde: '2026-11-23', categoria: '', moneda: 'ARS', exceso: '25.00' },
          ] : [] };
        }
        if (path.endsWith('/expense-trend')) return {
          meses: ['2026-10', '2026-11', '2026-12'],
          items: [{ mes: '2026-11', moneda: 'ARS', categoria: 'ocio', total: '125.00' },
            { mes: '2026-11', moneda: 'USD', categoria: 'ocio', total: '9.00' }],
        };
        return withCategoryAlerts && path.endsWith('/spending-plan') ? ({
        version: 1, datos: { limites: { diario: null, semanal: null }, conceptos: [],
          limites_categoria: ['alimentos', 'ocio', 'salud'].map(categoria => ({ categoria, moneda: 'ARS', importe: '100.00' })) },
      }) : withCategoryAlerts && path.endsWith('/expense-category-summary') ? ({
        desde: '2026-11-01', hasta: '2026-11-30', items: [
          { categoria: 'alimentos', moneda: 'ARS', total: '80.00' },
          { categoria: 'ocio', moneda: 'ARS', total: '125.00' },
          { categoria: 'salud', moneda: 'ARS', total: '50.00' },
        ],
      }) : path.endsWith('/due-overview') ? ({fecha:'2026-11-17',fin_semana:'2026-11-22',grupos:{hoy:{cantidad:0,totales:[],items:[]},semana:{cantidad:0,totales:[],items:[]},vencidas:{cantidad:0,totales:[],items:[]}},resumen_mes:[],saldos:[],presupuesto:{limites:{diario:null,semanal:null},gastos:[]}}) : path.includes('/installment-drafts?') ? ({borradores:0,items:[],next_offset:null}) : path.includes('/installments?month=') ? ({mes:new URL('https://local'+path).searchParams.get('month'),totales:[],items:[],next_offset:null}) : ({items:(path.includes('/expenses') || path.includes('/incomes') || path.includes('/transfers') || path.includes('/savings-goals') || path.includes('/commitments')) ? [] : accounts,next_offset:null});
      },
    }}]});
    const fixture=TestBed.createComponent(Accounts);
    fixture.componentRef.setInput('space','s'); fixture.detectChanges();
    await fixture.whenStable(); fixture.detectChanges();
    await fixture.whenStable(); fixture.detectChanges();
    return {fixture, component:fixture.componentInstance};
  }
  it('abre el menú de secciones y lo cierra al navegar o pulsar Escape', async () => {
    const { fixture, component } = await setup();
    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('.section-menu-button');
    const nav: HTMLElement = fixture.nativeElement.querySelector('#workspace-sections');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(nav.classList.contains('is-open')).toBe(true);
    const expenses = [...nav.querySelectorAll('button')].find(button => button.textContent === 'Gastos')!;
    expenses.click();
    fixture.detectChanges();
    expect(component.tab()).toBe('expenses');
    expect(expenses.getAttribute('aria-current')).toBe('page');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    fixture.detectChanges();
    expenses.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(nav.classList.contains('is-open')).toBe(false);
  });
  it('abre Estadísticas, respeta la privacidad y lleva al detalle del mes', async () => {
    const { fixture, component } = await setup(true);
    component.amountsHidden.set(false);
    const nav: HTMLElement = fixture.nativeElement.querySelector('#workspace-sections');
    const statistics = [...nav.querySelectorAll('button')].find(button => button.textContent === 'Estadísticas')!;
    statistics.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(statistics.getAttribute('aria-current')).toBe('page');
    expect(fixture.nativeElement.querySelector('.trend-statistics')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('app-today-category-report .category-row')).not.toBeNull();

    const trend = (): ExpenseTrend => fixture.debugElement.query(By.directive(ExpenseTrend)).componentInstance;
    trend().setCurrency('USD');
    trend().setStart('2026-11');
    trend().setEnd('2026-12');
    trend().toggleCategory('ocio', true);
    trend().toggleCategory('salud', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.trend-statistics').textContent).toContain('USD 4,50');

    component.amountsHidden.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-expense-trend')).toBeNull();
    expect(fixture.nativeElement.querySelector('app-today-category-report')).toBeNull();

    component.amountsHidden.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.trend-chart button').click();
    expect(component.tab()).toBe('movements');
    expect(component.movementReport()).toEqual({
      desde: '2026-11-01', hasta: '2026-11-30', categoria: '', categorias: ['ocio', 'salud'], moneda: 'USD',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    const reportMovements = fixture.debugElement.query(By.directive(Movements)).componentInstance as Movements;
    expect(reportMovements.initialReport()?.categorias).toEqual(['ocio', 'salud']);
    const movements = [...nav.querySelectorAll('button')].find(button => button.textContent === 'Movimientos')!;
    movements.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const normalMovements = fixture.debugElement.query(By.directive(Movements)).componentInstance as Movements;
    expect(normalMovements).not.toBe(reportMovements);
    expect(normalMovements.initialReport()).toBeNull();
    expect(normalMovements.filters.categoria).toBe('');
    statistics.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect([trend().start(), trend().end(), trend().currency(), trend().selectedCategories()])
      .toEqual(['2026-11', '2026-12', 'USD', ['ocio', 'salud']]);
  });
  it('abre Hoy y muestra el resumen mensual cuando no hay pendientes', async () => {
    const {fixture,component}=await setup();
    expect(component.tab()).toBe('today');
    const panel=fixture.nativeElement.querySelector('app-due-overview');
    expect(panel.textContent).toContain('No tenés vencimientos pendientes');
    expect(panel.textContent).toContain('Resumen de cuotas del mes');
    panel.querySelector('section > button').click();
    expect(component.tab()).toBe('debts');
  });
  it('muestra la distribución en Hoy y abre movimientos con los filtros de la categoría', async () => {
    const { fixture, component } = await setup(true);
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const expenseReport = fixture.nativeElement.querySelector('app-today-category-report');
    expect(expenseReport.textContent).toContain('01/11/2026 al 30/11/2026');
    const categories = expenseReport.querySelectorAll('.category-row');
    expect(categories).toHaveLength(3);
    expect(categories[0].textContent).toContain('Ocio');
    expect(categories[0].textContent).toContain('49,0%');
    categories[0].click();
    expect(component.tab()).toBe('movements');
    expect(component.movementReport()).toEqual({
      desde: '2026-11-01', hasta: '2026-11-30', categoria: 'ocio', moneda: 'ARS',
    });
  });
  it('abre y enfoca los montos por confirmar desde el aviso principal', async () => {
    const { fixture, component } = await setup();
    component.draftCount.set(2);
    fixture.detectChanges();
    const banner = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button'))
      .find(button => button.textContent.trim() === 'Revisar estimados')!;
    banner.click();
    fixture.detectChanges();
    await new Promise<void>(resolve => setTimeout(resolve, 0));

    const title: HTMLElement = fixture.nativeElement.querySelector('#month-drafts-title');
    expect(component.tab()).toBe('debts');
    expect(title.closest('details')?.open).toBe(true);
    expect(document.activeElement).toBe(title);
  });

  it('abre el mes del aviso cuando coincide con el espacio autenticado', async () => {
    const previous = location.pathname + location.search + location.hash;
    try {
      history.replaceState(null, '', '?espacio=s&mes=2026-10&aviso=importe');
      const { fixture, component } = await setup();
      expect(component.tab()).toBe('debts');
      expect(component.commitments?.appliedMonth()).toBe('2026-10');
      expect(component.commitments?.draftMonth()).toBe('2026-10');
      fixture.destroy();
    } finally {
      history.replaceState(null, '', previous);
    }
  });
  it('no aplica un enlace dirigido a otro espacio', async () => {
    const previous = location.pathname + location.search + location.hash;
    try {
      history.replaceState(null, '', '?espacio=otro&mes=2026-10&aviso=importe');
      const { component } = await setup();
      expect(component.tab()).toBe('today');
      expect(component.installmentReminder()).toBeNull();
    } finally {
      history.replaceState(null, '', previous);
    }
  });
  it('muestra en Hoy los límites alcanzados, respeta la privacidad y abre el presupuesto', async () => {
    const { fixture, component } = await setup(true);
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));
    fixture.detectChanges();
    const panel: HTMLElement = fixture.nativeElement.querySelector('app-due-overview .budget-alerts');
    expect(panel.textContent).toContain('Alimentos');
    expect(panel.textContent).toContain('Cerca del límite · 80,0%');
    expect(panel.textContent).toContain('Límite superado · 125,0%');
    expect(panel.textContent).not.toContain('Salud');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.budget-alerts')).toBeNull();

    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.budget-alerts button').click();
    expect(component.tab()).toBe('plan');
  });
  it('muestra el exceso bajo la navegación y permite cerrar el aviso', async () => {
    const { fixture } = await setup(false, true);
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));
    fixture.detectChanges();
    const notices: HTMLElement = fixture.nativeElement.querySelector('app-budget-alerts');
    expect(notices.textContent).toContain('Superaste el límite por ARS 25,00');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    fixture.detectChanges();
    expect(notices.querySelector('section')).toBeNull();
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));
    fixture.detectChanges();
    notices.querySelector('button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(notices.querySelector('section')).toBeNull();
  });
  it('enfoca el importe de la carga rápida desde Hoy y puede volver a la sección anterior', async () => {
    const { fixture, component } = await setup();
    fixture.nativeElement.querySelector('.quick-expense-action').click();
    const amount = fixture.nativeElement.querySelector('#quick-expense-amount');
    expect(component.tab()).toBe('expenses');
    expect(document.activeElement).toBe(amount);
    expect(amount.inputMode).toBe('decimal');
    component.finishQuickExpense();
    expect(component.tab()).toBe('today');
  });
  it('vuelve a la sección anterior al cerrar la carga rápida sin guardar', async () => {
    const { fixture, component } = await setup();
    component.tab.set('savings');
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.quick-expense-action').click();
    const close = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('.quick-expense button'))
      .find(button => button.textContent.trim() === 'Cerrar carga rápida')!;
    close.click();
    expect(component.tab()).toBe('savings');
    expect(component.expenses?.quickOpen()).toBe(false);
    expect(component.quickNotice()).toBe(false);
  });

  it('conserva instancia, borrador y filtros al visitar Cuentas', async () => {
    const {fixture,component}=await setup();
    const expenses=component.expenses!;
    expenses.description='Compra pendiente'; expenses.filterText='café';
    component.tab.set('accounts'); fixture.detectChanges();
    component.tab.set('expenses'); fixture.detectChanges();
    expect(component.expenses).toBe(expenses);
    expect(expenses.description).toBe('Compra pendiente');
    expect(expenses.filterText).toBe('café');
  });
  it('abre Hoy al tocar un aviso push en el celular', async () => {
    const previous = location.pathname + location.search + location.hash;
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)' }));
    try {
      history.replaceState(null, '', '?vista=hoy');
      const { component } = await setup();
      expect(component.tab()).toBe('today');
    } finally {
      history.replaceState(null, '', previous);
      vi.unstubAllGlobals();
    }
  });

  it('abre la carga en pantallas chicas y al cerrarla deja a mano el acceso rápido', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)' }));
    try {
      const { fixture, component } = await setup();
      const screen: HTMLElement = fixture.nativeElement;
      expect(component.tab()).toBe('expenses');
      expect(screen.querySelector('app-quick-entry dialog')).not.toBeNull();
      component.closeEntry();
      fixture.detectChanges();
      expect(screen.querySelector('app-quick-entry')).toBeNull();
      expect(screen.querySelector<HTMLDetailsElement>('.expense-editor')!.open).toBe(false);
      component.tab.set('accounts');
      screen.querySelector<HTMLButtonElement>('.quick-expense-action')!.click();
      fixture.detectChanges();
      expect(screen.querySelector('app-quick-entry dialog')).not.toBeNull();
      expect(component.tab()).toBe('accounts');
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('protege un borrador y permite cambiar de cuenta cuando se termina', async () => {
    const {fixture,component}=await setup();
    component.expenses!.description='Compra pendiente';
    component.choose('two');
    expect(component.selected()[0].id).toBe('');
    expect(component.error()).toContain('Terminá');
    component.expenses!.description=''; component.choose('two'); fixture.detectChanges();
    expect(component.selected()[0].id).toBe('two');
  });
  it('protege el ingreso pendiente al cambiar de cuenta', async () => {
    const {fixture,component}=await setup();
    component.incomes!.description='Sueldo pendiente';component.choose('two');
    expect(component.selected()[0].id).toBe('');
    component.incomes!.cancel();component.choose('two');fixture.detectChanges();
    expect(component.selected()[0].id).toBe('two');
  });
  it('conserva el borrador de ahorro al cambiar de seccion', async () => {
    const {fixture,component}=await setup();
    const transfers=fixture.debugElement.query(By.directive(Transfers)).componentInstance as Transfers;
    component.tab.set('savings');fixture.detectChanges();transfers.origin='one';transfers.destination='two';transfers.amount='100';transfers.description='Ahorro pendiente';
    const savingsPanels: HTMLElement = fixture.nativeElement.querySelector('.savings-panels');
    expect(savingsPanels.hidden).toBe(false);
    component.tab.set('accounts');
    fixture.detectChanges();
    expect(savingsPanels.hidden).toBe(true);
    component.tab.set('savings');
    fixture.detectChanges();
    expect(savingsPanels.hidden).toBe(false);
    expect(fixture.debugElement.query(By.directive(Transfers)).componentInstance).toBe(transfers);
    expect(transfers.amount).toBe('100');expect(transfers.description).toBe('Ahorro pendiente');
  });
  it('prepara el aporte sin sobrescribir una transferencia pendiente', async () => {
    const {fixture,component}=await setup();
    const transfer=component.transfers!;
    const goal={cuenta_id:'two',cuenta_nombre:'Banco',nombre:'Vacaciones',moneda:'USD',retirar:false};
    component.fundGoal(goal);expect(transfer.destination).toBe('two');expect(transfer.currency).toBe('USD');
    transfer.amount='10';component.fundGoal({...goal,retirar:true});
    expect(transfer.destination).toBe('two');expect(transfer.amount).toBe('10');expect(transfer.error()).toContain('pendiente');
    fixture.destroy();
  });
  it('conserva el borrador de deuda al cambiar de seccion', async () => {
    const {fixture,component}=await setup();
    const debt=fixture.debugElement.query(By.directive(Commitments)).componentInstance as Commitments;
    component.tab.set('debts');fixture.detectChanges();debt.name='Casa';debt.amount='250';debt.count=10;
    component.tab.set('accounts');fixture.detectChanges();component.tab.set('debts');fixture.detectChanges();
    expect(fixture.debugElement.query(By.directive(Commitments)).componentInstance).toBe(debt);
    expect(debt.name).toBe('Casa');expect(debt.amount).toBe('250');
  });
  it('abre el formulario cuando se elige editar un gasto', async () => {
    const {fixture,component}=await setup();
    component.expenses!.editorOpen = false;
    fixture.detectChanges();
    component.expenses!.edit({id:'expense',espacio_id:'s',cuenta_id:'one',fecha:'2026-11-01',descripcion:'Verduras',moneda:'ARS',importe:'5000.00'});
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.expense-editor').open).toBe(true);
    expect(component.expenses!.date).toBe('2026-11-01');
  });
});
