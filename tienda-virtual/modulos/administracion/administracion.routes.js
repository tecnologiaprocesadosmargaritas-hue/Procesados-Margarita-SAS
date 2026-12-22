'use strict';

/**
 * PROCESADOS MARGARITA S.A.S. | Gestión Comercial — Administración.
 * Montaje: /api/tienda/admin/administracion.
 * Express + mysql2/promise, MySQL 8.0. Sin migraciones, datos iniciales ni SMTP.
 * Los permisos centrales del ERP son obligatorios.
 * Los parámetros fiscales son registrados por personal autorizado; este módulo
 * no determina qué impuesto aplica, ni autoriza compras o pagos.
 */
const express = require('express');
const { createHash } = require('node:crypto');
const V = require('../../compartidos/backend/validaciones');
const R = require('../../compartidos/backend/respuestas');
const { conTransaccion } = require('../../compartidos/backend/transacciones');
const { registrarAuditoria } = require('../../servicios/auditoria.service');

const router = express.Router();
const CONCEPTOS = Object.freeze({IVA:'SUMA',RETEFUENTE:'RESTA',RETEICA:'RESTA'});
const DEFINICIONES = Object.freeze({
    unidades_medida:{nombre:'Unidades de medida',tipo:'lista',max:30},
    tipos_material:{nombre:'Tipos de materiales',tipo:'lista',max:100},
    procesos_material:{nombre:'Procesos de materiales',tipo:'lista',max:100},
    colores:{nombre:'Colores',tipo:'lista',max:100},
    presentaciones:{nombre:'Presentaciones',tipo:'lista',max:100},
    tamanos:{nombre:'Tamaños',tipo:'lista',max:100},
    metodos_pago:{nombre:'Métodos de pago',tipo:'lista',max:50},
    opciones_entrega:{nombre:'Opciones de entrega',tipo:'lista',max:100},
    porcentajes_iva:{nombre:'Porcentajes de IVA de referencia',tipo:'iva'},
    vigencia_cotizacion_dias:{nombre:'Vigencia de cotizaciones (días)',tipo:'entero'}
});
const CLAVES = Object.keys(DEFINICIONES);
const ESTADOS_NOT = ['PENDIENTE','PROCESANDO','ENVIADA','FALLIDA','CANCELADA'];
const ESTADOS_VER = ['PENDIENTE','VERIFICADA','CONSUMIDA','EXPIRADA','BLOQUEADA','ANULADA'];
const FINALIDADES = ['PEDIDO','CONSULTA_PEDIDO','CANCELACION','COTIZACION'];
const ACCIONES = ['CREAR','ACTUALIZAR','ACTIVAR','DESACTIVAR','CAMBIAR_ESTADO','IMPORTAR','EXPORTAR','VERIFICAR','ANULAR','AJUSTAR','RESERVAR','LIBERAR','DESPACHAR'];
const dt = (c,a=c.split('.').pop()) => "DATE_FORMAT("+c+",'%Y-%m-%d %H:%i:%s') AS "+a;
const d = (c,a=c.split('.').pop()) => "DATE_FORMAT("+c+",'%Y-%m-%d') AS "+a;
const CONF = 'id,clave,valor,descripcion,activo,actualizado_por,'+dt('created_at')+','+dt('updated_at');
const TARIFA = 't.id,t.impuesto_id,t.nombre,t.tarifa,t.escala,t.base_minima,t.jurisdiccion,t.condiciones,'+
    d('t.vigencia_inicio')+','+d('t.vigencia_fin')+',t.activo,t.creado_por,'+dt('t.created_at');
const NOT = 'n.id,n.cliente_id,n.pedido_id,n.cotizacion_id,n.tipo,n.canal,n.plantilla,n.estado,n.intentos,n.max_intentos,'+
    dt('n.proximo_intento')+','+dt('n.bloqueo_hasta')+','+dt('n.ultimo_intento')+','+dt('n.fecha_envio')+','+
    dt('n.created_at')+','+dt('n.updated_at');
const VER_ESTADO = "CASE WHEN estado IN ('PENDIENTE','VERIFICADA') AND expira_at<=NOW() THEN 'EXPIRADA' ELSE estado END";
const HIST = 'a.id,a.usuario_id,a.empleado_id,a.accion,a.modulo,a.descripcion,'+dt('a.fecha');

function exigir(ok,status,mensaje,codigo='ADMINISTRACION'){
    if(!ok)throw new R.ErrorComercial(status,mensaje,codigo);
}
function confirmar(v){exigir(v===true,400,'Confirma expresamente la operación.','CONFIRMACION_REQUERIDA');}
function usuario(req){return V.id(req.comercial.usuarioId,'usuario');}
function empleado(req){return V.id(req.comercial.empleadoId,'empleado');}
function activo(x){return Number(x)===1;}
function tx(req,trabajo,escritura=false){
    return conTransaccion(req.app,trabajo,{reintentos:escritura?2:0});
}
// Orden estable para comparar filas y documentos JSON aunque MySQL cambie
// el orden de las claves. Las listas mantienen su orden original.
function canonico(x){
    if(Array.isArray(x))return x.map(canonico);
    if(x!==null&&typeof x==='object'){
        const salida=Object.create(null);
        for(const k of Object.keys(x).sort())salida[k]=canonico(x[k]);
        return salida;
    }
    return x;
}
function hash(x){return createHash('sha256').update(JSON.stringify(canonico(x))).digest('hex');}
function version(x){return x===null?null:hash(x);}
function comprobar(v,x){
    exigir(v===null||typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),400,'Versión de control requerida.');
    exigir(v===version(x),409,'El registro cambió. Actualiza la consulta.','VERSION_DESACTUALIZADA');
}
function enteroTotal(v){
    const n=Number(v);exigir((typeof v==='number'||typeof v==='string'&&/^\d+$/.test(v))&&Number.isSafeInteger(n)&&n>=0,500,'Total inválido.');return n;
}
async function uno(c,sql,params,mensaje){
    const [r]=await c.execute(sql,params);
    exigir(r.length===1,404,mensaje);return r[0];
}
function auditar(req,c,accion,id,anterior,nuevo,entidad='CONFIGURACION'){
    return registrarAuditoria(c,{usuarioId:usuario(req),empleadoId:empleado(req),entidad,accion,registroId:id,anterior,nuevo});
}
// La auditoría compartida descarta los valores no incluidos en su lista segura.
function resumenTarifa(t){
    return {id:t.id,estado:'TARIFA',impuesto:t.impuesto_id,precio:String(t.tarifa),activo:Number(t.activo),
        fecha_inicio:t.vigencia_inicio,fecha_fin:t.vigencia_fin,version:hash(t)};
}
async function reloj(c){
    return (await c.execute("SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') ahora,DATE_FORMAT(CURDATE(),'%Y-%m-%d') hoy,TIMESTAMPDIFF(MINUTE,UTC_TIMESTAMP(),NOW()) desfase_minutos"))[0][0];
}
function fechas(q,f,v,col){
    const {desde,hasta}=V.rangoFechas(q.desde,q.hasta);
    if(desde){f.push(col+'>=?');v.push(desde);}
    if(hasta){
        f.push(col+(hasta==='9999-12-31'?'<=?':'<DATE_ADD(?,INTERVAL 1 DAY)'));
        v.push(hasta==='9999-12-31'?hasta+' 23:59:59.999999':hasta);
    }
}
function where(f){return f.length?' WHERE '+f.join(' AND '):'';}
async function listado(c,from,campos,f,v,orden,pg){
    const w=where(f);
    const [[n]]=await c.execute('SELECT COUNT(*) total'+from+w,v);
    const [registros]=await c.execute('SELECT '+campos+from+w+' ORDER BY '+orden+' LIMIT ? OFFSET ?',[...v,String(pg.limite),String(pg.offset)]);
    return {registros,total:enteroTotal(n.total)};
}
function paginar(res,datos,pg){return R.paginado(res,datos.registros,datos.total,pg.pagina,pg.limite);}
function bandera(nombre){return process.env[nombre]==='true';}
function politicaConfigurada(){
    const v=process.env.TIENDA_POLITICA_VERSION;
    const h=process.env.TIENDA_POLITICA_SHA256;
    try{
        const u=new URL(process.env.TIENDA_POLITICA_URL);
        return typeof v==='string'&&v.trim().length>0&&v.length<=50&&
            typeof h==='string'&&/^[a-fA-F0-9]{64}$/.test(h)&&u.protocol==='https:'&&!u.username&&!u.password;
    }catch{return false;}
}
function origenConfigurado(nombre){
    const valor=process.env[nombre];
    try{
        const u=new URL(valor);
        return ['http:','https:'].includes(u.protocol)&&u.origin===valor;
    }catch{return false;}
}
function estadoServicios(){
    // Solo indicadores; no exponer valores de variables ni afirmar conectividad.
    return {
        pedidos_habilitados:bandera('TIENDA_PEDIDOS_HABILITADOS'),
        notificaciones_habilitadas:bandera('TIENDA_NOTIFICACIONES_HABILITADAS'),
        envio_cotizaciones_habilitado:bandera('TIENDA_ENVIO_COTIZACIONES_HABILITADO'),
        otp_configurado:Buffer.byteLength(process.env.TIENDA_OTP_SECRET||'')>=32,
        politica_configurada:politicaConfigurada(),
        origen_admin_configurado:origenConfigurado('TIENDA_ORIGEN_ADMIN'),
        origen_publico_configurado:origenConfigurado('TIENDA_ORIGEN_PUBLICO'),
        alcance:'CONFIGURACION_DECLARADA_NO_PRUEBA_DE_CONECTIVIDAD'
    };
}

router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(req.comercial?.ruta!=='/comercial-administracion'||!['SADM','ADM'].includes(req.comercial.codigoRol))
        return R.fallo(res,403,'Acceso a Administración comercial no autorizado.');
    try{
        usuario(req);empleado(req);V.id(req.comercial.moduloId,'modulo');
    }catch{return R.fallo(res,403,'Identidad o permiso administrativo no válido.');}
    if(!['GET','HEAD','OPTIONS'].includes(req.method)){
        const origen=process.env.TIENDA_ORIGEN_ADMIN;
        if(!origenConfigurado('TIENDA_ORIGEN_ADMIN')||req.get('origin')!==origen)return R.fallo(res,403,'Origen administrativo no autorizado.');
        if(!req.is('application/json'))return R.fallo(res,415,'La operación requiere JSON.');
    }
    return next();
});
router.use(express.json({limit:'256kb',strict:true}));

// ==================== PANEL Y DIAGNÓSTICO ====================
router.get('/opciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>{
        const [impuestos]=await c.execute('SELECT id,codigo,nombre,efecto,activo FROM tienda_impuestos ORDER BY id');
        return {...await reloj(c),impuestos,configuraciones:DEFINICIONES,
            escalas:['PORCENTAJE','POR_MIL'],estados_notificaciones:ESTADOS_NOT,
            estados_verificaciones:ESTADOS_VER,finalidades:FINALIDADES,acciones:ACCIONES,
            servicios:estadoServicios()};
    });
    return R.exito(res,datos);
}));
router.get('/resumen',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>{
        const [[totales]]=await c.execute(`SELECT
            (SELECT COUNT(*) FROM tienda_configuracion) configuraciones,
            (SELECT COUNT(*) FROM tienda_impuestos WHERE activo=1) impuestos_activos,
            (SELECT COUNT(*) FROM tienda_impuestos_tarifas) tarifas,
            (SELECT COUNT(*) FROM tienda_impuestos_tarifas WHERE activo=1 AND vigencia_inicio<=CURDATE() AND (vigencia_fin IS NULL OR vigencia_fin>=CURDATE())) tarifas_vigentes,
            (SELECT COUNT(*) FROM tienda_clientes_impuestos WHERE decision='PENDIENTE' AND vigente_desde<=CURDATE() AND (vigente_hasta IS NULL OR vigente_hasta>=CURDATE())) condiciones_pendientes,
            (SELECT COUNT(*) FROM tienda_autorizaciones_datos) autorizaciones,
            (SELECT COUNT(*) FROM tienda_autorizaciones_datos WHERE aceptado=1 AND fecha_revocacion IS NULL) autorizaciones_sin_revocacion,
            (SELECT COUNT(*) FROM centro_actividad WHERE modulo='Gestion Comercial') eventos`);
        const [notificaciones]=await c.execute('SELECT estado,COUNT(*) cantidad FROM tienda_notificaciones GROUP BY estado');
        const [verificaciones]=await c.execute('SELECT '+VER_ESTADO+' estado_efectivo,COUNT(*) cantidad FROM tienda_verificaciones GROUP BY estado_efectivo');
        const [[pendientes]]=await c.execute("SELECT COUNT(*) AS bloqueos_vencidos FROM tienda_notificaciones WHERE estado='PROCESANDO' AND bloqueo_hasta<=NOW()");
        return {...await reloj(c),totales,notificaciones,verificaciones,...pendientes,servicios:estadoServicios()};
    });
    return R.exito(res,datos);
}));

// ==================== CONFIGURACIÓN COMERCIAL ====================
// No se permite leer ni modificar claves arbitrarias, marcadores de importación
// ni credenciales. Los catálogos de opciones conservan sus valores históricos.
function definicion(k){
    exigir(Object.hasOwn(DEFINICIONES,k),404,'Configuración no administrable.');
    return DEFINICIONES[k];
}
function validarValor(k,x){
    const def=definicion(k);
    if(def.tipo==='entero')return V.entero(x,'valor',{min:1,max:365});
    exigir(Array.isArray(x)&&x.length<=500,400,'Se requiere una lista de hasta 500 opciones.');
    const vistos=new Set();
    return x.map(item=>{
        V.camposPermitidos(item,['valor','activo']);
        const valor=def.tipo==='iva'?V.porcentaje(item.valor,'valor'):V.texto(item.valor,'valor',{max:def.max});
        exigir(typeof item.activo==='boolean',400,'El estado de la opción debe ser booleano.');
        const normal=valor.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('es-CO');
        exigir(!vistos.has(normal),400,'No se permiten opciones duplicadas.');
        vistos.add(normal);
        return {valor,activo:item.activo};
    });
}
function interpretar(x){
    if(!x)return null;
    // Aceptar indicadores históricos numéricos (0/1) únicamente al leer.
    // No publicar claves adicionales dentro de las listas de configuración.
    try{
        const def=definicion(x.clave);
        let valor=typeof x.valor==='string'?JSON.parse(x.valor):x.valor;
        if(def.tipo!=='entero'&&Array.isArray(valor)){
            valor=valor.map(item=>{
                V.camposPermitidos(item,['valor','activo']);
                return {...item,activo:item.activo===0?false:item.activo===1?true:item.activo};
            });
        }
        return {...x,valor:validarValor(x.clave,valor)};
    }catch{
        throw new R.ErrorComercial(409,'La configuración almacenada requiere revisión antes de continuar.','CONFIGURACION_INCOMPATIBLE');
    }
}
async function leerConf(c,k,bloquear=false){
    const [r]=await c.execute('SELECT '+CONF+' FROM tienda_configuracion WHERE clave=?'+(bloquear?' FOR UPDATE':''),[k]);
    exigir(r.length<=1,409,'Existen configuraciones duplicadas. Requiere revisión.');
    return interpretar(r[0]??null);
}
function publicarConf(k,x){
    const def=definicion(k);
    return {clave:k,...def,id:x?.id??null,valor:x?x.valor:def.tipo==='entero'?null:[],
        descripcion:x?.descripcion??null,activo:x?activo(x.activo):false,
        actualizado_por:x?.actualizado_por??null,updated_at:x?.updated_at??null,version_control:version(x)};
}
router.get('/configuraciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>{
        const [r]=await c.execute('SELECT '+CONF+' FROM tienda_configuracion WHERE clave IN ('+CLAVES.map(()=>'?').join(',')+')',CLAVES);
        const mapa=new Map(r.map(x=>[x.clave,interpretar(x)]));
        exigir(mapa.size===r.length,409,'Existen configuraciones duplicadas. Requiere revisión.');
        return CLAVES.map(k=>publicarConf(k,mapa.get(k)??null));
    });
    return R.exito(res,{configuraciones:datos});
}));
router.get('/configuraciones/:clave',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);const k=req.params.clave;definicion(k);
    return R.exito(res,await tx(req,async c=>publicarConf(k,await leerConf(c,k))));
}));
router.put('/configuraciones/:clave',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const k=req.params.clave;definicion(k);
    const b=V.camposPermitidos(req.body,['valor','descripcion','activo','version_control','confirmar']);
    confirmar(b.confirmar);
    const valor=validarValor(k,b.valor);
    const descripcion=V.texto(b.descripcion,'descripcion',{max:500,opcional:true});
    exigir(typeof b.activo==='boolean',400,'Estado de configuración inválido.');
    if(b.activo&&Array.isArray(valor))exigir(valor.some(x=>x.activo),422,'Una lista activa necesita al menos una opción activa.');
    const datos=await tx(req,async c=>{
        const anterior=await leerConf(c,k,true);
        comprobar(b.version_control,anterior);
        if(anterior&&Array.isArray(valor)){
            // Validar también el formato anterior; no eliminar opciones históricas.
            const previo=validarValor(k,anterior.valor);
            const nuevos=new Set(valor.map(x=>x.valor));
            exigir(previo.every(x=>nuevos.has(x.valor)),409,'Conserva las opciones anteriores; desactiva las que ya no se utilicen.');
        }
        if(k==='unidades_medida'){
            // No bloquear la edición futura de artículos activos existentes.
            const [r]=await c.execute(`SELECT DISTINCT unidad FROM (
                SELECT unidad FROM tienda_productos WHERE activo=1
                UNION SELECT unidad FROM tienda_materiales WHERE activo=1
                UNION SELECT unidad FROM tienda_variantes WHERE activo=1
                UNION SELECT unidad FROM tienda_inventario WHERE activo=1
            ) u WHERE unidad IS NOT NULL`);
            const disponibles=new Set(valor.filter(x=>b.activo&&x.activo).map(x=>x.valor));
            exigir(r.every(x=>disponibles.has(x.unidad)),409,'Conserva activas todas las unidades utilizadas por artículos e inventarios activos.');
        }
        let id;
        if(anterior){
            id=anterior.id;
            await c.execute('UPDATE tienda_configuracion SET valor=?,descripcion=?,activo=?,actualizado_por=? WHERE id=?',
                [JSON.stringify(valor),descripcion,Number(b.activo),usuario(req),id]);
        }else{
            const [r]=await c.execute('INSERT INTO tienda_configuracion (clave,valor,descripcion,activo,actualizado_por) VALUES (?,?,?,?,?)',
                [k,JSON.stringify(valor),descripcion,Number(b.activo),usuario(req)]);
            id=r.insertId;
        }
        const actual=await leerConf(c,k,true);
        exigir(actual!==null,500,'Configuración no encontrada tras guardado.');
        await auditar(req,c,anterior?'ACTUALIZAR':'CREAR',id,
            anterior?{id,estado:k,activo:Number(anterior.activo),version:hash(anterior)}:null,
            {id,estado:k,activo:Number(actual.activo),version:hash(actual)});
        return publicarConf(k,actual);
    },true);
    return R.exito(res,datos,'Configuración guardada.');
}));

// ==================== ADMINISTRACIÓN TRIBUTARIA ====================
// No modificar los conceptos base. Las tarifas tienen identidad y vigencia.
// Crear borrador inactivo, activar expresamente tras revisión y cerrar sin
// reescribir períodos históricos ni liquidaciones de pedidos/cotizaciones.
async function impuesto(c,id,bloquear=false){
    const x=await uno(c,'SELECT id,codigo,nombre,efecto,activo FROM tienda_impuestos WHERE id=?'+(bloquear?' FOR UPDATE':''),[id],'Impuesto no encontrado.');
    exigir(activo(x.activo)&&Object.hasOwn(CONCEPTOS,x.codigo)&&CONCEPTOS[x.codigo]===x.efecto,
        409,'Concepto inactivo o incompatible con el motor tributario.');
    return x;
}
async function tarifa(c,id,bloquear=false){
    return uno(c,'SELECT '+TARIFA+' FROM tienda_impuestos_tarifas t WHERE t.id=?'+(bloquear?' FOR UPDATE':''),[id],'Tarifa no encontrada.');
}
function publicarTarifa(x,hoy){
    return {...x,estado_vigencia:x.vigencia_inicio>hoy?'FUTURA':x.vigencia_fin&&x.vigencia_fin<hoy?'VENCIDA':'VIGENTE',
        version_control:version(x)};
}
function datosTarifa(b,i){
    const nombre=V.texto(b.nombre,'nombre',{max:150});
    const escala=V.opcion(b.escala,'escala',['PORCENTAJE','POR_MIL']);
    exigir(escala===(i.codigo==='RETEICA'?'POR_MIL':'PORCENTAJE'),422,'Escala incompatible con el concepto.');
    const valor=V.decimal(b.tarifa,'tarifa',{precision:9,escala:6});
    exigir(BigInt(valor.replace('.',''))<=(escala==='POR_MIL'?1000000000n:100000000n),422,'Tarifa fuera del rango técnico.');
    const base_minima=V.precio(b.base_minima,'base_minima',{opcional:true});
    const jurisdiccion=V.texto(b.jurisdiccion,'jurisdiccion',{max:150,opcional:i.codigo!=='RETEICA'});
    // Registrar sustento, alcance y condiciones aportados por el responsable.
    const condiciones=V.texto(b.condiciones,'condiciones',{max:4000,multilinea:true});
    const vigencia_inicio=V.fecha(b.vigencia_inicio,'vigencia_inicio');
    const vigencia_fin=V.fecha(b.vigencia_fin,'vigencia_fin',{opcional:true});
    exigir(!vigencia_fin||vigencia_fin>=vigencia_inicio,422,'Vigencia final anterior a la inicial.');
    return {nombre,tarifa:valor,escala,base_minima,jurisdiccion,condiciones,vigencia_inicio,vigencia_fin};
}
async function solapada(c,t,excluir=null){
    // El nombre identifica el alcance comercial dentro de cada jurisdicción.
    // Tarifas para alcances diferentes pueden coexistir; nunca se seleccionan automáticamente.
    const [r]=await c.execute(`SELECT id FROM tienda_impuestos_tarifas
        WHERE impuesto_id=? AND nombre=? AND jurisdiccion <=> ? AND activo=1
        AND vigencia_inicio<=COALESCE(?,'9999-12-31')
        AND (vigencia_fin IS NULL OR vigencia_fin>=?)
        AND (? IS NULL OR id<>?) LIMIT 1 FOR UPDATE`,
        [t.impuesto_id,t.nombre,t.jurisdiccion,t.vigencia_fin,t.vigencia_inicio,excluir,excluir]);
    exigir(!r.length,409,'Existe una tarifa activa de igual nombre y jurisdicción con vigencia superpuesta.','VIGENCIA_SUPERPUESTA');
}
async function referencias(c,id){
    const [[r]]=await c.execute(`SELECT
        (SELECT COUNT(*) FROM tienda_clientes_impuestos WHERE tarifa_id=?) condiciones,
        (SELECT COUNT(*) FROM tienda_pedidos_impuestos WHERE tarifa_id=?) pedidos,
        (SELECT COUNT(*) FROM tienda_cotizaciones_impuestos WHERE tarifa_id=?) cotizaciones`,[id,id,id]);
    return r;
}
router.get('/impuestos',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>(await c.execute('SELECT id,codigo,nombre,efecto,activo FROM tienda_impuestos ORDER BY id'))[0]);
    return R.exito(res,{impuestos:datos});
}));
router.get('/tarifas',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['impuesto_id','activo','vigencia','buscar','pagina','limite']);
    const q=req.query,pg=V.paginacion(q),f=[],v=[];
    const id=V.id(q.impuesto_id,'impuesto_id',true),a=V.booleano(q.activo,'activo',{opcional:true});
    const vi=V.opcion(q.vigencia,'vigencia',['VIGENTE','FUTURA','VENCIDA'],{opcional:true});
    const buscar=V.texto(q.buscar,'buscar',{max:150,opcional:true});
    if(id!==null){f.push('t.impuesto_id=?');v.push(id);}
    if(a!==null){f.push('t.activo=?');v.push(Number(a));}
    if(vi)f.push({VIGENTE:'t.vigencia_inicio<=CURDATE() AND (t.vigencia_fin IS NULL OR t.vigencia_fin>=CURDATE())',FUTURA:'t.vigencia_inicio>CURDATE()',VENCIDA:'t.vigencia_fin<CURDATE()'}[vi]);
    if(buscar){f.push('(LOCATE(?,t.nombre)>0 OR LOCATE(?,t.jurisdiccion)>0 OR LOCATE(?,i.codigo)>0)');v.push(buscar,buscar,buscar);}
    const datos=await tx(req,async c=>{
        const {hoy}=await reloj(c);
        // Token se calcula solo con columnas de la tarifa (sin alias de JOIN).
        const r=await listado(c,' FROM tienda_impuestos_tarifas t JOIN tienda_impuestos i ON i.id=t.impuesto_id',
            TARIFA+',i.codigo AS codigo_impuesto,i.nombre AS nombre_impuesto',f,v,'t.vigencia_inicio DESC,t.id DESC',pg);
        r.registros=r.registros.map(({codigo_impuesto,nombre_impuesto,...t})=>({...publicarTarifa(t,hoy),codigo_impuesto,nombre_impuesto}));
        return r;
    });
    return paginar(res,datos,pg);
}));
router.get('/tarifas/:id',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);const id=V.id(req.params.id);
    const datos=await tx(req,async c=>({tarifa:publicarTarifa(await tarifa(c,id),(await reloj(c)).hoy),referencias:await referencias(c,id)}));
    return R.exito(res,datos);
}));
router.post('/tarifas',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['impuesto_id','nombre','tarifa','escala','base_minima','jurisdiccion','condiciones','vigencia_inicio','vigencia_fin','confirmar']);
    confirmar(b.confirmar);const id=V.id(b.impuesto_id,'impuesto_id');
    const datos=await tx(req,async c=>{
        const i=await impuesto(c,id,true),t=datosTarifa(b,i);
        // Evitar duplicados incluso si el navegador perdió la respuesta.
        const [r]=await c.execute(`SELECT id FROM tienda_impuestos_tarifas WHERE impuesto_id=? AND nombre=?
            AND jurisdiccion <=> ? AND vigencia_inicio=? AND vigencia_fin <=> ?
            AND tarifa=? AND escala=? AND base_minima <=> ? AND condiciones <=> ? LIMIT 1 FOR UPDATE`,
            [id,t.nombre,t.jurisdiccion,t.vigencia_inicio,t.vigencia_fin,t.tarifa,t.escala,t.base_minima,t.condiciones]);
        exigir(!r.length,409,'Ya existe una tarifa con los mismos datos. Consulta antes de repetir.');
        const [n]=await c.execute(`INSERT INTO tienda_impuestos_tarifas
          (impuesto_id,nombre,tarifa,escala,base_minima,jurisdiccion,condiciones,vigencia_inicio,vigencia_fin,activo,creado_por)
          VALUES (?,?,?,?,?,?,?,?,?,0,?)`,
          [id,t.nombre,t.tarifa,t.escala,t.base_minima,t.jurisdiccion,t.condiciones,t.vigencia_inicio,t.vigencia_fin,usuario(req)]);
        const x=await tarifa(c,n.insertId,true);
        await auditar(req,c,'CREAR',x.id,null,resumenTarifa(x));
        return publicarTarifa(x,(await reloj(c)).hoy);
    },true);
    return R.creado(res,datos,'Tarifa registrada como borrador inactivo.');
}));
router.post('/tarifas/:id/estado',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const id=V.id(req.params.id),b=V.camposPermitidos(req.body,['activo','version_control','confirmar','confirmar_revision']);
    confirmar(b.confirmar);exigir(typeof b.activo==='boolean',400,'Estado inválido.');
    if(b.activo)exigir(b.confirmar_revision===true,400,'Confirma la revisión tributaria y documental de la tarifa.');
    const datos=await tx(req,async c=>{
        const previo=await tarifa(c,id);
        const i=await impuesto(c,previo.impuesto_id,true);
        const x=await tarifa(c,id,true);
        comprobar(b.version_control,x);
        exigir(activo(x.activo)!==b.activo,409,'La tarifa ya se encuentra en el estado solicitado.');
        const {hoy}=await reloj(c);
        if(b.activo){
            datosTarifa(x,i);
            exigir(!x.vigencia_fin||x.vigencia_fin>=hoy,409,'No se puede activar una tarifa vencida.');
            await solapada(c,x,id);
        }else{
            for(const tabla of ['tienda_clientes_impuestos','tienda_pedidos_impuestos','tienda_cotizaciones_impuestos']){
                const [r]=await c.execute('SELECT id FROM '+tabla+' WHERE tarifa_id=? LIMIT 1 FOR UPDATE',[id]);
                exigir(!r.length,409,'Tarifa utilizada. Conserva el registro y gestiona el cierre de vigencia.');
            }
        }
        await c.execute('UPDATE tienda_impuestos_tarifas SET activo=? WHERE id=?',[Number(b.activo),id]);
        const nuevo=await tarifa(c,id,true);
        await auditar(req,c,b.activo?'ACTIVAR':'DESACTIVAR',id,resumenTarifa(x),resumenTarifa(nuevo));
        return publicarTarifa(nuevo,hoy);
    },true);
    return R.exito(res,datos,'Estado actualizado.');
}));
router.post('/tarifas/:id/cerrar-vigencia',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const id=V.id(req.params.id),b=V.camposPermitidos(req.body,['vigencia_fin','version_control','confirmar']);
    confirmar(b.confirmar);const fin=V.fecha(b.vigencia_fin,'vigencia_fin');
    const datos=await tx(req,async c=>{
        const previo=await tarifa(c,id);await impuesto(c,previo.impuesto_id,true);
        const x=await tarifa(c,id,true);comprobar(b.version_control,x);
        const {hoy}=await reloj(c);
        exigir(activo(x.activo)&&fin>=hoy&&fin>=x.vigencia_inicio&&(!x.vigencia_fin||fin<x.vigencia_fin),
            409,'Solo puedes acortar una vigencia activa desde hoy o una fecha posterior.');
        const [r]=await c.execute(`SELECT id FROM tienda_clientes_impuestos WHERE tarifa_id=?
            AND decision='APLICA' AND (vigente_hasta IS NULL OR vigente_hasta>?) LIMIT 1 FOR UPDATE`,[id,fin]);
        exigir(!r.length,409,'Hay condiciones de clientes que exceden la fecha de cierre. Revísalas desde Clientes.');
        await c.execute('UPDATE tienda_impuestos_tarifas SET vigencia_fin=? WHERE id=?',[fin,id]);
        const nuevo=await tarifa(c,id,true);
        await auditar(req,c,'ACTUALIZAR',id,resumenTarifa(x),resumenTarifa(nuevo));
        return publicarTarifa(nuevo,hoy);
    },true);
    return R.exito(res,datos,'Vigencia cerrada sin modificar liquidaciones históricas.');
}));

// ==================== NOTIFICACIONES Y VERIFICACIONES ====================
// No exponer destinatarios, cuerpos, referencias SMTP, errores libres,
// secretos, códigos, hashes OTP ni IP. No reintentar envíos inciertos.
function pubNot(n){
    const campos=['id','cliente_id','pedido_id','cotizacion_id','tipo','canal','plantilla','estado','intentos','max_intentos',
        'proximo_intento','bloqueo_hasta','ultimo_intento','fecha_envio','created_at','updated_at','verificacion_id'];
    const datos=Object.fromEntries(campos.map(k=>[k,n[k]]));
    return {...datos,version_control:version(datos),puede_cancelar:n.estado==='PENDIENTE'&&n.verificacion_id===null};
}
async function notificacion(c,id,lock=false){
    return uno(c,'SELECT '+NOT+',n.verificacion_id FROM tienda_notificaciones n WHERE n.id=?'+(lock?' FOR UPDATE':''),[id],'Notificación no encontrada.');
}
router.get('/notificaciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['estado','tipo','pedido_id','cotizacion_id','desde','hasta','pagina','limite']);
    const q=req.query,pg=V.paginacion(q),f=[],v=[];
    const e=V.opcion(q.estado,'estado',ESTADOS_NOT,{opcional:true});
    const tipo=V.texto(q.tipo,'tipo',{max:60,opcional:true});
    if(e){f.push('n.estado=?');v.push(e);}
    if(tipo){f.push('n.tipo=?');v.push(tipo);}
    for(const campo of ['pedido_id','cotizacion_id']){
        const id=V.id(q[campo],campo,true);if(id!==null){f.push('n.'+campo+'=?');v.push(id);}
    }
    fechas(q,f,v,'n.created_at');
    const datos=await tx(req,async c=>{
        const r=await listado(c,' FROM tienda_notificaciones n',NOT+',n.verificacion_id',f,v,'n.created_at DESC,n.id DESC',pg);
        r.registros=r.registros.map(pubNot);return r;
    });
    return paginar(res,datos,pg);
}));
router.get('/notificaciones/:id',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const id=V.id(req.params.id);
    return R.exito(res,await tx(req,async c=>pubNot(await notificacion(c,id))));
}));
router.post('/notificaciones/:id/cancelar',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const id=V.id(req.params.id),b=V.camposPermitidos(req.body,['version_control','confirmar']);
    confirmar(b.confirmar);
    const datos=await tx(req,async c=>{
        const x=await notificacion(c,id,true);comprobar(b.version_control,x);
        exigir(x.estado==='PENDIENTE'&&x.verificacion_id===null,409,'Solo se pueden cancelar notificaciones pendientes sin verificación asociada.');
        const [r]=await c.execute(`UPDATE tienda_notificaciones SET estado='CANCELADA',
            proximo_intento=NULL,bloqueo_token=NULL,bloqueo_hasta=NULL
            WHERE id=? AND estado='PENDIENTE' AND verificacion_id IS NULL`,[id]);
        exigir(r.affectedRows===1,409,'El estado de la notificación cambió.');
        const nuevo=await notificacion(c,id,true);
        await auditar(req,c,'ANULAR',id,{id,estado:'NOTIFICACION PENDIENTE',version:hash(x)},{id,estado:'NOTIFICACION CANCELADA',version:hash(nuevo)});
        return pubNot(nuevo);
    },true);
    return R.exito(res,datos,'Notificación pendiente cancelada. No modifica el pedido.');
}));

const VER='id,cliente_id,finalidad,estado,intentos,max_intentos,'+
    dt('created_at')+','+dt('expira_at')+','+dt('verificada_at')+','+dt('consumida_at');
router.get('/verificaciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['estado','finalidad','desde','hasta','pagina','limite']);
    const q=req.query,pg=V.paginacion(q),f=[],v=[];
    const e=V.opcion(q.estado,'estado',ESTADOS_VER,{opcional:true});
    const tipo=V.opcion(q.finalidad,'finalidad',FINALIDADES,{opcional:true});
    if(e){f.push('('+VER_ESTADO+')=?');v.push(e);}
    if(tipo){f.push('finalidad=?');v.push(tipo);}
    fechas(q,f,v,'created_at');
    // Vista de solo lectura; la expedición, bloqueo y consumo son exclusivos
    // del flujo OTP. Se calcula el vencimiento incluso si cron está detenido.
    const datos=await tx(req,c=>listado(c,' FROM tienda_verificaciones',VER+','+VER_ESTADO+' AS estado_efectivo',f,v,'created_at DESC,id DESC',pg));
    return paginar(res,datos,pg);
}));

// ==================== PRIVACIDAD E HISTORIAL DE ACTIVIDAD ====================
// Consentimientos: solo resumen por versión y finalidad, sin datos personales.
router.get('/autorizaciones/resumen',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['desde','hasta']);
    const f=[],v=[];fechas(req.query,f,v,'fecha_aceptacion');
    const datos=await tx(req,async c=>{
        const [r]=await c.execute(`SELECT version_politica,finalidad,
             COUNT(*) total,SUM(aceptado=1 AND fecha_revocacion IS NULL) aceptadas_sin_revocacion,
             SUM(aceptado=0) no_aceptadas,SUM(aceptado=1 AND fecha_revocacion IS NOT NULL) revocadas
             FROM tienda_autorizaciones_datos`+where(f)+' GROUP BY version_politica,finalidad ORDER BY version_politica,finalidad LIMIT 501',v);
        exigir(r.length<=500,409,'Acota el período para consultar el resumen.');
        return {registros:r,alcance:'REGISTROS_DE_AUTORIZACION_NO_EQUIVALE_A_CLIENTES_UNICOS'};
    });
    return R.exito(res,datos);
}));
function filtrosHist(q,pagina=true){
    V.camposPermitidos(q,['accion','usuario_id','empleado_id','desde','hasta',...(pagina?['pagina','limite']:[])]);
    const f=["a.modulo='Gestion Comercial'"],v=[];
    const a=V.opcion(q.accion,'accion',ACCIONES,{opcional:true});
    if(a){f.push('a.accion=?');v.push(a);}
    for(const k of ['usuario_id','empleado_id']){
        const id=V.id(q[k],k,true);if(id!==null){f.push('a.'+k+'=?');v.push(id);}
    }
    fechas(q,f,v,'a.fecha');return {f,v};
}
function histSeguro(x){
    // Los historiales antiguos pueden contener texto libre y datos personales.
    // Mostrar la descripción solo cuando coincide con el formato fijo del servicio.
    const texto=typeof x.descripcion==='string'?x.descripcion:'';
    const m=/^([A-Z_]{1,35})(?: #([1-9]\d{0,9}))? - ([A-Z_]{1,30})$/.exec(texto);
    const entidades=['PRODUCTO','MATERIAL','CATEGORIA','VARIANTE','IMAGEN','PRECIO','PEDIDO','COTIZACION','CLIENTE','INVENTARIO','PAGO','ENTREGA','CANCELACION','DEVOLUCION','CONFIGURACION'];
    const accion=ACCIONES.includes(x.accion)?x.accion:'OTRA';
    const seguro=m&&entidades.includes(m[1])&&m[3]===accion&&
        (m[2]?Number(m[2])<=2147483647:['IMPORTAR','EXPORTAR'].includes(accion));
    return {id:x.id,usuario_id:x.usuario_id,empleado_id:x.empleado_id,accion,
        modulo:'Gestion Comercial',descripcion:seguro?texto:'Actividad comercial registrada',fecha:x.fecha};
}
router.get('/historial',R.asincrono(async(req,res)=>{
    const {f,v}=filtrosHist(req.query),pg=V.paginacion(req.query);
    const datos=await tx(req,async c=>{
        const r=await listado(c,' FROM centro_actividad a',HIST,f,v,'a.fecha DESC,a.id DESC',pg);
        r.registros=r.registros.map(histSeguro);return r;
    });
    return paginar(res,datos,pg);
}));
router.get('/historial/exportar',R.asincrono(async(req,res)=>{
    const {f,v}=filtrosHist(req.query,false);
    const registros=await tx(req,async c=>{
        const [r]=await c.execute('SELECT '+HIST+' FROM centro_actividad a'+where(f)+' ORDER BY a.fecha DESC,a.id DESC LIMIT 10001',v);
        exigir(r.length<=10000,422,'Acota los filtros para exportar un máximo de 10.000 registros.');
        return r.map(histSeguro);
    });
    const ExcelJS=require('exceljs'),libro=new ExcelJS.Workbook(),hoja=libro.addWorksheet('Actividad comercial');
    hoja.columns=[
        {header:'ID',key:'id',width:14},{header:'Usuario ID',key:'usuario_id',width:15},
        {header:'Empleado ID',key:'empleado_id',width:15},{header:'Acción',key:'accion',width:23},
        {header:'Módulo',key:'modulo',width:25},{header:'Descripción',key:'descripcion',width:48},
        {header:'Fecha (servidor)',key:'fecha',width:23}
    ];
    hoja.addRows(registros);
    hoja.views=[{state:'frozen',ySplit:1}];
    hoja.autoFilter={from:{row:1,column:1},to:{row:1,column:7}};
    hoja.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
    hoja.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF07513C'}};
    const buffer=Buffer.from(await libro.xlsx.writeBuffer());
    await tx(req,c=>auditar(req,c,'EXPORTAR',null,null,{creados:registros.length}));
    return res.set({
        'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition':'attachment; filename="historial-comercial.xlsx"',
        'X-Content-Type-Options':'nosniff'
    }).send(buffer);
}));

router.use((req,res)=>R.fallo(res,404,'Ruta administrativa no encontrada.'));
router.use(R.manejarError);
module.exports=router;