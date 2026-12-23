'use strict';

/**
 * PROCESADOS MARGARITA S.A.S. — GESTIÓN COMERCIAL / INVENTARIOS.
 *
 * Montaje: /api/tienda/admin/inventarios.
 * Autorizar con permisoComercial('/comercial-inventario') antes del router.
 * MySQL 8 / mysql2-promise. Usa las tablas existentes, sin migraciones.
 *
 * Inventario inicial en cero. Entradas, salidas y ajustes son movimientos.
 * Los traslados afectan dos filas y generan dos movimientos en una sola
 * transacción. Nunca se editan ni se eliminan movimientos históricos.
 *
 * Reserva y despacho: Ventas. Liberación y devolución: flujo comercial
 * correspondiente. Este router NO permite cambiar reservado directamente.
 */
const express = require('express');
const { createHash, randomUUID } = require('node:crypto');
const V = require('../../compartidos/backend/validaciones');
const R = require('../../compartidos/backend/respuestas');
const { conTransaccion } = require('../../compartidos/backend/transacciones');
const { registrarAuditoria } = require('../../servicios/auditoria.service');

const router = express.Router();
const TIPOS = Object.freeze({
    PRODUCTO: { tabla: 'tienda_productos', columna: 'producto_id' },
    MATERIAL: { tabla: 'tienda_materiales', columna: 'material_id' },
    VARIANTE: { tabla: 'tienda_variantes', columna: 'variante_id' }
});
const MOVIMIENTOS = Object.freeze([
    'ENTRADA','SALIDA','AJUSTE_ENTRADA','AJUSTE_SALIDA','RESERVA','LIBERACION',
    'DESPACHO','DEVOLUCION','TRASLADO_ENTRADA','TRASLADO_SALIDA'
]);
const MANUALES = Object.freeze(['ENTRADA','SALIDA','AJUSTE_ENTRADA','AJUSTE_SALIDA']);
const INGRESOS = new Set(['ENTRADA','AJUSTE_ENTRADA','TRASLADO_ENTRADA']);
const MAX = 999999999999999n; // DECIMAL(15,3), expresado en milésimas.
const FECHA_SQL = "%Y-%m-%d %H:%i:%s";
const dt = (campo, alias = campo.split('.').pop()) =>
    `DATE_FORMAT(${campo},'${FECHA_SQL}') AS ${alias}`;
const JOIN = ` FROM tienda_inventario i
    JOIN sedes s ON s.id=i.sede_id
    LEFT JOIN tienda_variantes v ON v.id=i.variante_id
    LEFT JOIN tienda_productos p ON p.id=COALESCE(i.producto_id,v.producto_id)
    LEFT JOIN tienda_materiales m ON m.id=COALESCE(i.material_id,v.material_id)`;
const CAMPO_TIPO = "CASE WHEN i.variante_id IS NOT NULL THEN 'VARIANTE' WHEN i.producto_id IS NOT NULL THEN 'PRODUCTO' ELSE 'MATERIAL' END";
const CAMPOS = `i.id,i.sede_id,s.nombre AS sede,s.activo AS sede_activa,
    i.producto_id,i.material_id,i.variante_id,${CAMPO_TIPO} AS tipo,
    COALESCE(i.variante_id,i.producto_id,i.material_id) AS articulo_id,
    COALESCE(p.nombre,m.nombre) AS nombre,v.nombre AS variante,
    COALESCE(v.codigo,p.codigo,m.codigo) AS codigo,
    COALESCE(p.activo,m.activo) AS articulo_padre_activo,v.activo AS variante_activa,
    i.unidad,i.existencia,i.reservado,i.existencia-i.reservado AS disponible,
    i.stock_minimo,(i.existencia-i.reservado<=i.stock_minimo) AS stock_bajo,
    i.activo,i.creado_por,i.actualizado_por,${dt('i.created_at')},${dt('i.updated_at')}`;
const CAMPOS_SALDO = `id,sede_id,producto_id,material_id,variante_id,unidad,
    existencia,reservado,stock_minimo,activo,creado_por,actualizado_por,${dt('created_at')},${dt('updated_at')}`;
const CAMPOS_MOV = `mv.id,mv.inventario_id,mv.pedido_detalle_id,mv.grupo_operacion,mv.tipo,mv.cantidad,
    mv.existencia_anterior,mv.existencia_nueva,mv.reservado_anterior,mv.reservado_nuevo,
    mv.motivo,mv.referencia,mv.actor,mv.usuario_id,${dt('mv.created_at')}`;

function exigir(condicion, status, mensaje, codigo = 'INVENTARIOS') {
    if (!condicion) throw new R.ErrorComercial(status, mensaje, codigo);
}
// LIMIT y OFFSET se generan solo con enteros validados; los filtros
// y otros valores del usuario permanecen como parámetros SQL.
function paginacionSQL(limite,offset){
    if(!Number.isSafeInteger(limite)||limite<1||limite>100||
        !Number.isSafeInteger(offset)||offset<0){
        throw new R.ErrorComercial(400,'Paginación inválida.','PAGINACION_INVALIDA');
    }
    return `LIMIT ${limite} OFFSET ${offset}`;
}
function activo(v) { return v === 1 || v === '1' || v === true || v === 'SI'; }
function igual(a,b) { return String(a) === String(b); }
function usuario(req) { return V.id(req.comercial.usuarioId,'usuario'); }
function empleado(req) { return V.id(req.comercial.empleadoId,'empleado'); }
function q(v,campo='cantidad',positivo=true) {
    return BigInt(V.cantidad(v,campo,{positivo}).replace('.',''));
}
function dec(n) {
    exigir(typeof n==='bigint' && n>=0n && n<=MAX,422,'Cantidad fuera del rango DECIMAL(15,3).','CANTIDAD_FUERA_RANGO');
    return (n/1000n)+'.'+String(n%1000n).padStart(3,'0');
}
function unidadCantidad(n, unidad) {
    exigir(typeof unidad==='string' && unidad.trim().length>0,409,'Artículo sin unidad de inventario definida.');
    if (unidad.trim().toUpperCase()==='UND') exigir(n%1000n===0n,422,'La unidad UND no admite fracciones.');
}
function confirmar(v) {
    exigir(v===true,400,'Confirma expresamente la operación.');
}
function motivo(v) { return V.texto(v,'motivo',{min:5,max:500,multilinea:true}); }
function referencia(v) { return V.texto(v,'referencia',{max:100,opcional:true}); }
function token(v,campo='version_control') {
    exigir(typeof v==='string' && /^[a-f0-9]{64}$/.test(v),400,'Se requiere '+campo+'.');
    return v;
}
function version(i, ultimo) {
    return createHash('sha256').update(JSON.stringify([
        i.id,i.sede_id,i.producto_id,i.material_id,i.variante_id,i.unidad,
        dec(q(i.existencia,'existencia',false)),dec(q(i.reservado,'reservado',false)),
        dec(q(i.stock_minimo,'stock_minimo',false)),Number(i.activo),
        i.actualizado_por??null,i.updated_at,ultimo?.id??null
    ])).digest('hex');
}
function verificarVersion(i,ultimo,esperada) {
    exigir(version(i,ultimo)===esperada,409,'El inventario cambió. Actualiza la ficha antes de continuar.','VERSION_DESACTUALIZADA');
}
function articulo(i) {
    const tipos=Object.keys(TIPOS).filter(t=>i[TIPOS[t].columna]!=null);
    exigir(tipos.length===1,409,'Registro sin un único artículo asociado.');
    const tipo=tipos[0];
    return {tipo,id:V.id(i[TIPOS[tipo].columna],'articulo_id'),...TIPOS[tipo]};
}
function mismoArticulo(a,b) {
    const x=articulo(a),y=articulo(b);
    return x.tipo===y.tipo && x.id===y.id;
}
function saldo(i) {
    const e=q(i.existencia,'existencia',false),r=q(i.reservado,'reservado',false);
    exigir(r<=e,409,'El saldo reservado es incompatible con las existencias.','SALDO_INCONSISTENTE');
    return { e,r,disponible:e-r };
}
function publicable(i) {
    const {e,r,disponible}=saldo(i);
    return {id:i.id,sede_id:i.sede_id,producto_id:i.producto_id,material_id:i.material_id,
        variante_id:i.variante_id,unidad:i.unidad,existencia:dec(e),reservado:dec(r),
        disponible:dec(disponible),stock_minimo:dec(q(i.stock_minimo,'stock_minimo',false)),
        activo:Number(i.activo)};
}
async function fila(c,sql,params,mensaje='Registro no encontrado.') {
    const [rows]=await c.execute(sql,params);
    exigir(rows.length===1,404,mensaje);
    return rows[0];
}
function tx(req,fn,escritura=false) {
    // Solo reintentos de bloqueos revertidos; la utilidad compartida nunca
    // reintenta automáticamente un COMMIT cuyo resultado sea incierto.
    return conTransaccion(req.app,fn,{reintentos:escritura?2:0});
}
async function auditoria(req,c,accion,id,antes,nuevo) {
    return registrarAuditoria(c,{usuarioId:usuario(req),empleadoId:empleado(req),
        entidad:'INVENTARIO',accion,registroId:id,anterior:antes,nuevo});
}
function filtrosInventario(entrada) {
    const f=[],v=[];
    const sede=V.id(entrada.sede_id,'sede_id',true);
    const a=V.booleano(entrada.activo,'activo',{opcional:true});
    const t=V.opcion(entrada.tipo,'tipo',Object.keys(TIPOS),{opcional:true});
    const bajo=V.booleano(entrada.stock_bajo,'stock_bajo',{opcional:true});
    const buscar=V.texto(entrada.buscar,'buscar',{max:150,opcional:true});
    if(sede!==null){f.push('i.sede_id=?');v.push(sede);}
    if(a!==null){f.push('i.activo=?');v.push(Number(a));}
    // Un producto con variantes NO convierte una variante en inventario base.
    if(t)f.push('i.'+TIPOS[t].columna+' IS NOT NULL');
    if(bajo!==null){f.push('(i.existencia-i.reservado<=i.stock_minimo)=?');v.push(Number(bajo));}
    if(buscar){
        f.push("(LOCATE(?,COALESCE(p.nombre,m.nombre,''))>0 OR LOCATE(?,COALESCE(v.nombre,''))>0 OR LOCATE(?,COALESCE(v.codigo,p.codigo,m.codigo,''))>0)");
        v.push(buscar,buscar,buscar);
    }
    return {where:f.length?' WHERE '+f.join(' AND '):'',valores:v};
}
function filtrosMovimientos(entrada,id=null) {
    const f=[],v=[];
    let n=id;
    if(n===null)n=V.id(entrada.inventario_id,'inventario_id',true);
    const sede=V.id(entrada.sede_id,'sede_id',true);
    const tipo=V.opcion(entrada.tipo,'tipo',MOVIMIENTOS,{opcional:true});
    const {desde,hasta}=V.rangoFechas(entrada.desde,entrada.hasta);
    if(n!==null){f.push('mv.inventario_id=?');v.push(n);}
    if(sede!==null){f.push('i.sede_id=?');v.push(sede);}
    if(tipo){f.push('mv.tipo=?');v.push(tipo);}
    if(desde){f.push('mv.created_at>=?');v.push(desde+' 00:00:00');}
    // Evita DATE(created_at) para aprovechar el índice de fechas.
    if(hasta){f.push('mv.created_at<=?');v.push(hasta+' 23:59:59.999999');}
    return {where:f.length?' WHERE '+f.join(' AND '):'',valores:v};
}

// Defensa adicional en el router. No sustituye el middleware del registrador.
router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    if(!req.comercial || req.comercial.ruta!=='/comercial-inventario' ||
        !['SADM','ADM'].includes(req.comercial.codigoRol))
        return R.fallo(res,403,'Acceso a Inventarios no autorizado.');
    if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
        if(!process.env.TIENDA_ORIGEN_ADMIN || req.get('origin')!==process.env.TIENDA_ORIGEN_ADMIN)
            return R.fallo(res,403,'Origen administrativo no autorizado.');
        if(!req.is('application/json'))
            return R.fallo(res,415,'La operación requiere JSON.');
    }
    return next();
});
router.use(express.json({limit:'128kb',strict:true}));

// ========================================================================
// 1. CONSULTAS Y SELECTORES
// ========================================================================

router.get('/sedes',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const sedes=await tx(req,async c=>{
        const [r]=await c.execute('SELECT id,nombre,ciudad,activo FROM sedes ORDER BY nombre,id');
        return r;
    });
    return R.exito(res,{sedes});
}));

router.get('/opciones',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const datos=await tx(req,async c=>{
        const [sedes]=await c.execute('SELECT id,nombre,ciudad,activo FROM sedes ORDER BY nombre,id');
        const [[reloj]]=await c.execute("SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') ahora");
        return {sedes,tipos:Object.keys(TIPOS),movimientos:MOVIMIENTOS,
            movimientos_manuales:MANUALES,fecha_consulta:reloj.ahora,
            politica_nivel:'EXCLUSIVO_BASE_O_VARIANTES_GLOBAL',
            unidades:'UNIDAD_CATALOGO_SIN_CONVERSION'};
    });
    return R.exito(res,datos);
}));

router.get('/resumen',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['sede_id']);
    const sede=V.id(req.query.sede_id,'sede_id',true);
    const w=sede===null?'':' WHERE i.sede_id=?',params=sede===null?[]:[sede];
    const datos=await tx(req,async c=>{
        const [[r]]=await c.execute(`SELECT COUNT(*) AS registros,
            COALESCE(SUM(i.activo=1),0) AS activos,COALESCE(SUM(i.activo=0),0) AS inactivos,
            COALESCE(SUM(i.activo=1 AND i.existencia-i.reservado<=i.stock_minimo),0) AS stock_bajo,
            COALESCE(SUM(i.activo=1 AND i.existencia-i.reservado=0),0) AS agotados,
            COALESCE(SUM(i.reservado>0),0) AS con_reservas
            FROM tienda_inventario i${w}`,params);
        const [unidades]=await c.execute(`SELECT i.sede_id,s.nombre AS sede,i.unidad,
            COUNT(*) AS registros,SUM(i.existencia) existencia,SUM(i.reservado) reservado,
            SUM(i.existencia-i.reservado) disponible,
            SUM(i.existencia-i.reservado<=i.stock_minimo) stock_bajo
            FROM tienda_inventario i JOIN sedes s ON s.id=i.sede_id
            WHERE i.activo=1${sede===null?'':' AND i.sede_id=?'}
            GROUP BY i.sede_id,s.nombre,i.unidad ORDER BY s.nombre,i.unidad`,params);
        const [[reloj]]=await c.execute("SELECT DATE_FORMAT(NOW(),'%Y-%m-%d %H:%i:%s') ahora");
        return {indicadores:r,por_sede_unidad:unidades,fecha_consulta:reloj.ahora};
    });
    return R.exito(res,datos);
}));

// Selector paginado. No incorpora todo el catálogo al cargar la página.
router.get('/articulos',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['tipo','buscar','sede_id','pagina','limite']);
    const t=V.opcion(req.query.tipo,'tipo',Object.keys(TIPOS));
    const buscar=V.texto(req.query.buscar,'buscar',{max:150,opcional:true});
    const sede=V.id(req.query.sede_id,'sede_id',true);
    const {pagina,limite,offset}=V.paginacion(req.query);
    const {tabla,columna}=TIPOS[t];
    const esVariante=t==='VARIANTE';
    const joins=esVariante?` LEFT JOIN tienda_productos p ON p.id=a.producto_id
        LEFT JOIN tienda_materiales m ON m.id=a.material_id`:'';
    const unidad=esVariante?'COALESCE(NULLIF(a.unidad,\'\'),p.unidad,m.unidad)':'a.unidad';
    const base=esVariante?"COALESCE(p.nombre,m.nombre)":"a.nombre";
    const codigo=esVariante?"COALESCE(a.codigo,p.codigo,m.codigo)":"a.codigo";
    const f=['a.activo=1'],v=[];
    if(esVariante)f.push('COALESCE(p.activo,m.activo)=1');
    f.push(`CHAR_LENGTH(TRIM(COALESCE(${unidad},'')))>0`);
    if(buscar){
        f.push(`(LOCATE(?,a.nombre)>0 OR LOCATE(?,COALESCE(${codigo},''))>0 OR LOCATE(?,COALESCE(${base},''))>0)`);
        v.push(buscar,buscar,buscar);
    }
    const from=` FROM ${tabla} a${joins} WHERE ${f.join(' AND ')}`;
    const datos=await tx(req,async c=>{
        const [[n]]=await c.execute('SELECT COUNT(*) total'+from,v);
        const [registros]=await c.execute(`SELECT a.id,? AS tipo,a.nombre,${base} AS nombre_base,
            ${codigo} AS codigo,${unidad} AS unidad,
            (SELECT i.id FROM tienda_inventario i WHERE i.${columna}=a.id AND i.sede_id=?) AS inventario_id
            ${from} ORDER BY a.nombre,a.id ${paginacionSQL(limite,offset)}`,[t,sede,...v]);
        return {registros,total:Number(n.total)};
    });
    return R.paginado(res,datos.registros,datos.total,pagina,limite);
}));

router.get('/',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['sede_id','activo','tipo','stock_bajo','buscar','pagina','limite']);
    const {pagina,limite,offset}=V.paginacion(req.query);
    const {where,valores}=filtrosInventario(req.query);
    const datos=await tx(req,async c=>{
        const [[n]]=await c.execute('SELECT COUNT(*) total'+JOIN+where,valores);
        const [registros]=await c.execute('SELECT '+CAMPOS+JOIN+where+
            ' ORDER BY i.id DESC '+paginacionSQL(limite,offset),valores);
        return {registros,total:Number(n.total)};
    });
    return R.paginado(res,datos.registros,datos.total,pagina,limite);
}));

async function listarMovimientos(req,res,id=null){
    const {pagina,limite,offset}=V.paginacion(req.query);
    const {where,valores}=filtrosMovimientos(req.query,id);
    const datos=await tx(req,async c=>{
        if(id!==null)await fila(c,'SELECT id FROM tienda_inventario WHERE id=?',[id],'Inventario no encontrado.');
        const join=' FROM tienda_inventario_movimientos mv JOIN tienda_inventario i ON i.id=mv.inventario_id';
        const [[n]]=await c.execute('SELECT COUNT(*) total'+join+where,valores);
        const [registros]=await c.execute(`SELECT ${CAMPOS_MOV},i.sede_id,i.unidad,
            i.producto_id,i.material_id,i.variante_id${join}${where}
            ORDER BY mv.created_at DESC,mv.id DESC ${paginacionSQL(limite,offset)}`,valores);
        return {registros,total:Number(n.total)};
    });
    return R.paginado(res,datos.registros,datos.total,pagina,limite);
}

router.get('/movimientos',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['inventario_id','sede_id','tipo','desde','hasta','pagina','limite']);
    return listarMovimientos(req,res);
}));
router.get('/:id/movimientos',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,['tipo','desde','hasta','pagina','limite']);
    return listarMovimientos(req,res,V.id(req.params.id));
}));

async function ultimoMovimiento(c,id,bloquear=false){
    const [rows]=await c.execute(`SELECT id,existencia_nueva,reservado_nuevo
        FROM tienda_inventario_movimientos WHERE inventario_id=?
        ORDER BY id DESC LIMIT 1${bloquear?' FOR UPDATE':''}`,[id]);
    return rows[0]??null;
}
async function detalle(c,id,bloquear=false){
    const i=await fila(c,'SELECT '+CAMPOS+JOIN+' WHERE i.id=?'+(bloquear?' FOR UPDATE':''),[id],'Inventario no encontrado.');
    const ultimo=await ultimoMovimiento(c,id,bloquear);
    return {inventario:i,version_control:version(i,ultimo),
        ultimo_movimiento_id:ultimo?.id??null,coincide_ultimo_movimiento:coincideUltimo(i,ultimo)};
}
router.get('/:id',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    return R.exito(res,await tx(req,c=>detalle(c,V.id(req.params.id))));
}));

// ========================================================================
// 2. CONCILIACIÓN DE SOLO LECTURA
// ========================================================================

function coincideUltimo(i,ultimo){
    const {e,r}=saldo(i);
    return ultimo
        ? q(ultimo.existencia_nueva,'existencia_nueva',false)===e &&
          q(ultimo.reservado_nuevo,'reservado_nuevo',false)===r
        : e===0n&&r===0n;
}
async function conciliar(c,i){
    // Examina continuidad desde cero, saldos históricos y ecuación por tipo.
    // El orden de consumo es ID, no fecha: varias operaciones pueden compartir
    // el mismo segundo. MySQL 8 admite LAG y CTE.
    const [[h]]=await c.execute(`WITH cadena AS (
        SELECT mv.*,
          LAG(existencia_nueva,1,0) OVER (ORDER BY id) AS e_previa,
          LAG(reservado_nuevo,1,0) OVER (ORDER BY id) AS r_previo
        FROM tienda_inventario_movimientos mv WHERE inventario_id=?
    )
    SELECT COUNT(*) AS movimientos,
       COALESCE(SUM(existencia_anterior<>e_previa OR reservado_anterior<>r_previo),0) AS rupturas,
       COALESCE(SUM(COALESCE(NOT (
           cantidad>0 AND existencia_anterior>=0 AND existencia_nueva>=0
           AND reservado_anterior BETWEEN 0 AND existencia_anterior
           AND reservado_nuevo BETWEEN 0 AND existencia_nueva
           AND (?=0 OR (MOD(cantidad,1)=0 AND MOD(existencia_anterior,1)=0
                AND MOD(existencia_nueva,1)=0 AND MOD(reservado_anterior,1)=0
                AND MOD(reservado_nuevo,1)=0))
           AND (
             (tipo IN ('ENTRADA','AJUSTE_ENTRADA','DEVOLUCION','TRASLADO_ENTRADA') AND existencia_nueva=existencia_anterior+cantidad AND reservado_nuevo=reservado_anterior)
             OR (tipo IN ('SALIDA','AJUSTE_SALIDA','TRASLADO_SALIDA') AND existencia_nueva=existencia_anterior-cantidad AND reservado_nuevo=reservado_anterior)
             OR (tipo='RESERVA' AND existencia_nueva=existencia_anterior AND reservado_nuevo=reservado_anterior+cantidad AND pedido_detalle_id IS NOT NULL)
             OR (tipo='LIBERACION' AND existencia_nueva=existencia_anterior AND reservado_nuevo=reservado_anterior-cantidad AND pedido_detalle_id IS NOT NULL)
             OR (tipo='DESPACHO' AND existencia_nueva=existencia_anterior-cantidad AND reservado_nuevo=reservado_anterior-cantidad AND pedido_detalle_id IS NOT NULL)
           )
       ),1)),0) AS movimientos_invalidos,
       COALESCE(SUM(existencia_nueva-existencia_anterior),0) AS existencia_historica,
       COALESCE(SUM(reservado_nuevo-reservado_anterior),0) AS reservado_historico,
       (COALESCE(SUM(existencia_nueva-existencia_anterior),0)=CAST(? AS DECIMAL(15,3))) AS coincide_existencia,
       (COALESCE(SUM(reservado_nuevo-reservado_anterior),0)=CAST(? AS DECIMAL(15,3))) AS coincide_reservado
       FROM cadena`,[i.id,Number(String(i.unidad).trim().toUpperCase()==='UND'),i.existencia,i.reservado]);
    const [[r]]=await c.execute(`SELECT COUNT(*) AS lineas_con_movimientos,
        COALESCE(SUM(saldo_linea<0),0) AS lineas_negativas,
        COALESCE(SUM(saldo_linea>0),0) AS lineas_reservadas,
        COALESCE(SUM(saldo_linea),0) AS reservado_de_pedidos,
        (COALESCE(SUM(saldo_linea),0)=CAST(? AS DECIMAL(15,3))) AS coincide_reservas
        FROM (SELECT pedido_detalle_id,
          SUM(CASE WHEN tipo='RESERVA' THEN cantidad ELSE -cantidad END) saldo_linea
          FROM tienda_inventario_movimientos WHERE inventario_id=?
          AND tipo IN ('RESERVA','LIBERACION','DESPACHO')
          GROUP BY pedido_detalle_id) saldos`,[i.reservado,i.id]);
    const ultimo=await ultimoMovimiento(c,i.id);
    const coincide=coincideUltimo(i,ultimo);
    const correcta=+h.rupturas===0&&+h.movimientos_invalidos===0&&activo(h.coincide_existencia)
        &&activo(h.coincide_reservado)&&+r.lineas_negativas===0&&activo(r.coincide_reservas)&&coincide;
    return {inventario:publicable(i),historial:h,reservas:r,coincide_ultimo_movimiento:coincide,
        estado:correcta?'CONCILIADO':'REQUIERE_REVISION',
        alcance:'SALDO_Y_CADENA_LOCAL; NO CONCILIACION CONTABLE NI VALIDACION GLOBAL DE PEDIDOS'};
}
router.get('/:id/conciliacion',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const n=V.id(req.params.id);
    const datos=await tx(req,async c=>{
        const i=await fila(c,'SELECT '+CAMPOS_SALDO+' FROM tienda_inventario WHERE id=?',[n],'Inventario no encontrado.');
        return conciliar(c,i);
    });
    return R.exito(res,datos);
}));

// ========================================================================
// 3. BLOQUEOS Y REGLAS COMPARTIDAS POR LAS ESCRITURAS
// ========================================================================

async function bloquearSede(c,id){
    return fila(c,'SELECT id,activo FROM sedes WHERE id=? FOR UPDATE',[id],'Sede no encontrada.');
}
async function bloquearArticulo(c,tipo,id){
    const spec=TIPOS[tipo];
    if(tipo!=='VARIANTE'){
        const a=await fila(c,`SELECT id,unidad,activo FROM ${spec.tabla} WHERE id=? FOR UPDATE`,[id],'Artículo no encontrado.');
        return {tipo,id,unidad:a.unidad,activo:activo(a.activo),padreTipo:tipo,padreId:id};
    }
    // Mismo orden que Catálogo y Ventas: bloquear padre antes de variante.
    const ref=await fila(c,'SELECT producto_id,material_id FROM tienda_variantes WHERE id=?',[id],'Artículo no encontrado.');
    const padres=['PRODUCTO','MATERIAL'].filter(t=>ref[TIPOS[t].columna]!=null);
    exigir(padres.length===1,409,'La variante no tiene un padre válido.');
    const padreTipo=padres[0],padreId=V.id(ref[TIPOS[padreTipo].columna],'padre_id');
    const p=await fila(c,`SELECT id,unidad,activo FROM ${TIPOS[padreTipo].tabla} WHERE id=? FOR UPDATE`,[padreId],'Artículo padre no encontrado.');
    const a=await fila(c,`SELECT id,unidad,activo,producto_id,material_id FROM ${spec.tabla} WHERE id=? FOR UPDATE`,[id],'Artículo no encontrado.');
    exigir(igual(a.producto_id,ref.producto_id)&&igual(a.material_id,ref.material_id),409,'El artículo padre cambió. Actualiza la consulta.');
    return {tipo,id,unidad:a.unidad||p.unidad,activo:activo(a.activo)&&activo(p.activo),padreTipo,padreId};
}
function comprobarArticulo(a){
    exigir(a.activo,409,'El artículo o su padre no está activo.');
    exigir(typeof a.unidad==='string'&&a.unidad.trim()&&a.unidad.length<=30,409,'Define primero la unidad del artículo en Catálogo.');
}
function comprobarOperativo(i,s,a){
    exigir(activo(i.activo),409,'El registro de inventario no está activo.');
    exigir(activo(s.activo),409,'La sede no está activa.');
    comprobarArticulo(a);
    exigir(i.unidad===a.unidad,409,'La unidad de inventario ya no coincide con Catálogo.','UNIDAD_INCOMPATIBLE');
}
async function comprobarNivel(c,a,idExcluir=null){
    // Política conservadora global: una familia se controla por el artículo
    // base O por sus variantes, no a ambos niveles, incluso en distintas sedes.
    // Se ejecuta mientras el artículo padre está bloqueado. Filas inactivas
    // sin saldo no cuentan como nivel operativo.
    const col=TIPOS[a.padreTipo].columna;
    const operativos='(i.activo=1 OR i.existencia>0 OR i.reservado>0)';
    let query,params;
    if(a.tipo==='VARIANTE'){
        query=`SELECT i.id FROM tienda_inventario i WHERE i.${col}=? AND ${operativos}
            ${idExcluir===null?'':'AND i.id<>?'} ORDER BY i.id LIMIT 1 FOR UPDATE`;
        params=idExcluir===null?[a.padreId]:[a.padreId,idExcluir];
    }else{
        query=`SELECT i.id FROM tienda_inventario i JOIN tienda_variantes v ON v.id=i.variante_id
            WHERE v.${col}=? AND ${operativos}
            ${idExcluir===null?'':'AND i.id<>?'} ORDER BY i.id LIMIT 1 FOR UPDATE`;
        params=idExcluir===null?[a.padreId]:[a.padreId,idExcluir];
    }
    const [r]=await c.execute(query,params);
    exigir(!r.length,409,'La familia ya tiene inventario operativo a otro nivel (base o variantes). Desactiva los registros vacíos del otro nivel antes de continuar.','NIVEL_INCOMPATIBLE');
}
async function verificarCadena(c,i){
    const u=await ultimoMovimiento(c,i.id,true);
    exigir(coincideUltimo(i,u),409,'El saldo actual no coincide con el último movimiento. Requiere conciliación.','SALDO_INCONSISTENTE');
    return u;
}
async function bloquearContexto(c,ids){
    // Solo se consulta la identidad inicial para ordenar los bloqueos.
    // Después se revalida la identidad bajo bloqueo; no se usan saldos previos.
    const inicial=[];
    for(const id of [...new Set(ids)].sort((a,b)=>a-b))
        inicial.push(await fila(c,'SELECT '+CAMPOS_SALDO+' FROM tienda_inventario WHERE id=?',[id],'Inventario no encontrado.'));
    const a=articulo(inicial[0]);
    exigir(inicial.every(i=>mismoArticulo(i,inicial[0])),409,'Los registros no corresponden al mismo artículo.');
    const sedes=new Map();
    for(const n of [...new Set(inicial.map(i=>V.id(i.sede_id,'sede_id')))].sort((x,y)=>x-y))
        sedes.set(n,await bloquearSede(c,n));
    const catalogo=await bloquearArticulo(c,a.tipo,a.id);
    const inventarios=new Map();
    for(const anterior of inicial){
        const i=await fila(c,'SELECT '+CAMPOS_SALDO+' FROM tienda_inventario WHERE id=? FOR UPDATE',[anterior.id],'Inventario no encontrado.');
        exigir(igual(i.sede_id,anterior.sede_id)&&mismoArticulo(i,anterior),409,'La asociación del inventario cambió. Actualiza la consulta.');
        inventarios.set(Number(i.id),i);
    }
    return {inventarios,sedes,catalogo};
}
function validarOperacion(i,ctx){
    comprobarOperativo(i,ctx.sedes.get(Number(i.sede_id)),ctx.catalogo);
}

// ========================================================================
// 4. ALTA Y CONFIGURACIÓN. NO MODIFICAN EXISTENCIAS DIRECTAMENTE.
// ========================================================================

router.post('/',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['sede_id','tipo','articulo_id','stock_minimo','confirmar']);
    confirmar(b.confirmar);
    const sede=V.id(b.sede_id,'sede_id');
    const tipo=V.opcion(b.tipo,'tipo',Object.keys(TIPOS));
    const id=V.id(b.articulo_id,'articulo_id');
    const minimo=q(b.stock_minimo??'0','stock_minimo',false);
    const datos=await tx(req,async c=>{
        const s=await bloquearSede(c,sede);
        exigir(activo(s.activo),409,'La sede no está activa.');
        const a=await bloquearArticulo(c,tipo,id);
        comprobarArticulo(a);unidadCantidad(minimo,a.unidad);
        await comprobarNivel(c,a);
        const col=TIPOS[tipo].columna;
        const [prev]=await c.execute(`SELECT id FROM tienda_inventario WHERE sede_id=? AND ${col}=? FOR UPDATE`,[sede,id]);
        exigir(!prev.length,409,'Ya existe inventario para ese artículo y sede. Usa su ficha, incluso si está inactivo.','INVENTARIO_DUPLICADO');
        const [r]=await c.execute(`INSERT INTO tienda_inventario
          (sede_id,${col},unidad,existencia,reservado,stock_minimo,activo,creado_por,actualizado_por)
          VALUES (?,?,?,0,0,?,1,?,?)`,[sede,id,a.unidad,dec(minimo),usuario(req),usuario(req)]);
        const f=await detalle(c,r.insertId,true);
        await auditoria(req,c,'CREAR',r.insertId,null,publicable(f.inventario));
        return f;
    },true);
    return R.creado(res,datos,'Inventario creado en cero. Registra la existencia inicial mediante una entrada.');
}));

router.patch('/:id',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const n=V.id(req.params.id);
    const b=V.camposPermitidos(req.body,['version_control','stock_minimo','activo','confirmar']);
    confirmar(b.confirmar);const ver=token(b.version_control);
    exigir(Object.hasOwn(b,'stock_minimo')||Object.hasOwn(b,'activo'),400,'Indica qué configuración deseas modificar.');
    const minimo=Object.hasOwn(b,'stock_minimo')?q(b.stock_minimo,'stock_minimo',false):null;
    const a=Object.hasOwn(b,'activo')?V.booleano(b.activo,'activo'):null;
    const datos=await tx(req,async c=>{
        const ctx=await bloquearContexto(c,[n]),i=ctx.inventarios.get(n);
        const u=await verificarCadena(c,i);verificarVersion(i,u,ver);
        const antes=publicable(i),{e,r}=saldo(i),nuevoActivo=a===null?activo(i.activo):a;
        const nuevoMinimo=minimo===null?q(i.stock_minimo,'stock_minimo',false):minimo;
        unidadCantidad(nuevoMinimo,i.unidad);
        const cambiaActivo=nuevoActivo!==activo(i.activo);
        if(!nuevoActivo)exigir(e===0n&&r===0n,409,'Solo se puede desactivar inventario con existencia y reservas en cero.');
        if(nuevoActivo&&cambiaActivo){
            comprobarArticulo(ctx.catalogo);
            exigir(activo(ctx.sedes.get(Number(i.sede_id)).activo),409,'La sede no está activa.');
            exigir(i.unidad===ctx.catalogo.unidad,409,'La unidad de inventario no coincide con Catálogo.');
            await comprobarNivel(c,ctx.catalogo,n);
        }
        if(nuevoMinimo===q(i.stock_minimo,'stock_minimo',false)&&!cambiaActivo)
            return {...await detalle(c,n,true),sin_cambios:true};
        const [rta]=await c.execute('UPDATE tienda_inventario SET stock_minimo=?,activo=?,actualizado_por=? WHERE id=?',
            [dec(nuevoMinimo),Number(nuevoActivo),usuario(req),n]);
        exigir(rta.affectedRows===1,409,'No se pudo actualizar el registro.');
        const f=await detalle(c,n,true);
        await auditoria(req,c,cambiaActivo?(nuevoActivo?'ACTIVAR':'DESACTIVAR'):'ACTUALIZAR',n,antes,publicable(f.inventario));
        return f;
    },true);
    return R.exito(res,datos,'Configuración de inventario actualizada.');
}));

// ========================================================================
// 5. MOVIMIENTOS MANUALES Y TRASLADOS ATÓMICOS
// ========================================================================

function siguienteSaldo(i,tipo,cantidad){
    exigir([...MANUALES,'TRASLADO_ENTRADA','TRASLADO_SALIDA'].includes(tipo),400,'Movimiento no permitido en Inventarios.');
    unidadCantidad(cantidad,i.unidad);
    const {e,r,disponible}=saldo(i);
    if(i.unidad.trim().toUpperCase()==='UND')
        exigir(e%1000n===0n&&r%1000n===0n,409,'El saldo de una unidad UND contiene fracciones. Requiere conciliación.','SALDO_INCONSISTENTE');
    exigir(cantidad>0n,400,'Cantidad debe ser mayor que cero.');
    if(!INGRESOS.has(tipo))
        exigir(cantidad<=disponible,409,'La salida supera la existencia disponible. No se pueden consumir reservas de pedidos.','STOCK_INSUFICIENTE');
    const en=INGRESOS.has(tipo)?e+cantidad:e-cantidad;
    return {existencia:dec(en),reservado:dec(r)};
}
async function movimientoPrevio(c,idem){
    const [r]=await c.execute(`SELECT mv.id,mv.inventario_id,mv.pedido_detalle_id,mv.idempotencia,mv.grupo_operacion,
        mv.tipo,mv.cantidad,mv.motivo,mv.referencia,mv.actor,mv.usuario_id,
        mv.existencia_anterior,mv.existencia_nueva,mv.reservado_anterior,mv.reservado_nuevo
        FROM tienda_inventario_movimientos mv WHERE mv.idempotencia=? FOR UPDATE`,[idem]);
    return r[0]??null;
}
function coincideSolicitud(m,{n,tipo,cantidad,razon,ref,u,grupo}){
    return igual(m.inventario_id,n)&&m.tipo===tipo&&q(m.cantidad)===cantidad&&m.motivo===razon
        &&(m.referencia??null)===ref&&m.actor==='ADMINISTRADOR'&&igual(m.usuario_id,u)
        &&m.pedido_detalle_id===null&&(m.grupo_operacion??null)===grupo;
}
async function comprobarGrupoLibre(c,grupo){
    const [r]=await c.execute('SELECT id FROM tienda_inventario_movimientos WHERE grupo_operacion=? LIMIT 1 FOR UPDATE',[grupo]);
    exigir(!r.length,409,'La clave de operación pertenece a otro movimiento.','IDEMPOTENCIA_CONFLICTO');
}
async function escribirMovimiento(req,c,i,op){
    const antes=publicable(i),nuevo=siguienteSaldo(i,op.tipo,op.cantidad);
    const [r]=await c.execute(`UPDATE tienda_inventario SET existencia=?,actualizado_por=?
        WHERE id=? AND existencia=? AND reservado=? AND activo=1`,
        [nuevo.existencia,usuario(req),i.id,antes.existencia,antes.reservado]);
    exigir(r.affectedRows===1,409,'Cambió el saldo. Actualiza la ficha.');
    const [m]=await c.execute(`INSERT INTO tienda_inventario_movimientos
        (inventario_id,pedido_detalle_id,idempotencia,grupo_operacion,tipo,cantidad,
         existencia_anterior,existencia_nueva,reservado_anterior,reservado_nuevo,motivo,
         referencia,actor,usuario_id) VALUES (?,NULL,?,?,?,?,?,?,?,?,?,?,'ADMINISTRADOR',?)`,
        [i.id,op.idem,op.grupo,op.tipo,dec(op.cantidad),antes.existencia,nuevo.existencia,
         antes.reservado,nuevo.reservado,op.razon,op.ref,usuario(req)]);
    const despues=publicable({...i,...nuevo});
    await auditoria(req,c,'AJUSTAR',i.id,antes,despues);
    return {id:m.insertId,inventario_id:i.id,tipo:op.tipo,cantidad:dec(op.cantidad),
        existencia_anterior:antes.existencia,existencia_nueva:nuevo.existencia,
        reservado_anterior:antes.reservado,reservado_nuevo:nuevo.reservado,
        grupo_operacion:op.grupo};
}
function movimientoPublico(m){
    return {id:m.id,inventario_id:m.inventario_id,tipo:m.tipo,cantidad:m.cantidad,
        existencia_anterior:m.existencia_anterior,existencia_nueva:m.existencia_nueva,
        reservado_anterior:m.reservado_anterior,reservado_nuevo:m.reservado_nuevo,
        grupo_operacion:m.grupo_operacion};
}

router.post('/:id/movimientos',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const n=V.id(req.params.id);
    const b=V.camposPermitidos(req.body,['version_control','idempotencia','tipo','cantidad','motivo','referencia','confirmar']);
    confirmar(b.confirmar);
    const ver=token(b.version_control),idem=V.uuid(b.idempotencia);
    const tipo=V.opcion(b.tipo,'tipo',MANUALES),cantidad=q(b.cantidad),razon=motivo(b.motivo),ref=referencia(b.referencia),u=usuario(req);
    const datos=await tx(req,async c=>{
        const ctx=await bloquearContexto(c,[n]),i=ctx.inventarios.get(n);
        const previo=await movimientoPrevio(c,idem);
        // Reintento exacto: usar el mismo UUID aunque haya cambiado la versión.
        if(previo){
            exigir(coincideSolicitud(previo,{n,tipo,cantidad,razon,ref,u,grupo:null}),409,'La clave de idempotencia pertenece a otra solicitud.','IDEMPOTENCIA_CONFLICTO');
            return {movimiento:movimientoPublico(previo),repetido:true};
        }
        validarOperacion(i,ctx);
        const ultimo=await verificarCadena(c,i);
        verificarVersion(i,ultimo,ver);
        if(INGRESOS.has(tipo))await comprobarNivel(c,ctx.catalogo,n);
        const mov=await escribirMovimiento(req,c,i,{tipo,cantidad,razon,ref,idem,grupo:null});
        return {movimiento:mov,repetido:false};
    },true);
    if(datos.repetido)return R.exito(res,datos,'El movimiento ya estaba registrado. Consulta el saldo actual.');
    return R.creado(res,datos,'Movimiento registrado correctamente.');
}));

router.post('/traslados',R.asincrono(async(req,res)=>{
    V.camposPermitidos(req.query,[]);
    const b=V.camposPermitidos(req.body,['origen_id','destino_id','version_control_origen','version_control_destino',
        'cantidad','motivo','referencia','idempotencia','confirmar']);
    confirmar(b.confirmar);
    const origen=V.id(b.origen_id,'origen_id'),destino=V.id(b.destino_id,'destino_id');
    exigir(origen!==destino,400,'El origen y el destino deben ser distintos.');
    const vo=token(b.version_control_origen,'version_control_origen');
    const vd=token(b.version_control_destino,'version_control_destino');
    const idem=V.uuid(b.idempotencia),cantidad=q(b.cantidad),razon=motivo(b.motivo),ref=referencia(b.referencia),u=usuario(req);
    const datos=await tx(req,async c=>{
        const ctx=await bloquearContexto(c,[origen,destino]);
        const o=ctx.inventarios.get(origen),d=ctx.inventarios.get(destino);
        exigir(!igual(o.sede_id,d.sede_id),409,'El traslado requiere sedes diferentes.');
        exigir(o.unidad===d.unidad,409,'Las unidades de origen y destino deben coincidir.');
        const previo=await movimientoPrevio(c,idem);
        if(previo){
            exigir(coincideSolicitud(previo,{n:origen,tipo:'TRASLADO_SALIDA',cantidad,razon,ref,u,grupo:idem}),
                409,'Clave de traslado utilizada en otra operación.','IDEMPOTENCIA_CONFLICTO');
            const [pares]=await c.execute(`SELECT ${CAMPOS_MOV} FROM tienda_inventario_movimientos mv
                WHERE mv.grupo_operacion=? ORDER BY mv.id FOR UPDATE`,[idem]);
            const entrada=pares.find(x=>x.tipo==='TRASLADO_ENTRADA');
            exigir(pares.length===2&&entrada&&coincideSolicitud(entrada,{n:destino,tipo:'TRASLADO_ENTRADA',cantidad,razon,ref,u,grupo:idem}),
                409,'El historial del traslado no coincide; requiere revisión.','TRASLADO_INCONSISTENTE');
            return {grupo_operacion:idem,movimientos:[movimientoPublico(previo),movimientoPublico(entrada)],repetido:true};
        }
        validarOperacion(o,ctx);validarOperacion(d,ctx);
        // Los inventarios ya están bloqueados por ID ascendente. El último
        // movimiento se verifica en ese mismo orden.
        const ultimos=new Map();
        for(const i of [o,d].sort((a,b)=>a.id-b.id))ultimos.set(Number(i.id),await verificarCadena(c,i));
        verificarVersion(o,ultimos.get(origen),vo);verificarVersion(d,ultimos.get(destino),vd);
        await comprobarNivel(c,ctx.catalogo,destino);
        // Comprobar ambos resultados antes de escribir la primera fila.
        siguienteSaldo(o,'TRASLADO_SALIDA',cantidad);siguienteSaldo(d,'TRASLADO_ENTRADA',cantidad);
        await comprobarGrupoLibre(c,idem);
        const salida=await escribirMovimiento(req,c,o,{tipo:'TRASLADO_SALIDA',cantidad,razon,ref,idem,grupo:idem});
        const entrada=await escribirMovimiento(req,c,d,{tipo:'TRASLADO_ENTRADA',cantidad,razon,ref,idem:randomUUID(),grupo:idem});
        return {grupo_operacion:idem,movimientos:[salida,entrada],repetido:false};
    },true);
    if(datos.repetido)return R.exito(res,datos,'El traslado ya estaba registrado. Consulta los saldos actuales.');
    return R.creado(res,datos,'Traslado registrado en ambas sedes.');
}));

// No DELETE. No reservas libres. No escritura directa de existencia/reservado.
// Los saldos de pedidos y devoluciones se administran en sus respectivos flujos.
router.use((error,req,res,next)=>{
    if(res.headersSent)return next(error);
    if(error?.code==='COMERCIAL_COMMIT_INCIERTO'){
        const idempotente=req.method==='POST'&&['/:id/movimientos','/traslados'].includes(req.route?.path);
        const mensaje=idempotente
            ? 'El resultado de la operación no se pudo confirmar. Consulta los movimientos; si repites la solicitud conserva su misma clave de idempotencia.'
            : 'El resultado de la operación no se pudo confirmar. Actualiza el inventario y consulta su estado antes de repetir.';
        return R.fallo(res,409,mensaje,'COMMIT_INCIERTO');
    }
    if(error?.code==='ER_CHECK_CONSTRAINT_VIOLATED')
        return R.fallo(res,409,'La operación incumple una regla de integridad del inventario. Revisa sus saldos.','INTEGRIDAD_INVENTARIO');
    return R.manejarError(error,req,res,next);
});
module.exports=router;