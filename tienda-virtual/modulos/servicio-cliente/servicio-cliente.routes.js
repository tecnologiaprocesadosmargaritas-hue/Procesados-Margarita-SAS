'use strict';
/**
 * PROCESADOS MARGARITA S.A.S. | Gestión Comercial — Servicio al cliente.
 * Montaje: /api/tienda/admin/servicio-cliente.
 * MySQL 8.0 / mysql2-promise. Sin migraciones ni acceso público.
 * Solicitudes, decisiones y ejecución financiera/física son separadas.
 * Orden de bloqueo: pedido, registros asociados, inventarios por ID.
 * No se ejecutan transferencias bancarias ni se envían correos directamente.
 */
const express = require('express');
const { createHash, randomUUID } = require('node:crypto');
const V = require('../../compartidos/backend/validaciones');
const R = require('../../compartidos/backend/respuestas');
const { conTransaccion, obtenerPool } = require('../../compartidos/backend/transacciones');
const { registrarAuditoria } = require('../../servicios/auditoria.service');
const {encolarNotificacion}=require('../../servicios/correo');
const router = express.Router();

const CANCELACIONES = ['SOLICITADA','APROBADA','RECHAZADA','RETIRADA'];
const DEVOLUCIONES = ['SOLICITADA','APROBADA','RECHAZADA','COMPLETADA','CANCELADA'];
const TIPOS = ['DEVOLUCION_ARTICULO','REEMBOLSO'];
const CANCELABLES = ['PENDIENTE','EN_COTIZACION','COTIZADO','CONFIRMADO','EN_PREPARACION','LISTO_PARA_ENTREGA'];
const DESPACHADOS = ['DESPACHADO','ENTREGADO'];
const PEDIDOS = [...CANCELABLES,...DESPACHADOS,'CANCELADO','RECHAZADO','COMPLETADO'];
const CONSUMEN = ['SOLICITADA','APROBADA','COMPLETADA'];
const COLUMNAS_ART = ['producto_id','material_id','variante_id'];
const MAX = 999999999999999n;
const LIMITE_HISTORIAL = 2000;
const dt = (c,a=c.split('.').pop()) => "DATE_FORMAT("+c+",'%Y-%m-%d %H:%i:%s') AS "+a;
const P = `p.id,p.numero,p.cliente_id,p.sede_id,p.estado,p.nombre_cliente,p.correo_cliente,
 p.moneda,p.total,p.verificacion_id,${dt('p.created_at')},${dt('p.updated_at')}`;
const C = `x.id,x.pedido_id,x.actor,x.solicitado_por,x.verificacion_id,x.motivo,x.estado,
 x.resuelto_por,x.resuelto_por_tipo,x.respuesta,${dt('x.fecha_resolucion')},${dt('x.created_at')},${dt('x.updated_at')}`;
const D = `x.id,x.pedido_id,x.pedido_detalle_id,x.pago_id,x.cancelacion_id,x.tipo,x.cantidad,
 x.monto_reembolso,x.moneda,x.motivo,x.estado,x.movimiento_inventario_id,x.gasto_diario_id,
 x.referencia_reembolso,x.resuelto_por,x.observacion,${dt('x.fecha_resolucion')},
 ${dt('x.fecha_completada')},${dt('x.created_at')},${dt('x.updated_at')}`;
const EXTRA = 'p.numero AS pedido_numero,p.estado AS pedido_estado,p.nombre_cliente,p.correo_cliente,p.total AS pedido_total,p.moneda AS pedido_moneda';
const CP = ' FROM tienda_cancelaciones x JOIN tienda_pedidos p ON p.id=x.pedido_id';
const DP = ' FROM tienda_devoluciones x JOIN tienda_pedidos p ON p.id=x.pedido_id';
const INV = 'id,sede_id,producto_id,material_id,variante_id,unidad,existencia,reservado,activo';

function exigir(ok,status,mensaje,codigo='SERVICIO_CLIENTE'){
    if(!ok)throw new R.ErrorComercial(status,mensaje,codigo);
}
function confirmar(v){exigir(v===true,400,'Confirma expresamente la operación.','CONFIRMACION_REQUERIDA');}
function usuario(req){return V.id(req.comercial.usuarioId,'usuario');}
function empleado(req){return V.id(req.comercial.empleadoId,'empleado');}
function igual(a,b){return String(a)===String(b);}
function activo(v){return Number(v)===1;}
function hash(x){return createHash('sha256').update(JSON.stringify(x)).digest('hex');}
function version(v,x){
    exigir(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),400,'Versión de control requerida.');
    exigir(v===hash(x),409,'El registro cambió. Actualiza la consulta.','VERSION_DESACTUALIZADA');
}
function tx(req,fn,escritura=false){return conTransaccion(req.app,fn,{reintentos:escritura?2:0});}
function razon(v,campo='motivo'){return V.texto(v,campo,{max:1000,multilinea:true});}
function unidades(v,e){
    const s=V.decimal(v,'monto o cantidad',{precision:15,escala:e});
    return BigInt(s.replace('.',''));
}
function exacto(n,e){
    exigir(n>=0n&&n<=MAX,409,'La cantidad o monto excede el rango permitido.');
    const s=n.toString().padStart(e+1,'0');
    return s.slice(0,-e)+'.'+s.slice(-e);
}
const dinero=v=>unidades(v,2),cantidad=v=>unidades(v,3);
function totalSeguro(v){const n=Number(v);exigir(Number.isSafeInteger(n)&&n>=0,500,'Total inválido.');return n;}
async function fila(c,sql,params,mensaje){
    const [r]=await c.execute(sql,params);
    exigir(r.length===1,404,mensaje);return r[0];
}
async function filas(c,sql,params,bloquear=false,max=LIMITE_HISTORIAL){
    const [r]=await c.execute(sql+' LIMIT '+(max+1)+(bloquear?' FOR UPDATE':''),params);
    exigir(r.length<=max,409,'Volumen de registros superior al límite de conciliación.');return r;
}
function audit(req,c,entidad,accion,id,anterior,nuevo){
    return registrarAuditoria(c,{usuarioId:usuario(req),empleadoId:empleado(req),entidad,accion,registroId:id,anterior,nuevo});
}
function publicacion(x){return {...x,version_control:hash(x)};}
function finFiltro(f,alias){return f==='9999-12-31'?alias+'<=?':alias+'<DATE_ADD(?,INTERVAL 1 DAY)';}
function valorFin(f){return f==='9999-12-31'?f+' 23:59:59.999999':f;}

router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.comercial?.ruta!=='/comercial-servicio-cliente'||!['SADM','ADM'].includes(req.comercial.codigoRol))
        return R.fallo(res,403,'Acceso no autorizado a Servicio al cliente.');
    if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
        const origen=process.env.TIENDA_ORIGEN_ADMIN;
        if(!origen||req.get('origin')!==origen)return R.fallo(res,403,'Origen administrativo no autorizado.');
        if(!req.is('application/json'))return R.fallo(res,415,'La operación requiere JSON.');
    }
    return next();
});
router.use(express.json({limit:'128kb',strict:true}));

// ==================== CONSULTAS, FILTROS E INDICADORES ====================
function filtros(q,tipo,permitirPagina=true){
    const base=['estado','pedido_id','buscar','desde','hasta'];
    const extras=tipo==='cancelaciones'?['actor','resuelto_por_tipo']:tipo==='devoluciones'?['tipo']:[];
    V.camposPermitidos(q,[...base,...extras,...(permitirPagina?['pagina','limite']:[])]);
    const f=[],v=[];
    const a=tipo==='pedidos'?'p':'x';
    const e=V.opcion(q.estado,'estado',tipo==='cancelaciones'?CANCELACIONES:tipo==='devoluciones'?DEVOLUCIONES:PEDIDOS,{opcional:true});
    if(e){f.push(a+'.estado=?');v.push(e);}
    const pedido=V.id(q.pedido_id,'pedido_id',true);
    if(pedido!==null){f.push('p.id=?');v.push(pedido);}
    const buscar=V.texto(q.buscar,'buscar',{max:150,opcional:true});
    if(buscar){f.push('(LOCATE(?,p.numero)>0 OR LOCATE(?,p.nombre_cliente)>0 OR LOCATE(?,p.correo_cliente)>0)');v.push(buscar,buscar,buscar);}
    const {desde,hasta}=V.rangoFechas(q.desde,q.hasta);
    if(desde){f.push(a+'.created_at>=?');v.push(desde);}
    if(hasta){f.push(finFiltro(hasta,a+'.created_at'));v.push(valorFin(hasta));}
    if(tipo==='cancelaciones'){
        const actor=V.opcion(q.actor,'actor',['CLIENTE','ADMINISTRADOR'],{opcional:true});
        const resuelto=V.opcion(q.resuelto_por_tipo,'resuelto_por_tipo',['ADMINISTRADOR','SISTEMA'],{opcional:true});
        if(actor){f.push('x.actor=?');v.push(actor);}
        if(resuelto){f.push('x.resuelto_por_tipo=?');v.push(resuelto);}
    }
    if(tipo==='devoluciones'){
        const t=V.opcion(q.tipo,'tipo',TIPOS,{opcional:true});
        if(t){f.push('x.tipo=?');v.push(t);}
    }
    return {where:f.length?' WHERE '+f.join(' AND '):'',v};
}
router.get('/opciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>{
        const [[reloj]]=await c.execute(`SELECT ${dt('NOW()','ahora')},DATE_FORMAT(UTC_TIMESTAMP()-INTERVAL 5 HOUR,'%Y-%m-%d') AS hoy`);
        return {...reloj,estados_cancelaciones:CANCELACIONES,estados_devoluciones:DEVOLUCIONES,
            tipos_devolucion:TIPOS,estados_pedidos:PEDIDOS,moneda:'COP',
            fecha_comercial:'COLOMBIA',notificaciones:'COLA_PENDIENTE_DESPACHADOR'};
    });
    return R.exito(res,datos);
}));
router.get('/resumen',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['desde','hasta']);
    const {desde,hasta}=V.rangoFechas(req.query.desde,req.query.hasta),f=[],v=[];
    if(desde){f.push('created_at>=?');v.push(desde);}
    if(hasta){f.push(finFiltro(hasta,'created_at'));v.push(valorFin(hasta));}
    const w=f.length?' WHERE '+f.join(' AND '):'';
    const datos=await tx(req,async c=>{
        const [cancelaciones]=await c.execute('SELECT estado,COUNT(*) cantidad FROM tienda_cancelaciones'+w+' GROUP BY estado',v);
        const [devoluciones]=await c.execute('SELECT tipo,estado,moneda,COUNT(*) cantidad,COALESCE(SUM(monto_reembolso),0) monto FROM tienda_devoluciones'+w+' GROUP BY tipo,estado,moneda',v);
        const [[r]]=await c.execute(`SELECT ${dt('NOW()','fecha_consulta')}`);
        return {...r,cancelaciones,devoluciones,alcance:'SOLICITUDES_POR_FECHA_CREACION; NO EQUIVALE A FLUJO DE CAJA'};
    });
    return R.exito(res,datos);
}));
for(const [nombre,from,campos,alias] of [
    ['cancelaciones',CP,C+','+EXTRA,'x'],['devoluciones',DP,D+','+EXTRA,'x'],
    ['pedidos',' FROM tienda_pedidos p',P,'p']
]){
    router.get('/'+nombre,R.asincrono(async(req,res)=>{
        const {where,v}=filtros(req.query,nombre),{pagina,limite,offset}=V.paginacion(req.query);
        const datos=await tx(req,async c=>{
            const [[n]]=await c.execute('SELECT COUNT(*) total'+from+where,v);
            const [registros]=await c.execute('SELECT '+campos+from+where+' ORDER BY '+alias+'.created_at DESC,'+alias+'.id DESC LIMIT ? OFFSET ?',[...v,String(limite),String(offset)]);
            return {registros,total:totalSeguro(n.total)};
        });
        return R.paginado(res,datos.registros,datos.total,pagina,limite);
    }));
}

// Exportaciones del conjunto filtrado, sin correos, OTP ni motivos privados.
for(const [nombre,from,entidad,campos] of [
    ['cancelaciones',CP,'CANCELACION',[
        'x.id','x.pedido_id','p.numero AS pedido_numero','x.actor','x.estado','p.estado AS pedido_estado',
        dt('x.created_at'),dt('x.fecha_resolucion'),'x.resuelto_por_tipo'
    ]],
    ['devoluciones',DP,'DEVOLUCION',[
        'x.id','x.pedido_id','p.numero AS pedido_numero','x.tipo','x.estado','x.cantidad','x.monto_reembolso','x.moneda',
        'x.movimiento_inventario_id','x.gasto_diario_id',dt('x.created_at'),dt('x.fecha_completada')
    ]]
]){
    router.get('/'+nombre+'/exportar',R.asincrono(async(req,res)=>{
        const {where,v}=filtros(req.query,nombre,false);
        const registros=await tx(req,async c=>{
            const r=await filas(c,'SELECT '+campos.join(',')+from+where+' ORDER BY x.id DESC',v,false,10000);
            await audit(req,c,entidad,'EXPORTAR',null,null,null);return r;
        });
        const ExcelJS=require('exceljs'),libro=new ExcelJS.Workbook(),hoja=libro.addWorksheet(nombre);
        hoja.columns=campos.map(s=>{const k=s.split(/ AS /i).pop().split('.').pop();return {header:k,key:k,width:23};});
        hoja.addRows(registros);
        hoja.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
        hoja.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF174E60'}};
        hoja.views=[{state:'frozen',ySplit:1}];
        hoja.autoFilter={from:{row:1,column:1},to:{row:1,column:campos.length}};
        return res.attachment(nombre+'.xlsx').type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(await libro.xlsx.writeBuffer()));
    }));
}

// ==================== EXPEDIENTE Y CONCILIACIÓN DE PEDIDO ====================
async function pedido(c,id,lock=false){
    return fila(c,'SELECT '+P+' FROM tienda_pedidos p WHERE p.id=?'+(lock?' FOR UPDATE':''),[id],'Pedido no encontrado.');
}
async function expediente(c,id,lock=false){
    const p=await pedido(c,id,lock);
    const detalle=await filas(c,'SELECT id,pedido_id,producto_id,material_id,variante_id,codigo,nombre,unidad,cantidad,total FROM tienda_pedidos_detalle WHERE pedido_id=? ORDER BY id',[id],lock);
    const cancelaciones=await filas(c,'SELECT '+C+' FROM tienda_cancelaciones x WHERE x.pedido_id=? ORDER BY x.id',[id],lock);
    const devoluciones=await filas(c,'SELECT '+D+' FROM tienda_devoluciones x WHERE x.pedido_id=? ORDER BY x.id',[id],lock);
    const pagos=await filas(c,`SELECT id,pedido_id,estado,moneda,monto,metodo,referencia,gasto_diario_id,${dt('fecha_pago')} FROM tienda_pagos WHERE pedido_id=? ORDER BY id`,[id],lock);
    const entregas=await filas(c,`SELECT id,estado,sede_id,${dt('fecha_despacho')},${dt('fecha_entrega')} FROM tienda_entregas WHERE pedido_id=? ORDER BY id`,[id],lock);
    const cotizaciones=await filas(c,'SELECT id,numero,estado,version,total FROM tienda_cotizaciones WHERE pedido_id=? ORDER BY id',[id],lock);
    const movimientos=await filas(c,`SELECT m.id,m.inventario_id,m.pedido_detalle_id,m.tipo,m.cantidad
       FROM tienda_inventario_movimientos m JOIN tienda_pedidos_detalle l ON l.id=m.pedido_detalle_id
       WHERE l.pedido_id=? ORDER BY m.id`,[id],lock);
    return {p,detalle,cancelaciones,devoluciones,pagos,entregas,cotizaciones,movimientos};
}
function importeReembolsos(f,pagoId,excluir=null,estados=CONSUMEN){
    let total=0n;
    for(const x of f.devoluciones){
        if(x.tipo!=='REEMBOLSO'||!igual(x.pago_id,pagoId)||igual(x.id,excluir)||!estados.includes(x.estado))continue;
        exigir(x.moneda===f.p.moneda&&x.monto_reembolso!==null,409,'Reembolso histórico incompatible.');
        total+=dinero(x.monto_reembolso);
    }
    return total;
}
function cantidadDevuelta(f,lineaId,excluir=null){
    return f.devoluciones.filter(x=>x.tipo==='DEVOLUCION_ARTICULO'&&igual(x.pedido_detalle_id,lineaId)&&!igual(x.id,excluir)&&CONSUMEN.includes(x.estado))
        .reduce((s,x)=>s+cantidad(x.cantidad),0n);
}
function articuloCoincide(i,l,p){
    const cols=COLUMNAS_ART.filter(k=>l[k]!=null);
    return cols.length===1&&COLUMNAS_ART.filter(k=>i[k]!=null).length===1&&igual(i[cols[0]],l[cols[0]])&&
        i.unidad===l.unidad&&igual(i.sede_id,p.sede_id);
}
function saldosMovimiento(f){
    const mapa=new Map();
    for(const m of f.movimientos){
        const l=f.detalle.find(x=>igual(x.id,m.pedido_detalle_id));
        exigir(l,409,'Movimiento sin línea de pedido.');
        const key=m.inventario_id+':'+m.pedido_detalle_id;
        const a=mapa.get(key)??{inventario_id:m.inventario_id,linea:l,reserva:0n,despacho:0n,retorno:0n};
        const q=cantidad(m.cantidad);
        exigir(q>0n,409,'Movimiento histórico sin cantidad positiva.');
        if(m.tipo==='RESERVA')a.reserva+=q;
        else if(m.tipo==='LIBERACION')a.reserva-=q;
        else if(m.tipo==='DESPACHO'){a.reserva-=q;a.despacho+=q;}
        else if(m.tipo==='DEVOLUCION')a.retorno+=q;
        else exigir(false,409,'Movimiento de pedido incompatible.');
        exigir(a.reserva>=0n&&a.retorno<=a.despacho,409,'Historial de inventario inconsistente.');
        mapa.set(key,a);
    }
    return [...mapa.values()];
}
function tieneReembolsoVinculado(f,id){
    return f.devoluciones.some(d=>igual(d.cancelacion_id,id)&&d.tipo==='REEMBOLSO'&&CONSUMEN.includes(d.estado));
}
function impedimentosCancelacion(f,excluir=null){
    const motivos=[];
    if(!CANCELABLES.includes(f.p.estado))motivos.push('El estado del pedido no permite cancelación.');
    if(f.entregas.some(e=>e.fecha_despacho||e.fecha_entrega||['DESPACHADA','ENTREGADA'].includes(e.estado))||f.movimientos.some(m=>['DESPACHO','DEVOLUCION'].includes(m.tipo)))motivos.push('Existe despacho físico. Gestiona devoluciones.');
    if(f.cancelaciones.some(x=>!igual(x.id,excluir)&&['SOLICITADA','APROBADA'].includes(x.estado)))motivos.push('Existe otra cancelación abierta o aprobada.');
    if(f.pagos.some(x=>x.estado==='PENDIENTE'))motivos.push('Hay pagos pendientes: deben resolverse.');
    for(const x of f.pagos.filter(x=>x.estado==='VERIFICADO')){
        if(x.moneda!==f.p.moneda||x.gasto_diario_id==null||importeReembolsos(f,x.id,null,['COMPLETADA'])!==dinero(x.monto))motivos.push('Pago #'+x.id+': requiere reembolso completo conciliado.');
    }
    if(f.devoluciones.some(x=>['SOLICITADA','APROBADA'].includes(x.estado)))motivos.push('Hay devoluciones o reembolsos sin completar.');
    if(f.devoluciones.some(x=>x.tipo==='DEVOLUCION_ARTICULO'&&x.estado==='COMPLETADA'))motivos.push('Existe devolución física histórica.');
    return motivos;
}
function capacidades(f){
    const despacho=f.entregas.some(e=>e.fecha_despacho||e.fecha_entrega||['DESPACHADA','ENTREGADA'].includes(e.estado))||
        f.movimientos.some(m=>['DESPACHO','DEVOLUCION'].includes(m.tipo));
    return {puede_solicitar_cancelacion:CANCELABLES.includes(f.p.estado)&&!despacho&&!f.cancelaciones.some(x=>['SOLICITADA','APROBADA'].includes(x.estado)),
        permite_devolucion:DESPACHADOS.includes(f.p.estado),
        permite_reembolso:DESPACHADOS.includes(f.p.estado)||f.p.estado==='CANCELADO'||f.cancelaciones.some(x=>x.estado==='SOLICITADA')};
}
function publicarExpediente(f){
    const pagos=f.pagos.map(x=>{
        const usado=importeReembolsos(f,x.id),m=dinero(x.monto);
        return {...x,reembolso_comprometido:exacto(usado,2),disponible_reembolso:exacto(x.estado==='VERIFICADO'&&x.moneda===f.p.moneda&&x.gasto_diario_id!=null&&m>usado?m-usado:0n,2)};
    });
    const detalle=f.detalle.map(x=>{
        const usado=cantidadDevuelta(f,x.id),m=cantidad(x.cantidad);
        const despachado=f.movimientos.filter(y=>igual(y.pedido_detalle_id,x.id)&&y.tipo==='DESPACHO').reduce((s,y)=>s+cantidad(y.cantidad),0n);
        const limite=m<despachado?m:despachado;
        return {...x,cantidad_despachada:exacto(despachado,3),cantidad_devuelta_comprometida:exacto(usado,3),disponible_devolucion:exacto(limite>usado?limite-usado:0n,3)};
    });
    return {pedido:f.p,version_control:hash(f.p),detalle,pagos,entregas:f.entregas,cotizaciones:f.cotizaciones,
        cancelaciones:f.cancelaciones.map(publicacion),devoluciones:f.devoluciones.map(publicacion),
        movimientos:f.movimientos,capacidades:capacidades(f),impedimentos:impedimentosCancelacion(f)};
}
async function historialPedido(c,id){
    const [r]=await c.execute(`SELECT id,estado_anterior,estado_nuevo,actor,usuario_id,observacion,${dt('created_at')}
    FROM tienda_pedidos_estados WHERE pedido_id=? ORDER BY id DESC LIMIT 200`,[id]);return r;
}
router.get('/pedidos/:id',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);const id=V.id(req.params.id);
    const datos=await tx(req,async c=>({...publicarExpediente(await expediente(c,id)),historial:await historialPedido(c,id)}));
    return R.exito(res,datos);
}));
async function referenciaCaso(c,tabla,id){
    // tabla proviene exclusivamente del registro de rutas estático.
    return fila(c,'SELECT pedido_id FROM '+tabla+' WHERE id=?',[id],'Solicitud no encontrada.');
}
for(const [nombre,tabla,prop] of [['cancelaciones','tienda_cancelaciones','cancelaciones'],['devoluciones','tienda_devoluciones','devoluciones']]){
    router.get('/'+nombre+'/:id',R.asincrono(async(req,res)=>{
        V.camposPermitidos(req.query,[]);const id=V.id(req.params.id);
        const datos=await tx(req,async c=>{
            const ref=await referenciaCaso(c,tabla,id),f=await expediente(c,ref.pedido_id);
            const x=f[prop].find(a=>igual(a.id,id));exigir(x,404,'Solicitud no encontrada.');
            const d=publicarExpediente(f),imp=nombre==='cancelaciones'?impedimentosCancelacion(f,id):[];
            const sinEjecucion=x.gasto_diario_id==null&&x.movimiento_inventario_id==null&&x.fecha_completada==null;
            if(nombre==='devoluciones'&&['SOLICITADA','APROBADA'].includes(x.estado)){
                if(!sinEjecucion)imp.push('La solicitud tiene datos de ejecución; requiere conciliación.');
                else try{comprobarSolicitud(f,x,id);}
                catch(e){imp.push(e instanceof R.ErrorComercial&&e.status<500?e.message:'Datos históricos incompatibles; requiere revisión.');}
            }
            return {...d,item:publicacion(x),impedimentos:imp,historial:await historialPedido(c,f.p.id),
                puede_aprobar:x.estado==='SOLICITADA'&&!imp.length,
                puede_rechazar:x.estado==='SOLICITADA'&&(nombre==='cancelaciones'?!tieneReembolsoVinculado(f,id):sinEjecucion),
                puede_completar:nombre==='devoluciones'&&x.estado==='APROBADA'&&!imp.length};
        });
        return R.exito(res,datos);
    }));
}
async function caso(c,tabla,prop,id){
    const ref=await referenciaCaso(c,tabla,id),f=await expediente(c,ref.pedido_id,true);
    const x=f[prop].find(a=>igual(a.id,id));exigir(x,409,'La solicitud cambió.');return {f,x};
}

// ==================== CANCELACIONES ====================
async function encolarCancelacion(c,f,x,tipo,usuarioId=null){
    return encolarNotificacion(c,tipo,f.p,x,usuarioId);
}
async function existeIdempotencia(c,tabla,idem){
    const [r]=await c.execute('SELECT id,pedido_id FROM '+tabla+' WHERE idempotencia=? FOR UPDATE',[idem]);return r[0]??null;
}
router.post('/cancelaciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['pedido_id','version_control','idempotencia','motivo','confirmar']);
    confirmar(b.confirmar);const id=V.id(b.pedido_id,'pedido_id'),idem=V.uuid(b.idempotencia),m=razon(b.motivo);
    const d=await tx(req,async c=>{
        const f=await expediente(c,id,true),prev=await existeIdempotencia(c,'tienda_cancelaciones',idem);
        if(prev){
            const x=f.cancelaciones.find(a=>igual(a.id,prev.id));
            exigir(x&&x.actor==='ADMINISTRADOR'&&igual(x.solicitado_por,usuario(req))&&x.motivo===m,409,'Idempotencia incompatible.');
            return {id:x.id,estado:x.estado,reutilizado:true};
        }
        version(b.version_control,f.p);
        exigir(capacidades(f).puede_solicitar_cancelacion,409,'Pedido no cancelable o con una solicitud abierta.');
        const [r]=await c.execute(`INSERT INTO tienda_cancelaciones (pedido_id,idempotencia,actor,solicitado_por,motivo,estado)
          VALUES (?,?,'ADMINISTRADOR',?,?,'SOLICITADA')`,[id,idem,usuario(req),m]);
        await audit(req,c,'CANCELACION','CREAR',r.insertId,null,{pedido_id:id,estado:'SOLICITADA'});
        const notificacion=await encolarCancelacion(c,f,{id:r.insertId,actor:'ADMINISTRADOR'},'CANCELACION_SOLICITADA',usuario(req));
        return {id:r.insertId,estado:'SOLICITADA',reutilizado:false,notificacion};
    },true);
    return d.reutilizado?R.exito(res,d,'Solicitud existente.'):R.creado(res,d,'Solicitud registrada.');
}));
async function bloquearInventarios(c,ids){
    const orden=[...new Set(ids.map(x=>V.id(x,'inventario_id')))].sort((a,b)=>a-b);
    if(!orden.length)return new Map();
    const [r]=await c.execute('SELECT '+INV+' FROM tienda_inventario WHERE id IN ('+orden.map(()=>'?').join(',')+') ORDER BY id FOR UPDATE',orden);
    exigir(r.length===orden.length,409,'Inventario relacionado no encontrado.');
    return new Map(r.map(x=>[String(x.id),x]));
}
async function validarReservaGlobal(c,i){
    // Lectura actual bloqueante: evitar un snapshot previo a la adquisición
    // del bloqueo de inventario bajo REPEATABLE READ.
    const mov=await filas(c,`SELECT pedido_detalle_id,tipo,cantidad FROM tienda_inventario_movimientos
        WHERE inventario_id=? AND tipo IN ('RESERVA','LIBERACION','DESPACHO') ORDER BY id`,[i.id],true,100000);
    const saldos=new Map();
    for(const x of mov){
        exigir(x.pedido_detalle_id!=null,409,'Reserva sin detalle de pedido.');
        const k=String(x.pedido_detalle_id),q=cantidad(x.cantidad);
        exigir(q>0n,409,'Movimiento histórico sin cantidad positiva.');
        const saldo=(saldos.get(k)??0n)+(x.tipo==='RESERVA'?q:-q);
        exigir(saldo>=0n,409,'Reserva por línea inconsistente.');
        saldos.set(k,saldo);
    }
    const total=[...saldos.values()].reduce((a,b)=>a+b,0n);
    exigir(total===cantidad(i.reservado),409,'Reserva global no conciliada.');
    const [ultimo]=await c.execute('SELECT existencia_nueva,reservado_nuevo FROM tienda_inventario_movimientos WHERE inventario_id=? ORDER BY id DESC LIMIT 1 FOR UPDATE',[i.id]);
    exigir(ultimo.length===1&&cantidad(ultimo[0].existencia_nueva)===cantidad(i.existencia)&&cantidad(ultimo[0].reservado_nuevo)===cantidad(i.reservado),409,'Saldo físico no coincide con el último movimiento.');
}
async function mover(req,c,i,l,p,tipo,q,grupo,motivo,referencia){
    exigir(['LIBERACION','DEVOLUCION'].includes(tipo)&&articuloCoincide(i,l,p)&&q>0n&&cantidad(i.reservado)<=cantidad(i.existencia),409,'Inventario incompatible.');
    const a={existencia:i.existencia,reservado:i.reservado};
    const n={existencia:exacto(cantidad(i.existencia)+(tipo==='DEVOLUCION'?q:0n),3),
        reservado:exacto(cantidad(i.reservado)-(tipo==='LIBERACION'?q:0n),3)};
    const [u]=await c.execute('UPDATE tienda_inventario SET existencia=?,reservado=?,actualizado_por=? WHERE id=?',[n.existencia,n.reservado,usuario(req),i.id]);
    exigir(u.affectedRows===1,409,'Inventario no actualizado.');
    const [r]=await c.execute(`INSERT INTO tienda_inventario_movimientos
      (inventario_id,pedido_detalle_id,idempotencia,grupo_operacion,tipo,cantidad,existencia_anterior,existencia_nueva,
       reservado_anterior,reservado_nuevo,motivo,referencia,actor,usuario_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'ADMINISTRADOR',?)`,
      [i.id,l.id,randomUUID(),grupo,tipo,exacto(q,3),a.existencia,n.existencia,a.reservado,n.reservado,motivo,referencia,usuario(req)]);
    Object.assign(i,n);
    await audit(req,c,'INVENTARIO',tipo==='LIBERACION'?'LIBERAR':'AJUSTAR',i.id,a,n);return r.insertId;
}
async function liberarReservas(req,c,f,x){
    const s=saldosMovimiento(f);
    exigir(!s.some(a=>a.despacho||a.retorno),409,'El pedido tiene despachos o retornos.');
    const positivos=s.filter(a=>a.reserva>0n);
    for(const l of f.detalle){
        const total=positivos.filter(a=>igual(a.linea.id,l.id)).reduce((n,a)=>n+a.reserva,0n);
        exigir(total<=cantidad(l.cantidad),409,'Reserva superior a la cantidad pedida.');
    }
    const inv=await bloquearInventarios(c,positivos.map(a=>a.inventario_id));
    for(const i of inv.values())await validarReservaGlobal(c,i);
    const grupo=randomUUID();
    for(const a of positivos.sort((a,b)=>Number(a.inventario_id)-Number(b.inventario_id)||Number(a.linea.id)-Number(b.linea.id))){
        const i=inv.get(String(a.inventario_id));
        exigir(i&&cantidad(i.reservado)>=a.reserva,409,'Reserva insuficiente para liberar.');
        await mover(req,c,i,a.linea,f.p,'LIBERACION',a.reserva,grupo,'Liberación por cancelación #'+x.id,'CANCELACION-'+x.id);
    }
    return positivos.length?grupo:null;
}
async function validarIngreso(c,g){
    exigir(g.estado==='VERIFICADO'&&g.gasto_diario_id!=null&&dinero(g.monto)>0n,409,'Pago no verificado, sin monto positivo o sin ingreso asociado.');
    const r=await fila(c,'SELECT id,codigo_gasto,tipo,origen,monto FROM gastos_diarios WHERE id=? FOR UPDATE',[g.gasto_diario_id],'Ingreso asociado no encontrado.');
    exigir(r.codigo_gasto==='TIENDA-PAGO-'+g.id&&r.tipo==='INGRESO'&&r.origen==='TIENDA'&&dinero(r.monto)===dinero(g.monto),409,'Ingreso incompatible con el pago.');
}
async function validarEgreso(c,d){
    exigir(d.tipo==='REEMBOLSO'&&d.estado==='COMPLETADA'&&d.gasto_diario_id!=null&&
        d.fecha_completada!=null&&typeof d.referencia_reembolso==='string'&&d.referencia_reembolso.trim()&&dinero(d.monto_reembolso)>0n,
        409,'Reembolso histórico sin datos de conciliación completos.');
    const r=await fila(c,'SELECT codigo_gasto,tipo,origen,monto FROM gastos_diarios WHERE id=? FOR UPDATE',[d.gasto_diario_id],'Egreso no encontrado.');
    exigir(r.codigo_gasto==='TIENDA-REEMBOLSO-'+d.id&&r.tipo==='EGRESO'&&r.origen==='TIENDA'&&dinero(r.monto)===dinero(d.monto_reembolso),409,'Reembolso no conciliado con su egreso.');
}
async function cerrarCotizaciones(c,f,req){
    const [n]=await c.execute(`SELECT id,estado FROM tienda_notificaciones WHERE cotizacion_id IN
       (SELECT id FROM tienda_cotizaciones WHERE pedido_id=? AND estado IN ('SOLICITADA','BORRADOR','ENVIADA'))
       AND tipo='COTIZACION_EMITIDA' FOR UPDATE`,[f.p.id]);
    exigir(!n.some(x=>x.estado==='PROCESANDO'),409,'Hay una cotización cuyo correo está en proceso.');
    await c.execute(`UPDATE tienda_notificaciones SET estado='CANCELADA',proximo_intento=NULL,bloqueo_token=NULL,bloqueo_hasta=NULL
       WHERE cotizacion_id IN (SELECT id FROM tienda_cotizaciones WHERE pedido_id=? AND estado IN ('SOLICITADA','BORRADOR','ENVIADA'))
       AND tipo='COTIZACION_EMITIDA' AND estado='PENDIENTE'`,[f.p.id]);
    // La cotización previamente aceptada conserva su snapshot histórico.
    await c.execute("UPDATE tienda_cotizaciones SET estado='CANCELADA',actualizado_por=? WHERE pedido_id=? AND estado IN ('SOLICITADA','BORRADOR','ENVIADA')",[usuario(req),f.p.id]);
}
router.post('/cancelaciones/:id/resolver',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['accion','respuesta','version_control','confirmar']);
    confirmar(b.confirmar);const id=V.id(req.params.id),accion=V.opcion(b.accion,'accion',['APROBAR','RECHAZAR','RETIRAR']),r=razon(b.respuesta,'respuesta');
    const datos=await tx(req,async c=>{
        const {f,x}=await caso(c,'tienda_cancelaciones','cancelaciones',id);
        version(b.version_control,x);exigir(x.estado==='SOLICITADA',409,'Solicitud ya resuelta.');
        if(accion==='RETIRAR')exigir(x.actor==='ADMINISTRADOR'&&igual(x.solicitado_por,usuario(req)),403,'Solo el solicitante administrativo puede retirar su solicitud.');
        let grupo=null;
        const nuevo={APROBAR:'APROBADA',RECHAZAR:'RECHAZADA',RETIRAR:'RETIRADA'}[accion];
        if(accion!=='APROBAR')exigir(!tieneReembolsoVinculado(f,id),409,
            'Resuelve los reembolsos asociados antes de rechazar o retirar. Un reembolso efectivo requiere conciliación.');
        if(accion==='APROBAR'){
            const imp=impedimentosCancelacion(f,id);exigir(!imp.length,409,imp.join(' '),'CANCELACION_NO_CONCILIADA');
            for(const g of f.pagos.filter(x=>x.estado==='VERIFICADO'))await validarIngreso(c,g);
            for(const d of f.devoluciones.filter(x=>x.tipo==='REEMBOLSO'&&x.estado==='COMPLETADA')){
                const g=f.pagos.find(a=>igual(a.id,d.pago_id)&&a.estado==='VERIFICADO'&&a.moneda===d.moneda);
                exigir(g,409,'Reembolso histórico sin pago verificado asociado.');
                await validarEgreso(c,d);
            }
            await cerrarCotizaciones(c,f,req);
            grupo=await liberarReservas(req,c,f,x);
            await c.execute("UPDATE tienda_entregas SET estado='CANCELADA',actualizado_por=? WHERE pedido_id=? AND estado IN ('PENDIENTE','PROGRAMADA','LISTA','FALLIDA')",[usuario(req),f.p.id]);
            const [u]=await c.execute("UPDATE tienda_pedidos SET estado='CANCELADO',actualizado_por=? WHERE id=? AND estado=?",[usuario(req),f.p.id,f.p.estado]);
            exigir(u.affectedRows===1,409,'El pedido cambió.');
            await c.execute("INSERT INTO tienda_pedidos_estados (pedido_id,estado_anterior,estado_nuevo,actor,usuario_id,observacion) VALUES (?,?,'CANCELADO','ADMINISTRADOR',?,?)",[f.p.id,f.p.estado,usuario(req),'Cancelación administrativa #'+id]);
            await audit(req,c,'PEDIDO','CAMBIAR_ESTADO',f.p.id,{estado:f.p.estado},{estado:'CANCELADO'});
        }
        const [u]=await c.execute("UPDATE tienda_cancelaciones SET estado=?,respuesta=?,resuelto_por=?,resuelto_por_tipo='ADMINISTRADOR',fecha_resolucion=NOW() WHERE id=? AND estado='SOLICITADA'",[nuevo,r,usuario(req),id]);
        exigir(u.affectedRows===1,409,'La solicitud cambió.');
        await audit(req,c,'CANCELACION','CAMBIAR_ESTADO',id,{estado:x.estado,pedido_id:f.p.id},{estado:nuevo,pedido_id:f.p.id});
        const notificacion=accion==='RETIRAR'?'NO_PROGRAMADA':await encolarCancelacion(c,f,x,'CANCELACION_'+nuevo,usuario(req));
        return {id,estado:nuevo,estado_pedido:accion==='APROBAR'?'CANCELADO':f.p.estado,grupo_liberacion:grupo,notificacion};
    },true);
    return R.exito(res,datos,'Cancelación resuelta.');
}));

// ==================== DEVOLUCIONES Y REEMBOLSOS ====================
// Cada retorno al stock debe estar respaldado por una devolución completada
// de la misma línea y cantidad. No contar dos veces un movimiento histórico.
function validarRetornos(f,lineaId){
    const movimientos=f.movimientos.filter(m=>igual(m.pedido_detalle_id,lineaId)&&m.tipo==='DEVOLUCION');
    const completadas=f.devoluciones.filter(d=>igual(d.pedido_detalle_id,lineaId)&&d.tipo==='DEVOLUCION_ARTICULO'&&d.estado==='COMPLETADA');
    const vistos=new Set();
    for(const d of completadas){
        exigir(d.fecha_completada!=null&&cantidad(d.cantidad)>0n&&d.gasto_diario_id==null,409,'Devolución física histórica incompleta.');
        if(d.movimiento_inventario_id==null)continue; // Recibida sin reincorporar.
        const id=String(d.movimiento_inventario_id),m=movimientos.find(a=>igual(a.id,id));
        exigir(m&&!vistos.has(id)&&cantidad(m.cantidad)===cantidad(d.cantidad),409,'Retorno de inventario no conciliado con su devolución.');
        vistos.add(id);
    }
    exigir(movimientos.every(m=>vistos.has(String(m.id))),409,'Retorno histórico sin devolución asociada.');
}
function comprobarSolicitud(f,x,excluir=null){
    const tipo=x.tipo;
    exigir(TIPOS.includes(tipo),409,'Tipo de solicitud incompatible.');
    exigir(tipo==='DEVOLUCION_ARTICULO'?
        x.pedido_detalle_id!=null&&x.cantidad!=null&&x.pago_id==null&&x.monto_reembolso==null:
        x.pago_id!=null&&x.monto_reembolso!=null&&x.cantidad==null&&x.pedido_detalle_id==null,
        409,'Datos históricos incompatibles con el tipo de solicitud.');
    exigir(f.p.moneda==='COP',409,'Moneda no compatible.');
    const can=x.cancelacion_id==null?null:f.cancelaciones.find(a=>igual(a.id,x.cancelacion_id));
    if(x.cancelacion_id!=null)exigir(can&&['SOLICITADA','APROBADA'].includes(can.estado),409,'Cancelación relacionada no válida.');
    if(tipo==='DEVOLUCION_ARTICULO'){
        exigir(DESPACHADOS.includes(f.p.estado),409,'Solo se reciben devoluciones de pedidos despachados o entregados.');
        const l=f.detalle.find(a=>igual(a.id,x.pedido_detalle_id));
        exigir(l,409,'El artículo no pertenece al pedido.');
        validarRetornos(f,l.id);
        const saldos=saldosMovimiento(f).filter(a=>igual(a.linea.id,l.id));
        const despachado=saldos.reduce((n,a)=>n+a.despacho,0n),q=cantidad(x.cantidad);
        exigir(q>0n&&q+cantidadDevuelta(f,l.id,excluir)<=cantidad(l.cantidad)&&q+cantidadDevuelta(f,l.id,excluir)<=despachado,409,'Cantidad superior al despacho disponible para devolución.');
        return {l,saldos};
    }
    exigir(DESPACHADOS.includes(f.p.estado)||f.p.estado==='CANCELADO'||(can&&can.estado==='SOLICITADA'),409,'Reembolso antes de despacho requiere cancelación asociada en revisión.');
    const g=f.pagos.find(a=>igual(a.id,x.pago_id));
    exigir(g&&g.estado==='VERIFICADO'&&g.gasto_diario_id!=null&&g.moneda===f.p.moneda,409,'Pago no verificado o incompatible.');
    const m=dinero(x.monto_reembolso);
    exigir(m>0n&&m+importeReembolsos(f,g.id,excluir)<=dinero(g.monto),409,'Monto superior al valor recibido disponible para reembolso.');
    return {g};
}
router.post('/devoluciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['pedido_id','version_control','idempotencia','tipo','pedido_detalle_id','pago_id','cancelacion_id','cantidad','monto_reembolso','motivo','confirmar']);
    confirmar(b.confirmar);
    const id=V.id(b.pedido_id,'pedido_id'),idem=V.uuid(b.idempotencia),tipo=V.opcion(b.tipo,'tipo',TIPOS);
    const x={tipo,pedido_detalle_id:V.id(b.pedido_detalle_id,'pedido_detalle_id',true),pago_id:V.id(b.pago_id,'pago_id',true),
        cancelacion_id:V.id(b.cancelacion_id,'cancelacion_id',true),cantidad:V.cantidad(b.cantidad,'cantidad',{opcional:true}),
        monto_reembolso:V.precio(b.monto_reembolso,'monto_reembolso',{opcional:true,positivo:true}),motivo:razon(b.motivo)};
    exigir(tipo==='DEVOLUCION_ARTICULO'?x.pedido_detalle_id!=null&&x.cantidad!=null&&x.pago_id==null&&x.monto_reembolso==null:
        x.pago_id!=null&&x.monto_reembolso!=null&&x.cantidad==null&&x.pedido_detalle_id==null,400,'Datos incompatibles con el tipo de solicitud.');
    const d=await tx(req,async c=>{
        const f=await expediente(c,id,true),prev=await existeIdempotencia(c,'tienda_devoluciones',idem);
        if(prev){
            const a=f.devoluciones.find(k=>igual(k.id,prev.id));
            exigir(a&&['tipo','pedido_detalle_id','pago_id','cancelacion_id','cantidad','monto_reembolso','motivo'].every(k=>igual(a[k],x[k])),409,'Idempotencia incompatible.');
            return {id:a.id,estado:a.estado,reutilizado:true};
        }
        version(b.version_control,f.p);
        const v=comprobarSolicitud(f,x);
        if(v.g){
            await validarIngreso(c,v.g);
            for(const anterior of f.devoluciones.filter(a=>a.tipo==='REEMBOLSO'&&a.estado==='COMPLETADA'&&igual(a.pago_id,v.g.id)))await validarEgreso(c,anterior);
        }
        const [r]=await c.execute(`INSERT INTO tienda_devoluciones
          (pedido_id,pedido_detalle_id,pago_id,cancelacion_id,idempotencia,tipo,cantidad,monto_reembolso,moneda,motivo,estado)
          VALUES (?,?,?,?,?,?,?,?,?,?, 'SOLICITADA')`,[id,x.pedido_detalle_id,x.pago_id,x.cancelacion_id,idem,tipo,x.cantidad,x.monto_reembolso,'COP',x.motivo]);
        await audit(req,c,'DEVOLUCION','CREAR',r.insertId,null,{pedido_id:id,estado:'SOLICITADA',cantidad:x.cantidad,monto:x.monto_reembolso});
        return {id:r.insertId,estado:'SOLICITADA',reutilizado:false};
    },true);
    return d.reutilizado?R.exito(res,d,'Solicitud existente.'):R.creado(res,d,'Solicitud registrada; sin movimiento físico ni financiero.');
}));
router.post('/devoluciones/:id/resolver',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['accion','observacion','version_control','confirmar','confirmar_no_ejecutada']);
    confirmar(b.confirmar);const id=V.id(req.params.id),accion=V.opcion(b.accion,'accion',['APROBAR','RECHAZAR','CANCELAR']),obs=razon(b.observacion,'observacion');
    const d=await tx(req,async c=>{
        const {f,x}=await caso(c,'tienda_devoluciones','devoluciones',id);
        version(b.version_control,x);
        exigir(x.estado==='SOLICITADA'||(accion==='CANCELAR'&&x.estado==='APROBADA'),409,'Transición de solicitud no permitida.');
        exigir(x.gasto_diario_id==null&&x.movimiento_inventario_id==null&&x.fecha_completada==null,409,'Solicitud ya ejecutada.');
        if(accion==='CANCELAR'&&x.estado==='APROBADA')confirmar(b.confirmar_no_ejecutada);
        if(accion==='APROBAR'){
            const v=comprobarSolicitud(f,x,id);
            if(v.g){
                await validarIngreso(c,v.g);
                for(const anterior of f.devoluciones.filter(a=>a.tipo==='REEMBOLSO'&&a.estado==='COMPLETADA'&&igual(a.pago_id,v.g.id)))await validarEgreso(c,anterior);
            }
        }
        const nuevo={APROBAR:'APROBADA',RECHAZAR:'RECHAZADA',CANCELAR:'CANCELADA'}[accion];
        const [u]=await c.execute('UPDATE tienda_devoluciones SET estado=?,resuelto_por=?,fecha_resolucion=NOW(),observacion=? WHERE id=? AND estado=?',[nuevo,usuario(req),obs,id,x.estado]);
        exigir(u.affectedRows===1,409,'Solicitud modificada.');
        await audit(req,c,'DEVOLUCION','CAMBIAR_ESTADO',id,{estado:x.estado,pedido_id:f.p.id},{estado:nuevo,pedido_id:f.p.id});
        return {id,estado:nuevo};
    },true);
    return R.exito(res,d,'Solicitud resuelta; no se ha ejecutado ningún movimiento.');
}));

// El depósito físico solo se reincorpora en el inventario de despacho original
// cuando se certifica que está apto para existencias. Los productos dañados
// no se agregan al stock comercial. La observación explica su disposición.
router.post('/devoluciones/:id/recibir',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['version_control','confirmar_recepcion','reincorporar','inventario_id','observacion']);
    confirmar(b.confirmar_recepcion);
    const id=V.id(req.params.id),reincorporar=V.booleano(b.reincorporar,'reincorporar'),invId=V.id(b.inventario_id,'inventario_id',true),
        obs=V.texto(b.observacion,'observacion',{max:850,multilinea:true});
    exigir(reincorporar?invId!=null:invId==null,400,'Selecciona inventario solo para reincorporar existencias.');
    const d=await tx(req,async c=>{
        const {f,x}=await caso(c,'tienda_devoluciones','devoluciones',id);
        version(b.version_control,x);exigir(x.estado==='APROBADA'&&x.tipo==='DEVOLUCION_ARTICULO'&&x.fecha_completada==null&&x.movimiento_inventario_id==null&&x.gasto_diario_id==null,409,'Devolución no aprobada o ya recibida.');
        const {l,saldos}=comprobarSolicitud(f,x,id),q=cantidad(x.cantidad);
        let movimiento=null;
        if(reincorporar){
            const a=saldos.find(s=>igual(s.inventario_id,invId));
            exigir(a&&a.reserva===0n&&a.despacho-a.retorno>=q,409,'La cantidad no corresponde al inventario original despachado.');
            const inv=await bloquearInventarios(c,[invId]),i=inv.get(String(invId));
            exigir(i&&activo(i.activo)&&articuloCoincide(i,l,f.p),409,'Inventario original no disponible o incompatible.');
            await validarReservaGlobal(c,i);
            movimiento=await mover(req,c,i,l,f.p,'DEVOLUCION',q,randomUUID(),'Recepción apta #'+id,'DEVOLUCION-'+id);
        }
        const texto=(reincorporar?'REINCORPORADA A STOCK: ':'RECIBIDA SIN REINCORPORAR: ')+obs;
        const [u]=await c.execute("UPDATE tienda_devoluciones SET estado='COMPLETADA',fecha_completada=NOW(),movimiento_inventario_id=?,observacion=? WHERE id=? AND estado='APROBADA'",[movimiento,texto,id]);
        exigir(u.affectedRows===1,409,'La devolución cambió.');
        await audit(req,c,'DEVOLUCION','CAMBIAR_ESTADO',id,{estado:x.estado},{estado:'COMPLETADA',pedido_id:f.p.id,cantidad:x.cantidad});
        return {id,estado:'COMPLETADA',movimiento_inventario_id:movimiento,reincorporada:reincorporar};
    },true);
    return R.exito(res,d,'Recepción física registrada.');
}));

// Bloqueo nominal para referencias de reembolso entre diferentes pedidos.
// Comparte el bloqueo de conciliación de Ventas; nunca se adquiere después
// de bloquear el pedido. No reintentar automáticamente COMMIT incierto.
async function txFinanciera(req,fn){
    const c=await obtenerPool(req.app).getConnection(),nombre='erp_tienda_ventas_pagos_v1';
    let lock=false,iniciada=false,confirmando=false,descartar=false,adquiriendo=true,iniciando=false;
    try{
        const [[r]]=await c.execute('SELECT GET_LOCK(?,5) adquirido',[nombre]);
        lock=Number(r.adquirido)===1;
        adquiriendo=!(r.adquirido===0||r.adquirido==='0'||lock);
        exigir(lock,409,'Otra conciliación financiera está en curso.');
        iniciando=true;await c.beginTransaction();iniciando=false;iniciada=true;
        const result=await fn(c);confirmando=true;await c.commit();iniciada=false;return result;
    }catch(e){
        // Tras intentar COMMIT no puede saberse si fue aplicado: no ejecutar
        // otro COMMIT ni ROLLBACK, ni devolver la conexión al pool.
        if(confirmando){
            descartar=true;
            const n=new Error('Confirmación incierta',{cause:e});n.code='COMERCIAL_COMMIT_INCIERTO';throw n;
        }
        if(iniciada)try{await c.rollback();}catch{descartar=true;console.error('[Comercial] Falló rollback de reembolso.');}
        if(adquiriendo||iniciando||e?.fatal)descartar=true;
        throw e;
    }finally{
        if(!descartar&&lock)try{
            const [[r]]=await c.execute('SELECT RELEASE_LOCK(?) liberado',[nombre]);if(Number(r.liberado)!==1)descartar=true;
        }catch{descartar=true;}
        try{if(descartar)c.destroy();else c.release();}
        catch{
            console.error('[Comercial] Falló limpieza de conexión de reembolso.');
            if(!descartar)try{c.destroy();}catch{console.error('[Comercial] Falló descarte de conexión de reembolso.');}
        }
    }
}
router.post('/devoluciones/:id/reembolsar',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['version_control','confirmar_reembolso_efectivo','confirmar_no_contabilizado','referencia_reembolso','fecha_reembolso','observacion']);
    confirmar(b.confirmar_reembolso_efectivo);confirmar(b.confirmar_no_contabilizado);
    const id=V.id(req.params.id),ref=V.texto(b.referencia_reembolso,'referencia_reembolso',{max:150}),
        fecha=V.fecha(b.fecha_reembolso,'fecha_reembolso'),obs=V.texto(b.observacion,'observacion',{max:850,multilinea:true});
    const d=await txFinanciera(req,async c=>{
        const {f,x}=await caso(c,'tienda_devoluciones','devoluciones',id);
        version(b.version_control,x);
        exigir(x.estado==='APROBADA'&&x.tipo==='REEMBOLSO'&&x.fecha_completada==null&&x.gasto_diario_id==null&&x.movimiento_inventario_id==null&&x.referencia_reembolso==null,409,'Reembolso no aprobado o ya contabilizado.');
        const {g}=comprobarSolicitud(f,x,id);await validarIngreso(c,g);
        for(const otro of f.devoluciones.filter(a=>a.tipo==='REEMBOLSO'&&a.estado==='COMPLETADA'))await validarEgreso(c,otro);
        const [[h]]=await c.execute("SELECT DATE_FORMAT(UTC_TIMESTAMP()-INTERVAL 5 HOUR,'%Y-%m-%d') AS hoy");
        exigir(g.fecha_pago&&fecha>=g.fecha_pago.slice(0,10)&&fecha<=h.hoy,400,'Fecha del reembolso fuera del período permitido.');
        const [refs]=await c.execute("SELECT id FROM tienda_devoluciones WHERE tipo='REEMBOLSO' AND estado='COMPLETADA' AND referencia_reembolso=? FOR UPDATE",[ref]);
        exigir(!refs.length,409,'Esta referencia de reembolso ya está contabilizada.');
        const codigo='TIENDA-REEMBOLSO-'+id;
        const [existentes]=await c.execute('SELECT id FROM gastos_diarios WHERE codigo_gasto=? FOR UPDATE',[codigo]);
        exigir(!existentes.length,409,'Ya existe un egreso para esta solicitud. Requiere conciliación.');
        const [m]=await c.execute(`INSERT INTO gastos_diarios (codigo_gasto,nombre_gasto,tipo,categoria,monto,fecha_registro,origen)
           VALUES (?,?,'EGRESO','REEMBOLSOS',?,?,'TIENDA')`,[codigo,'Reembolso tienda '+f.p.numero,x.monto_reembolso,fecha]);
        const [u]=await c.execute("UPDATE tienda_devoluciones SET estado='COMPLETADA',fecha_completada=NOW(),gasto_diario_id=?,referencia_reembolso=?,observacion=? WHERE id=? AND estado='APROBADA' AND gasto_diario_id IS NULL",
            [m.insertId,ref,obs,id]);
        exigir(u.affectedRows===1,409,'El reembolso cambió.');
        await audit(req,c,'DEVOLUCION','CAMBIAR_ESTADO',id,{estado:x.estado,monto:x.monto_reembolso},{estado:'COMPLETADA',pedido_id:f.p.id,monto:x.monto_reembolso});
        return {id,estado:'COMPLETADA',gasto_diario_id:m.insertId,monto:x.monto_reembolso,moneda:x.moneda};
    });
    return R.exito(res,d,'Reembolso efectivo conciliado y egreso registrado.');
}));

// Sin DELETE, sin edición de documentos históricos ni rutas de OTP.
router.use((e,req,res,next)=>{
    if(res.headersSent)return next(e);
    if(e?.code==='COMERCIAL_COMMIT_INCIERTO')return R.fallo(res,409,'No se pudo confirmar el resultado. Consulta el estado antes de repetir.','COMMIT_INCIERTO');
    if(e?.code==='ER_CHECK_CONSTRAINT_VIOLATED')return R.fallo(res,409,'La operación no cumple las restricciones de integridad.','RESTRICCION');
    return R.manejarError(e,req,res,next);
});
module.exports=router;