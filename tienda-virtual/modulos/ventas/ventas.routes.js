'use strict';

/**
 * PROCESADOS MARGARITA S.A.S. — Gestión Comercial / Ventas.
 * Montar exclusivamente en /api/tienda/admin/ventas, después de proteger,
 * permisoComercial('/comercial-ventas') y verificarDocumentosPendientes.
 *
 * MySQL 8 / mysql2-promise. NO ejecuta DDL, no altera el catálogo general,
 * no envía correos directamente y no registra tasas tributarias supuestas.
 * Pedidos nacen del servicio público que consume OTP; este router los gestiona.
 */
const express = require('express');
const {createHash,randomUUID,randomBytes} = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const V = require('../../compartidos/backend/validaciones');
const R = require('../../compartidos/backend/respuestas');
const {conTransaccion,obtenerPool} = require('../../compartidos/backend/transacciones');
const {registrarAuditoria} = require('../../servicios/auditoria.service');
const Fiscal = require('../../servicios/impuestos.service');
const {encolarNotificacion}=require('../../servicios/correo');
const router = express.Router();

const PEDIDOS=Object.freeze(['PENDIENTE','EN_COTIZACION','COTIZADO','CONFIRMADO','EN_PREPARACION','LISTO_PARA_ENTREGA','DESPACHADO','ENTREGADO','CANCELADO','RECHAZADO','COMPLETADO']);
const COTIZACIONES=Object.freeze(['SOLICITADA','BORRADOR','ENVIADA','ACEPTADA','RECHAZADA','VENCIDA','CANCELADA','SUSTITUIDA']);
const PAGOS=Object.freeze(['PENDIENTE','VERIFICADO','RECHAZADO','ANULADO']);
const PREVIOS=Object.freeze(['PENDIENTE','EN_COTIZACION','COTIZADO']);
const CONCEPTOS=Object.freeze({IVA:'SUMA',RETEFUENTE:'RESTA',RETEICA:'RESTA'});
const TIPOS=Object.freeze({PRODUCTO:'producto_id',MATERIAL:'material_id',VARIANTE:'variante_id'});
const SEPARADOR_RESOLUCION='\n--- RESOLUCION ADMINISTRATIVA ---\n';
const MAX_LINEAS=450, MAX_IMPORTE=999999999999999n, MAX_CANTIDAD=999999999999999n;
const CAMPO_FECHA="%Y-%m-%d %H:%i:%s";
const dt=(col,alias=col.split('.').pop())=>`DATE_FORMAT(${col},'${CAMPO_FECHA}') AS ${alias}`;

const PEDIDO_CAMPOS=`p.id,p.numero,p.cliente_id,p.autorizacion_id,p.verificacion_id,p.estado,
 p.nombre_cliente,p.correo_cliente,p.telefono_cliente,p.tipo_documento,p.numero_documento,p.razon_social,
 p.departamento,p.ciudad,p.direccion,p.modalidad_entrega,p.sede_id,p.moneda,p.subtotal,p.descuento,p.impuesto,
 p.costo_envio,p.total,p.requiere_cotizacion,p.observaciones,p.actualizado_por,${dt('p.created_at')},${dt('p.updated_at')}`;
const PEDIDO_LISTA=`p.id,p.numero,p.estado,p.nombre_cliente,p.correo_cliente,p.moneda,p.subtotal,p.descuento,p.impuesto,
 p.costo_envio,p.total,p.requiere_cotizacion,p.modalidad_entrega,p.sede_id,${dt('p.created_at')},${dt('p.updated_at')}`;
const COT_CAMPOS=`c.id,c.numero,c.solicitud_uuid,c.version,c.cotizacion_anterior_id,c.cliente_id,c.pedido_id,c.autorizacion_id,
 c.estado,c.nombre_cliente,c.correo_cliente,c.telefono_cliente,c.moneda,c.subtotal,c.descuento,c.impuesto,c.costo_envio,c.total,
 c.condiciones,c.observaciones,c.creado_por,c.actualizado_por,${dt('c.enviada_at')},${dt('c.vence_at')},${dt('c.respondida_at')},${dt('c.created_at')},${dt('c.updated_at')}`;
const COT_LISTA=`c.id,c.numero,c.version,c.pedido_id,c.nombre_cliente,c.correo_cliente,c.moneda,c.estado,
 CASE WHEN c.estado='ENVIADA' AND c.vence_at<=NOW() THEN 'VENCIDA' ELSE c.estado END estado_efectivo,
 c.subtotal,c.descuento,c.impuesto,c.costo_envio,c.total,${dt('c.enviada_at')},${dt('c.vence_at')},${dt('c.created_at')},${dt('c.updated_at')}`;
const PAGO_CAMPOS=`g.id,g.pedido_id,p.numero AS pedido_numero,p.nombre_cliente,g.metodo,g.referencia,g.moneda,g.monto,g.estado,
 ${dt('g.fecha_pago')},${dt('g.fecha_verificacion')},g.verificado_por,g.gasto_diario_id,g.observacion,
 (g.comprobante_ruta IS NOT NULL AND g.comprobante_ruta<>'') AS tiene_comprobante,${dt('g.created_at')},${dt('g.updated_at')}`;
const LINEA=`id,producto_id,material_id,variante_id,precio_id,codigo,nombre,descripcion,unidad,cantidad,modalidad,cantidad_base,
 precio_unitario,incluye_iva,porcentaje_iva,subtotal,descuento,impuesto,total`;
const IMPUESTO=`id,impuesto_id,tarifa_id,codigo,efecto,decision,base_calculo,tarifa,escala,monto,alcance,justificacion,registrado_por`;
const TABLAS_IMPUESTOS = Object.freeze({
 PEDIDO:'tienda_pedidos_impuestos', COTIZACION:'tienda_cotizaciones_impuestos'
});

function error(status,mensaje,codigo='VENTAS') {throw new R.ErrorComercial(status,mensaje,codigo);}
function exigir(cond,status,mensaje,codigo) {if(!cond) error(status,mensaje,codigo);}
function activo(v){return v===1||v==='1'||v===true;}
function igual(a,b){return String(a)===String(b);}
function dinero(v,campo='monto'){return BigInt(V.precio(v,campo).replace('.',''));}
function unidades(v,campo='cantidad',positivo=true){return BigInt(V.cantidad(v,campo,{positivo}).replace('.',''));}
function formato(n,escala=2){
 const max=escala===3?MAX_CANTIDAD:MAX_IMPORTE;
 exigir(typeof n==='bigint'&&n>=0n&&n<=max,422,'Monto o cantidad fuera de la precisión permitida.');
 const base=10n**BigInt(escala);return `${n/base}.${String(n%base).padStart(escala,'0')}`;
}
function redondear(n,d){exigir(n>=0n&&d>0n,422,'Cálculo decimal inválido.');return (n+d/2n)/d;}
function fechaHora(v,campo,opcional=false){
 if(opcional&&(v===undefined||v===null||v===''))return null;
 exigir(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(v),400,campo+' debe usar AAAA-MM-DD HH:mm:ss.');
 const s=v.replace('T',' '),f=V.fecha(s.slice(0,10),campo);
 const [h,m,seg='00']=s.slice(11).split(':');
 exigir(+h<=23&&+m<=59&&+seg<=59,400,'Hora inválida.');
 return f+' '+h+':'+m+':'+seg;
}
function texto(v,campo,max,opcional=false){return V.texto(v,campo,{max,opcional,multilinea:true});}
function motivo(v,campo='motivo'){return V.texto(v,campo,{min:5,max:1000,multilinea:true});}
function confirmar(v,campo){exigir(v===true,400,'Confirma expresamente la operación: '+campo+'.');}
function hash(...objetos){return createHash('sha256').update(JSON.stringify(objetos)).digest('hex');}
function verificarVersion(d,esperada){
 exigir(typeof d==='string'&&/^[a-f0-9]{64}$/.test(d),400,'Se requiere la versión de control del registro.');
 exigir(d===esperada,409,'El registro cambió. Actualiza la información antes de continuar.','VERSION_DESACTUALIZADA');
}
function usuario(req){return V.id(req.comercial.usuarioId,'usuario');}
function limpiarPedido(p){
 const {autorizacion_id,verificacion_id,...publicable}=p;return publicable;
}
function comprobarMoneda(p){exigir(p.moneda==='COP',409,'La operación requiere conciliación de moneda; este módulo registra COP.');}
function tipoArticulo(l){
 const t=Object.keys(TIPOS).filter(t=>l[TIPOS[t]]!=null);
 exigir(t.length===1,409,'Una línea no tiene un artículo válido.');
 return {tipo:t[0],col:TIPOS[t[0]],id:V.id(l[TIPOS[t[0]]],'articulo_id')};
}
function numeroCotizacion(){return 'COT-'+randomBytes(12).toString('hex').toUpperCase();}
function tx(req,fn){return conTransaccion(req.app,fn);}
async function fila(c,sql,valores,mensaje='Registro no encontrado.'){
 const [r]=await c.execute(sql,valores);exigir(r.length===1,404,mensaje);return r[0];
}
function auditoria(req,c,entidad,accion,registroId,anterior,nuevo){
 return registrarAuditoria(c,{usuarioId:usuario(req),empleadoId:V.id(req.comercial.empleadoId,'empleado'),entidad,accion,registroId,anterior,nuevo});
}
function resumen(p){
 return {id:p.id,estado:p.estado,version:p.version,subtotal:p.subtotal,descuento:p.descuento,impuesto:p.impuesto,
 costo_envio:p.costo_envio,total:p.total,requiere_cotizacion:p.requiere_cotizacion,sede_id:p.sede_id,monto:p.monto,moneda:p.moneda};
}
function anexarObservacion(anterior,nueva,max=16000){
 const s=[anterior,nueva].filter(Boolean).join('\n');
 exigir([...s].length<=max,409,'El historial de observaciones alcanzó su límite; requiere revisión.');
 return s;
}

// Defensa adicional; no reemplaza la autorización del registrador principal.
router.use((req,res,next)=>{
 res.set('Cache-Control','no-store');
 if(!req.comercial||req.comercial.ruta!=='/comercial-ventas'||!['SADM','ADM'].includes(req.comercial.codigoRol))
  return R.fallo(res,403,'Acceso a Ventas no autorizado.');
 if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
  const origen=process.env.TIENDA_ORIGEN_ADMIN;
  if(!origen||req.get('origin')!==origen) return R.fallo(res,403,'Origen administrativo no autorizado.');
  if(!req.is('application/json'))return R.fallo(res,415,'La operación requiere JSON.');
 }
 return next();
});
router.use(express.json({limit:'1mb',strict:true}));

// ============================================================
// LECTURAS: pedidos, cotizaciones, pagos, ficha y opciones.
// ============================================================
async function pedido(c,n,bloquear=false){
 return fila(c,`SELECT ${PEDIDO_CAMPOS} FROM tienda_pedidos p WHERE p.id=?${bloquear?' FOR UPDATE':''}`,[n],'Pedido no encontrado.');
}
async function cotizacion(c,n,bloquear=false){
 return fila(c,`SELECT ${COT_CAMPOS} FROM tienda_cotizaciones c WHERE c.id=?${bloquear?' FOR UPDATE':''}`,[n],'Cotización no encontrada.');
}
async function detallePedido(c,n,bloquear=false){
 const [a]=await c.execute(`SELECT ${LINEA},requiere_cotizacion FROM tienda_pedidos_detalle WHERE pedido_id=? ORDER BY id LIMIT ${MAX_LINEAS+1}${bloquear?' FOR UPDATE':''}`,[n]);
 exigir(a.length<=MAX_LINEAS,409,'Demasiadas líneas. Requiere revisión.');return a;
}
async function detalleCot(c,n,bloquear=false){
 const [a]=await c.execute(`SELECT ${LINEA},pedido_detalle_id,observacion FROM tienda_cotizaciones_detalle WHERE cotizacion_id=? ORDER BY id LIMIT ${MAX_LINEAS+1}${bloquear?' FOR UPDATE':''}`,[n]);
 exigir(a.length<=MAX_LINEAS,409,'Demasiadas líneas. Requiere revisión.');return a;
}
async function conceptos(c,clase,n,bloquear=false){
 const tabla=TABLAS_IMPUESTOS[clase],col=clase==='PEDIDO'?'pedido_id':'cotizacion_id';
 const [r]=await c.execute(`SELECT ${IMPUESTO} FROM ${tabla} WHERE ${col}=? ORDER BY id LIMIT 501${bloquear?' FOR UPDATE':''}`,[n]);
 exigir(r.length<=500,409,'Liquidación tributaria demasiado extensa.');return r;
}
async function datosPedido(c,n,bloquear=false){
 const p=await pedido(c,n,bloquear),d=await detallePedido(c,n,bloquear),i=await conceptos(c,'PEDIDO',n,bloquear);
 return {p,d,i,version_control:hash(p,d,i)};
}
async function datosCot(c,n,bloquear=false){
 const q=await cotizacion(c,n,bloquear),d=await detalleCot(c,n,bloquear),i=await conceptos(c,'COTIZACION',n,bloquear);
 return {q,d,i,version_control:hash(q,d,i)};
}
function estadoEfectivo(q,ahora){return q.estado==='ENVIADA'&&q.vence_at&&q.vence_at<=ahora?'VENCIDA':q.estado;}
async function reloj(c){const [[r]]=await c.execute(`SELECT ${dt('NOW()','ahora')},DATE_FORMAT(CURDATE(),'%Y-%m-%d') AS hoy`);return r;}

function listado(clase){
 const esPago=clase==='PAGO',esCot=clase==='COTIZACION';
 const alias=esPago?'g':esCot?'c':'p',ESTADOS=esPago?PAGOS:esCot?COTIZACIONES:PEDIDOS;
 const from=esPago?' FROM tienda_pagos g JOIN tienda_pedidos p ON p.id=g.pedido_id':esCot?' FROM tienda_cotizaciones c':' FROM tienda_pedidos p';
 const campos=esPago?PAGO_CAMPOS:esCot?COT_LISTA:PEDIDO_LISTA;
 return R.asincrono(async(req,res)=>{
  V.camposPermitidos(req.query,['pagina','limite','buscar','estado','desde','hasta',...(esPago?['pedido_id','metodo']:esCot?['pedido_id','cliente_id']:['cliente_id','sede_id'])]);
  const {pagina,limite,offset}=V.paginacion(req.query);
  const est=V.opcion(req.query.estado,'estado',ESTADOS,{opcional:true});
  const buscar=V.texto(req.query.buscar,'buscar',{max:150,opcional:true});
  const {desde,hasta}=V.rangoFechas(req.query.desde,req.query.hasta);
  const w=[],p=[];
  if(est){w.push(esCot?"(CASE WHEN c.estado='ENVIADA' AND c.vence_at<=NOW() THEN 'VENCIDA' ELSE c.estado END)=?":alias+'.estado=?');p.push(est);}
  if(buscar){
   w.push(esPago?'(LOCATE(?,p.numero)>0 OR LOCATE(?,p.nombre_cliente)>0 OR LOCATE(?,g.referencia)>0)':`(LOCATE(?,${alias}.numero)>0 OR LOCATE(?,${alias}.nombre_cliente)>0 OR LOCATE(?,${alias}.correo_cliente)>0)`);
   p.push(buscar,buscar,buscar);
  }
  for(const k of esPago?['pedido_id']:esCot?['pedido_id','cliente_id']:['cliente_id','sede_id']){
   const v=V.id(req.query[k],k,true);if(v!==null){w.push(alias+'.'+k+'=?');p.push(v);}
  }
  if(esPago){const m=V.texto(req.query.metodo,'metodo',{max:50,opcional:true});if(m){w.push('g.metodo=?');p.push(m);}}
  if(desde){w.push(alias+'.created_at>=?');p.push(desde);}
  if(hasta){w.push(alias+'.created_at<=?');p.push(hasta+' 23:59:59.999999');}
  const where=w.length?' WHERE '+w.join(' AND '):'';
  const d=await tx(req,async c=>{
   const [[n]]=await c.execute('SELECT COUNT(*) total'+from+where,p);
   const [registros]=await c.execute('SELECT '+campos+from+where+` ORDER BY ${alias}.created_at DESC,${alias}.id DESC LIMIT ? OFFSET ?`,[...p,String(limite),String(offset)]);
   return {registros,total:Number(n.total)};
  });return R.paginado(res,d.registros,d.total,pagina,limite);
 });
}
router.get('/pedidos',listado('PEDIDO'));
router.get('/cotizaciones',listado('COTIZACION'));
router.get('/pagos',listado('PAGO'));

router.get('/opciones',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const d=await tx(req,async c=>{
  const [sedes]=await c.execute('SELECT id,nombre,ciudad,activo FROM sedes ORDER BY nombre,id');
  const [metodos]=await c.execute('SELECT DISTINCT metodo FROM tienda_pagos ORDER BY metodo LIMIT 100');
  const [tarifas]=await c.execute('SELECT i.codigo,i.efecto,COUNT(t.id) AS tarifas_activas FROM tienda_impuestos i LEFT JOIN tienda_impuestos_tarifas t ON t.impuesto_id=i.id AND t.activo=1 AND t.vigencia_inicio<=CURDATE() AND (t.vigencia_fin IS NULL OR t.vigencia_fin>=CURDATE()) WHERE i.activo=1 GROUP BY i.id,i.codigo,i.efecto ORDER BY i.codigo');
  return {sedes,metodos_historicos:metodos.map(x=>x.metodo),tarifas,moneda:'COP',estados_pedido:PEDIDOS,estados_cotizacion:COTIZACIONES,estados_pago:PAGOS,
   modalidades_entrega:['RECOGIDA','DOMICILIO'],notificaciones_habilitadas:process.env.TIENDA_NOTIFICACIONES_HABILITADAS==='true'&&process.env.TIENDA_ENVIO_COTIZACIONES_HABILITADO==='true',
   compra_directa_automatica:false,fecha:await reloj(c)};
 });return R.exito(res,d);
}));
router.get('/resumen',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const d=await tx(req,async c=>{
  const [pedidos]=await c.execute('SELECT estado,COUNT(*) cantidad FROM tienda_pedidos GROUP BY estado');
  const [cotizaciones]=await c.execute("SELECT CASE WHEN estado='ENVIADA' AND vence_at<=NOW() THEN 'VENCIDA' ELSE estado END estado_efectivo,COUNT(*) cantidad FROM tienda_cotizaciones GROUP BY estado_efectivo");
  const [pagos]=await c.execute('SELECT estado,moneda,COUNT(*) cantidad,SUM(monto) monto FROM tienda_pagos GROUP BY estado,moneda');
  return {pedidos,cotizaciones,pagos,fecha:await reloj(c),nota:'Montos por estado y moneda; no representan ventas ni ingresos conciliados.'};
 });return R.exito(res,d);
}));

// ============================================================
// LIQUIDACIÓN HISTÓRICA: jamás recalcular un precio emitido con
// tarifas nuevas. Comprobar las sumas y el neto exacto.
// ============================================================
function verificarLiquidacion(p,d,i){
 exigir(p.total!=null&&p.costo_envio!=null&&p.subtotal!=null&&p.impuesto!=null&&d.length>0,409,'La liquidación aún está pendiente.');
 comprobarMoneda(p);
 let s=0n,des=0n,ivaLineas=0n;
 for(const l of d){
  tipoArticulo(l);
  exigir(l.precio_unitario!=null&&l.subtotal!=null&&l.impuesto!=null&&l.total!=null&&l.incluye_iva!=null&&l.porcentaje_iva!=null,409,'Hay líneas sin valorar.');
  exigir([0,1,'0','1',false,true].includes(l.incluye_iva),409,'Indicador histórico de IVA inválido.');
  exigir(!activo(l.requiere_cotizacion),409,'Hay líneas pendientes de cotización.');
  const a=dinero(l.subtotal),b=dinero(l.descuento),t=dinero(l.impuesto);
  exigir(b<=a&&dinero(l.total)===a-b+t,409,'Hay una línea con totales inconsistentes.');
  const calculada=calcularLinea(l,l.precio_unitario,l.descuento,V.porcentaje(l.porcentaje_iva),activo(l.incluye_iva));
  exigir(['subtotal','impuesto','total'].every(k=>dinero(l[k])===dinero(calculada[k])),409,'El importe histórico de una línea no concilia.');
  s+=a;des+=b;ivaLineas+=t;
 }
 exigir(s===dinero(p.subtotal)&&des===dinero(p.descuento),409,'Detalle y cabecera no concilian.');
 exigir(i.length>0,409,'No se ha registrado la liquidación tributaria.');
 // El servicio aplica aritmética decimal exacta y exige los tres conceptos.
 const vistos=new Set();for(const r of i){
  exigir(Object.hasOwn(CONCEPTOS,r.codigo)&&CONCEPTOS[r.codigo]===r.efecto,409,'Concepto tributario incompatible.');
  const k=r.codigo+'\0'+r.alcance;exigir(!vistos.has(k),409,'Concepto tributario duplicado.');vistos.add(k);
  if(r.decision==='NO_APLICA')exigir(dinero(r.monto)===0n&&dinero(r.base_calculo)===0n&&r.tarifa_id==null&&
   V.decimal(r.tarifa,'tarifa',{precision:9,escala:6})==='0.000000'&&r.escala===(r.codigo==='RETEICA'?'POR_MIL':'PORCENTAJE'),
   409,'Decisión tributaria histórica incompatible.');
 }
 let liquidada;
 try{
  liquidada=Fiscal.liquidar({subtotal:p.subtotal,descuento:p.descuento,costo_envio:p.costo_envio,conceptos:i});
 }catch{error(409,'La liquidación tributaria no concilia. Requiere revisión.','LIQUIDACION_INCOMPATIBLE');}
 exigir(liquidada.conceptos.length===i.length&&liquidada.conceptos.every((x,k)=>dinero(x.monto)===dinero(i[k].monto)),409,'Montos tributarios históricos inconsistentes.');
 exigir(dinero(liquidada.total)===dinero(p.total)&&dinero(liquidada.impuesto)===dinero(p.impuesto)&&ivaLineas<=dinero(p.impuesto),409,'El total de venta no concilia.');
 const envio=dinero(p.costo_envio),ivaEnvio=i.filter(x=>x.codigo==='IVA'&&x.alcance.startsWith('ENVIO | '));
 exigir(envio===0n?ivaEnvio.length===0:ivaEnvio.length===1,409,'El tratamiento tributario del envío no está documentado.');
 exigir(ivaLineas+ivaEnvio.reduce((a,x)=>a+dinero(x.monto),0n)===dinero(p.impuesto),409,'El IVA del detalle y del envío no concilia.');
 if(ivaEnvio.length&&ivaEnvio[0].decision==='APLICA')exigir(dinero(ivaEnvio[0].base_calculo)===envio,409,'La base de IVA del envío no concilia.');
 return {estado:'REGISTRADA',...liquidada,iva:liquidada.impuesto,total_venta:liquidada.total,conceptos:i};
}
function liquidacionLectura(p,d,i){
 try{return verificarLiquidacion(p,d,i);}
 catch(e){if(!(e instanceof R.ErrorComercial)&&!(e instanceof V.ErrorValidacion))throw e;return {estado:'PENDIENTE_REVISION',motivo:e.message,conceptos:i,total_venta:p.total,neto_recibir:null,retenciones:null};}
}
async function pagosPedido(c,n,bloquear=false){
 const [a]=await c.execute(`SELECT id,pedido_id,idempotencia,metodo,referencia,moneda,monto,estado,${dt('fecha_pago')},gasto_diario_id FROM tienda_pagos WHERE pedido_id=? ORDER BY id LIMIT 1001${bloquear?' FOR UPDATE':''}`,[n]);
 exigir(a.length<=1000,409,'Demasiados pagos asociados. Requiere conciliación.');return a;
}
async function devolucionesPedido(c,n,bloquear=false){
 const [a]=await c.execute(`SELECT id,tipo,estado,pago_id,moneda,monto_reembolso,cantidad,gasto_diario_id FROM tienda_devoluciones WHERE pedido_id=? ORDER BY id LIMIT 1001${bloquear?' FOR UPDATE':''}`,[n]);
 exigir(a.length<=1000,409,'Demasiadas devoluciones asociadas. Requiere conciliación.');return a;
}
function saldoPedido(p,liquidacion,pagos,devoluciones){
 let recibido=0n,pendiente=0n,reembolsado=0n;
 for(const f of pagos){
  exigir(f.moneda===p.moneda,409,'Hay pagos con moneda incompatible.');
  if(f.estado==='VERIFICADO')recibido+=dinero(f.monto);
  if(f.estado==='PENDIENTE')pendiente+=dinero(f.monto);
 }
 for(const f of devoluciones){
  if(f.tipo==='REEMBOLSO'&&f.estado==='COMPLETADA'){
   exigir(f.moneda===p.moneda,409,'Hay reembolsos con moneda incompatible.');
   reembolsado+=dinero(f.monto_reembolso);
  }
 }
 exigir(reembolsado<=recibido,409,'Reembolsos superiores a pagos verificados.');
 const neto=liquidacion.estado==='REGISTRADA'?dinero(liquidacion.neto_recibir):null;
 const aplicado=recibido-reembolsado;
 return {pagos_verificados:formato(recibido),pagos_pendientes:formato(pendiente),reembolsos:formato(reembolsado),
  recibido_neto:formato(aplicado),neto_por_pagar:neto===null?null:formato(neto),
  saldo_pendiente:neto===null?null:formato(neto>aplicado?neto-aplicado:0n),
  excedente:neto===null?null:formato(aplicado>neto?aplicado-neto:0n),
  saldo_para_registrar:neto===null?null:formato(neto>aplicado+pendiente?neto-aplicado-pendiente:0n)};
}
async function fichaPedido(c,n){
 const {p,d,i,version_control}=await datosPedido(c,n);
 const liq=liquidacionLectura(p,d,i);
 const pagos=await pagosPedido(c,n),devoluciones=await devolucionesPedido(c,n);
 const [historial]=await c.execute(`SELECT id,estado_anterior,estado_nuevo,actor,usuario_id,observacion,${dt('created_at')} FROM tienda_pedidos_estados WHERE pedido_id=? ORDER BY id DESC LIMIT 200`,[n]);
 const [cotizaciones]=await c.execute(`SELECT id,numero,version,estado,total,${dt('vence_at')} FROM tienda_cotizaciones WHERE pedido_id=? ORDER BY id DESC LIMIT 200`,[n]);
 const [entregas]=await c.execute(`SELECT id,estado,modalidad,sede_id,transportadora,guia,${dt('fecha_despacho')},${dt('fecha_entrega')},${dt('fecha_programada')} FROM tienda_entregas WHERE pedido_id=?`,[n]);
 const [cancelaciones]=await c.execute('SELECT id,estado,actor,motivo FROM tienda_cancelaciones WHERE pedido_id=? ORDER BY id DESC LIMIT 200',[n]);
 const [inventario]=await c.execute(`SELECT m.id,m.tipo,m.cantidad,m.inventario_id,m.pedido_detalle_id,${dt('m.created_at')} FROM tienda_inventario_movimientos m JOIN tienda_pedidos_detalle d ON d.id=m.pedido_detalle_id WHERE d.pedido_id=? ORDER BY m.id DESC LIMIT 500`,[n]);
 return {pedido:limpiarPedido(p),detalle:d,version_control,liquidacion:liq,saldo:saldoPedido(p,liq,pagos,devoluciones),
  pagos:pagos.map(({idempotencia,...f})=>f),devoluciones,historial,cotizaciones,entregas,cancelaciones,inventario};
}
router.get('/pedidos/:id',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);return R.exito(res,await tx(req,c=>fichaPedido(c,V.id(req.params.id))));
}));
router.get('/cotizaciones/:id',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const d=await tx(req,async c=>{
  const {q,d,i,version_control}=await datosCot(c,V.id(req.params.id));
  const [versiones]=await c.execute(`SELECT id,numero,version,estado,total,${dt('enviada_at')},${dt('vence_at')} FROM tienda_cotizaciones WHERE solicitud_uuid=? ORDER BY version DESC LIMIT 200`,[q.solicitud_uuid]);
  const [notificaciones]=await c.execute(`SELECT id,estado,intentos,max_intentos,${dt('fecha_envio')} FROM tienda_notificaciones WHERE cotizacion_id=? AND tipo='COTIZACION_EMITIDA' ORDER BY id DESC LIMIT 10`,[q.id]);
  const {autorizacion_id,solicitud_uuid,...visible}=q;
  return {cotizacion:{...visible,estado_efectivo:estadoEfectivo(q,(await reloj(c)).ahora)},detalle:d,liquidacion:liquidacionLectura(q,d,i),versiones,notificaciones,version_control};
 });return R.exito(res,d);
}));
router.get('/pagos/:id',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const d=await tx(req,async c=>{
  const g=await fila(c,`SELECT ${PAGO_CAMPOS} FROM tienda_pagos g JOIN tienda_pedidos p ON p.id=g.pedido_id WHERE g.id=?`,[V.id(req.params.id)],'Pago no encontrado.');
  const f=await fichaPedido(c,g.pedido_id);return {pago:g,pedido:f.pedido,saldo:f.saldo,liquidacion:f.liquidacion,version_control:hash(g)};
 });return R.exito(res,d);
}));
router.get('/pedidos/:id/comprobante',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const f=await tx(req,c=>fichaPedido(c,V.id(req.params.id)));
 const pdf=await require('../../servicios/pdf.service').generarComprobantePedido(f.pedido,f.detalle,f.liquidacion);
 exigir(Buffer.isBuffer(pdf)&&pdf.length>0,503,'No se pudo generar el documento.');
 return res.type('application/pdf').attachment('pedido-'+f.pedido.id+'.pdf').send(pdf);
}));
router.get('/cotizaciones/:id/pdf',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const f=await tx(req,async c=>{
  const {q,d,i}=await datosCot(c,V.id(req.params.id));
  exigir(q.enviada_at&&q.vence_at&&!['SOLICITADA','BORRADOR'].includes(q.estado),409,'Emite la cotización antes de descargar el documento oficial.');
  return {q,d,liq:verificarLiquidacion(q,d,i)};
 });
 const documento={...f.q,observaciones:f.q.observaciones?.split(SEPARADOR_RESOLUCION)[0]??null};
 const pdf=await require('../../servicios/pdf.service').generarCotizacion(documento,f.d,f.liq);
 exigir(Buffer.isBuffer(pdf)&&pdf.length>0,503,'No se pudo generar el documento.');
 return res.type('application/pdf').attachment('cotizacion-'+f.q.id+'-v'+f.q.version+'.pdf').send(pdf);
}));

// ============================================================
// CONTROLES DE IDENTIDAD, COTIZACIONES Y TRANSICIONES.
// Orden de bloqueos: pedido → solicitud raíz → cotización → detalle.
// ============================================================
async function validarTitular(c,p){
 const r=await fila(c,`SELECT cl.id,cl.activo,cl.correo,a.aceptado,a.fecha_revocacion,a.cliente_id
 FROM tienda_clientes cl JOIN tienda_autorizaciones_datos a ON a.cliente_id=cl.id WHERE cl.id=? AND a.id=? FOR UPDATE`,[p.cliente_id,p.autorizacion_id],'Autorización del cliente no encontrada.');
 exigir(activo(r.activo)&&activo(r.aceptado)&&!r.fecha_revocacion&&igual(r.cliente_id,p.cliente_id)&&
  String(r.correo).trim().toLowerCase()===String(p.correo_cliente).trim().toLowerCase(),409,'Cliente o autorización no habilitados.');
 if(p.verificacion_id!=null){
  const v=await fila(c,'SELECT correo,finalidad,estado,cliente_id FROM tienda_verificaciones WHERE id=? FOR UPDATE',[p.verificacion_id],'Verificación no encontrada.');
  exigir(v.finalidad==='PEDIDO'&&v.estado==='CONSUMIDA'&&String(v.correo).trim().toLowerCase()===String(p.correo_cliente).trim().toLowerCase()&&
   (v.cliente_id==null||igual(v.cliente_id,p.cliente_id)),409,'Verificación original incompatible.');
 }
}
async function sinCancelacion(c,n){
 const [r]=await c.execute("SELECT id FROM tienda_cancelaciones WHERE pedido_id=? AND estado IN ('SOLICITADA','APROBADA') FOR UPDATE",[n]);
 exigir(!r.length,409,'Existe una cancelación en revisión o aprobada.','CANCELACION_PENDIENTE');
}
async function sinOperacionesFinancieras(c,n){
 const p=await pagosPedido(c,n,true),d=await devolucionesPedido(c,n,true);
 exigir(!p.some(x=>['PENDIENTE','VERIFICADO'].includes(x.estado))&&!d.some(x=>!['RECHAZADA','CANCELADA'].includes(x.estado)),409,'Hay operaciones financieras o devoluciones que requieren conciliación.');
}
async function sinInventario(comp,n){
 const [r]=await comp.execute(`SELECT m.id FROM tienda_inventario_movimientos m JOIN tienda_pedidos_detalle d ON d.id=m.pedido_detalle_id
 WHERE d.pedido_id=? AND m.tipo IN ('RESERVA','LIBERACION','DESPACHO','DEVOLUCION') LIMIT 1 FOR UPDATE`,[n]);
 exigir(!r.length,409,'El pedido tiene movimientos de inventario. Requiere conciliación.');
}
async function cambiarPedido(req,c,p,estado,observacion){
 exigir(PEDIDOS.includes(estado)&&p.estado!==estado,409,'Transición de pedido inválida.');
 const [r]=await c.execute('UPDATE tienda_pedidos SET estado=?,actualizado_por=? WHERE id=? AND estado=?',[estado,usuario(req),p.id,p.estado]);
 exigir(r.affectedRows===1,409,'El pedido cambió.');
 await c.execute("INSERT INTO tienda_pedidos_estados (pedido_id,estado_anterior,estado_nuevo,actor,usuario_id,observacion) VALUES (?,?,?,'ADMINISTRADOR',?,?)",[p.id,p.estado,estado,usuario(req),observacion]);
 await auditoria(req,c,'PEDIDO','CAMBIAR_ESTADO',p.id,{estado:p.estado},{estado});
}
async function bloquearCot(req,c,n){
 // No bloquear primero la cotización: todas las operaciones ligadas al pedido toman
 // su cabecera antes que la raíz de versiones.
 const meta=await fila(c,'SELECT pedido_id,solicitud_uuid FROM tienda_cotizaciones WHERE id=?',[n],'Cotización no encontrada.');
 const p=meta.pedido_id==null?null:await pedido(c,meta.pedido_id,true);
 const raiz=await fila(c,'SELECT id FROM tienda_cotizaciones WHERE solicitud_uuid=? AND version=1 FOR UPDATE',[meta.solicitud_uuid],'Solicitud de cotización inconsistente.');
 const [versiones]=await c.execute('SELECT id,version,estado,pedido_id FROM tienda_cotizaciones WHERE solicitud_uuid=? ORDER BY version DESC LIMIT 201 FOR UPDATE',[meta.solicitud_uuid]);
 exigir(versiones.length&&versiones.length<=200&&versiones.some(x=>igual(x.id,raiz.id)),409,'Versiones de cotización inconsistentes.');
 const f=await datosCot(c,n,true);
 exigir(f.q.solicitud_uuid===meta.solicitud_uuid&&igual(f.q.pedido_id,meta.pedido_id),409,'La solicitud cambió.');
 if(p)exigir(igual(f.q.cliente_id,p.cliente_id)&&igual(f.q.autorizacion_id,p.autorizacion_id)&&
  typeof f.q.correo_cliente==='string'&&typeof p.correo_cliente==='string'&&
  f.q.correo_cliente.trim().toLowerCase()===p.correo_cliente.trim().toLowerCase(),409,'Cotización ajena al titular del pedido.');
 return {...f,p,versiones};
}
function ultima(f){
 exigir(igual(f.q.id,f.versiones[0]?.id)&&!f.versiones.some(v=>v.estado==='ACEPTADA'&&!igual(v.id,f.q.id)),409,'Solo puede operarse sobre la última versión no sustituida.');
}
async function cancelarNotificacionPendiente(c,n){
 const [r]=await c.execute("SELECT id,estado FROM tienda_notificaciones WHERE cotizacion_id=? AND tipo='COTIZACION_EMITIDA' FOR UPDATE",[n]);
 exigir(!r.some(x=>x.estado==='PROCESANDO'),409,'El correo está siendo procesado; consulta su resultado antes de modificar la oferta.');
 await c.execute("UPDATE tienda_notificaciones SET estado='CANCELADA',proximo_intento=NULL,bloqueo_token=NULL,bloqueo_hasta=NULL WHERE cotizacion_id=? AND tipo='COTIZACION_EMITIDA' AND estado='PENDIENTE'",[n]);
}
async function insertarLineasCot(c,doc,lineas,desdePedido){
 for(const l of lineas){
  tipoArticulo(l);const origen=desdePedido?l.id:l.pedido_detalle_id;
  await c.execute(`INSERT INTO tienda_cotizaciones_detalle
   (cotizacion_id,pedido_detalle_id,producto_id,material_id,variante_id,precio_id,codigo,nombre,descripcion,unidad,cantidad,modalidad,cantidad_base,precio_unitario,incluye_iva,porcentaje_iva,descuento,observacion)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[doc,origen,l.producto_id,l.material_id,l.variante_id,l.precio_id,l.codigo,l.nombre,l.descripcion,l.unidad,l.cantidad,l.modalidad,l.cantidad_base,l.precio_unitario,l.incluye_iva,l.porcentaje_iva,'0.00',l.observacion??null]);
 }
}
router.post('/pedidos/:id/cotizaciones',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','observaciones']);
 const obs=texto(b.observaciones,'observaciones',1000,true);
 exigir(!obs?.includes(SEPARADOR_RESOLUCION.trim()),400,'Observación no permitida.');
 const n=V.id(req.params.id),d=await tx(req,async c=>{
  const f=await datosPedido(c,n,true),p=f.p;verificarVersion(b.version_control,f.version_control);
  exigir(PREVIOS.includes(p.estado),409,'El pedido no puede cotizarse en su estado actual.');
  comprobarMoneda(p);await validarTitular(c,p);await sinCancelacion(c,n);await sinOperacionesFinancieras(c,n);await sinInventario(c,n);
  exigir(f.d.length>0,409,'Pedido sin artículos.');
  exigir(!f.i.length,409,'El pedido ya tiene una liquidación tributaria histórica. Requiere conciliación antes de volver a cotizar.');
  const [prev]=await c.execute('SELECT id,estado FROM tienda_cotizaciones WHERE pedido_id=? ORDER BY id FOR UPDATE',[n]);
  exigir(!prev.length,409,'El pedido ya tiene una solicitud de cotización. Utiliza la revisión de versiones.');
  const numero=numeroCotizacion(),solicitud=randomUUID();
  const [r]=await c.execute(`INSERT INTO tienda_cotizaciones
   (numero,solicitud_uuid,version,cliente_id,pedido_id,autorizacion_id,estado,nombre_cliente,correo_cliente,telefono_cliente,moneda,observaciones,creado_por,actualizado_por)
   VALUES (?,?,1,?,?,?,'BORRADOR',?,?,?,?,?,?,?)`,
   [numero,solicitud,p.cliente_id,n,p.autorizacion_id,p.nombre_cliente,p.correo_cliente,p.telefono_cliente,p.moneda,obs,usuario(req),usuario(req)]);
  await insertarLineasCot(c,r.insertId,f.d,true);
  if(p.estado!=='EN_COTIZACION')await cambiarPedido(req,c,p,'EN_COTIZACION','Creación de borrador de cotización.');
  await auditoria(req,c,'COTIZACION','CREAR',r.insertId,null,{estado:'BORRADOR',version:1});
  return {id:r.insertId,numero,version:1,estado:'BORRADOR'};
 });return R.creado(res,d,'Borrador de cotización creado.');
}));
router.post('/cotizaciones/:id/versiones',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','motivo']);
 const razon=motivo(b.motivo),n=V.id(req.params.id);
 const d=await tx(req,async c=>{
  const f=await bloquearCot(req,c,n),q=f.q;ultima(f);exigirPedidoVinculado(f);verificarVersion(b.version_control,f.version_control);
  exigir(['ENVIADA','VENCIDA','RECHAZADA','CANCELADA'].includes(q.estado),409,'Solo se puede revisar una oferta cerrada o emitida que no haya sido aceptada.');
  if(f.p){exigir(PREVIOS.includes(f.p.estado),409,'El pedido no admite una nueva versión.');await sinCancelacion(c,f.p.id);await sinOperacionesFinancieras(c,f.p.id);await sinInventario(c,f.p.id);}
  await validarTitular(c,f.p??q);await cancelarNotificacionPendiente(c,n);
  const nueva=V.entero(Number(q.version)+1,'version',{min:2,max:200}),numero=numeroCotizacion();
  const [r]=await c.execute(`INSERT INTO tienda_cotizaciones
   (numero,solicitud_uuid,version,cotizacion_anterior_id,cliente_id,pedido_id,autorizacion_id,estado,nombre_cliente,correo_cliente,telefono_cliente,moneda,condiciones,observaciones,creado_por,actualizado_por)
   VALUES (?,?,?,?,?,?,?,'BORRADOR',?,?,?,?,?,?,?,?)`,
   [numero,q.solicitud_uuid,nueva,n,q.cliente_id,q.pedido_id,q.autorizacion_id,q.nombre_cliente,q.correo_cliente,q.telefono_cliente,q.moneda,q.condiciones,'Motivo de nueva versión: '+razon,usuario(req),usuario(req)]);
  await insertarLineasCot(c,r.insertId,f.d,false);
  await c.execute("UPDATE tienda_cotizaciones SET estado='SUSTITUIDA',actualizado_por=? WHERE id=?",[usuario(req),n]);
  await auditoria(req,c,'COTIZACION','CAMBIAR_ESTADO',n,{estado:q.estado,version:q.version},{estado:'SUSTITUIDA',version:q.version});
  await auditoria(req,c,'COTIZACION','CREAR',r.insertId,null,{estado:'BORRADOR',version:nueva});
  if(f.p&&f.p.estado!=='EN_COTIZACION')await cambiarPedido(req,c,f.p,'EN_COTIZACION','Nueva versión de cotización.');
  return {id:r.insertId,numero,version:nueva,estado:'BORRADOR'};
 });return R.creado(res,d,'Nueva versión creada. La oferta anterior se conservó.');
}));

// ============================================================
// VALORACIÓN DE BORRADORES. Tasas desde condiciones autorizadas.
// Los descuentos y el envío son importes antes de IVA.
// ============================================================
async function condicionesFiscales(c,cliente){
 const [r]=await c.execute(`SELECT x.id AS condicion_id,x.decision,x.alcance,x.justificacion,x.validado_por,x.validado_at,
 i.id impuesto_id,i.codigo,i.efecto,i.activo impuesto_activo,x.tarifa_id,
 t.impuesto_id tarifa_impuesto_id,t.tarifa,t.escala,t.base_minima,t.activo tarifa_activa,
 (t.vigencia_inicio<=CURDATE() AND (t.vigencia_fin IS NULL OR t.vigencia_fin>=CURDATE())) tarifa_vigente
 FROM tienda_clientes_impuestos x JOIN tienda_impuestos i ON i.id=x.impuesto_id
 LEFT JOIN tienda_impuestos_tarifas t ON t.id=x.tarifa_id
 WHERE x.cliente_id=? AND x.vigente_desde<=CURDATE() AND (x.vigente_hasta IS NULL OR x.vigente_hasta>=CURDATE())
 ORDER BY x.impuesto_id,x.id FOR UPDATE`,[cliente]);
 const out={};
 for(const codigo of Object.keys(CONCEPTOS)){
  const a=r.filter(x=>x.codigo===codigo);
  exigir(a.length===1,422,codigo+': falta una condición tributaria única y vigente del cliente.','CONDICION_TRIBUTARIA');
  const x=a[0];exigir(activo(x.impuesto_activo)&&x.efecto===CONCEPTOS[codigo]&&['APLICA','NO_APLICA'].includes(x.decision)
   &&x.validado_por&&x.validado_at&&x.justificacion?.trim()&&x.alcance?.trim(),422,codigo+': condición tributaria pendiente o no validada.');
  if(x.decision==='APLICA')exigir(x.tarifa_id&&activo(x.tarifa_activa)&&activo(x.tarifa_vigente)&&igual(x.tarifa_impuesto_id,x.impuesto_id)
    &&x.escala===(codigo==='RETEICA'?'POR_MIL':'PORCENTAJE'),422,codigo+': tarifa no vigente o incompatible.');
  out[codigo]=x;
 }return out;
}
function tasaIVA(x){
 if(x.decision==='NO_APLICA')return '0.00';
 const s=String(x.tarifa);exigir(/^\d{1,3}(?:\.\d{1,6})?$/.test(s),422,'Tarifa IVA inválida.');
 const [a,b='']=s.split('.');
 exigir(!/[1-9]/.test(b.slice(2)),422,'La precisión del IVA no cabe en el detalle de venta.');
 return V.porcentaje(a+'.'+b.slice(0,2).padEnd(2,'0'),'IVA');
}
function concepto(x,base,alcance,decision=x.decision,justificacion=x.justificacion){
 const aplica=decision==='APLICA';
 if(aplica&&x.base_minima!=null)exigir(dinero(base)>=dinero(x.base_minima),422,x.codigo+': base inferior a la mínima registrada; revisa la condición tributaria.');
 return {impuesto_id:x.impuesto_id,tarifa_id:aplica?x.tarifa_id:null,codigo:x.codigo,efecto:x.efecto,decision,
  alcance:V.texto(alcance,'alcance',{max:500,multilinea:true}),justificacion:V.texto(justificacion,'justificacion',{max:1000,multilinea:true}),
  base_calculo:aplica?base:'0.00',tarifa:aplica?String(x.tarifa):'0',escala:x.codigo==='RETEICA'?'POR_MIL':'PORCENTAJE'};
}
async function catalogoPrecio(c,l,r,iva){
 const tipo=tipoArticulo(l);
 const p=await fila(c,`SELECT id,producto_id,material_id,variante_id,tipo_precio,modalidad,cantidad_base,unidad,precio,moneda,incluye_iva,porcentaje_iva,
 (activo=1 AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW())) vigente FROM tienda_precios_historial WHERE id=? FOR UPDATE`,[V.id(r.precio_id,'precio_id')],'Precio no encontrado.');
 exigir(tipoArticulo(p).tipo===tipo.tipo&&igual(p[tipo.col],tipo.id)&&p.tipo_precio==='VENTA'&&p.moneda==='COP'&&p.unidad===l.unidad
  &&p.modalidad===l.modalidad&&unidades(p.cantidad_base)===unidades(l.cantidad_base)&&activo(p.vigente),422,'Precio incompatible con artículo, unidad, modalidad, cantidad base o vigencia.');
 if(p.incluye_iva!=null)exigir(activo(p.incluye_iva)===r.incluye_iva,422,'La modalidad de IVA no coincide con el precio del catálogo.');
 if(p.porcentaje_iva!=null)exigir(V.porcentaje(p.porcentaje_iva)===iva,422,'El IVA del precio no coincide con la condición validada.');
 if(r.precio_unitario!=null)exigir(dinero(r.precio_unitario)===dinero(p.precio),422,'El importe del catálogo no puede sobrescribirse.');
 return {precio_id:p.id,precio_unitario:V.precio(p.precio)};
}
function calcularLinea(l,valor,descuento,iva,incluido){
 const q=unidades(l.cantidad),base=unidades(l.cantidad_base),tasa=dinero(iva),precio=dinero(valor);
 exigir(['UNITARIO','LOTE'].includes(l.modalidad),422,'Modalidad inválida.');
 if(l.modalidad==='UNITARIO')exigir(base===1000n,422,'La base unitaria debe ser 1.000.');
 else exigir(q%base===0n,422,'Los lotes y remanentes deben estar separados en líneas.');
 if(l.unidad.toUpperCase()==='UND')exigir(q%1000n===0n,422,'Una unidad física no puede fraccionarse.');
 const bruto=redondear(precio*q,base),sub=incluido?bruto-redondear(bruto*tasa,10000n+tasa):bruto;
 const d=dinero(descuento,'descuento');exigir(d<=sub,422,'El descuento supera la base de la línea.');
 // El CHECK fiscal exige base * tarifa redondeada: no ocultar centavos.
 if(incluido)exigir(sub+redondear(sub*tasa,10000n)===bruto,422,'El precio con IVA incluido no concilia por redondeo. Utiliza un precio manual sin IVA.');
 const imp=redondear((sub-d)*tasa,10000n);
 return {subtotal:formato(sub),descuento:formato(d),impuesto:formato(imp),total:formato(sub-d+imp),base:formato(sub-d)};
}
function retencion(x,base,alcance,limite){
 if(x.decision==='NO_APLICA'){
  exigir(base==null||dinero(base)===0n,422,x.codigo+' no aplica según la condición vigente.');
  return concepto(x,'0.00',alcance);
 }
 exigir(base!=null,400,'Define la base de '+x.codigo+'.');
 const m=dinero(base,'base_'+x.codigo.toLowerCase());
 exigir(m>0n&&m<=limite,422,'Base de '+x.codigo+' fuera del importe de la operación.');
 return concepto(x,formato(m),alcance);
}
async function guardarConceptos(c,clase,n,lista,registradoPor){
 const tabla=TABLAS_IMPUESTOS[clase],col=clase==='PEDIDO'?'pedido_id':'cotizacion_id';
 for(const x of lista)await c.execute(`INSERT INTO ${tabla} (${col},impuesto_id,tarifa_id,codigo,efecto,decision,base_calculo,tarifa,escala,monto,alcance,justificacion,registrado_por)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,[n,x.impuesto_id,x.tarifa_id,x.codigo,x.efecto,x.decision,x.base_calculo,x.tarifa,x.escala,x.monto,x.alcance,x.justificacion,registradoPor]);
}
function exigirPedidoVinculado(f){
 exigir(f.p!==null,409,'La cotización independiente requiere integrar la verificación de su solicitud de origen antes de operar.');
}
router.get('/cotizaciones/:id/condiciones',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const r=await tx(req,async c=>{
  const q=await cotizacion(c,V.id(req.params.id)),condiciones=await Fiscal.consultarCondiciones(c,q.cliente_id,(await reloj(c)).hoy);
  return {cliente_id:q.cliente_id,requiere_revision:condiciones.requiere_revision,motivos:condiciones.motivos,
   condiciones:condiciones.condiciones.map(x=>({codigo:x.codigo,decision:x.decision,alcance:x.alcance,justificacion:x.justificacion,
    tarifa_id:x.tarifa_id,tarifa:x.tarifa,escala:x.escala,base_minima:x.base_minima,jurisdiccion:x.jurisdiccion}))};
 });return R.exito(res,r);
}));
router.get('/cotizaciones/:id/lineas/:linea/precios',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const n=V.id(req.params.id),lid=V.id(req.params.linea,'linea');
 const d=await tx(req,async c=>{
  const l=await fila(c,`SELECT ${LINEA} FROM tienda_cotizaciones_detalle WHERE cotizacion_id=? AND id=?`,[n,lid],'Línea no encontrada.');
  const a=tipoArticulo(l);
  const [precios]=await c.execute(`SELECT id,precio,moneda,modalidad,cantidad_base,unidad,incluye_iva,porcentaje_iva,${dt('fecha_inicio')},${dt('fecha_fin')}
   FROM tienda_precios_historial WHERE ${a.col}=? AND tipo_precio='VENTA' AND moneda='COP' AND modalidad=? AND cantidad_base=? AND unidad=?
   AND activo=1 AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW()) ORDER BY fecha_inicio DESC,id DESC LIMIT 100`,[a.id,l.modalidad,l.cantidad_base,l.unidad]);
  return {linea_id:lid,precios};
 });return R.exito(res,d);
}));
router.put('/cotizaciones/:id/liquidacion',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const b=V.camposPermitidos(req.body,['version_control','lineas','costo_envio','iva_envio','justificacion_envio','base_retefuente','base_reteica','condiciones','observaciones']);
 exigir(Array.isArray(b.lineas)&&b.lineas.length>0&&b.lineas.length<=MAX_LINEAS,400,'Selecciona todas las líneas de la cotización.');
 const costo=V.precio(b.costo_envio,'costo_envio'),envio=dinero(costo);
 const condiciones=texto(b.condiciones,'condiciones',16000,true),observaciones=texto(b.observaciones,'observaciones',16000,true);
 exigir(!observaciones?.includes(SEPARADOR_RESOLUCION.trim()),400,'Observación no permitida.');
 const lineas=new Map();
 for(const r of b.lineas){
  V.camposPermitidos(r,['id','precio_id','precio_unitario','incluye_iva','descuento','observacion']);
  const id=V.id(r.id,'linea_id');exigir(!lineas.has(id),400,'Línea duplicada.');
  const precio_id=V.id(r.precio_id,'precio_id',true),importe=V.precio(r.precio_unitario,'precio_unitario',{opcional:precio_id!=null}),obs=texto(r.observacion,'observacion',500,true);
  if(!precio_id)exigir(obs&&obs.length>=5,400,'Justifica el precio manual de cada línea.');
  lineas.set(id,{precio_id,precio_unitario:importe,incluye_iva:V.booleano(r.incluye_iva,'incluye_iva'),descuento:V.precio(r.descuento??'0','descuento'),observacion:obs});
 }
 const n=V.id(req.params.id),d=await tx(req,async c=>{
  const f=await bloquearCot(req,c,n),q=f.q;ultima(f);exigirPedidoVinculado(f);verificarVersion(b.version_control,f.version_control);
  exigir(['SOLICITADA','BORRADOR'].includes(q.estado)&&PREVIOS.includes(f.p.estado),409,'Solo se puede valorar una cotización sin emitir.');
  comprobarMoneda(q);await validarTitular(c,f.p);await sinCancelacion(c,f.p.id);await sinOperacionesFinancieras(c,f.p.id);await sinInventario(c,f.p.id);
  exigir(lineas.size===f.d.length&&f.d.every(l=>lineas.has(l.id)),400,'Debes valorar exactamente todas las líneas vigentes.');
  const fiscal=await condicionesFiscales(c,q.cliente_id),iva=tasaIVA(fiscal.IVA),filas=[],impuestos=[];
  exigir(fiscal.IVA.decision==='NO_APLICA'||fiscal.IVA.base_minima==null||dinero(fiscal.IVA.base_minima)===0n,422,'Una base mínima de IVA requiere revisión de alcance.');
  let suma=0n,descuentos=0n,ivaLineas=0n;
  for(const l of f.d){
   const r=lineas.get(l.id);
   if(fiscal.IVA.decision==='NO_APLICA')exigir(!r.incluye_iva,422,'El precio no puede incluir un IVA que no aplica.');
   const precio=r.precio_id?await catalogoPrecio(c,l,r,iva):{precio_id:null,precio_unitario:r.precio_unitario};
   const cal=calcularLinea(l,precio.precio_unitario,r.descuento,iva,r.incluye_iva);
   suma+=dinero(cal.subtotal);descuentos+=dinero(cal.descuento);ivaLineas+=dinero(cal.impuesto);
   impuestos.push(concepto(fiscal.IVA,cal.base,'LINEA:'+l.id+' | '+fiscal.IVA.alcance));
   filas.push({id:l.id,...precio,incluye_iva:Number(r.incluye_iva),porcentaje_iva:iva,subtotal:cal.subtotal,descuento:cal.descuento,impuesto:cal.impuesto,total:cal.total,observacion:r.observacion});
  }
  if(envio>0n){
   const decision=V.opcion(b.iva_envio,'iva_envio',['APLICA','NO_APLICA']);
   exigir(decision!=='APLICA'||fiscal.IVA.decision==='APLICA',422,'El envío no puede aplicar una tarifa de IVA no validada.');
   impuestos.push(concepto(fiscal.IVA,costo,'ENVIO | '+fiscal.IVA.alcance,decision,motivo(b.justificacion_envio,'justificacion_envio')));
  }
  const max=suma-descuentos+envio;
  impuestos.push(retencion(fiscal.RETEFUENTE,b.base_retefuente,'OPERACION | '+fiscal.RETEFUENTE.alcance,max));
  impuestos.push(retencion(fiscal.RETEICA,b.base_reteica,'OPERACION | '+fiscal.RETEICA.alcance,max));
  let liq;try{liq=Fiscal.liquidar({subtotal:formato(suma),descuento:formato(descuentos),costo_envio:costo,conceptos:impuestos});}
  catch{error(422,'No se pudo conciliar el cálculo tributario. Revisa bases, tarifas y retenciones.');}
  exigir(liq.conceptos.filter(x=>x.codigo==='IVA'&&x.alcance.startsWith('LINEA:')).reduce((a,x)=>a+dinero(x.monto),0n)===ivaLineas,422,'IVA de líneas incompatible.');
  for(const l of filas)await c.execute(`UPDATE tienda_cotizaciones_detalle SET precio_id=?,precio_unitario=?,incluye_iva=?,porcentaje_iva=?,subtotal=?,descuento=?,impuesto=?,total=?,observacion=? WHERE cotizacion_id=? AND id=?`,
   [l.precio_id,l.precio_unitario,l.incluye_iva,l.porcentaje_iva,l.subtotal,l.descuento,l.impuesto,l.total,l.observacion,n,l.id]);
  // Solo reemplazar la liquidación provisional de este borrador.
  await c.execute('DELETE FROM tienda_cotizaciones_impuestos WHERE cotizacion_id=?',[n]);
  await guardarConceptos(c,'COTIZACION',n,liq.conceptos,usuario(req));
  await c.execute("UPDATE tienda_cotizaciones SET estado='BORRADOR',subtotal=?,descuento=?,impuesto=?,costo_envio=?,total=?,condiciones=?,observaciones=?,actualizado_por=? WHERE id=?",
   [liq.subtotal,liq.descuento,liq.impuesto,costo,liq.total,condiciones,observaciones,usuario(req),n]);
  await auditoria(req,c,'COTIZACION','ACTUALIZAR',n,resumen(q),{...resumen(q),...liq,estado:'BORRADOR'});
  return {id:n,estado:'BORRADOR',liquidacion:liq,version_control:(await datosCot(c,n,true)).version_control};
 });return R.exito(res,d,'Liquidación del borrador guardada.');
}));

async function revalidarFiscal(c,q,d,i,comprobarPrecio=true){
 const f=await condicionesFiscales(c,q.cliente_id),iva=tasaIVA(f.IVA);
 const porLinea=new Map();let envio=0,rf=0,ri=0;
 for(const x of i){
  const a=f[x.codigo];exigir(!!a&&igual(a.impuesto_id,x.impuesto_id),409,'La condición fiscal cambió. Vuelve a valorar.');
  const esEnvio=x.codigo==='IVA'&&x.alcance==='ENVIO | '+a.alcance;
  exigir(x.decision===a.decision||(esEnvio&&a.decision==='APLICA'&&x.decision==='NO_APLICA'),409,'La decisión fiscal cambió. Vuelve a valorar.');
  if(x.decision==='APLICA'){
   exigir(igual(x.tarifa_id,a.tarifa_id)&&x.escala===a.escala&&V.decimal(x.tarifa,'tarifa',{precision:9,escala:6})===V.decimal(a.tarifa,'tarifa',{precision:9,escala:6}),409,'La tarifa fiscal cambió. Vuelve a valorar.');
   exigir(a.base_minima==null||dinero(x.base_calculo)>=dinero(a.base_minima),409,'La base mínima fiscal cambió.');
  }
  if(x.codigo==='IVA'){
   if(esEnvio){envio++;exigir(dinero(q.costo_envio)>0n&&(x.decision==='NO_APLICA'||dinero(x.base_calculo)===dinero(q.costo_envio)),409,'IVA de envío incompatible.');}
   else {
    const m=/^LINEA:(\d+) \| /.exec(x.alcance);
    exigir(m&&x.alcance==='LINEA:'+m[1]+' | '+a.alcance&&!porLinea.has(Number(m[1])),409,'Alcance de IVA inválido.');
    porLinea.set(Number(m[1]),x);
   }
  }else{
   exigir(x.alcance==='OPERACION | '+a.alcance,409,'El alcance de retención cambió.');
   if(x.codigo==='RETEFUENTE')rf++;else ri++;
  }
 }
 exigir(rf===1&&ri===1&&envio===(dinero(q.costo_envio)>0n?1:0)&&porLinea.size===d.length,409,'Faltan alcances tributarios.');
 for(const l of d){
  const x=porLinea.get(l.id);exigir(x&&V.porcentaje(l.porcentaje_iva)===iva,409,'IVA de línea incompatible.');
  exigir(dinero(x.monto)===dinero(l.impuesto)&&(x.decision==='NO_APLICA'||dinero(x.base_calculo)===dinero(l.subtotal)-dinero(l.descuento)),409,'Base de IVA de línea incompatible.');
  if(comprobarPrecio&&l.precio_id!=null)await catalogoPrecio(c,l,{precio_id:l.precio_id,precio_unitario:l.precio_unitario,incluye_iva:activo(l.incluye_iva)},iva);
 }
}
router.post('/cotizaciones/:id/emitir',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','vigencia_dias','confirmar_emision']);
 confirmar(b.confirmar_emision,'confirmar_emision');const dias=V.entero(b.vigencia_dias,'vigencia_dias',{min:1,max:90}),n=V.id(req.params.id);
 const d=await tx(req,async c=>{
  const f=await bloquearCot(req,c,n),q=f.q;ultima(f);exigirPedidoVinculado(f);verificarVersion(b.version_control,f.version_control);
  exigir(q.estado==='BORRADOR'&&PREVIOS.includes(f.p.estado),409,'La cotización no está lista para emitir.');
  await validarTitular(c,f.p);await sinCancelacion(c,f.p.id);await sinOperacionesFinancieras(c,f.p.id);await sinInventario(c,f.p.id);
  verificarLiquidacion(q,f.d,f.i);await revalidarFiscal(c,q,f.d,f.i);
  const destinatario=V.correo(q.correo_cliente);
  // ENVIADA equivale a oferta emitida, no a correo efectivamente enviado.
  await c.execute("UPDATE tienda_cotizaciones SET estado='ENVIADA',enviada_at=NOW(),vence_at=DATE_ADD(NOW(),INTERVAL ? DAY),actualizado_por=? WHERE id=?",[dias,usuario(req),n]);
  await c.execute(`INSERT INTO tienda_notificaciones (idempotencia,cliente_id,pedido_id,cotizacion_id,tipo,canal,destinatario,asunto,plantilla,datos,estado,creado_por)
   VALUES (?,?,?,?,'COTIZACION_EMITIDA','CORREO',?,?,'cotizacion',?,'PENDIENTE',?)`,
   ['COTIZACION_EMITIDA:'+n+':V'+q.version,q.cliente_id,q.pedido_id,n,destinatario,'Cotización '+q.numero,JSON.stringify({cotizacion_id:n,version:q.version}),usuario(req)]);
  if(f.p.estado!=='COTIZADO')await cambiarPedido(req,c,f.p,'COTIZADO','Cotización emitida: '+q.numero+'.');
  await auditoria(req,c,'COTIZACION','CAMBIAR_ESTADO',n,{estado:q.estado,version:q.version},{estado:'ENVIADA',version:q.version,total:q.total});
  const nueva=await cotizacion(c,n,true);
  return {id:n,estado:'ENVIADA',vence_at:nueva.vence_at,notificacion:'PENDIENTE',envio_automatico:process.env.TIENDA_NOTIFICACIONES_HABILITADAS==='true'&&process.env.TIENDA_ENVIO_COTIZACIONES_HABILITADO==='true'};
 });return R.exito(res,d,'Oferta emitida. El envío de correo está pendiente de procesamiento.');
}));
router.post('/cotizaciones/:id/resolver',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','estado','motivo','confirmar_resolucion']);
 const nuevo=V.opcion(b.estado,'estado',['ACEPTADA','RECHAZADA','CANCELADA','VENCIDA']),razon=motivo(b.motivo);
 confirmar(b.confirmar_resolucion,'confirmar_resolucion');const n=V.id(req.params.id);
 const d=await tx(req,async c=>{
  const f=await bloquearCot(req,c,n),q=f.q;ultima(f);exigirPedidoVinculado(f);verificarVersion(b.version_control,f.version_control);
  const p=f.p,ahora=(await reloj(c)).ahora;
  exigir(PREVIOS.includes(p.estado),409,'El pedido ya no admite esta resolución.');
  await validarTitular(c,p);await sinCancelacion(c,p.id);await sinOperacionesFinancieras(c,p.id);
  if(nuevo==='VENCIDA')exigir(q.estado==='ENVIADA'&&q.vence_at&&q.vence_at<=ahora,409,'La oferta todavía no ha vencido.');
  else if(nuevo==='CANCELADA')exigir(['SOLICITADA','BORRADOR','ENVIADA'].includes(q.estado),409,'Estado no cancelable.');
  else exigir(q.estado==='ENVIADA'&&q.enviada_at&&q.vence_at&&q.vence_at>ahora,409,'Solo puede resolverse una oferta emitida y vigente.');
  await cancelarNotificacionPendiente(c,n);
  if(nuevo==='ACEPTADA'){
   const liq=verificarLiquidacion(q,f.d,f.i);await revalidarFiscal(c,q,f.d,f.i,false);await sinInventario(c,p.id);
   const pd=await detallePedido(c,p.id,true),pi=await conceptos(c,'PEDIDO',p.id,true);
   exigir(!pi.length,409,'El pedido ya contiene una liquidación tributaria. No se sobrescribirá.');
   exigir(pd.length===f.d.length,409,'El contenido de la oferta no coincide con el pedido.');
   const mapa=new Map(pd.map(x=>[x.id,x])),vistos=new Set();
   for(const l of f.d){
    const a=mapa.get(l.pedido_detalle_id);
    exigir(a&&!vistos.has(a.id)&&['producto_id','material_id','variante_id','unidad','modalidad'].every(k=>igual(a[k],l[k]))&&
     unidades(a.cantidad)===unidades(l.cantidad)&&unidades(a.cantidad_base)===unidades(l.cantidad_base),409,'Una línea de cotización no coincide con su detalle original.');
    vistos.add(a.id);
    await c.execute(`UPDATE tienda_pedidos_detalle SET precio_id=?,precio_unitario=?,incluye_iva=?,porcentaje_iva=?,subtotal=?,descuento=?,impuesto=?,total=?,requiere_cotizacion=0 WHERE pedido_id=? AND id=?`,
     [l.precio_id,l.precio_unitario,l.incluye_iva,l.porcentaje_iva,l.subtotal,l.descuento,l.impuesto,l.total,p.id,a.id]);
   }
   await guardarConceptos(c,'PEDIDO',p.id,f.i,usuario(req));
   await c.execute('UPDATE tienda_pedidos SET subtotal=?,descuento=?,impuesto=?,costo_envio=?,total=?,requiere_cotizacion=0,actualizado_por=? WHERE id=?',
    [q.subtotal,q.descuento,q.impuesto,q.costo_envio,q.total,usuario(req),p.id]);
   if(p.estado!=='COTIZADO')await cambiarPedido(req,c,p,'COTIZADO','Cotización aceptada: '+q.numero+'.');
   await auditoria(req,c,'PEDIDO','ACTUALIZAR',p.id,resumen(p),{...resumen(p),...liq,requiere_cotizacion:0,estado:'COTIZADO'});
  }else if(p.estado==='COTIZADO'){
   await cambiarPedido(req,c,p,'EN_COTIZACION','Oferta no vigente: '+nuevo+'.');
  }
  // Resolución documentada por administrador; no afirmar aceptación OTP.
  const obs=anexarObservacion(q.observaciones??'',SEPARADOR_RESOLUCION+'['+ahora+' / usuario '+usuario(req)+'] '+nuevo+': '+razon);
  await c.execute('UPDATE tienda_cotizaciones SET estado=?,respondida_at=NOW(),observaciones=?,actualizado_por=? WHERE id=?',[nuevo,obs,usuario(req),n]);
  await auditoria(req,c,'COTIZACION','CAMBIAR_ESTADO',n,{estado:q.estado,version:q.version},{estado:nuevo,version:q.version});
  return {id:n,estado:nuevo,pedido_id:p.id,confirmacion_pendiente:nuevo==='ACEPTADA'};
 });return R.exito(res,d,nuevo==='ACEPTADA'?'Aceptación registrada. El pedido aún requiere confirmación y reserva.':'Resolución registrada.');
}));

// ============================================================
// CONFIRMACIÓN Y DESPACHO. Existencias exactas, movimientos
// inmutables y una entrega por pedido (sin despachos parciales).
// ============================================================
function inventarioCoincide(i,l,sede){
 const a=tipoArticulo(l);
 return igual(i.sede_id,sede)&&i.unidad===l.unidad&&activo(i.activo)&&igual(i[a.col],a.id)&&
  Object.values(TIPOS).filter(k=>i[k]!=null).length===1;
}
async function bloquearSede(c,n){
 const s=await fila(c,'SELECT id,activo FROM sedes WHERE id=? FOR UPDATE',[n],'Sede no encontrada.');
 exigir(activo(s.activo)||s.activo==='SI',409,'La sede no está activa.');return s;
}
async function validarArticuloActivo(c,l){
 const a=tipoArticulo(l),tablas={PRODUCTO:'tienda_productos',MATERIAL:'tienda_materiales',VARIANTE:'tienda_variantes'};
 let padre=null,referencia=null;
 // Mantener el mismo orden de bloqueo que Catálogo: padre → variante.
 if(a.tipo==='VARIANTE'){
  referencia=await fila(c,'SELECT producto_id,material_id FROM tienda_variantes WHERE id=?',[a.id],'Variante no encontrada.');
  exigir((referencia.producto_id!=null)!==(referencia.material_id!=null),409,'Variante sin un artículo padre válido.');
  const tipo=referencia.producto_id!=null?'PRODUCTO':'MATERIAL';
  padre=await fila(c,`SELECT activo,unidad FROM ${tablas[tipo]} WHERE id=? FOR UPDATE`,[referencia.producto_id??referencia.material_id],'Artículo padre no encontrado.');
  exigir(activo(padre.activo),409,'El artículo padre de una variante no está activo.');
 }
 const x=await fila(c,`SELECT id,activo,unidad${a.tipo==='VARIANTE'?',producto_id,material_id':''} FROM ${tablas[a.tipo]} WHERE id=? FOR UPDATE`,[a.id],'Artículo no encontrado.');
 exigir(activo(x.activo),409,'El artículo de la línea '+l.id+' no está activo.');
 if(referencia)exigir(igual(x.producto_id,referencia.producto_id)&&igual(x.material_id,referencia.material_id),409,'El artículo padre cambió; consulta el pedido nuevamente.');
 const unidad=x.unidad||padre?.unidad;
 exigir(unidad===l.unidad,409,'La unidad del catálogo cambió; revisa el pedido.');
}
const INV_CAMPOS='id,sede_id,producto_id,material_id,variante_id,unidad,existencia,reservado,activo';
async function reservarPedido(req,c,p,d,sede){
 await bloquearSede(c,sede);await sinInventario(c,p.id);
 const ids={producto_id:new Set(),material_id:new Set(),variante_id:new Set()};
 for(const l of d){await validarArticuloActivo(c,l);const a=tipoArticulo(l);ids[a.col].add(a.id);}
 const where=[],params=[sede];
 for(const col of Object.values(TIPOS)){
  const a=[...ids[col]];if(a.length){where.push(col+' IN ('+a.map(()=>'?').join(',')+')');params.push(...a);}
 }
 exigir(where.length>0,409,'No hay líneas para reservar.');
 const [inventario]=await c.execute(`SELECT ${INV_CAMPOS} FROM tienda_inventario WHERE sede_id=? AND (${where.join(' OR ')}) ORDER BY id FOR UPDATE`,params);
 const pares=d.map(l=>{
  const a=inventario.filter(i=>inventarioCoincide(i,l,sede));
  exigir(a.length===1,409,'No existe inventario activo y compatible para la línea '+l.id+'.');
  return {l,i:a[0]};
 });
 // Una línea por movimiento; calcular acumulados si el artículo se repite.
 const totales=new Map();
 for(const {l,i} of pares)totales.set(i.id,(totales.get(i.id)??0n)+unidades(l.cantidad));
 for(const i of inventario){
  if(totales.has(i.id))exigir(unidades(i.existencia,'existencia',false)-unidades(i.reservado,'reservado',false)>=totales.get(i.id),409,'Existencia insuficiente en inventario #'+i.id+'.','STOCK_INSUFICIENTE');
 }
 const grupo=randomUUID();
 for(const a of pares.sort((x,y)=>x.i.id-y.i.id||x.l.id-y.l.id))
  await moverInventario(req,c,a.i,a.l,'RESERVA',grupo,'Reserva por confirmación comercial',p.numero);
 return grupo;
}
async function moverInventario(req,c,i,l,tipo,grupo,razon,referencia){
 const q=unidades(l.cantidad),e=unidades(i.existencia,'existencia',false),r=unidades(i.reservado,'reservado',false);
 exigir(['RESERVA','DESPACHO'].includes(tipo),409,'Movimiento no admitido por Ventas.');
 const en=tipo==='DESPACHO'?e-q:e,rn=tipo==='DESPACHO'?r-q:r+q;
 exigir(en>=0n&&rn>=0n&&rn<=en,409,'El saldo de inventario no permite el movimiento.');
 const anterior={existencia:formato(e,3),reservado:formato(r,3)},nuevo={existencia:formato(en,3),reservado:formato(rn,3)};
 const [rta]=await c.execute('UPDATE tienda_inventario SET existencia=?,reservado=?,actualizado_por=? WHERE id=? AND existencia=? AND reservado=?',
  [nuevo.existencia,nuevo.reservado,usuario(req),i.id,anterior.existencia,anterior.reservado]);
 exigir(rta.affectedRows===1,409,'El inventario cambió. Intenta consultar nuevamente.');
 await c.execute(`INSERT INTO tienda_inventario_movimientos (inventario_id,pedido_detalle_id,idempotencia,grupo_operacion,tipo,cantidad,existencia_anterior,existencia_nueva,reservado_anterior,reservado_nuevo,motivo,referencia,actor,usuario_id)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'ADMINISTRADOR',?)`,[i.id,l.id,randomUUID(),grupo,tipo,formato(q,3),anterior.existencia,nuevo.existencia,anterior.reservado,nuevo.reservado,razon,referencia,usuario(req)]);
 await auditoria(req,c,'INVENTARIO',tipo==='RESERVA'?'RESERVAR':'DESPACHAR',i.id,anterior,nuevo);
 Object.assign(i,nuevo);
}
async function despacharReservas(req,c,p,d){
 const [m]=await c.execute(`SELECT m.inventario_id,m.pedido_detalle_id,m.tipo,m.cantidad FROM tienda_inventario_movimientos m
 JOIN tienda_pedidos_detalle l ON l.id=m.pedido_detalle_id WHERE l.pedido_id=? AND m.tipo IN ('RESERVA','LIBERACION','DESPACHO','DEVOLUCION')
 ORDER BY m.id LIMIT 2001 FOR UPDATE`,[p.id]);
 exigir(m.length<=2000,409,'Historial de inventario demasiado extenso.');
 const porDetalle=new Map();
 for(const x of m){
  exigir(x.tipo!=='DESPACHO'&&x.tipo!=='DEVOLUCION',409,'Ya existen despachos o devoluciones del pedido.');
  const k=x.pedido_detalle_id,actual=porDetalle.get(k)??new Map(),q=unidades(x.cantidad);
  actual.set(x.inventario_id,(actual.get(x.inventario_id)??0n)+(x.tipo==='RESERVA'?q:-q));porDetalle.set(k,actual);
 }
 const pares=[];
 for(const l of d){
  const a=porDetalle.get(l.id);exigir(a&&[...a.values()].every(v=>v>=0n),409,'Reserva ausente o inconsistente.');
  const positivos=[...a].filter(([,v])=>v>0n);
  exigir(positivos.length===1&&positivos[0][1]===unidades(l.cantidad),409,'La reserva no cubre exactamente esta línea.');
  pares.push({l,id:positivos[0][0]});
 }
 exigir(pares.length>0,409,'No hay reservas para despachar.');
 const ids=[...new Set(pares.map(x=>x.id))].sort((a,b)=>a-b);
 const [inventario]=await c.execute(`SELECT ${INV_CAMPOS} FROM tienda_inventario WHERE id IN (${ids.map(()=>'?').join(',')}) ORDER BY id FOR UPDATE`,ids);
 const mapa=new Map(inventario.map(i=>[i.id,i])),grupo=randomUUID();
 for(const a of pares.sort((x,y)=>x.id-y.id||x.l.id-y.l.id)){
  const i=mapa.get(a.id);exigir(i&&inventarioCoincide(i,a.l,p.sede_id),409,'Reserva de sede, unidad o artículo incompatible.');
  await moverInventario(req,c,i,a.l,'DESPACHO',grupo,'Salida física de pedido confirmado',p.numero);
 }
 return grupo;
}
async function comprobarOfertaAceptada(c,p){
 const [q]=await c.execute('SELECT id,estado,total,cliente_id FROM tienda_cotizaciones WHERE pedido_id=? ORDER BY id FOR UPDATE',[p.id]);
 if(!q.length)return; // Una compra directa debe traer liquidación histórica completa.
 exigir(q.filter(x=>x.estado==='ACEPTADA').length===1&&!q.some(x=>['SOLICITADA','BORRADOR','ENVIADA'].includes(x.estado)),409,'Falta resolver la oferta vigente.');
 const a=q.find(x=>x.estado==='ACEPTADA');
 exigir(igual(a.cliente_id,p.cliente_id)&&a.total!=null&&dinero(a.total)===dinero(p.total),409,'La oferta aceptada no coincide con el pedido.');
}
router.post('/pedidos/:id/confirmar',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','sede_id','modalidad_entrega','confirmar_reserva','motivo']);
 confirmar(b.confirmar_reserva,'confirmar_reserva');const sede=V.id(b.sede_id,'sede_id'),mod=V.opcion(b.modalidad_entrega,'modalidad_entrega',['RECOGIDA','DOMICILIO']),razon=motivo(b.motivo);
 const n=V.id(req.params.id),d=await tx(req,async c=>{
  const f=await datosPedido(c,n,true),p=f.p;verificarVersion(b.version_control,f.version_control);
  exigir(PREVIOS.includes(p.estado)&&!activo(p.requiere_cotizacion),409,'Falta resolver la cotización o la confirmación ya se realizó.');
  await validarTitular(c,p);await sinCancelacion(c,n);await sinOperacionesFinancieras(c,n);
  const liq=verificarLiquidacion(p,f.d,f.i);await comprobarOfertaAceptada(c,p);
  exigir(p.modalidad_entrega==='POR_DEFINIR'||p.modalidad_entrega===mod,409,'La modalidad de entrega no coincide con las condiciones del pedido.');
  if(mod==='DOMICILIO')exigir(p.ciudad?.trim()&&p.direccion?.trim(),409,'Falta la dirección de entrega.');
  else exigir(dinero(p.costo_envio)===0n,409,'El pedido de recogida contiene un costo de envío; requiere nueva valoración.');
  const [ent]=await c.execute('SELECT id FROM tienda_entregas WHERE pedido_id=? FOR UPDATE',[n]);exigir(!ent.length,409,'Ya existe una entrega relacionada.');
  const grupo=await reservarPedido(req,c,p,f.d,sede);
  await c.execute('UPDATE tienda_pedidos SET sede_id=?,modalidad_entrega=?,actualizado_por=? WHERE id=?',[sede,mod,usuario(req),n]);
  await c.execute(`INSERT INTO tienda_entregas (pedido_id,idempotencia,sede_id,modalidad,estado,destinatario,telefono,departamento,ciudad,direccion,costo,actualizado_por)
   VALUES (?,?,?,?,'PENDIENTE',?,?,?,?,?,?,?)`,[n,randomUUID(),sede,mod,p.nombre_cliente,p.telefono_cliente,p.departamento,p.ciudad,p.direccion,p.costo_envio,usuario(req)]);
  await cambiarPedido(req,c,p,'CONFIRMADO',razon);
  const notificacion=await encolarNotificacion(c,'PEDIDO_CONFIRMADO',p,null,usuario(req));
  return {id:n,estado:'CONFIRMADO',grupo_reserva:grupo,neto_por_pagar:liq.neto_recibir,notificacion};
 });return R.exito(res,d,'Pedido confirmado y existencias reservadas.');
}));
router.post('/pedidos/:id/rechazar',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','motivo','confirmar_rechazo']);confirmar(b.confirmar_rechazo,'confirmar_rechazo');
 const n=V.id(req.params.id),m=motivo(b.motivo);
 const d=await tx(req,async c=>{
  const f=await datosPedido(c,n,true),p=f.p;verificarVersion(b.version_control,f.version_control);
  exigir(PREVIOS.includes(p.estado),409,'Usa el flujo de cancelación para pedidos ya confirmados.');
  await sinCancelacion(c,n);await sinOperacionesFinancieras(c,n);await sinInventario(c,n);
  const [q]=await c.execute("SELECT id FROM tienda_cotizaciones WHERE pedido_id=? AND estado IN ('SOLICITADA','BORRADOR','ENVIADA','ACEPTADA') FOR UPDATE",[n]);
  exigir(!q.length,409,'Resuelve las cotizaciones activas antes de rechazar el pedido.');
  await cambiarPedido(req,c,p,'RECHAZADO',m);const notificacion=await encolarNotificacion(c,'PEDIDO_RECHAZADO',p,null,usuario(req));return {id:n,estado:'RECHAZADO',notificacion};
 });return R.exito(res,d,'Pedido rechazado con motivo registrado.');
}));
async function validarIngreso(c,p,g){
 exigir(g.gasto_diario_id!=null,409,'Pago verificado sin ingreso conciliado (#'+g.id+').');
 const f=await fila(c,'SELECT id,codigo_gasto,tipo,origen,monto FROM gastos_diarios WHERE id=? FOR UPDATE',[g.gasto_diario_id],'Ingreso no encontrado.');
 exigir(f.codigo_gasto==='TIENDA-PAGO-'+g.id&&f.tipo==='INGRESO'&&f.origen==='TIENDA'&&dinero(f.monto)===dinero(g.monto),409,'El ingreso no coincide con el pago. Requiere conciliación.');
}
async function pagoCompleto(c,p,liq){
 const pagos=await pagosPedido(c,p.id,true),dev=await devolucionesPedido(c,p.id,true);
 exigir(!dev.some(x=>!['RECHAZADA','CANCELADA'].includes(x.estado)),409,'Existe una devolución o reembolso que requiere conciliación.');
 exigir(!pagos.some(x=>x.estado==='PENDIENTE'),409,'Hay pagos pendientes de resolver.');
 const s=saldoPedido(p,liq,pagos,dev);
 exigir(dinero(s.saldo_pendiente)===0n&&dinero(s.excedente)===0n,409,'El neto del pedido aún no está completamente conciliado.');
 for(const g of pagos.filter(x=>x.estado==='VERIFICADO'))await validarIngreso(c,p,g);
}
router.patch('/pedidos/:id/estado',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','estado','motivo','confirmar_movimiento','transportadora','guia']);
 const nuevo=V.opcion(b.estado,'estado',['EN_PREPARACION','LISTO_PARA_ENTREGA','DESPACHADO','ENTREGADO']),razon=motivo(b.motivo);
 confirmar(b.confirmar_movimiento,'confirmar_movimiento');const n=V.id(req.params.id);
 const transportadora=V.texto(b.transportadora,'transportadora',{max:150,opcional:true}),guia=V.texto(b.guia,'guia',{max:150,opcional:true});
 const d=await tx(req,async c=>{
  const f=await datosPedido(c,n,true),p=f.p;verificarVersion(b.version_control,f.version_control);await sinCancelacion(c,n);
  exigir(['RECOGIDA','DOMICILIO'].includes(p.modalidad_entrega),409,'Modalidad de entrega incompatible.');
  const siguiente={CONFIRMADO:'EN_PREPARACION',EN_PREPARACION:'LISTO_PARA_ENTREGA',LISTO_PARA_ENTREGA:p.modalidad_entrega==='RECOGIDA'?'ENTREGADO':'DESPACHADO',DESPACHADO:'ENTREGADO'};
  exigir(siguiente[p.estado]===nuevo,409,'Transición comercial no permitida.');
  const liq=verificarLiquidacion(p,f.d,f.i);await pagoCompleto(c,p,liq);
  const e=await fila(c,'SELECT id,estado,modalidad,sede_id FROM tienda_entregas WHERE pedido_id=? FOR UPDATE',[n],'Entrega no encontrada.');
  exigir(e.modalidad===p.modalidad_entrega&&igual(e.sede_id,p.sede_id),409,'Entrega incompatible.');
  let grupo=null;
  if(nuevo==='EN_PREPARACION')exigir(e.estado==='PENDIENTE',409,'Estado de entrega incompatible.');
  else if(nuevo==='LISTO_PARA_ENTREGA'){
   exigir(e.estado==='PENDIENTE'||e.estado==='PROGRAMADA',409,'Estado de entrega incompatible.');
   await c.execute("UPDATE tienda_entregas SET estado='LISTA',actualizado_por=? WHERE id=?",[usuario(req),e.id]);
  }else if(nuevo==='DESPACHADO'||(nuevo==='ENTREGADO'&&p.modalidad_entrega==='RECOGIDA')){
   exigir(e.estado==='LISTA',409,'La entrega no está lista.');
   grupo=await despacharReservas(req,c,p,f.d);
   if(nuevo==='DESPACHADO')await c.execute("UPDATE tienda_entregas SET estado='DESPACHADA',fecha_despacho=NOW(),transportadora=?,guia=?,actualizado_por=? WHERE id=?",[transportadora,guia,usuario(req),e.id]);
   else await c.execute("UPDATE tienda_entregas SET estado='ENTREGADA',fecha_despacho=NOW(),fecha_entrega=NOW(),actualizado_por=? WHERE id=?",[usuario(req),e.id]);
  }else{
   exigir(e.estado==='DESPACHADA',409,'El despacho aún no está registrado.');
   await c.execute("UPDATE tienda_entregas SET estado='ENTREGADA',fecha_entrega=NOW(),actualizado_por=? WHERE id=?",[usuario(req),e.id]);
  }
  await cambiarPedido(req,c,p,nuevo,razon);return {id:n,estado:nuevo,grupo_despacho:grupo};
 });return R.exito(res,d,'Estado comercial actualizado.');
}));

// ============================================================
// PAGOS: conciliación manual documentada y registro financiero.
// El bloqueo nombrado cubre referencias entre pedidos diferentes,
// y se mantiene hasta que el COMMIT/ROLLBACK haya concluido.
// ============================================================
async function transaccionPago(req,trabajo){
 const c=await obtenerPool(req.app).getConnection();
 const nombre='erp_tienda_ventas_pagos_v1';
 let lock=false,iniciada=false,confirmando=false,descartar=false,adquiriendo=true,iniciando=false;
 try{
  const [[r]]=await c.execute('SELECT GET_LOCK(?,5) adquirido',[nombre]);
  lock=Number(r.adquirido)===1;
  // Solo un 0 explícito confirma que el bloqueo no fue adquirido.
  adquiriendo=!(r.adquirido===0||r.adquirido==='0'||lock);
  exigir(lock,409,'Otra conciliación está en curso.');
  iniciando=true;await c.beginTransaction();iniciando=false;iniciada=true;
  const resultado=await trabajo(c);
  confirmando=true;await c.commit();iniciada=false;return resultado;
 }catch(e){
  // Un COMMIT fallido puede haberse aplicado. No revertir ni repetir;
  // descartar la conexión y pedir conciliación antes de volver a operar.
  if(confirmando){
   descartar=true;
   const incierto=new Error('Resultado de confirmación incierto. Consulta el registro antes de repetir.',{cause:e});
   incierto.code='COMERCIAL_COMMIT_INCIERTO';throw incierto;
  }
  if(iniciada)try{await c.rollback();}catch{descartar=true;console.error('[Comercial] Falló rollback de pago.');}
  if(adquiriendo||iniciando||e?.fatal)descartar=true;
  throw e;
 }finally{
  if(!descartar&&lock){
   try{const [[r]]=await c.execute('SELECT RELEASE_LOCK(?) liberado',[nombre]);if(Number(r.liberado)!==1)descartar=true;}
   catch{descartar=true;}
  }
  // No permitir que un fallo de limpieza oculte el resultado ya confirmado.
  try{
   if(descartar)c.destroy();else c.release();
  }catch{
   console.error('[Comercial] Falló limpieza de conexión de pago.');
   if(!descartar)try{c.destroy();}catch{console.error('[Comercial] Falló descarte de conexión de pago.');}
  }
 }
}
async function bloquearPago(c,n){
 const meta=await fila(c,'SELECT pedido_id FROM tienda_pagos WHERE id=?',[n],'Pago no encontrado.');
 const f=await datosPedido(c,meta.pedido_id,true);
 const g=await fila(c,`SELECT ${PAGO_CAMPOS} FROM tienda_pagos g JOIN tienda_pedidos p ON p.id=g.pedido_id WHERE g.id=? FOR UPDATE`,[n],'Pago no encontrado.');
 exigir(igual(g.pedido_id,f.p.id),409,'El pago cambió de pedido.');
 return {...f,g,version_pago:hash(g)};
}
async function referenciaUnica(c,metodo,referencia,excluir=null){
 const [r]=await c.execute("SELECT id FROM tienda_pagos WHERE metodo=? AND referencia=? AND estado IN ('PENDIENTE','VERIFICADO') AND (? IS NULL OR id<>?) FOR UPDATE",[metodo,referencia,excluir,excluir]);
 exigir(!r.length,409,'La referencia ya está asociada a otro pago activo.','REFERENCIA_DUPLICADA');
}
function admitePago(p){exigir(['CONFIRMADO','EN_PREPARACION','LISTO_PARA_ENTREGA'].includes(p.estado),409,'El pedido no admite nuevos pagos en este estado.');}
router.post('/pagos',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);
 const b=V.camposPermitidos(req.body,['pedido_id','version_control','idempotencia','metodo','referencia','monto','fecha_pago','observacion']);
 const n=V.id(b.pedido_id,'pedido_id'),idem=V.uuid(b.idempotencia),metodo=V.texto(b.metodo,'metodo',{max:50}).toUpperCase(),
  referencia=V.texto(b.referencia,'referencia',{max:150}),monto=V.precio(b.monto,'monto',{positivo:true}),fecha=fechaHora(b.fecha_pago,'fecha_pago'),
  obs=texto(b.observacion,'observacion',500,true);
 const d=await transaccionPago(req,async c=>{
  const f=await datosPedido(c,n,true),p=f.p;
  const [prev]=await c.execute(`SELECT id,pedido_id,metodo,referencia,moneda,monto,estado,${dt('fecha_pago')} FROM tienda_pagos WHERE idempotencia=? FOR UPDATE`,[idem]);
  if(prev.length){
   const a=prev[0];exigir(igual(a.pedido_id,n)&&a.metodo===metodo&&a.referencia===referencia&&a.moneda==='COP'&&dinero(a.monto)===dinero(monto)&&a.fecha_pago===fecha,409,'La clave de idempotencia pertenece a otro registro.');
   return {id:a.id,estado:a.estado,reutilizado:true};
  }
  verificarVersion(b.version_control,f.version_control);admitePago(p);await validarTitular(c,p);await sinCancelacion(c,n);
  const liq=verificarLiquidacion(p,f.d,f.i),pagos=await pagosPedido(c,n,true),dev=await devolucionesPedido(c,n,true);
  exigir(!dev.some(x=>!['RECHAZADA','CANCELADA'].includes(x.estado)),409,'Hay devoluciones o reembolsos pendientes de conciliación.');
  exigir(fecha<=(await reloj(c)).ahora&&fecha>=p.created_at,400,'La fecha de pago debe estar entre el registro del pedido y la hora actual.');
  const s=saldoPedido(p,liq,pagos,dev);
  exigir(dinero(s.excedente)===0n&&dinero(monto)<=dinero(s.saldo_para_registrar),409,'Monto superior al saldo disponible para registrar.');
  await referenciaUnica(c,metodo,referencia);
  const [r]=await c.execute("INSERT INTO tienda_pagos (pedido_id,idempotencia,metodo,referencia,moneda,monto,estado,fecha_pago,observacion) VALUES (?,?,?,?,'COP',?,'PENDIENTE',?,?)",[n,idem,metodo,referencia,monto,fecha,obs]);
  await auditoria(req,c,'PAGO','CREAR',r.insertId,null,{pedido_id:n,monto,estado:'PENDIENTE',moneda:'COP'});
  return {id:r.insertId,estado:'PENDIENTE',reutilizado:false};
 });return d.reutilizado?R.exito(res,d,'Pago ya registrado.'):R.creado(res,d,'Pago registrado; pendiente de verificar la recepción efectiva.');
}));
router.post('/pagos/:id/verificar',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','confirmar_recepcion','confirmar_no_contabilizado','motivo']);
 confirmar(b.confirmar_recepcion,'confirmar_recepcion');confirmar(b.confirmar_no_contabilizado,'confirmar_no_contabilizado');
 const razon=motivo(b.motivo),n=V.id(req.params.id);
 const d=await transaccionPago(req,async c=>{
  const f=await bloquearPago(c,n),p=f.p,g=f.g;verificarVersion(b.version_control,f.version_pago);
  exigir(g.estado==='PENDIENTE'&&g.gasto_diario_id==null,409,'El pago no está pendiente de verificación.');
  admitePago(p);await sinCancelacion(c,p.id);await validarTitular(c,p);
  const liq=verificarLiquidacion(p,f.d,f.i),pagos=await pagosPedido(c,p.id,true),dev=await devolucionesPedido(c,p.id,true);
  exigir(!dev.some(x=>!['RECHAZADA','CANCELADA'].includes(x.estado)),409,'Hay devoluciones o reembolsos que requieren conciliación.');
  exigir(g.moneda===p.moneda&&g.fecha_pago&&g.fecha_pago>=p.created_at&&g.fecha_pago<=(await reloj(c)).ahora&&g.referencia?.trim()&&dinero(g.monto)>0n,409,'El pago no tiene fecha, moneda, referencia o monto válido.');
  const s=saldoPedido(p,liq,pagos,dev);
  exigir(dinero(s.excedente)===0n&&dinero(g.monto)<=dinero(s.saldo_pendiente),409,'Monto superior al saldo por cobrar.');
  for(const otro of pagos.filter(x=>x.estado==='VERIFICADO'))await validarIngreso(c,p,otro);
  await referenciaUnica(c,g.metodo,g.referencia,n);
  const codigo='TIENDA-PAGO-'+n;
  const [existe]=await c.execute('SELECT id FROM gastos_diarios WHERE codigo_gasto=? FOR UPDATE',[codigo]);
  exigir(!existe.length,409,'Ya existe un ingreso con el código de este pago. Requiere conciliación manual.');
  const obs=anexarObservacion(g.observacion,'Verificación: '+razon,1000);
  // El registro financiero y la verificación se confirman juntos.
  // No se crea crédito, factura, retención ficticia ni movimiento por el total bruto.
  const [mov]=await c.execute(`INSERT INTO gastos_diarios (codigo_gasto,nombre_gasto,tipo,categoria,monto,fecha_registro,origen)
   VALUES (?,?,'INGRESO','VENTAS',?,?,'TIENDA')`,[codigo,'Pago tienda '+p.numero,g.monto,g.fecha_pago.slice(0,10)]);
  const [r]=await c.execute("UPDATE tienda_pagos SET estado='VERIFICADO',verificado_por=?,fecha_verificacion=NOW(),gasto_diario_id=?,observacion=? WHERE id=? AND estado='PENDIENTE' AND gasto_diario_id IS NULL",
   [usuario(req),mov.insertId,obs,n]);exigir(r.affectedRows===1,409,'El pago cambió.');
  await auditoria(req,c,'PAGO','VERIFICAR',n,{estado:g.estado,monto:g.monto},{estado:'VERIFICADO',monto:g.monto,pedido_id:p.id});
  return {id:n,estado:'VERIFICADO',gasto_diario_id:mov.insertId,saldo_pendiente:formato(dinero(s.saldo_pendiente)-dinero(g.monto))};
 });return R.exito(res,d,'Recepción verificada e ingreso registrado en Gastos Diarios.');
}));
router.post('/pagos/:id/resolver',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const b=V.camposPermitidos(req.body,['version_control','estado','motivo','confirmar_resolucion']);
 const nuevo=V.opcion(b.estado,'estado',['RECHAZADO','ANULADO']),razon=motivo(b.motivo),n=V.id(req.params.id);
 confirmar(b.confirmar_resolucion,'confirmar_resolucion');
 const d=await transaccionPago(req,async c=>{
  const f=await bloquearPago(c,n),g=f.g;verificarVersion(b.version_control,f.version_pago);
  exigir(g.estado==='PENDIENTE'&&g.gasto_diario_id==null,409,'Solo se puede rechazar o anular un pago no verificado. Los pagos verificados requieren devolución o reembolso.');
  const obs=anexarObservacion(g.observacion,nuevo+': '+razon,1000);
  await c.execute('UPDATE tienda_pagos SET estado=?,observacion=? WHERE id=?',[nuevo,obs,n]);
  await auditoria(req,c,'PAGO',nuevo==='ANULADO'?'ANULAR':'CAMBIAR_ESTADO',n,{estado:g.estado,monto:g.monto},{estado:nuevo,monto:g.monto});
  return {id:n,estado:nuevo};
 });return R.exito(res,d,'Pago resuelto sin registrar un ingreso.');
}));

// Descarga privada: solo archivos ya asociados y dentro del directorio
// de comprobantes. Nunca devolver comprobante_ruta ni aceptar rutas HTTP.
router.get('/pagos/:id/comprobante',R.asincrono(async(req,res)=>{
 V.camposPermitidos(req.query,[]);const n=V.id(req.params.id);
 const g=await tx(req,c=>fila(c,'SELECT id,comprobante_ruta FROM tienda_pagos WHERE id=?',[n],'Pago no encontrado.'));
 exigir(typeof g.comprobante_ruta==='string'&&g.comprobante_ruta.trim(),404,'No existe un comprobante asociado.');
 const dir=process.env.TIENDA_COMPROBANTES_DIR;
 exigir(dir&&path.isAbsolute(dir),503,'Almacenamiento privado no configurado.');
 let root,archivo,handle,contenido;
 try{
  root=await fs.realpath(dir);
  const proyecto=await fs.realpath(path.resolve(__dirname,'../../..'));
  const dentro=(base,destino)=>{const rel=path.relative(base,destino);return !!rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
  exigir(root!==proyecto&&!dentro(proyecto,root)&&!dentro(root,proyecto)&&root!==path.parse(root).root,503,'La carpeta de comprobantes debe estar fuera del proyecto y ser privada.');
  archivo=await fs.realpath(path.resolve(root,g.comprobante_ruta));
  exigir(dentro(root,archivo),404,'Comprobante no disponible.');
  handle=await fs.open(archivo,'r');const st=await handle.stat();
  exigir(st.isFile()&&st.size>0&&st.size<=10*1024*1024,404,'Comprobante no disponible.');
  // Leer exactamente el tamaño medido, sin seguir rutas proporcionadas por HTTP.
  contenido=Buffer.alloc(st.size);let offset=0;
  while(offset<st.size){const {bytesRead}=await handle.read(contenido,offset,st.size-offset,offset);exigir(bytesRead>0,409,'El comprobante cambió durante la lectura.');offset+=bytesRead;}
  exigir((await handle.stat()).size===st.size,409,'El comprobante cambió durante la lectura.');
 }catch(e){
  if(e instanceof R.ErrorComercial)throw e;
  error(404,'Comprobante privado no disponible.');
 }finally{if(handle)await handle.close();}
 let extension=null;
 if(contenido.subarray(0,5).toString('ascii')==='%PDF-')extension='pdf';
 else if(contenido.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))extension='png';
 else if(contenido[0]===255&&contenido[1]===216&&contenido[2]===255)extension='jpg';
 else if(contenido.subarray(0,4).toString()==='RIFF'&&contenido.subarray(8,12).toString()==='WEBP')extension='webp';
 exigir(extension!==null,415,'Formato de comprobante no admitido.');
 return res.set('X-Content-Type-Options','nosniff').type('application/octet-stream').attachment('pago-'+n+'.'+extension).send(contenido);
}));

// No se expondrán rutas para borrar documentos, editar pagos verificados
// ni cancelar o reembolsar pedidos fuera de Servicio al cliente.
router.use((e,req,res,next)=>{
 if(res.headersSent||res.writableEnded)return next(e);
 if(e?.code==='COMERCIAL_COMMIT_INCIERTO')return R.fallo(res,409,'Resultado de confirmación incierto. Consulta el estado antes de repetir.','COMERCIAL_COMMIT_INCIERTO');
 if(e?.code==='ER_CHECK_CONSTRAINT_VIOLATED')return R.fallo(res,422,'La operación no cumple las restricciones de la base de datos.','RESTRICCION');
 return next(e);
});
router.use(R.manejarError);
module.exports=router;