import { BadGatewayException, BadRequestException, Body, Controller, Get, HttpCode, HttpException, Param, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service.js';
import { frozenPair } from './payment-quote.js';
import { boundedJson } from './token-verifier.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INCOME_CATEGORIES = new Set(['sueldo', 'honorarios', 'venta', 'regalo', 'reintegro', 'otros_ingresos']);
type IncomeInput = { ajuste_saldo?: true; id:string; fecha:string; descripcion:string; moneda:string; importe:string; categoria?: string | null };
type Income = IncomeInput & {espacio_id:string; cuenta_id:string; cuenta_nombre?: string };
function valid(value: unknown): value is IncomeInput {
  const row = value as IncomeInput;
  return !!row && (row.categoria == null || (typeof row.categoria === 'string' &&
    (INCOME_CATEGORIES.has(row.categoria) || UUID.test(row.categoria)))) &&
    typeof row.id === 'string' && UUID.test(row.id) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(row.id) &&
    typeof row.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.fecha) &&
    typeof row.descripcion === 'string' && [...row.descripcion.trim()].length >= 1 && [...row.descripcion.trim()].length <= 160 &&
    !/[\x00-\x1f\x7f]/.test(row.descripcion) && ['ARS','USD','EUR'].includes(row.moneda) &&
    typeof row.importe === 'string' && /^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(row.importe) && /[1-9]/.test(row.importe);
}

function income(value:unknown, space:string, account?:string):Income {
  const row=value as Income;
  if(!valid(row) || row.espacio_id!==space || !UUID.test(row.cuenta_id) ||
      (account!==undefined && row.cuenta_id!==account)) throw new Error();
  if (row.cuenta_nombre !== undefined && (typeof row.cuenta_nombre !== 'string' || row.cuenta_nombre.length > 160)) throw new Error();
  return {id:row.id,espacio_id:space,cuenta_id:row.cuenta_id,fecha:row.fecha,
    descripcion:row.descripcion,moneda:row.moneda,importe:row.importe,
    ...(row.categoria == null ? {} : { categoria: row.categoria }),
    ...(row.cuenta_nombre === undefined ? {} : { cuenta_nombre: row.cuenta_nombre })};
}
export function validateBalance(value:unknown, byAccount = false) {
  const data=value as {saldos_por_cuenta?: {cuenta_id: string; moneda: string; saldo: string}[]; totales:{moneda:string;ingresos:string;gastos:string;saldo:string;saldo_inicial?:string;ajustes?:string;transferencias_entrada?:string;transferencias_salida?:string}[]};
  if(!data || !Array.isArray(data.totales) || data.totales.length!==3)throw new Error();
  const seen=new Set<string>();
  const totales=data.totales.map(row=>{
    if(!row || !['ARS','USD','EUR'].includes(row.moneda) || seen.has(row.moneda))throw new Error();
    seen.add(row.moneda);
    const incoming=row.transferencias_entrada===undefined?'0.00':row.transferencias_entrada,outgoing=row.transferencias_salida===undefined?'0.00':row.transferencias_salida;
    for(const value of [incoming,outgoing]){
      if(typeof value!=='string'||value.length>80||!/^(?:0|[1-9][0-9]*)\.[0-9]{2}$/.test(value))throw new Error();
    }
    for(const key of ['ingresos','gastos','saldo'] as const) {
      if(typeof row[key]!=='string' || row[key].length>80 ||
          !(key==='saldo' ? /^-?(?:0|[1-9][0-9]*)\.[0-9]{2}$/ : /^(?:0|[1-9][0-9]*)\.[0-9]{2}$/).test(row[key]))throw new Error();
    }
    const initial = row.saldo_inicial === undefined ? '0.00' : row.saldo_inicial;
    if (typeof initial !== 'string' || initial.length > 80 || !/^-?(?:0|[1-9][0-9]*)\.[0-9]{2}$/.test(initial)) throw new Error();
    const adjustments = row.ajustes ?? '0.00';
    if (typeof adjustments !== 'string' || adjustments.length > 80 || !/^-?(?:0|[1-9][0-9]*)\.[0-9]{2}$/.test(adjustments)) throw new Error();
    const cents=(v:string)=>BigInt(v.replace('.',''));
    if(cents(initial)+cents(row.ingresos)-cents(row.gastos)+cents(incoming)-cents(outgoing)+cents(adjustments)!==cents(row.saldo))throw new Error();
    return {moneda:row.moneda,ingresos:row.ingresos,gastos:row.gastos,saldo:row.saldo,...(row.ajustes === undefined ? {} : { ajustes: adjustments }),...(row.saldo_inicial === undefined ? {} : {saldo_inicial:initial}),...(row.transferencias_entrada!==undefined?{transferencias_entrada:incoming}:{}),...(row.transferencias_salida!==undefined?{transferencias_salida:outgoing}:{})};
  });
  if (!byAccount) return { totales };
  if (!Array.isArray(data.saldos_por_cuenta)) throw new Error();
  const entries = new Set<string>();
  const saldos_por_cuenta = data.saldos_por_cuenta.map(row => {
    if (!row || typeof row.cuenta_id !== 'string' || !UUID.test(row.cuenta_id) ||
        !seen.has(row.moneda) || typeof row.saldo !== 'string' ||
        !/^-?(?:0|[1-9][0-9]{0,76})\.\d{2}$/.test(row.saldo)) throw new Error();
    const key = row.cuenta_id + ':' + row.moneda;
    if (entries.has(key)) throw new Error();
    entries.add(key);
    return { cuenta_id: row.cuenta_id, moneda: row.moneda, saldo: row.saldo };
  });
  return { totales, saldos_por_cuenta };
}

type SummaryAmount = { moneda: string; total: string };
type SavingsSummary = {
  mes: string; hasta: string; fecha_saldos: string; next_offset: number | null;
  actividad: (SummaryAmount & { tipo: string; fijado?: unknown })[];
  ingresos: (SummaryAmount & { concepto: string | null })[];
  cuentas: { id: string; nombre: string; activa: boolean; saldos: SummaryAmount[] }[];
  saldo_total: SummaryAmount[];
};

function savingsSummary(value: unknown, month: string, offset: number) {
  const data = value as SavingsSummary | null;
  const iso = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const amount = (row: SummaryAmount, signed = false) => !!row && ['ARS', 'USD', 'EUR'].includes(row.moneda) &&
    typeof row.total === 'string' && (signed ? /^-?\d{1,31}\.\d{2}$/ : /^\d{1,31}\.\d{2}$/).test(row.total);
  if (!data || data.mes !== month || !iso(data.hasta) || !data.hasta.startsWith(month + '-') ||
      !iso(data.fecha_saldos) || data.fecha_saldos < data.hasta ||
      !Array.isArray(data.actividad) || data.actividad.length > 9 ||
      !Array.isArray(data.ingresos) || data.ingresos.length > 39 ||
      !Array.isArray(data.cuentas) || data.cuentas.length > 100 ||
      !Array.isArray(data.saldo_total) || data.saldo_total.length !== 3 || data.saldo_total.some(row => !amount(row, true)) ||
      new Set(data.saldo_total.map(row => row.moneda)).size !== 3 ||
      !(data.next_offset === null || (data.next_offset === offset + 100 && data.cuentas.length === 100))) throw new Error();
  const actividad = data.actividad.map(row => {
    if (!amount(row) || !['ingresos_anuales', 'cuotas', 'otros_gastos'].includes(row.tipo)) throw new Error();
    if (row.fijado !== undefined && (row.moneda !== 'USD' || row.tipo === 'ingresos_anuales')) throw new Error();
    return { tipo: row.tipo, moneda: row.moneda, total: row.total,
      ...(row.fijado === undefined ? {} : { fijado: frozenPair(row.fijado,row.total) }) };
  });
  const ingresos = data.ingresos.map(row => {
    if (!amount(row) || (row.concepto !== null &&
        (typeof row.concepto !== 'string' || !row.concepto.trim() || [...row.concepto].length > 160))) throw new Error();
    return { concepto: row.concepto, moneda: row.moneda, total: row.total };
  });
  const cuentas = data.cuentas.map(row => {
    if (!row || typeof row.id !== 'string' || !UUID.test(row.id) || typeof row.nombre !== 'string' ||
        !row.nombre.trim() || [...row.nombre].length > 160 || typeof row.activa !== 'boolean' ||
        !Array.isArray(row.saldos) || row.saldos.length > 3 || row.saldos.some(item => !amount(item, true))) throw new Error();
    return { id: row.id, nombre: row.nombre, activa: row.activa,
      saldos: row.saldos.map(({ moneda, total }) => ({ moneda, total })) };
  });
  return { mes: month, hasta: data.hasta, fecha_saldos: data.fecha_saldos, next_offset: data.next_offset,
    actividad, ingresos, cuentas, saldo_total: data.saldo_total.map(({ moneda, total }) => ({ moneda, total })) };
}

@Controller('api/spaces/:space')
export class IncomesController {
  constructor(private readonly auth:AuthService) {}

  @Get('incomes')
  async all(@Param('space') space:string, @Query() query:Record<string,unknown>, @Req() request:Request, @Res({passthrough:true}) response:Response) {
    return this.list(space,undefined,query,request,response);
  }

  @Get('accounts/:account/incomes')
  async list(@Param('space') space:string, @Param('account') account:string|undefined, @Query() query:Record<string,unknown>, @Req() request:Request, @Res({passthrough:true}) response:Response) {
    response.setHeader('Cache-Control','no-store');
    const token=await this.token(request,response);
    if(Object.keys(query).some(k=>k!=='offset') || (query.offset!==undefined &&
      (typeof query.offset!=='string' || !/^\d{1,6}$/.test(query.offset) || Number(query.offset)>100000)))throw new BadRequestException('Pagina invalida');
    return this.forward(token,space,account,'list',undefined,Number(query.offset??0));
  }

  @Post('accounts/:account/incomes')
  @HttpCode(200)
  async create(@Param('space') space:string, @Param('account') account:string, @Body() body:unknown, @Req() request:Request, @Res({passthrough:true}) response:Response) {
    response.setHeader('Cache-Control','no-store');
    const token=await this.token(request,response);
    if(!valid(body) || Object.keys(body).some(k=>!['id','fecha','descripcion','moneda','importe','categoria','ajuste_saldo'].includes(k)) ||
        (body.ajuste_saldo !== undefined && body.ajuste_saldo !== true))throw new BadRequestException('Ingreso invalido');
    return this.forward(token,space,account,'create',{...body,id:body.id.toLowerCase(),descripcion:body.descripcion.trim()});
  }

  @Get('account-balance')
  async summary(@Param('space') space:string, @Query() query:Record<string,unknown>, @Req() request:Request, @Res({passthrough:true}) response:Response) {
    response.setHeader('Cache-Control','no-store');
    const token=await this.token(request,response);
    const byAccount = query.por_cuenta === 'true';
    const today = query.al_dia === 'true';
    if (Object.keys(query).some(key => !['account', 'por_cuenta', 'al_dia'].includes(key)) ||
        (query.al_dia !== undefined && (!today || !byAccount)) ||
        (query.account !== undefined && (typeof query.account !== 'string' || byAccount)) ||
        (query.por_cuenta !== undefined && !byAccount)) throw new BadRequestException('Cuenta invalida');
    return this.forward(token, space, query.account as string | undefined,
      today ? 'balances-today' : byAccount ? 'balances-by-account' : 'balance');
  }

  @Get('savings-summary')
  async savings(@Param('space') space: string, @Query() query: Record<string, unknown>,
    @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    const token = await this.token(request, response);
    if (Object.keys(query).some(key => !['month', 'offset'].includes(key)) || typeof query.month !== 'string' ||
        !/^(19[0-9]{2}|20[0-9]{2})-(0[1-9]|1[0-2])$/.test(query.month) ||
        (query.offset !== undefined && (typeof query.offset !== 'string' || !/^\d{1,6}$/.test(query.offset) ||
          Number(query.offset) > 100000))) throw new BadRequestException('Mes o página inválidos');
    return this.forward(token, space, undefined, 'savings', undefined, Number(query.offset ?? 0), query.month);
  }

  private async token(request: Request, response: Response) {
    const count = request.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === 'authorization').length;
    const parts = request.headers.authorization?.trim().split(/\s+/) ?? [];
    try {
      if (count !== 1 || parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') throw new UnauthorizedException('No autenticado');
      await this.auth.verifyIdentity(parts[1]);
      return parts[1];
    } catch (error) {
      if (error instanceof UnauthorizedException) response.setHeader('WWW-Authenticate', 'Bearer');
      throw error;
    }
  }


  private async forward(token:string, rawSpace:string, rawAccount:string|undefined, operation:'list'|'create'|'balance'|'balances-by-account'|'balances-today'|'savings', body?:IncomeInput, offset=0, month='') {
    if(!UUID.test(rawSpace) || (rawAccount!==undefined && !UUID.test(rawAccount)))throw new BadRequestException('Espacio o cuenta invalida');
    const space=rawSpace.toLowerCase(), account=rawAccount?.toLowerCase();
    try {
      const base=new URL(process.env.API_BASE_URL??'http://127.0.0.1:8000');
      const local=['localhost','127.0.0.1','[::1]','api'].includes(base.hostname);
      if(base.username || base.password || base.search || base.hash || base.pathname!=='/' ||
          (base.protocol!=='https:' && !(base.protocol==='http:' && local)))throw new Error();
      const rawTimeout=process.env.API_TIMEOUT_MS??'5000',timeout=Number(rawTimeout);
      if(!/^\d+$/.test(rawTimeout) || !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647)throw new Error();
      const today = operation === 'balances-today';
      const grouped = today || operation === 'balances-by-account';
      const path = grouped ? `/spaces/${space}/account-balance?por_cuenta=true${today ? '&al_dia=true' : ''}` : operation==='savings' ? `/spaces/${space}/savings-summary?month=${month}&offset=${offset}` : operation==='balance'
        ? `/spaces/${space}/account-balance${account?'?account='+account:''}`
        : `/spaces/${space}${account?'/accounts/'+account:''}/incomes?offset=${offset}`;
      const { ajuste_saldo, ...payload } = (body ?? {}) as Partial<IncomeInput>;
      const result=await fetch(new URL(path,base),{
        method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(timeout),
        headers:{Accept:'application/json',Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{}), ...(ajuste_saldo ? { 'X-Piggo-Balance-Adjustment': 'true' } : {}),
          ...(operation === 'balance' || grouped ? { 'X-Piggo-Balance-Breakdown': 'adjustments' } : {})},
        ...(body?{body:JSON.stringify(payload)}:{})
      });
      if([400,401,403,404,409,422,503].includes(result.status))throw new HttpException('No se pudo completar la operacion',result.status);
      if(!result.ok)throw new Error();
      const data=await boundedJson(result,131072);
      if (operation === 'savings') return savingsSummary(data, month, offset);
      if (operation === 'balance' || grouped) {
        return validateBalance(data, grouped);
      }
      if(body)return income(data,space,account);
      const page=data as {items:unknown[];next_offset:number|null};
      if(!page || !Array.isArray(page.items) || page.items.length>100 ||
          !(page.next_offset===null || page.next_offset===offset+100))throw new Error();
      return {items:page.items.map(row=>income(row,space,account)),next_offset:page.next_offset};
    } catch(error) {
      if(error instanceof HttpException)throw error;
      throw new BadGatewayException('No se pudo consultar FastAPI');
    }
  }
}
