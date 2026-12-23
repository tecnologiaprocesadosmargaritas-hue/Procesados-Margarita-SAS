'use strict';
const crypto = require('node:crypto');
const db = require('../../DB');
const {normalizarCorreo, consumirVerificacion} = require('./verificacion.service');
const {conTransaccion} = require('../compartidos/backend/transacciones');
const {encolarNotificacion}=require('./correo');
const fail = (message,status=400) => Object.assign(new Error(message),{status});
function texto(v,max,required=false) {
  if(v==null && !required) return null;
  if(typeof v!=='string' || v.trim().length>max || (required && !v.trim())) throw fail('Dato inválido');
  return v.trim() || null;
}
function id(v) { if(!Number.isInteger(v)||v<1||v>2147483647) throw fail('Identificador inválido'); return v; }
function decimal(v,scale) {
  // Conservar cantidades numéricas del carrito, pero impedir coerción de objetos.
  if(typeof v!=='string'&&(typeof v!=='number'||!Number.isFinite(v))) throw fail('Cantidad o importe inválido');
  const s=String(v); if(!/^\d{1,13}(\.\d{1,3})?$/.test(s)) throw fail('Cantidad o importe inválido');
  const [a,b='']=s.split('.'); if(a.length>15-scale || b.length>scale) throw fail('Precisión inválida');
  return BigInt(a)*10n**BigInt(scale)+BigInt(b.padEnd(scale,'0'));
}
function formato(n,scale=2) { const s=n.toString().padStart(scale+1,'0'); return s.slice(0,-scale)+'.'+s.slice(-scale); }
const redondear=(n,d)=>(n+d/2n)/d;
function preparar(d) {
  if(!d || !Array.isArray(d.articulos)||!d.articulos.length||d.articulos.length>100) throw fail('Carrito inválido');
  const modalidad=d.modalidad_entrega||'POR_DEFINIR';
  if(!['POR_DEFINIR','RECOGIDA','DOMICILIO'].includes(modalidad)) throw fail('Entrega inválida');
  const cliente={nombre:texto(d.nombre,200,true),correo:normalizarCorreo(d.correo),telefono:texto(d.telefono,50,true),tipo_documento:texto(d.tipo_documento,30),numero_documento:texto(d.numero_documento,50),razon_social:texto(d.razon_social,200),departamento:texto(d.departamento,100),ciudad:texto(d.ciudad,100),direccion:texto(d.direccion,255)};
  if(modalidad==='DOMICILIO'&&(!cliente.ciudad||!cliente.direccion)) throw fail('Dirección requerida');
  const articulos=d.articulos.map(a=>{
    if(!a||!['PRODUCTO','MATERIAL','VARIANTE'].includes(a.tipo)) throw fail('Artículo inválido');
    const cantidad=decimal(a.cantidad,3); if(cantidad<=0n||cantidad>999999999n) throw fail('Cantidad inválida');
    return {tipo:a.tipo,id:id(a.id),cantidad:formato(cantidad,3),precio_id:a.precio_id==null?null:id(a.precio_id)};
  });
  if(typeof d.idempotencia!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.idempotencia||'')) throw fail('Identificador de solicitud inválido');
  if(d.aceptado!==true) throw fail('Debe aceptar la política de datos');
  return {cliente,articulos,modalidad_entrega:modalidad,sede_id:d.sede_id==null?null:id(d.sede_id),observaciones:texto(d.observaciones,2000),idempotencia:d.idempotencia,version_politica:texto(d.version_politica,50,true),aceptado:true};
}
function contextoPedido(d) { return JSON.stringify(preparar(d)); }
async function linea(conn,a) {
  const tabla={PRODUCTO:'tienda_productos',MATERIAL:'tienda_materiales',VARIANTE:'tienda_variantes'}[a.tipo];
  const col={PRODUCTO:'producto_id',MATERIAL:'material_id',VARIANTE:'variante_id'}[a.tipo];
  const [[r]]=await conn.execute(`SELECT * FROM ${tabla} WHERE id=? AND activo=1 FOR UPDATE`,[a.id]);
  if(!r) throw fail('Artículo no disponible',409);
  let padre=r;
  if(a.tipo==='VARIANTE') {
    const t=r.producto_id?'tienda_productos':'tienda_materiales';
    [[padre]]=await conn.execute(`SELECT * FROM ${t} WHERE id=? AND activo=1 FOR UPDATE`,[r.producto_id||r.material_id]);
  }
  if(!padre||Number(padre.visible)!==1) throw fail('Artículo no disponible',409);
  if(padre.categoria_id) {
    const [[c]]=await conn.execute('SELECT activo,tipo FROM tienda_categorias WHERE id=? FOR UPDATE',[padre.categoria_id]);
    const tipo=a.tipo==='VARIANTE'?(r.producto_id?'PRODUCTO':'MATERIAL'):a.tipo;
    if(!c||Number(c.activo)!==1||![tipo,'AMBOS'].includes(c.tipo)) throw fail('Categoría no disponible',409);
  }
  const unidad=r.unidad||padre.unidad; if(!unidad) throw fail('Unidad comercial pendiente',409);
  const cantidad=decimal(a.cantidad,3);
  // Las unidades indivisibles no admiten fracciones; los materiales por peso sí.
  if(['UND','UNIDAD','UNIDADES','PZA','PIEZA'].includes(unidad.trim().toUpperCase()) && cantidad%1000n!==0n) throw fail('La unidad comercial requiere cantidades enteras');
  const base={producto_id:null,material_id:null,variante_id:null,[col]:a.id,precio_id:null,codigo:r.codigo,nombre:r.nombre,descripcion:r.descripcion||padre.descripcion||null,unidad,cantidad:a.cantidad,modalidad:'UNITARIO',cantidad_base:'1.000',precio_unitario:null,incluye_iva:null,porcentaje_iva:null,subtotal:null,descuento:'0.00',impuesto:null,total:null,requiere_cotizacion:1};
  if(a.precio_id===null) return base; // Cotización explícita, nunca precio cero.
  const [[p]]=await conn.execute(`SELECT * FROM tienda_precios_historial WHERE id=? AND ${col}=? AND activo=1 AND tipo_precio='VENTA' AND moneda='COP' AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW()) FOR UPDATE`,[a.precio_id,a.id]);
  if(!p||p.unidad!==unidad||p.precio==null) throw fail('Precio no disponible; actualiza el carrito',409);
  const cb=decimal(p.cantidad_base,3), precio=decimal(p.precio,2);
  if(cb<=0n||(p.modalidad==='UNITARIO'&&cb!==1000n)||!['UNITARIO','LOTE'].includes(p.modalidad)||(p.modalidad==='LOTE'&&cantidad%cb!==0n)) throw fail('Cantidad de lote inválida');
  const bruto=redondear(cantidad*precio,cb);
  if(bruto>999999999999999n) throw fail('Importe fuera de rango');
  const ivaValido=p.incluye_iva!=null && ['0','1'].includes(String(p.incluye_iva)) && p.porcentaje_iva!=null;
  const seleccion={...base,precio_id:p.id,modalidad:p.modalidad,cantidad_base:p.cantidad_base,precio_unitario:p.precio};
  if(!ivaValido) return seleccion; // Precio de referencia; no inferir base ni impuesto.
  const tasa=decimal(p.porcentaje_iva,2);
  if(tasa>10000n) throw fail('Tarifa IVA inválida',409);
  const subtotal=Number(p.incluye_iva)?redondear(bruto*10000n,10000n+tasa):bruto;
  const impuesto=Number(p.incluye_iva)?bruto-subtotal:redondear(subtotal*tasa,10000n);
  if(subtotal+impuesto>999999999999999n) throw fail('Importe fuera de rango');
  return {...base,precio_id:p.id,modalidad:p.modalidad,cantidad_base:p.cantidad_base,precio_unitario:p.precio,incluye_iva:p.incluye_iva,porcentaje_iva:p.porcentaje_iva,subtotal:formato(subtotal),impuesto:formato(impuesto),total:formato(subtotal+impuesto),requiere_cotizacion:1}; // Falta verificar condiciones tributarias del cliente.
}
// politica debe provenir de configuración confiable del servidor, nunca del navegador.
async function crearPedido(d,politica) {
  const p=preparar(d), contexto=JSON.stringify(p);
  if(!politica||politica.version!==p.version_politica||!Buffer.isBuffer(politica.sha256)||politica.sha256.length!==32) throw fail('Política de datos no disponible o actualizada',409);
  const hash=crypto.createHash('sha256').update(contexto).digest();
  try {
    return await conTransaccion(db, async conn => {
    // Un reintento exige una verificación NUEVA del mismo contexto.
    const [[existente]]=await conn.execute('SELECT id,numero,estado,subtotal,impuesto,total,solicitud_hash FROM tienda_pedidos WHERE idempotencia=? FOR UPDATE',[p.idempotencia]);
    const verificacion=await consumirVerificacion(conn,{correo:p.cliente.correo,finalidad:'PEDIDO',contexto,solicitudId:d.solicitudId,codigo:d.codigo});
    if(existente) {
      if(!Buffer.isBuffer(existente.solicitud_hash)||existente.solicitud_hash.length!==hash.length||!crypto.timingSafeEqual(existente.solicitud_hash,hash)) throw fail('Solicitud incompatible',409);
      const {solicitud_hash,...resultado}=existente;
      return {...resultado,reutilizado:true};
    }
    if(p.sede_id!==null) { const [[s]]=await conn.execute("SELECT id FROM sedes WHERE id=? AND activo='SI' FOR UPDATE",[p.sede_id]); if(!s) throw fail('Sede no disponible'); }
    const lineas=[]; for(const a of p.articulos) lineas.push(await linea(conn,a));
    let subtotal=0n,impuesto=0n; for(const l of lineas) { if(l.subtotal!==null) subtotal+=decimal(l.subtotal,2); if(l.impuesto!==null) impuesto+=decimal(l.impuesto,2); }
    if(subtotal>999999999999999n||impuesto>999999999999999n||subtotal+impuesto>999999999999999n) throw fail('Importe fuera de rango');
    const cotizar=lineas.some(l=>l.requiere_cotizacion===1);
    // La cabecera conserva los importes parciales conocidos por restricciones NOT NULL.
    // Nunca representa un total definitivo mientras exista revisión pendiente.
    const [c]=await conn.query('INSERT INTO tienda_clientes SET ?', {...p.cliente,tipo_persona:p.cliente.razon_social?'JURIDICA':'NATURAL',correo_verificado_at:new Date()});
    const [au]=await conn.execute('INSERT INTO tienda_autorizaciones_datos (cliente_id,version_politica,politica_sha256,finalidad,aceptado) VALUES (?,?,?,?,1)',[c.insertId,politica.version,politica.sha256,'GESTION_PEDIDO']);
    await conn.execute('UPDATE tienda_verificaciones SET cliente_id=? WHERE id=?',[c.insertId,verificacion]);
    const numero='PM-'+crypto.randomBytes(12).toString('hex').toUpperCase();
    const estado=cotizar?'EN_COTIZACION':'PENDIENTE';
    const [r]=await conn.query('INSERT INTO tienda_pedidos SET ?', {numero,idempotencia:p.idempotencia,solicitud_hash:hash,cliente_id:c.insertId,autorizacion_id:au.insertId,verificacion_id:verificacion,estado,nombre_cliente:p.cliente.nombre,correo_cliente:p.cliente.correo,telefono_cliente:p.cliente.telefono,tipo_documento:p.cliente.tipo_documento,numero_documento:p.cliente.numero_documento,razon_social:p.cliente.razon_social,departamento:p.cliente.departamento,ciudad:p.cliente.ciudad,direccion:p.cliente.direccion,modalidad_entrega:p.modalidad_entrega,sede_id:p.sede_id,subtotal:formato(subtotal),impuesto:formato(impuesto),costo_envio:null,total:null,requiere_cotizacion:Number(cotizar),observaciones:p.observaciones});
    for(const l of lineas) await conn.query('INSERT INTO tienda_pedidos_detalle SET ?', {...l,pedido_id:r.insertId});
    await conn.execute("INSERT INTO tienda_pedidos_estados (pedido_id,estado_nuevo,actor) VALUES (?,?,'CLIENTE')",[r.insertId,estado]);
    const ref={id:r.insertId,cliente_id:c.insertId,verificacion_id:verificacion,correo_cliente:p.cliente.correo};
    const notificacion=await encolarNotificacion(conn,'PEDIDO_RECIBIDO',ref);
    const notificacionPropietario=await encolarNotificacion(conn,'PEDIDO_PROPIETARIO',ref);
    return {id:r.insertId,numero,estado,subtotal:formato(subtotal),impuesto:formato(impuesto),total:null,notificacion,notificacionPropietario};
    });
  } catch(e) {
    // Una confirmación incierta nunca se transforma en un conflicto reintentable.
    if(e?.code==='COMERCIAL_COMMIT_INCIERTO') throw e;
    if(e?.code==='ER_DUP_ENTRY') throw fail('Solicitud duplicada; consulta el pedido mediante verificación',409);
    if(['ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(e?.code)) throw fail('Conflicto temporal; verifica nuevamente la solicitud',409);
    throw e;
  }
}
// Cancelación del cliente: resolución automática conservadora o revisión administrativa.
function prepararCancelacion(d) {
  if(!d||typeof d.numero!=='string'||typeof d.idempotencia!=='string'||!/^PM-[A-F0-9]{24}$/.test(d.numero||'')||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.idempotencia||'')) throw fail('Solicitud inválida');
  return {numero:d.numero,correo:normalizarCorreo(d.correo),motivo:texto(d.motivo,1000,true),idempotencia:d.idempotencia};
}
function contextoCancelacion(d) { return JSON.stringify(prepararCancelacion(d)); }
// Todos los escritores comerciales deben bloquear primero el pedido y validar su estado.
async function evaluarCancelacion(conn,pedido) {
  const [entregas]=await conn.execute('SELECT estado,fecha_despacho,fecha_entrega FROM tienda_entregas WHERE pedido_id=? FOR UPDATE',[pedido.id]);
  const [movimientos]=await conn.execute('SELECT m.tipo FROM tienda_pedidos_detalle d JOIN tienda_inventario_movimientos m ON m.pedido_detalle_id=d.id WHERE d.pedido_id=? FOR UPDATE',[pedido.id]);
  if(entregas.some(e=>['DESPACHADA','ENTREGADA'].includes(e.estado)||e.fecha_despacho||e.fecha_entrega)||movimientos.some(m=>m.tipo==='DESPACHO')) throw fail('El pedido requiere gestión de devolución',409);
  if(!['PENDIENTE','EN_COTIZACION','COTIZADO'].includes(pedido.estado)) return false;
  const [pagos]=await conn.execute('SELECT id FROM tienda_pagos WHERE pedido_id=? FOR UPDATE',[pedido.id]);
  const [cotizaciones]=await conn.execute('SELECT id,estado FROM tienda_cotizaciones WHERE pedido_id=? FOR UPDATE',[pedido.id]);
  const [devoluciones]=await conn.execute('SELECT id FROM tienda_devoluciones WHERE pedido_id=? FOR UPDATE',[pedido.id]);
  // Criterio conservador: cualquier historial financiero, logístico o de inventario requiere revisión.
  return !pagos.length&&!movimientos.length&&!entregas.length&&!devoluciones.length&&!cotizaciones.some(c=>c.estado==='ACEPTADA');
}
async function solicitarCancelacion(d) {
  const p=prepararCancelacion(d);
  try {
    return await conTransaccion(db, async conn => {
    const verificacion=await consumirVerificacion(conn,{correo:p.correo,finalidad:'CANCELACION',contexto:JSON.stringify(p),solicitudId:d.solicitudId,codigo:d.codigo});
    const [[pedido]]=await conn.execute('SELECT id,estado,cliente_id,correo_cliente FROM tienda_pedidos WHERE numero=? AND correo_cliente=? FOR UPDATE',[p.numero,p.correo]);
    if(!pedido || normalizarCorreo(pedido.correo_cliente)!==p.correo) throw fail('Pedido no disponible',404);
    await conn.execute('UPDATE tienda_verificaciones SET cliente_id=? WHERE id=?',[pedido.cliente_id,verificacion]);
    const [[previa]]=await conn.execute('SELECT id,pedido_id,motivo,estado,resuelto_por_tipo FROM tienda_cancelaciones WHERE idempotencia=? FOR UPDATE',[p.idempotencia]);
    if(previa) {
      if(previa.pedido_id!==pedido.id||previa.motivo!==p.motivo) throw fail('Solicitud incompatible',409);
      return {id:previa.id,estado:previa.estado,estadoPedido:pedido.estado,automatica:previa.resuelto_por_tipo==='SISTEMA',reutilizado:true};
    }
    // Los pedidos despachados o entregados se gestionan mediante devoluciones.
    if(!['PENDIENTE','EN_COTIZACION','COTIZADO','CONFIRMADO','EN_PREPARACION','LISTO_PARA_ENTREGA'].includes(pedido.estado)) throw fail('El estado actual no admite esta solicitud',409);
    const [[pendiente]]=await conn.execute("SELECT id FROM tienda_cancelaciones WHERE pedido_id=? AND estado='SOLICITADA' FOR UPDATE",[pedido.id]);
    if(pendiente) throw fail('Ya existe una solicitud pendiente',409);
    const automatica=await evaluarCancelacion(conn,pedido);
    const [r]=await conn.execute("INSERT INTO tienda_cancelaciones (pedido_id,idempotencia,verificacion_id,actor,motivo,estado) VALUES (?,?,?,'CLIENTE',?,'SOLICITADA')",[pedido.id,p.idempotencia,verificacion,p.motivo]);
    if(automatica){
      await conn.execute("UPDATE tienda_cotizaciones SET estado='CANCELADA',actualizado_por=NULL WHERE pedido_id=? AND estado IN ('SOLICITADA','BORRADOR','ENVIADA')",[pedido.id]);
      await conn.execute("UPDATE tienda_pedidos SET estado='CANCELADO',actualizado_por=NULL WHERE id=?",[pedido.id]);
      await conn.execute("UPDATE tienda_cancelaciones SET estado='APROBADA',resuelto_por_tipo='SISTEMA',fecha_resolucion=NOW(),respuesta=? WHERE id=?",['Cancelación automática: sin compromisos comerciales registrados.',r.insertId]);
      await conn.execute("INSERT INTO tienda_pedidos_estados (pedido_id,estado_anterior,estado_nuevo,actor,observacion) VALUES (?,?,'CANCELADO','SISTEMA',?)",[pedido.id,pedido.estado,'Cancelación automática #'+r.insertId+' solicitada por el cliente con verificación de seguridad.']);
    }
    const ref={id:r.insertId,actor:'CLIENTE',verificacion_id:verificacion};
    const notificacion=await encolarNotificacion(conn,automatica?'CANCELACION_APROBADA':'CANCELACION_SOLICITADA',pedido,ref);
    const notificacionPropietario=automatica?'NO_APLICA':await encolarNotificacion(conn,'CANCELACION_PROPIETARIO',pedido,ref);
    return {id:r.insertId,estado:automatica?'APROBADA':'SOLICITADA',estadoPedido:automatica?'CANCELADO':pedido.estado,automatica,reutilizado:false,notificacion,notificacionPropietario};
    });
  } catch(e) {
    if(e?.code==='COMERCIAL_COMMIT_INCIERTO') throw e;
    if(['ER_DUP_ENTRY','ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(e?.code)) throw fail('Solicitud en conflicto; verifica nuevamente',409);
    throw e;
  }
}
module.exports={contextoPedido,crearPedido,contextoCancelacion,solicitarCancelacion};