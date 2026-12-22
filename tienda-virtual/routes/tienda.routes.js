'use strict';

// Montado por tienda-virtual/index.js en /api/tienda.
const express = require('express');
const router = express.Router();
router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
const db = require('../../DB');
const {randomUUID} = require('node:crypto');
const {conTransaccion} = require('../compartidos/backend/transacciones');

const TABLAS = { PRODUCTO: 'tienda_productos', MATERIAL: 'tienda_materiales' };
const COLUMNAS = { PRODUCTO: 'producto_id', MATERIAL: 'material_id' };
const visible = `a.activo=1 AND a.visible=1 AND (a.categoria_id IS NULL OR (c.activo=1 AND c.tipo IN (?, 'AMBOS')))`;
function error(res, status, mensaje) {
    return res.status(status).json({ ok:false, success:false, mensaje });
}
function entero(valor, defecto, max) {
    if (valor === undefined) return defecto;
    if (typeof valor !== 'string' || !/^\d+$/.test(valor)) return null;
    const n = Number(valor);
    return Number.isSafeInteger(n) && n >= 1 && n <= max ? n : null;
}
function manejar(fn) {
    return async (req,res) => {
        try { await fn(req,res); }
        catch (e) {
            console.error('[tienda publica]', { ruta: req.path, codigo: e?.code || e?.name || 'ERROR', errno: e?.errno });
            return error(res,500,'No fue posible consultar el catalogo.');
        }
    };
}
function tipoValido(tipo) { return typeof tipo==='string' && Object.hasOwn(TABLAS,tipo); }
function campos(tipo) {
    return `a.id,a.codigo,a.nombre,a.descripcion,a.unidad,a.categoria_id,c.nombre AS categoria` +
        (tipo === 'MATERIAL' ? ',a.tipo_material,a.proceso,a.color,a.referencia' : '');
}
function imagenSegura(url) {
    if (typeof url !== 'string') return false;
    // Las nuevas fotografías del VPS usan exclusivamente la ruta generada por el servicio.
    if (url.startsWith('/tienda-recursos/img/almacen/')) {
        return require('../servicios/imagenes.service').rutaImagenLocal(url);
    }
    if (/^\/tienda-recursos\/img\/productos\/[\w.-]+$/i.test(url) && !url.includes('..')) return true;
    if (/^\/?img\/[\w./% -]+$/i.test(url) && !url.includes('..') && !/%(?:2e|2f|5c)/i.test(url)) return true;
    try { const u = new URL(url); return u.protocol === 'https:' && u.hostname === 'res.cloudinary.com' && !u.username && !u.password && !u.port; }
    catch { return false; }
}
// Mantener los precios visibles, pero distinguir los que admiten pedidos.
function decimalValido(v,enteros,escala) {
    return (typeof v==='string'||(typeof v==='number'&&Number.isFinite(v))) &&
        new RegExp(`^\\d{1,${enteros}}(?:\\.\\d{1,${escala}})?$`).test(String(v));
}
function estadoPrecio(p, unidad) {
    const iva = ['number','string'].includes(typeof p.incluye_iva) && ['0','1'].includes(String(p.incluye_iva)) &&
        decimalValido(p.porcentaje_iva,3,2) &&
        Number(p.porcentaje_iva)>=0 && Number(p.porcentaje_iva)<=100;
    const unidadValida = Boolean(unidad) && p.unidad===unidad;
    const baseValida = decimalValido(p.cantidad_base,12,3) && Number(p.cantidad_base)>0 && ['UNITARIO','LOTE'].includes(p.modalidad) &&
        (p.modalidad!=='UNITARIO' || Number(p.cantidad_base)===1);
    const precioValido = decimalValido(p.precio,13,2);
    const disponibleSolicitud = unidadValida && baseValida && precioValido;
    return {...p,iva_configurado:iva,disponible_pedido:iva&&disponibleSolicitud,
        disponible_solicitud:disponibleSolicitud, requiere_revision_tributaria:disponibleSolicitud&&!iva};
}
function estadoArticulo(precios) {
    return {requiere_cotizacion:!precios.some(p=>p.disponible_solicitud),
        disponible_solicitud:precios.some(p=>p.disponible_solicitud),
        requiere_revision_tributaria:precios.some(p=>p.requiere_revision_tributaria),
        disponible_pedido:precios.some(p=>p.disponible_pedido),
        iva_pendiente:precios.some(p=>!p.iva_configurado)};
}
async function enriquecer(tipo, articulos) {
    if (!articulos.length) return [];
    const col = COLUMNAS[tipo];
    const ids = articulos.map(a=>a.id);
    const marks = ids.map(()=>'?').join(',');
    const [variantes] = await db.query(`SELECT id,${col} AS articulo_id,codigo,nombre,color,tamano,presentacion,unidad,cantidad_presentacion FROM tienda_variantes WHERE activo=1 AND ${col} IN (${marks}) ORDER BY id`,ids);
    const vid = variantes.map(v=>v.id);
    const filtro = `(${col} IN (${marks})${vid.length ? ` OR variante_id IN (${vid.map(()=>'?').join(',')})` : ''})`;
    const params = [...ids,...vid];
    const [imagenes] = await db.query(`SELECT id,${col} AS articulo_id,variante_id,url,texto_alt,principal,orden FROM tienda_imagenes WHERE activo=1 AND ${filtro} ORDER BY principal DESC,orden,id`,params);
    const [precios] = await db.query(`SELECT id,${col} AS articulo_id,variante_id,modalidad,cantidad_base,unidad,precio,moneda,incluye_iva,porcentaje_iva FROM tienda_precios_historial WHERE activo=1 AND tipo_precio='VENTA' AND moneda='COP' AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW()) AND ${filtro} ORDER BY modalidad,cantidad_base,id`,params);
    const imgs = imagenes.filter(i=>imagenSegura(i.url));
    const datos = (lista, clave, id) => lista.filter(x=>x[clave]===id);
    return articulos.map(a=>{
        const p = datos(precios,'articulo_id',a.id).map(x=>estadoPrecio(x,a.unidad));
        const v = datos(variantes,'articulo_id',a.id).map(x=>{
            const pv = datos(precios,'variante_id',x.id).map(y=>estadoPrecio(y,x.unidad||a.unidad));
            return {...x,imagenes:datos(imgs,'variante_id',x.id),precios:pv,...estadoArticulo(pv)};
        });
        return {...a,tipo,clave:`${tipo}:${a.id}`,imagenes:datos(imgs,'articulo_id',a.id),precios:p,variantes:v,...estadoArticulo(p),requiere_cotizacion:!p.some(x=>x.disponible_solicitud) && !v.some(x=>x.disponible_solicitud)};
    });
}
router.get('/categorias',manejar(async(req,res)=>{
    const [categorias] = await db.query('SELECT id,nombre,descripcion,tipo,orden FROM tienda_categorias WHERE activo=1 ORDER BY orden,nombre,id');
    res.json({ok:true,success:true,categorias});
}));
async function listar(req,res,tipo) {
    const pagina = entero(req.query.pagina,1,10000);
    const limite = entero(req.query.limite,24,100);
    const categoria = entero(req.query.categoria,null,2147483647);
    if (pagina===null || limite===null || (req.query.categoria!==undefined && categoria===null)) return error(res,400,'Paginacion o categoria invalida.');
    const q = req.query.q === undefined ? '' : req.query.q;
    if (typeof q !== 'string' || q.length>150) return error(res,400,'Busqueda invalida.');
    const where = [visible];
    const params = [tipo];
    if (categoria!==null) { where.push('a.categoria_id=?'); params.push(categoria); }
    if (q.trim()) {
        const columnas = ['a.nombre','a.codigo','a.descripcion',...(tipo==='MATERIAL'?['a.tipo_material','a.proceso','a.color','a.referencia']:[])];
        where.push('('+columnas.map(c=>`LOCATE(?,${c})>0`).join(' OR ')+')');
        params.push(...columnas.map(()=>q.trim()));
    }
    if (tipo==='MATERIAL') for (const k of ['tipo_material','proceso','color','referencia']) {
        if (req.query[k]===undefined) continue;
        if (typeof req.query[k]!=='string' || req.query[k].length>255) return error(res,400,'Filtro invalido.');
        where.push(`a.${k}=?`); params.push(req.query[k]);
    }
    const from = `FROM ${TABLAS[tipo]} a LEFT JOIN tienda_categorias c ON c.id=a.categoria_id WHERE ${where.join(' AND ')}`;
    const [[{total}]] = await db.query(`SELECT COUNT(*) AS total ${from}`,params);
    const [rows] = await db.query(`SELECT ${campos(tipo)} ${from} ORDER BY a.nombre,a.id LIMIT ? OFFSET ?`,[...params,limite,(pagina-1)*limite]);
    const articulos = await enriquecer(tipo,rows);
    res.json({ok:true,success:true,tipo,articulos,pagina,limite,total:Number(total),paginas:Math.ceil(Number(total)/limite)});
}
router.get('/productos',manejar((req,res)=>listar(req,res,'PRODUCTO')));
router.get('/materiales',manejar((req,res)=>listar(req,res,'MATERIAL')));
router.get('/articulos/:tipo/:id',manejar(async(req,res)=>{
    const tipo = req.params.tipo.toUpperCase();
    const id = entero(req.params.id,null,2147483647);
    if (!tipoValido(tipo) || id===null) return error(res,400,'Articulo invalido.');
    const [rows] = await db.query(`SELECT ${campos(tipo)} FROM ${TABLAS[tipo]} a LEFT JOIN tienda_categorias c ON c.id=a.categoria_id WHERE ${visible} AND a.id=?`,[tipo,id]);
    if (!rows.length) return error(res,404,'Articulo no disponible.');
    const [articulo] = await enriquecer(tipo,rows);
    res.json({ok:true,success:true,articulo});
}));
// No publica precios de compra/servicio, inventario interno ni datos administrativos.
// Los decimales se conservan tal como los devuelve mysql2; validar importes al crear pedidos.
// No se asignan precios a variantes por inferencia ni se sustituye NULL por cero.
// Operaciones de pedido: habilitación explícita tras validar política y SMTP.
const {contextoPedido,crearPedido,contextoCancelacion,solicitarCancelacion} = require('../servicios/pedidos.service');
const {emitirCodigo,verificarCodigo,normalizarCorreo,consumirVerificacion} = require('../servicios/verificacion.service');
const {generarComprobantePedido} = require('../servicios/pdf.service');
function fallo(mensaje,status=400) { return Object.assign(new Error(mensaje),{status}); }
function operacion(fn) {
    return async(req,res)=>{
        res.set('Cache-Control','no-store');
        try {
            if(process.env.TIENDA_PEDIDOS_HABILITADOS!=='true') throw fallo('Pedidos temporalmente no habilitados.',503);
            if(req.method==='POST' && (!req.is('application/json') || !process.env.TIENDA_ORIGEN_PUBLICO || req.get('origin')!==process.env.TIENDA_ORIGEN_PUBLICO)) throw fallo('Origen o formato no autorizado.',403);
            await fn(req,res);
        } catch(e) {
            const status=e?.code==='COMERCIAL_COMMIT_INCIERTO'?409:
                Number.isInteger(e?.status)&&e.status>=400&&e.status<500?e.status:e?.status===503?503:500;
            if(e?.code==='COMERCIAL_COMMIT_INCIERTO') return error(res,409,'No se pudo confirmar el resultado. Consulta el estado antes de volver a intentarlo.');
            if(status===500) console.error('[tienda pedidos]',e?.code||e?.name||'ERROR');
            return error(res,status,status===500?'No fue posible completar la operación.':e.message);
        }
    };
}
function politica() {
    const version=process.env.TIENDA_POLITICA_VERSION;
    const hash=process.env.TIENDA_POLITICA_SHA256;
    const url=process.env.TIENDA_POLITICA_URL;
    if(!version||version.length>50||! /^[a-f0-9]{64}$/i.test(hash||'')||!url) throw fallo('Política de datos pendiente de configuración.',503);
    let u; try {u=new URL(url);} catch {throw fallo('Política no disponible.',503);}
    if(u.protocol!=='https:'||u.username||u.password) throw fallo('Política no disponible.',503);
    return {version,sha256:Buffer.from(hash,'hex'),url:u.href};
}
router.get('/politica',operacion(async(req,res)=>{
    const p=politica(); res.json({ok:true,version:p.version,url:p.url});
}));
function contextoOperacion(d) {
    if(!d||typeof d!=='object'||Array.isArray(d)) throw fallo('Solicitud inválida.');
    if(d.finalidad==='PEDIDO') {
        if(!d.pedido||typeof d.pedido!=='object'||Array.isArray(d.pedido)) throw fallo('Pedido inválido.');
        if(d.pedido.version_politica!==politica().version) throw fallo('Actualiza la política de datos.',409);
        return {correo:normalizarCorreo(d.pedido.correo),finalidad:d.finalidad,contexto:contextoPedido(d.pedido)};
    }
    if(d.finalidad==='CANCELACION') {
        return {correo:normalizarCorreo(d.correo),finalidad:d.finalidad,contexto:contextoCancelacion(d)};
    }
    if(d.finalidad!=='CONSULTA_PEDIDO'||typeof d.numero!=='string'||!/^PM-[A-F0-9]{24}$/.test(d.numero||'')) throw fallo('Operación inválida.');
    const correo=normalizarCorreo(d.correo);
    return {correo,finalidad:d.finalidad,contexto:JSON.stringify({numero:d.numero,correo})};
}
router.post('/verificaciones/emitir',operacion(async(req,res)=>{
    const datos=contextoOperacion(req.body);
    // No enviar códigos de consulta/cancelación a correos ajenos al pedido.
    // Respuesta indistinguible en contenido para datos que no coinciden.
    if(datos.finalidad!=='PEDIDO') {
        const [[pedido]]=await db.execute('SELECT correo_cliente FROM tienda_pedidos WHERE numero=? AND correo_cliente=?',[req.body.numero,datos.correo]);
        if(!pedido || normalizarCorreo(pedido.correo_cliente)!==datos.correo)
            return res.json({ok:true,solicitudId:randomUUID(),expiraEnSegundos:300});
    }
    const r=await emitirCodigo({...datos,ip:req.ip});
    res.json({ok:true,...r});
}));
router.post('/verificaciones/validar',operacion(async(req,res)=>{
    const datos=contextoOperacion(req.body);
    const r=await verificarCodigo({...datos,solicitudId:req.body.solicitudId,codigo:req.body.codigo});
    if(!r.verificado) return error(res,403,'Código inválido o vencido.');
    res.json({ok:true,verificado:true});
}));
router.post('/pedidos',operacion(async(req,res)=>{
    const d=req.body;
    if(!d||typeof d!=='object'||Array.isArray(d)||!d.pedido||typeof d.pedido!=='object'||Array.isArray(d.pedido)) throw fallo('Pedido inválido.');
    const r=await crearPedido({...d.pedido,solicitudId:d.solicitudId,codigo:d.codigo},politica());
    res.status(r.reutilizado?200:201).json({ok:true,notificacion:r.reutilizado?'NO_REENVIADA':r.notificacion,notificacionPropietario:r.reutilizado?'NO_REENVIADA':r.notificacionPropietario,pedido:{numero:r.numero,estado:r.estado,subtotal:r.subtotal,impuesto:r.impuesto,total:r.total,requiere_revision: r.total==null || ['PENDIENTE','EN_COTIZACION','COTIZADO'].includes(r.estado)}});
}));
// Liquidación histórica para el comprobante público; no expone datos administrativos.
async function consultarImpuestosComprobante(c,pedido){
    const [conceptos]=await c.execute(`SELECT codigo,efecto,decision,monto,alcance FROM tienda_pedidos_impuestos WHERE pedido_id=? ORDER BY id`,[pedido.id]);
    const pendiente=(motivo)=>({estado:'PENDIENTE_REVISION',motivo,neto_recibir:null,retenciones:null});
    if(!conceptos.length) return pendiente('No existe liquidacion tributaria registrada.');
    const centavos=v=>{if(typeof v!=='string'&&(typeof v!=='number'||!Number.isFinite(v)))throw new Error('Monto invalido');const s=String(v); if(!/^\d{1,13}(?:\.\d{1,2})?$/.test(s)) throw new Error('Monto invalido'); const [a,b='']=s.split('.'); return BigInt(a)*100n+BigInt(b.padEnd(2,'0'));};
    const formato=n=>`${n/100n}.${String(n%100n).padStart(2,'0')}`;
    const efectos={IVA:'SUMA',RETEFUENTE:'RESTA',RETEICA:'RESTA'};
    const sumas={IVA:0n,RETEFUENTE:0n,RETEICA:0n}, vistos=new Set();
    try{
        for(const x of conceptos){
            if(typeof x.codigo!=='string'||!Object.hasOwn(efectos,x.codigo)||x.efecto!==efectos[x.codigo]||!['APLICA','NO_APLICA'].includes(x.decision)) return pendiente('Concepto historico incompatible.');
            if(typeof x.alcance!=='string'||!x.alcance.trim())return pendiente('Alcance tributario pendiente.');
            const clave=JSON.stringify([x.codigo,x.alcance.trim()]);
            if(vistos.has(clave)) return pendiente('Alcance tributario duplicado.');
            vistos.add(clave);
            const monto=centavos(x.monto);
            if(x.decision==='NO_APLICA'&&monto!==0n) return pendiente('Monto incompatible con la decision.');
            sumas[x.codigo]+=monto;
        }
        if(!Object.keys(efectos).every(k=>conceptos.some(x=>x.codigo===k))) return pendiente('Faltan conceptos tributarios.');
        if(pedido.total==null||pedido.costo_envio==null||sumas.IVA!==centavos(pedido.impuesto)) return pendiente('Total o IVA pendiente de conciliacion.');
        const total=centavos(pedido.total), retenciones=sumas.RETEFUENTE+sumas.RETEICA;
        if(total!==centavos(pedido.subtotal)-centavos(pedido.descuento)+sumas.IVA+centavos(pedido.costo_envio)||retenciones>total) return pendiente('Liquidacion incompatible con el total del pedido.');
        return {estado:'REGISTRADA',iva:formato(sumas.IVA),retefuente:formato(sumas.RETEFUENTE),reteica:formato(sumas.RETEICA),retenciones:formato(retenciones),total_venta:formato(total),neto_recibir:formato(total-retenciones)};
    }catch(e){return pendiente('Montos historicos invalidos; requiere revision.');}
}
// Cada descarga exige una verificación nueva y vinculada al número y correo.
router.post('/pedidos/comprobante',operacion(async(req,res)=>{
    const d=req.body;
    if(!d||typeof d!=='object'||Array.isArray(d))throw fallo('Solicitud inválida.');
    const datos=contextoOperacion({...d,finalidad:'CONSULTA_PEDIDO'});
    const pdf=await conTransaccion(db,async conn=>{
        await consumirVerificacion(conn,{...datos,solicitudId:d.solicitudId,codigo:d.codigo});
        const [[pedido]]=await conn.execute('SELECT * FROM tienda_pedidos WHERE numero=? AND correo_cliente=?',[d.numero,datos.correo]);
        if(!pedido || normalizarCorreo(pedido.correo_cliente)!==datos.correo) throw fallo('Pedido no disponible.',404);
        const [detalles]=await conn.execute('SELECT * FROM tienda_pedidos_detalle WHERE pedido_id=? ORDER BY id LIMIT 1001',[pedido.id]);
        const impuestos=await consultarImpuestosComprobante(conn,pedido);
        return generarComprobantePedido(pedido,detalles,impuestos);
    });
    res.type('application/pdf').attachment(`Pedido_${d.numero}.pdf`).send(pdf);
}));
// Consulta de estado: OTP independiente, de un solo uso.
router.post('/pedidos/consultar',operacion(async(req,res)=>{
    const d=req.body;
    if(!d||typeof d!=='object'||Array.isArray(d))throw fallo('Solicitud inválida.');
    const datos=contextoOperacion({...d,finalidad:'CONSULTA_PEDIDO'});
    const resultado=await conTransaccion(db,async conn=>{
        await consumirVerificacion(conn,{...datos,solicitudId:d.solicitudId,codigo:d.codigo});
        const [[p]]=await conn.execute('SELECT id,numero,correo_cliente,estado,subtotal,impuesto,total FROM tienda_pedidos WHERE numero=? AND correo_cliente=? FOR UPDATE',[d.numero,datos.correo]);
        if(!p || normalizarCorreo(p.correo_cliente)!==datos.correo) throw fallo('Pedido no disponible.',404);
        const [[c]]=await conn.execute('SELECT estado,resuelto_por_tipo FROM tienda_cancelaciones WHERE pedido_id=? ORDER BY id DESC LIMIT 1',[p.id]);
        return {pedido:{numero:p.numero,estado:p.estado,subtotal:p.subtotal,impuesto:p.impuesto,total:p.total},cancelacion:c||null};
    });
    res.json({ok:true,...resultado});
}));
// Cancelación automática o solicitud administrativa; nunca autoriza reembolso.
router.post('/pedidos/cancelacion',operacion(async(req,res)=>{
    const d=req.body;
    if(!d||typeof d!=='object'||Array.isArray(d)) throw fallo('Solicitud inválida.');
    const r=await solicitarCancelacion(d);
    // Las notificaciones se persistieron con la operación, sin SMTP directo ni duplicados.
    const notificacion=r.reutilizado?'NO_REENVIADA':r.notificacion;
    res.status(r.reutilizado?200:201).json({ok:true,cancelacion:{id:r.id,estado:r.estado,estadoPedido:r.estadoPedido,automatica:r.automatica,reutilizado:!!r.reutilizado},notificacion,notificacionPropietario:r.reutilizado?'NO_REENVIADA':r.notificacionPropietario});
}));
module.exports = router;