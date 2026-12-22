'use strict';

/**
 * PROCESADOS MARGARITA S.A.S. | Gestión Comercial — Clientes.
 * MySQL 8 / mysql2-promise.
 * Montaje: /api/tienda/admin/clientes, después de proteger,
 * permisoComercial('/comercial-clientes') y verificarDocumentosPendientes.
 *
 * Este módulo consulta registros por ID interno y administra su estado
 * operativo y condiciones tributarias. No crea identidades por cuenta del
 * comprador, no modifica correo/documento/nombre, no verifica códigos OTP,
 * no altera aceptaciones de datos ni fusiona clientes por coincidencias.
 * Los historiales comerciales existentes mantienen sus propios snapshots.
 * No ejecuta DDL, no envía correos y no inventa tarifas ni obligaciones.
 */
const express = require('express');
const { createHash } = require('node:crypto');
const V = require('../../compartidos/backend/validaciones');
const R = require('../../compartidos/backend/respuestas');
const { conTransaccion } = require('../../compartidos/backend/transacciones');
const { consultarCondiciones } = require('../../servicios/impuestos.service');
const { registrarAuditoria } = require('../../servicios/auditoria.service');

const router = express.Router();
const TIPOS = Object.freeze(['NATURAL','JURIDICA']);
const DECISIONES = Object.freeze(['PENDIENTE','APLICA','NO_APLICA']);
const CONCEPTOS = Object.freeze({IVA:'SUMA',RETEFUENTE:'RESTA',RETEICA:'RESTA'});
const PEDIDOS = Object.freeze(['PENDIENTE','EN_COTIZACION','COTIZADO','CONFIRMADO','EN_PREPARACION','LISTO_PARA_ENTREGA','DESPACHADO','ENTREGADO','CANCELADO','RECHAZADO']);
const COTIZACIONES = Object.freeze(['SOLICITADA','BORRADOR','ENVIADA','ACEPTADA','RECHAZADA','VENCIDA','CANCELADA','SUSTITUIDA']);
const FINALIDADES = Object.freeze(['PEDIDO','CONSULTA_PEDIDO','CANCELACION','COTIZACION']);
const VERIFICACIONES = Object.freeze(['PENDIENTE','VERIFICADA','CONSUMIDA','EXPIRADA','BLOQUEADA','ANULADA']);
const FECHA = "%Y-%m-%d %H:%i:%s";
const dt = (col,alias=col.split('.').pop()) => `DATE_FORMAT(${col},'${FECHA}') AS ${alias}`;
const d = (col,alias=col.split('.').pop()) => `DATE_FORMAT(${col},'%Y-%m-%d') AS ${alias}`;
const CLIENTE_LISTA = `c.id,c.tipo_persona,c.nombre,c.razon_social,c.correo,c.telefono,
 c.ciudad,c.activo,${dt('c.correo_verificado_at')},${dt('c.created_at')},${dt('c.updated_at')}`;
const CLIENTE_FICHA = CLIENTE_LISTA+',c.tipo_documento,c.numero_documento,c.departamento,c.direccion';
const CONDICION = `x.id,x.cliente_id,x.impuesto_id,x.tarifa_id,x.decision,x.alcance,x.justificacion,
 ${d('x.vigente_desde')},${d('x.vigente_hasta')},x.validado_por,${dt('x.validado_at')},${dt('x.created_at')}`;
const CONDICION_PUBLICA = `${CONDICION},i.codigo AS codigo_impuesto,i.nombre AS nombre_impuesto,
 i.efecto,i.activo AS impuesto_activo,t.nombre AS nombre_tarifa,t.tarifa AS valor_tarifa,
 t.escala,t.activo AS tarifa_activa,t.jurisdiccion`;
const CONDICION_JOIN = ` FROM tienda_clientes_impuestos x
 JOIN tienda_impuestos i ON i.id=x.impuesto_id
 LEFT JOIN tienda_impuestos_tarifas t ON t.id=x.tarifa_id`;
const TARIFA = `t.id,t.impuesto_id,t.nombre,t.tarifa,t.escala,t.base_minima,t.jurisdiccion,t.condiciones,
 ${d('t.vigencia_inicio')},${d('t.vigencia_fin')},t.activo`;
const ESTADO_COT = "CASE WHEN a.estado='ENVIADA' AND a.vence_at<=NOW() THEN 'VENCIDA' ELSE a.estado END";
const ESTADO_VER = "CASE WHEN a.estado IN ('PENDIENTE','VERIFICADA') AND a.expira_at<=NOW() THEN 'EXPIRADA' ELSE a.estado END";

function exigir(cond,status,mensaje,codigo='CLIENTES') {
    if(!cond) throw new R.ErrorComercial(status,mensaje,codigo);
}
// LIMIT/OFFSET se construyen exclusivamente con enteros ya validados.
// Los filtros y demás valores de usuario siguen siendo parámetros SQL.
function paginacionSQL(limite,offset){
    if(!Number.isSafeInteger(limite)||limite<1||limite>100||
        !Number.isSafeInteger(offset)||offset<0){
        throw new R.ErrorComercial(400,'Paginación inválida.','PAGINACION_INVALIDA');
    }
    return `LIMIT ${limite} OFFSET ${offset}`;
}
function activo(v){return v===1||v==='1'||v===true;}
function igual(a,b){return String(a)===String(b);}
function tx(req,trabajo,escritura=false){
    // Solo se reintentan bloqueos cuyo rollback fue confirmado.
    return conTransaccion(req.app,trabajo,{reintentos:escritura?2:0});
}
function usuario(req){return V.id(req.comercial.usuarioId,'usuario');}
function empleado(req){return V.id(req.comercial.empleadoId,'empleado');}
function confirmar(v){exigir(v===true,400,'Confirma expresamente la operación.','CONFIRMACION_REQUERIDA');}
function hash(valores){return createHash('sha256').update(JSON.stringify(valores)).digest('hex');}
function token(v){
    exigir(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),400,'Se requiere una versión de control válida.','VERSION_REQUERIDA');
    return v;
}
function verificarVersion(v,esperada){
    exigir(token(v)===esperada,409,'El registro cambió. Actualiza la ficha antes de continuar.','VERSION_DESACTUALIZADA');
}
function versionCliente(c){
    return hash([c.id,c.tipo_persona,c.nombre,c.razon_social,c.tipo_documento,c.numero_documento,c.correo,
        c.telefono,c.departamento,c.ciudad,c.direccion,c.correo_verificado_at,Number(c.activo),c.updated_at]);
}
function versionCondicion(x){
    return hash([x.id,x.cliente_id,x.impuesto_id,x.tarifa_id,x.decision,x.alcance,x.justificacion,
        x.vigente_desde,x.vigente_hasta,x.validado_por,x.validado_at,x.created_at]);
}
function estadoVigencia(x,hoy){
    if(x.vigente_desde>hoy)return 'FUTURA';
    if(x.vigente_hasta&&x.vigente_hasta<hoy)return 'VENCIDA';
    return 'VIGENTE';
}
function condicionPublica(x,hoy){
    return {...x,estado_vigencia:estadoVigencia(x,hoy),version_control:versionCondicion(x)};
}
function datosCliente(c){return {cliente:c,version_control:versionCliente(c)};}
function numeroSeguro(v){
    const n=Number(v);
    exigir((typeof v==='number'||typeof v==='string'&&/^\d+$/.test(v))&&Number.isSafeInteger(n)&&n>=0,500,'No fue posible interpretar el total.');
    return n;
}
function auditoria(req,c,accion,registro,anterior,nuevo){
    // El servicio compartido registra únicamente campos seguros. No se
    // incluyen PII, correo, documento, dirección ni textos tributarios.
    return registrarAuditoria(c,{usuarioId:usuario(req),empleadoId:empleado(req),
        entidad:'CLIENTE',accion,registroId:registro,anterior,nuevo});
}
async function reloj(c){
    const [[r]]=await c.execute(`SELECT ${dt('NOW()','ahora')},
      DATE_FORMAT(UTC_TIMESTAMP()-INTERVAL 5 HOUR,'%Y-%m-%d') AS hoy`);
    return r;
}
async function cliente(c,id,bloquear=false){
    const [r]=await c.execute(`SELECT ${CLIENTE_FICHA} FROM tienda_clientes c WHERE c.id=?${bloquear?' FOR UPDATE':''}`,[id]);
    exigir(r.length===1,404,'Cliente no encontrado.','CLIENTE_NO_ENCONTRADO');
    return r[0];
}
function fichaId(req){return V.id(req.params.id,'cliente_id');}
function condicionesFiltro(desde,hasta){
    return V.rangoFechas(desde,hasta);
}
function fechaFinInclusiva(f,alias='a.created_at'){
    // Evita envolver la columna indexada en DATE; 9999-12-31 no desborda DATE_ADD.
    return f==='9999-12-31'?`${alias}<=?`:`${alias}<DATE_ADD(?,INTERVAL 1 DAY)`;
}
function valorFinInclusivo(f){return f==='9999-12-31'?f+' 23:59:59.999999':f;}

// Defensa adicional al middleware central. No habilitar esta ruta fuera del ERP.
router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!req.comercial||req.comercial.ruta!=='/comercial-clientes'||
        !['SADM','ADM'].includes(req.comercial.codigoRol)){
        return R.fallo(res,403,'Acceso a Clientes no autorizado.');
    }
    if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
        const origen=process.env.TIENDA_ORIGEN_ADMIN;
        if(!origen||req.get('origin')!==origen)return R.fallo(res,403,'Origen administrativo no autorizado.');
        if(!req.is('application/json'))return R.fallo(res,415,'La operación requiere JSON.');
    }
    return next();
});
router.use(express.json({limit:'128kb',strict:true}));

// ========================================================================
// 1. Lecturas generales. Los indicadores cuentan REGISTROS, no individuos.
// ========================================================================

router.get('/opciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>{
        const fecha=await reloj(c);
        return {tipos_persona:TIPOS,decisiones:DECISIONES,estados_pedido:PEDIDOS,
            estados_cotizacion:COTIZACIONES,finalidades_verificacion:FINALIDADES,
            estados_verificacion:VERIFICACIONES,fecha_consulta:fecha.ahora,hoy:fecha.hoy,
            identidad_editable:false,registro_manual:false,alcance_identidad:'REGISTRO_INTERNO',
            convencion_fechas:{fecha_comercial:'COLOMBIA',datetime_erp:'SESION_MYSQL',
                validacion_tributaria:'UTC_SEGUN_FLUJO_EXISTENTE'}};
    });
    return R.exito(res,datos);
}));

function filtrosClientes(q){
    const buscar=V.texto(q.buscar,'buscar',{max:150,opcional:true});
    const tipo=V.opcion(q.tipo_persona,'tipo_persona',TIPOS,{opcional:true});
    const estado=V.booleano(q.activo,'activo',{opcional:true});
    const verificado=V.booleano(q.verificado,'verificado',{opcional:true});
    const ciudad=V.texto(q.ciudad,'ciudad',{max:100,opcional:true});
    const departamento=V.texto(q.departamento,'departamento',{max:100,opcional:true});
    const {desde,hasta}=condicionesFiltro(q.desde,q.hasta);
    const f=[],v=[];
    if(buscar){
        f.push("(LOCATE(?,COALESCE(c.nombre,''))>0 OR LOCATE(?,COALESCE(c.razon_social,''))>0 OR LOCATE(?,c.correo)>0 OR LOCATE(?,COALESCE(c.numero_documento,''))>0 OR LOCATE(?,c.telefono)>0)");
        v.push(buscar,buscar,buscar,buscar,buscar);
    }
    if(tipo){f.push('c.tipo_persona=?');v.push(tipo);}
    if(estado!==null){f.push('c.activo=?');v.push(Number(estado));}
    if(verificado!==null)f.push(verificado?'c.correo_verificado_at IS NOT NULL':'c.correo_verificado_at IS NULL');
    if(ciudad){f.push('c.ciudad=?');v.push(ciudad);}
    if(departamento){f.push('c.departamento=?');v.push(departamento);}
    if(desde){f.push('c.created_at>=?');v.push(desde);}
    if(hasta){f.push(fechaFinInclusiva(hasta,'c.created_at'));v.push(valorFinInclusivo(hasta));}
    return {where:f.length?' WHERE '+f.join(' AND '):'',valores:v};
}
const FILTROS_CLIENTE=['buscar','tipo_persona','activo','verificado','ciudad','departamento','desde','hasta'];

router.get('/resumen',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,FILTROS_CLIENTE);
    const {where,valores}=filtrosClientes(req.query);
    const datos=await tx(req,async c=>{
        const [[r]]=await c.execute(`SELECT COUNT(*) AS registros,
         COALESCE(SUM(c.activo=1),0) AS activos,COALESCE(SUM(c.activo=0),0) AS inactivos,
         COALESCE(SUM(c.tipo_persona='NATURAL'),0) AS naturales,COALESCE(SUM(c.tipo_persona='JURIDICA'),0) AS juridicos,
         COALESCE(SUM(c.correo_verificado_at IS NOT NULL),0) AS correos_verificados,
         COALESCE(SUM(c.correo_verificado_at IS NULL),0) AS correos_no_verificados
         FROM tienda_clientes c${where}`,valores);
        const fecha=await reloj(c);
        return {indicadores:r,fecha_consulta:fecha.ahora,alcance:'REGISTROS_NO_PERSONAS_UNICAS'};
    });
    return R.exito(res,datos);
}));

router.get('/',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[...FILTROS_CLIENTE,'pagina','limite']);
    const {pagina,limite,offset}=V.paginacion(req.query);
    const {where,valores}=filtrosClientes(req.query);
    const datos=await tx(req,async c=>{
        const [[n]]=await c.execute('SELECT COUNT(*) total FROM tienda_clientes c'+where,valores);
        const [registros]=await c.execute(`SELECT ${CLIENTE_LISTA} FROM tienda_clientes c${where}
         ORDER BY c.created_at DESC,c.id DESC ${paginacionSQL(limite,offset)}`,valores);
        return {registros,total:numeroSeguro(n.total)};
    });
    return R.paginado(res,datos.registros,datos.total,pagina,limite);
}));

router.get('/:id',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const id=fichaId(req);
    const datos=await tx(req,async c=>{
        const cl=await cliente(c,id);
        return datosCliente(cl);
    });
    return R.exito(res,datos);
}));

// ========================================================================
// 2. Historiales por ID interno. Consultas acotadas, sin OTP ni IP/hash.
// ========================================================================

const HISTORIALES=Object.freeze({
    pedidos:{
        tabla:'tienda_pedidos',
        campos:`a.id,a.numero,a.estado,a.moneda,a.total,${dt('a.created_at')},${dt('a.updated_at')}`,
        estados:PEDIDOS,estadoExpr:'a.estado',buscar:'a.numero',fecha:'a.created_at'
    },
    cotizaciones:{
        tabla:'tienda_cotizaciones',
        campos:`a.id,a.numero,a.version,a.pedido_id,a.estado,${ESTADO_COT} AS estado_efectivo,
          a.moneda,a.total,${dt('a.vence_at')},${dt('a.created_at')},${dt('a.updated_at')}`,
        estados:COTIZACIONES,estadoExpr:ESTADO_COT,buscar:'a.numero',fecha:'a.created_at'
    },
    autorizaciones:{
        tabla:'tienda_autorizaciones_datos',
        campos:`a.id,a.version_politica,a.finalidad,a.aceptado,${dt('a.fecha_aceptacion')},${dt('a.fecha_revocacion')},
          CASE WHEN a.aceptado=0 THEN 'NO_ACEPTADA' WHEN a.fecha_revocacion IS NOT NULL THEN 'REVOCADA' ELSE 'ACEPTADA' END AS estado_efectivo`,
        estados:['ACEPTADA','NO_ACEPTADA','REVOCADA'],
        estadoExpr:"CASE WHEN a.aceptado=0 THEN 'NO_ACEPTADA' WHEN a.fecha_revocacion IS NOT NULL THEN 'REVOCADA' ELSE 'ACEPTADA' END",
        buscar:'a.finalidad',fecha:'a.fecha_aceptacion'
    },
    verificaciones:{
        tabla:'tienda_verificaciones',
        // No divulgar código_hash, contexto_hash, solicitud_id ni IP.
        campos:`a.id,a.finalidad,a.estado,${ESTADO_VER} AS estado_efectivo,
          ${dt('a.created_at')},${dt('a.expira_at')},${dt('a.verificada_at')},${dt('a.consumida_at')}`,
        estados:VERIFICACIONES,estadoExpr:ESTADO_VER,buscar:null,fecha:'a.created_at'
    }
});
for(const [nombre,def] of Object.entries(HISTORIALES)){
    router.get('/:id/'+nombre,R.asincrono(async(req,res)=>{
        const id=fichaId(req);
        V.camposPermitidos(req.query,['pagina','limite','estado','desde','hasta',...(def.buscar?['buscar']:[]),
            ...(nombre==='verificaciones'?['finalidad']:[])]);
        const {pagina,limite,offset}=V.paginacion(req.query);
        const estado=V.opcion(req.query.estado,'estado',def.estados,{opcional:true});
        const {desde,hasta}=condicionesFiltro(req.query.desde,req.query.hasta);
        const f=['a.cliente_id=?'],v=[id];
        if(estado){f.push('('+def.estadoExpr+')=?');v.push(estado);}
        if(desde){f.push(def.fecha+'>=?');v.push(desde);}
        if(hasta){f.push(fechaFinInclusiva(hasta,def.fecha));v.push(valorFinInclusivo(hasta));}
        if(def.buscar){
            const buscar=V.texto(req.query.buscar,'buscar',{max:100,opcional:true});
            if(buscar){f.push(`LOCATE(?,${def.buscar})>0`);v.push(buscar);}
        }
        if(nombre==='verificaciones'){
            const finalidad=V.opcion(req.query.finalidad,'finalidad',FINALIDADES,{opcional:true});
            if(finalidad){f.push('a.finalidad=?');v.push(finalidad);}
        }
        const from=` FROM ${def.tabla} a WHERE ${f.join(' AND ')}`;
        const datos=await tx(req,async c=>{
            await cliente(c,id);
            const [[n]]=await c.execute('SELECT COUNT(*) total'+from,v);
            const [registros]=await c.execute(`SELECT ${def.campos}${from}
             ORDER BY ${def.fecha} DESC,a.id DESC ${paginacionSQL(limite,offset)}`,v);
            return {registros,total:numeroSeguro(n.total)};
        });
        return R.paginado(res,datos.registros,datos.total,pagina,limite);
    }));
}

router.get('/:id/resumen',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const id=fichaId(req);
    const datos=await tx(req,async c=>{
        const cl=await cliente(c,id);
        const [[n]]=await c.execute(`SELECT
          (SELECT COUNT(*) FROM tienda_pedidos WHERE cliente_id=?) AS pedidos,
          (SELECT COUNT(*) FROM tienda_cotizaciones WHERE cliente_id=?) AS cotizaciones,
          (SELECT COUNT(*) FROM tienda_autorizaciones_datos WHERE cliente_id=?) AS autorizaciones,
          (SELECT COUNT(*) FROM tienda_verificaciones WHERE cliente_id=?) AS verificaciones`,[id,id,id,id]);
        const [pedidos]=await c.execute('SELECT estado,COUNT(*) AS cantidad FROM tienda_pedidos WHERE cliente_id=? GROUP BY estado ORDER BY estado',[id]);
        const [cotizaciones]=await c.execute(`SELECT ${ESTADO_COT} AS estado,COUNT(*) AS cantidad
          FROM tienda_cotizaciones a WHERE a.cliente_id=? GROUP BY ${ESTADO_COT} ORDER BY estado`,[id]);
        const [[consentimiento]]=await c.execute(`SELECT
          COALESCE(SUM(aceptado=1 AND fecha_revocacion IS NULL),0) AS aceptaciones_sin_revocacion,
          COALESCE(SUM(aceptado=1 AND fecha_revocacion IS NOT NULL),0) AS revocadas,
          COALESCE(SUM(aceptado=0),0) AS no_aceptadas
          FROM tienda_autorizaciones_datos WHERE cliente_id=?`,[id]);
        const fecha=await reloj(c);
        return {cliente_id:id,activo:cl.activo,correo_verificado:cl.correo_verificado_at!==null,
            indicadores:n,pedidos,cotizaciones,autorizaciones:consentimiento,
            fecha_consulta:fecha.ahora,alcance:'HISTORIAL_POR_ID; NO AUTORIZA COMPRA NI ACREDITA PAGOS'};
    });
    return R.exito(res,datos);
}));

// ========================================================================
// 3. Estado operativo por ID. No es un bloqueo global de correo/documento.
// ========================================================================

async function actividadAbierta(c,id){
    // Bloqueos de pedidos/cotizaciones bajo la fila cliente bloqueada.
    // Evitar inactivar mientras existen operaciones pendientes de atención.
    const [p]=await c.execute(`SELECT id FROM tienda_pedidos WHERE cliente_id=?
      AND estado NOT IN ('ENTREGADO','CANCELADO','RECHAZADO') ORDER BY id LIMIT 1 FOR UPDATE`,[id]);
    const [q]=await c.execute(`SELECT id FROM tienda_cotizaciones WHERE cliente_id=?
      AND (estado IN ('SOLICITADA','BORRADOR') OR (estado='ACEPTADA' AND pedido_id IS NULL) OR (estado='ENVIADA' AND (vence_at IS NULL OR vence_at>NOW())))
      ORDER BY id LIMIT 1 FOR UPDATE`,[id]);
    return p.length>0||q.length>0;
}

router.patch('/:id/estado',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const id=fichaId(req),b=V.camposPermitidos(req.body,['activo','version_control','confirmar']);
    confirmar(b.confirmar);
    const estado=V.booleano(b.activo,'activo'),ver=token(b.version_control);
    const datos=await tx(req,async c=>{
        const cl=await cliente(c,id,true);
        verificarVersion(ver,versionCliente(cl));
        if(estado===activo(cl.activo))return {...datosCliente(cl),sin_cambios:true};
        if(!estado)exigir(!await actividadAbierta(c,id),409,
            'El cliente tiene pedidos o cotizaciones abiertos. Resuélvelos antes de inactivar este registro.','CLIENTE_CON_OPERACIONES');
        const [r]=await c.execute('UPDATE tienda_clientes SET activo=? WHERE id=?',[Number(estado),id]);
        exigir(r.affectedRows===1,409,'No fue posible actualizar el estado.');
        await auditoria(req,c,estado?'ACTIVAR':'DESACTIVAR',id,{id,activo:Number(cl.activo)},{id,activo:Number(estado)});
        return datosCliente(await cliente(c,id,true));
    },true);
    return R.exito(res,datos,'Estado operativo actualizado.');
}));

// ========================================================================
// 4. Tributos: condiciones por concepto, intervalos inclusivos y auditoría.
//    Se conserva el motor tributario compartido y nunca se presume una tasa.
// ========================================================================

async function condicion(c,clienteId,condicionId,bloquear=false){
    const [r]=await c.execute(`SELECT ${CONDICION} FROM tienda_clientes_impuestos x
      WHERE x.id=? AND x.cliente_id=?${bloquear?' FOR UPDATE':''}`,[condicionId,clienteId]);
    exigir(r.length===1,404,'Condición tributaria no encontrada.','CONDICION_NO_ENCONTRADA');
    return r[0];
}

function formatoAuditoria(x){
    // El registro de auditoría identifica al cliente; el ID de la condición
    // queda en los valores anterior/nuevo.
    // Se registra quién, cuándo, entidad, estado y vigencia, no datos fiscales
    // personales ni textos de justificación potencialmente confidenciales.
    return {id:x.id,estado:x.decision,fecha_inicio:x.vigente_desde,fecha_fin:x.vigente_hasta};
}

async function conceptoValido(c,impuesto){
    const [r]=await c.execute('SELECT id,codigo,efecto,activo FROM tienda_impuestos WHERE id=? FOR UPDATE',[impuesto]);
    const x=r[0];
    exigir(x&&activo(x.activo)&&Object.hasOwn(CONCEPTOS,x.codigo)&&x.efecto===CONCEPTOS[x.codigo],
        409,'Concepto tributario no disponible o incompatible con el motor fiscal.','CONCEPTO_INVALIDO');
    return x;
}

async function tarifaValida(c,tarifa,concepto,desde,hasta){
    const [r]=await c.execute(`SELECT ${TARIFA} FROM tienda_impuestos_tarifas t WHERE t.id=? FOR UPDATE`,[tarifa]);
    const x=r[0],esIca=concepto.codigo==='RETEICA';
    exigir(x&&igual(x.impuesto_id,concepto.id)&&activo(x.activo)&&x.escala===(esIca?'POR_MIL':'PORCENTAJE')&&
        (!esIca||typeof x.jurisdiccion==='string'&&x.jurisdiccion.trim())&&
        x.vigencia_inicio<=desde&&(!x.vigencia_fin||hasta&&hasta<=x.vigencia_fin),
        409,'La tarifa no corresponde al concepto, jurisdicción registrada o intervalo indicado.','TARIFA_INCOMPATIBLE');
    // DECIMAL(9,6): no utilizar float para decidir rangos.
    exigir(typeof x.tarifa==='string'||Number.isSafeInteger(x.tarifa),409,'La tarifa debe conservar su precisión decimal.','TARIFA_INVALIDA');
    const s=String(x.tarifa);
    exigir(/^\d{1,3}(?:\.\d{1,6})?$/.test(s),409,'Tarifa registrada inválida.','TARIFA_INVALIDA');
    const [a,b='']=s.split('.');
    const n=BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'));
    exigir(n<=(esIca?1000000000n:100000000n),409,'Tarifa registrada fuera de rango.','TARIFA_INVALIDA');
    if(x.base_minima!=null){
        try{V.precio(x.base_minima,'base_minima');}
        catch{exigir(false,409,'La base mínima registrada requiere revisión.','TARIFA_INVALIDA');}
    }
    return x;
}

function datosCondicion(b){
    const impuesto=V.id(b.impuesto_id,'impuesto_id');
    const decision=V.opcion(b.decision,'decision',DECISIONES);
    const tarifa=V.id(b.tarifa_id,'tarifa_id',true);
    const alcance=V.texto(b.alcance,'alcance',{max:500});
    const justificacion=V.texto(b.justificacion,'justificacion',{max:1000,opcional:decision==='PENDIENTE',multilinea:true});
    const desde=V.fecha(b.vigente_desde,'vigente_desde');
    const hasta=V.fecha(b.vigente_hasta,'vigente_hasta',{opcional:true});
    if(hasta&&hasta<desde)V.fallar('vigente_hasta','La fecha final no puede ser anterior a la inicial.');
    if((decision==='APLICA')!==(tarifa!==null))V.fallar('tarifa_id','Selecciona tarifa únicamente para la decisión APLICA.');
    return {impuesto,decision,tarifa,alcance,justificacion,desde,hasta};
}

async function verificarSolapamiento(c,id,impuesto,desde,hasta,excluir=null){
    const extra=excluir===null?'':' AND id<>?';
    const valores=[id,impuesto,hasta,desde];
    if(excluir!==null)valores.push(excluir);
    const [r]=await c.execute(`SELECT id FROM tienda_clientes_impuestos
      WHERE cliente_id=? AND impuesto_id=? AND vigente_desde<=COALESCE(?, '9999-12-31')
      AND (vigente_hasta IS NULL OR vigente_hasta>=?)${extra}
      ORDER BY id LIMIT 1 FOR UPDATE`,valores);
    exigir(r.length===0,409,'Existe otra condición tributaria superpuesta. Revisa y cierra su vigencia antes de continuar.','VIGENCIA_SUPERPUESTA');
}

async function historialCondiciones(c,id,hoy,query={}){
    const {pagina,limite,offset}=V.paginacion(query);
    const impuesto=V.id(query.impuesto_id,'impuesto_id',true);
    const decision=V.opcion(query.decision,'decision',DECISIONES,{opcional:true});
    const vigencia=V.opcion(query.vigencia,'vigencia',['VIGENTE','FUTURA','VENCIDA'],{opcional:true});
    const f=['x.cliente_id=?'],v=[id];
    if(impuesto!==null){f.push('x.impuesto_id=?');v.push(impuesto);}
    if(decision){f.push('x.decision=?');v.push(decision);}
    if(vigencia==='VIGENTE'){f.push('x.vigente_desde<=? AND (x.vigente_hasta IS NULL OR x.vigente_hasta>=?)');v.push(hoy,hoy);}
    if(vigencia==='FUTURA'){f.push('x.vigente_desde>?');v.push(hoy);}
    if(vigencia==='VENCIDA'){f.push('x.vigente_hasta<?');v.push(hoy);}
    const where=' WHERE '+f.join(' AND ');
    const [[n]]=await c.execute('SELECT COUNT(*) total'+CONDICION_JOIN+where,v);
    const [r]=await c.execute(`SELECT ${CONDICION_PUBLICA}${CONDICION_JOIN}${where}
      ORDER BY x.vigente_desde DESC,x.id DESC ${paginacionSQL(limite,offset)}`,v);
    return {registros:r.map(x=>condicionPublica(x,hoy)),total:numeroSeguro(n.total),pagina,limite};
}

router.get('/:id/impuestos/historial',R.asincrono(async(req,res)=>{
    const id=fichaId(req);
    V.camposPermitidos(req.query,['impuesto_id','decision','vigencia','pagina','limite']);
    const datos=await tx(req,async c=>{
        await cliente(c,id);
        const fecha=await reloj(c);
        return historialCondiciones(c,id,fecha.hoy,req.query);
    });
    return R.paginado(res,datos.registros,datos.total,datos.pagina,datos.limite);
}));

router.get('/:id/impuestos/tarifas',R.asincrono(async(req,res)=>{
    const id=fichaId(req);
    V.camposPermitidos(req.query,['impuesto_id','desde','hasta','vigentes','pagina','limite']);
    const impuesto=V.id(req.query.impuesto_id,'impuesto_id',true);
    const {pagina,limite,offset}=V.paginacion(req.query);
    const vigentes=V.booleano(req.query.vigentes,'vigentes',{opcional:true});
    const desde=V.fecha(req.query.desde,'desde',{opcional:true}),hasta=V.fecha(req.query.hasta,'hasta',{opcional:true});
    if(hasta&&!desde)V.fallar('desde','Indica la fecha inicial para consultar el intervalo completo.');
    if(hasta&&hasta<desde)V.fallar('hasta','Intervalo inválido.');
    const datos=await tx(req,async c=>{
        await cliente(c,id);
        const fecha=await reloj(c),f=['t.activo=1','i.activo=1'],v=[];
        if(impuesto!==null){f.push('t.impuesto_id=?');v.push(impuesto);}
        if(desde){
            f.push('t.vigencia_inicio<=?');v.push(desde);
            if(hasta){f.push('(t.vigencia_fin IS NULL OR t.vigencia_fin>=?)');v.push(hasta);}
            else if(vigentes===true){f.push('(t.vigencia_fin IS NULL OR t.vigencia_fin>=?)');v.push(desde);}
            else f.push('t.vigencia_fin IS NULL');
        }else if(vigentes===true){f.push('t.vigencia_inicio<=? AND (t.vigencia_fin IS NULL OR t.vigencia_fin>=?)');v.push(fecha.hoy,fecha.hoy);}
        const from=' FROM tienda_impuestos_tarifas t JOIN tienda_impuestos i ON i.id=t.impuesto_id WHERE '+f.join(' AND ');
        const [[n]]=await c.execute('SELECT COUNT(*) total'+from,v);
        const [registros]=await c.execute(`SELECT ${TARIFA},i.codigo AS codigo_impuesto,i.efecto${from}
          ORDER BY t.impuesto_id,t.vigencia_inicio DESC,t.id DESC ${paginacionSQL(limite,offset)}`,v);
        return {registros,total:numeroSeguro(n.total)};
    });
    return R.paginado(res,datos.registros,datos.total,pagina,limite);
}));

router.get('/:id/impuestos',R.asincrono(async(req,res)=>{
    const id=fichaId(req);
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>{
        const cl=await cliente(c,id);
        const fecha=await reloj(c);
        const [conceptos]=await c.execute('SELECT id,codigo,nombre,efecto FROM tienda_impuestos WHERE activo=1 ORDER BY id');
        // Se conserva el contrato anterior para la interfaz y se avisa si el
        // listado fue limitado. El historial y tarifas tienen rutas paginadas.
        const [tarifas]=await c.execute(`SELECT ${TARIFA} FROM tienda_impuestos_tarifas t
          WHERE t.activo=1 ORDER BY t.impuesto_id,t.id LIMIT 1001`);
        const [h]=await c.execute(`SELECT ${CONDICION_PUBLICA}${CONDICION_JOIN} WHERE x.cliente_id=?
          ORDER BY x.vigente_desde DESC,x.id DESC LIMIT 201`,[id]);
        const revision=await consultarCondiciones(c,id,fecha.hoy);
        // También advertir inconsistencias históricas que no se aceptarían
        // al registrar una condición nueva; no autorizar ni calcular una venta.
        const motivos=new Set(revision.motivos);
        for(const x of revision.condiciones){
            if(x.decision==='NO_APLICA'&&x.tarifa_id!=null)
                motivos.add(x.codigo+': condición NO_APLICA con tarifa asociada; requiere revisión.');
            if(x.decision==='APLICA'){
                if(x.codigo==='RETEICA'&&(typeof x.jurisdiccion!=='string'||!x.jurisdiccion.trim()))
                    motivos.add('RETEICA: falta jurisdicción registrada; requiere revisión.');
                if(x.base_minima!=null){
                    try{V.precio(x.base_minima,'base_minima');}
                    catch{motivos.add(x.codigo+': base mínima inválida; requiere revisión.');}
                }
            }
        }
        return {cliente:{id:cl.id,activo:cl.activo},fecha:fecha.hoy,conceptos,
            tarifas:tarifas.slice(0,1000),tarifas_truncadas:tarifas.length>1000,
            historial:h.slice(0,200).map(x=>condicionPublica(x,fecha.hoy)),historial_truncado:h.length>200,
            ...revision,requiere_revision:revision.requiere_revision||motivos.size>0,motivos:[...motivos],compra_directa_autorizada:false,
            alcance:'CONDICIONES_POR_CLIENTE_ID; REQUIERE VALIDACION DE OPERACION, BASE Y JURISDICCION'};
    });
    return R.exito(res,datos);
}));

// Registrar, o cerrar una versión y crear una nueva en una sola transacción.
// Vigencia nueva >= hoy; el cierre de una versión anterior conserva hoy y
// todos los días pasados. Si la condición contiene una tarifa, su vigencia
// debe estar cubierta íntegramente por la tarifa seleccionada.

router.post('/:id/impuestos',R.asincrono(async(req,res)=>{
    const id=fichaId(req);
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['impuesto_id','tarifa_id','decision','alcance','justificacion',
        'vigente_desde','vigente_hasta','reemplaza_id','version_control','confirmar']);
    confirmar(b.confirmar);
    const x=datosCondicion(b),reemplaza=V.id(b.reemplaza_id,'reemplaza_id',true);
    if(reemplaza!==null)token(b.version_control);
    else if(b.version_control!==undefined&&b.version_control!==null)V.fallar('version_control','La versión solo corresponde a una condición que se reemplaza.');
    const datos=await tx(req,async c=>{
        const cl=await cliente(c,id,true);
        exigir(activo(cl.activo),409,'El registro de cliente está inactivo.','CLIENTE_INACTIVO');
        const fecha=await reloj(c);
        exigir(x.desde>=fecha.hoy,409,'No se permiten vigencias retroactivas.','VIGENCIA_RETROACTIVA');
        const concepto=await conceptoValido(c,x.impuesto);
        if(x.tarifa!==null)await tarifaValida(c,x.tarifa,concepto,x.desde,x.hasta);
        let anterior=null;
        if(reemplaza!==null){
            anterior=await condicion(c,id,reemplaza,true);
            verificarVersion(b.version_control,versionCondicion(anterior));
            exigir(igual(anterior.impuesto_id,x.impuesto),409,'El reemplazo debe corresponder al mismo concepto tributario.','CONCEPTO_DISTINTO');
            exigir(x.desde>fecha.hoy&&x.desde>anterior.vigente_desde&&(!anterior.vigente_hasta||x.desde<=anterior.vigente_hasta),
                409,'El reemplazo debe comenzar en una fecha futura dentro de la vigencia anterior.','REEMPLAZO_INVALIDO');
        }
        await verificarSolapamiento(c,id,x.impuesto,x.desde,x.hasta,reemplaza);
        let cierre=null;
        if(anterior){
            const [[f]]=await c.execute("SELECT DATE_FORMAT(DATE_SUB(?,INTERVAL 1 DAY),'%Y-%m-%d') AS fin",[x.desde]);
            exigir(f.fin>=fecha.hoy&&f.fin>=anterior.vigente_desde,409,'No se pueden modificar días históricos.');
            const antes=formatoAuditoria(anterior);
            const [u]=await c.execute('UPDATE tienda_clientes_impuestos SET vigente_hasta=? WHERE id=? AND cliente_id=?',[f.fin,anterior.id,id]);
            exigir(u.affectedRows===1,409,'No fue posible cerrar la condición anterior.');
            await auditoria(req,c,'ACTUALIZAR',id,antes,formatoAuditoria({...anterior,vigente_hasta:f.fin}));
            cierre={id:anterior.id,vigente_hasta:f.fin};
        }
        const validado=x.decision==='PENDIENTE'?null:usuario(req);
        const [r]=await c.execute(`INSERT INTO tienda_clientes_impuestos
          (cliente_id,impuesto_id,tarifa_id,decision,alcance,justificacion,vigente_desde,vigente_hasta,validado_por,validado_at)
          VALUES (?,?,?,?,?,?,?,?,?,IF(? IS NULL,NULL,UTC_TIMESTAMP()))`,
          [id,x.impuesto,x.tarifa,x.decision,x.alcance,x.justificacion,x.desde,x.hasta,validado,validado]);
        const nueva=await condicion(c,id,r.insertId,true);
        await auditoria(req,c,'CREAR',id,null,formatoAuditoria(nueva));
        return {id:nueva.id,condicion:condicionPublica(nueva,fecha.hoy),reemplazo:cierre};
    },true);
    return R.creado(res,datos,'Condición tributaria registrada.');
}));

// Resolver una condición PENDIENTE que todavía no contiene días pasados.
// No se modifica una condición ya validada: se crea otra versión futura.
// Se conserva auditoría de la transición y se revalida todo en transacción.
router.post('/:id/impuestos/:condicionId/resolver',R.asincrono(async(req,res)=>{
    const id=fichaId(req),condicionId=V.id(req.params.condicionId,'condicion_id');
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['decision','tarifa_id','alcance','justificacion','version_control','confirmar']);
    confirmar(b.confirmar);const ver=token(b.version_control);
    const decision=V.opcion(b.decision,'decision',['APLICA','NO_APLICA']);
    const tarifa=V.id(b.tarifa_id,'tarifa_id',true);
    const alcance=V.texto(b.alcance,'alcance',{max:500});
    const justificacion=V.texto(b.justificacion,'justificacion',{max:1000,multilinea:true});
    if((decision==='APLICA')!==(tarifa!==null))V.fallar('tarifa_id','Selecciona tarifa únicamente para APLICA.');
    const datos=await tx(req,async c=>{
        const cl=await cliente(c,id,true);
        exigir(activo(cl.activo),409,'Cliente inactivo.','CLIENTE_INACTIVO');
        const fecha=await reloj(c);
        const anterior=await condicion(c,id,condicionId,true);
        verificarVersion(ver,versionCondicion(anterior));
        exigir(anterior.decision==='PENDIENTE'&&anterior.validado_por===null&&anterior.validado_at===null&&
            anterior.vigente_desde>=fecha.hoy,409,
            'Solo se puede resolver una condición pendiente sin días históricos. Para las anteriores registra un reemplazo futuro.','PENDIENTE_NO_RESOLUBLE');
        const concepto=await conceptoValido(c,anterior.impuesto_id);
        if(tarifa!==null)await tarifaValida(c,tarifa,concepto,anterior.vigente_desde,anterior.vigente_hasta);
        await verificarSolapamiento(c,id,anterior.impuesto_id,anterior.vigente_desde,anterior.vigente_hasta,anterior.id);
        const [u]=await c.execute(`UPDATE tienda_clientes_impuestos
           SET decision=?,tarifa_id=?,alcance=?,justificacion=?,validado_por=?,validado_at=UTC_TIMESTAMP()
           WHERE id=? AND cliente_id=? AND decision='PENDIENTE' AND validado_por IS NULL AND validado_at IS NULL`,
           [decision,tarifa,alcance,justificacion,usuario(req),anterior.id,id]);
        exigir(u.affectedRows===1,409,'La condición cambió antes de ser validada.','VERSION_DESACTUALIZADA');
        const nueva=await condicion(c,id,anterior.id,true);
        await auditoria(req,c,'VERIFICAR',id,formatoAuditoria(anterior),formatoAuditoria(nueva));
        return {id:nueva.id,condicion:condicionPublica(nueva,fecha.hoy)};
    },true);
    return R.exito(res,datos,'Condición pendiente resuelta.');
}));

router.post('/:id/impuestos/:condicionId/cerrar',R.asincrono(async(req,res)=>{
    const id=fichaId(req),condicionId=V.id(req.params.condicionId,'condicion_id');
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['vigente_hasta','version_control','confirmar']);
    confirmar(b.confirmar);const ver=token(b.version_control);
    const hasta=V.fecha(b.vigente_hasta,'vigente_hasta');
    const datos=await tx(req,async c=>{
        await cliente(c,id,true); // También se permite cerrar una vigencia de un cliente inactivo.
        const fecha=await reloj(c),anterior=await condicion(c,id,condicionId,true);
        verificarVersion(ver,versionCondicion(anterior));
        exigir(hasta>=fecha.hoy&&hasta>=anterior.vigente_desde&&(!anterior.vigente_hasta||hasta<anterior.vigente_hasta),
            409,'La fecha debe acortar la vigencia sin modificar días históricos.','CIERRE_INVALIDO');
        const [u]=await c.execute('UPDATE tienda_clientes_impuestos SET vigente_hasta=? WHERE id=? AND cliente_id=?',[hasta,condicionId,id]);
        exigir(u.affectedRows===1,409,'No fue posible cerrar la vigencia.');
        const nueva=await condicion(c,id,condicionId,true);
        await auditoria(req,c,'ACTUALIZAR',id,formatoAuditoria(anterior),formatoAuditoria(nueva));
        return {id:nueva.id,vigente_hasta:hasta,condicion:condicionPublica(nueva,fecha.hoy)};
    },true);
    return R.exito(res,datos,'Vigencia cerrada.');
}));

// Sin DELETE. No se reescriben pedidos, cotizaciones, autorizaciones u OTP.
// No se permite asignar correo_verificado_at, consentimientos ni identidad
// administrativa desde este router.
router.use((error,req,res,next)=>{
    if(res.headersSent)return next(error);
    if(error?.code==='COMERCIAL_COMMIT_INCIERTO'){
        return R.fallo(res,409,'No se pudo confirmar el resultado. Consulta el estado o historial antes de repetir.','COMMIT_INCIERTO');
    }
    if(error?.code==='ER_CHECK_CONSTRAINT_VIOLATED'){
        return R.fallo(res,409,'La operación incumple una regla de integridad. Revisa la condición o cliente.','INTEGRIDAD_CLIENTES');
    }
    return R.manejarError(error,req,res,next);
});
module.exports=router;