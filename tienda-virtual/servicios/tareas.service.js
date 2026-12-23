'use strict';
const {randomUUID}=require('node:crypto');
const {generarCotizacion}=require('./pdf.service');
const {notificarCotizacion,TIPOS_NOTIFICACIONES}=require('./correo');
const {conTransaccion}=require('../compartidos/backend/transacciones');
const ZONA='America/Bogota';
// Solo reclamar los eventos que el despachador de correo sabe resolver.
const TIPOS_ADICIONALES=TIPOS_NOTIFICACIONES;
const SQL=Object.freeze({
 verificaciones:`UPDATE tienda_verificaciones SET estado='EXPIRADA' WHERE estado IN ('PENDIENTE','VERIFICADA') AND expira_at<=CURRENT_TIMESTAMP ORDER BY expira_at,id LIMIT 500`,
 cotizaciones:`UPDATE tienda_cotizaciones SET estado='VENCIDA' WHERE estado='ENVIADA' AND vence_at<=CURRENT_TIMESTAMP ORDER BY vence_at,id LIMIT 500`
});
async function consultarImpuestos(c,cotizacion){
    const [conceptos]=await c.execute(`SELECT id,impuesto_id,tarifa_id,codigo,efecto,decision,base_calculo,tarifa,escala,monto,alcance,justificacion,registrado_por,created_at FROM tienda_cotizaciones_impuestos WHERE cotizacion_id=? ORDER BY id`,[cotizacion.id]);
    const pendiente=(motivo)=>({estado:'PENDIENTE_REVISION',motivo,conceptos,neto_recibir:null,retenciones:null});
    if(!conceptos.length) return pendiente('No existe liquidacion tributaria registrada.');
    const centavos=v=>{if(typeof v!=='string'&&(typeof v!=='number'||!Number.isFinite(v)))throw new Error('Monto invalido');const s=String(v); if(!/^\d{1,13}(?:\.\d{1,2})?$/.test(s)) throw new Error('Monto invalido'); const [a,b='']=s.split('.'); return BigInt(a)*100n+BigInt(b.padEnd(2,'0'));};
    const formato=n=>`${n/100n}.${String(n%100n).padStart(2,'0')}`;
    const efectos={IVA:'SUMA',RETEFUENTE:'RESTA',RETEICA:'RESTA'};
    const sumas={IVA:0n,RETEFUENTE:0n,RETEICA:0n}, vistos=new Set();
    try{
        for(const x of conceptos){
            if(typeof x.codigo!=='string'||!Object.hasOwn(efectos,x.codigo)||x.efecto!==efectos[x.codigo]||!['APLICA','NO_APLICA'].includes(x.decision)) return pendiente('Concepto historico incompatible.');
            if(typeof x.alcance!=='string'||!x.alcance.trim()||typeof x.justificacion!=='string'||!x.justificacion.trim())return pendiente('Alcance o justificacion pendiente.');
            const clave=JSON.stringify([x.codigo,x.alcance.trim()]);
            if(vistos.has(clave)) return pendiente('Alcance tributario duplicado.');
            vistos.add(clave);
            const monto=centavos(x.monto);
            if(x.decision==='NO_APLICA'&&monto!==0n) return pendiente('Monto incompatible con la decision.');
            sumas[x.codigo]+=monto;
        }
        if(!Object.keys(efectos).every(k=>conceptos.some(x=>x.codigo===k))) return pendiente('Faltan conceptos tributarios.');
        if(cotizacion.total==null||cotizacion.costo_envio==null||sumas.IVA!==centavos(cotizacion.impuesto)) return pendiente('Total o IVA pendiente de conciliacion.');
        const total=centavos(cotizacion.total), retenciones=sumas.RETEFUENTE+sumas.RETEICA;
        if(total!==centavos(cotizacion.subtotal)-centavos(cotizacion.descuento)+sumas.IVA+centavos(cotizacion.costo_envio)||retenciones>total) return pendiente('Liquidacion incompatible con el total de la cotizacion.');
        return {estado:'REGISTRADA',conceptos,iva:formato(sumas.IVA),retefuente:formato(sumas.RETEFUENTE),reteica:formato(sumas.RETEICA),retenciones:formato(retenciones),total_venta:formato(total),neto_recibir:formato(total-retenciones)};
    }catch(e){return pendiente('Montos historicos invalidos; requiere revision.');}
}

function crearTareas({db,cron,logger=console,enviarNotificacion}={}){
 if(!db||typeof db.execute!=='function'||typeof db.getConnection!=='function') throw new TypeError('Pool MySQL requerido');
 if(!cron||typeof cron.schedule!=='function') throw new TypeError('node-cron requerido');
 const tareas=[],enCurso=new Map(); let iniciado=false,deteniendo=null,generacion=0;
 const habilitado=()=>process.env.TIENDA_NOTIFICACIONES_HABILITADAS==='true';
 const cotizacionesActivas=()=>process.env.TIENDA_ENVIO_COTIZACIONES_HABILITADO==='true';
 async function enviarCotizacion(fila,token){
  const datos=await conTransaccion(db,async c=>{
   const [[p]]=await c.execute(`SELECT *, vence_at>CURRENT_TIMESTAMP AS vigente FROM tienda_cotizaciones WHERE id=? FOR UPDATE`,[fila.cotizacion_id]);
   const meta=typeof fila.datos==='string'?JSON.parse(fila.datos):fila.datos;
   if(!p||p.estado!=='ENVIADA'||Number(p.vigente)!==1||!meta||String(meta.version)!==String(p.version)||String(meta.cotizacion_id)!==String(p.id)||fila.idempotencia!==`COTIZACION_EMITIDA:${p.id}:V${p.version}`||String(p.correo_cliente).trim()!==fila.destinatario||fila.plantilla!=='cotizacion') throw new Error('Cotizacion no elegible');
   const [[titular]]=await c.execute(`SELECT cl.id FROM tienda_clientes cl
     JOIN tienda_pedidos pe ON pe.cliente_id=cl.id
     JOIN tienda_verificaciones v ON v.id=pe.verificacion_id AND v.cliente_id=cl.id
     WHERE cl.id=? AND pe.id=? AND cl.correo_verificado_at IS NOT NULL AND v.estado='CONSUMIDA'
       AND v.finalidad='PEDIDO' AND LOWER(TRIM(cl.correo))=LOWER(TRIM(?))
       AND LOWER(TRIM(pe.correo_cliente))=LOWER(TRIM(?)) AND LOWER(TRIM(v.correo))=LOWER(TRIM(?))`,
     [p.cliente_id,p.pedido_id,fila.destinatario,fila.destinatario,fila.destinatario]);
   if(!titular||String(fila.cliente_id)!==String(p.cliente_id)||String(fila.pedido_id)!==String(p.pedido_id))throw new Error('Titular de cotizacion no verificado');
   const [detalle]=await c.execute('SELECT * FROM tienda_cotizaciones_detalle WHERE cotizacion_id=? ORDER BY id LIMIT 1001',[p.id]);
   const impuestos=await consultarImpuestos(c,p);
   if(impuestos.estado!=='REGISTRADA'||!detalle.length||detalle.length>1000||detalle.some(x=>x.precio_unitario==null||x.subtotal==null||x.impuesto==null||x.total==null)) throw new Error('Cotizacion incompleta');
   return {p,detalle,impuestos};
  });
  const pdf=await generarCotizacion(datos.p,datos.detalle,datos.impuestos);
  // Revalidar inmediatamente antes de SMTP; no mantener una transaccion durante la red.
  const [[vigente]]=await db.execute(`SELECT n.id FROM tienda_notificaciones n JOIN tienda_cotizaciones p ON p.id=n.cotizacion_id
JOIN tienda_pedidos pe ON pe.id=p.pedido_id AND pe.cliente_id=p.cliente_id AND n.pedido_id=pe.id
JOIN tienda_clientes cl ON cl.id=pe.cliente_id AND cl.id=n.cliente_id
JOIN tienda_verificaciones v ON v.id=pe.verificacion_id AND v.cliente_id=cl.id
WHERE cl.correo_verificado_at IS NOT NULL AND v.estado='CONSUMIDA' AND v.finalidad='PEDIDO'
AND LOWER(TRIM(cl.correo))=LOWER(TRIM(n.destinatario))
AND LOWER(TRIM(pe.correo_cliente))=LOWER(TRIM(n.destinatario))
AND LOWER(TRIM(v.correo))=LOWER(TRIM(n.destinatario)) AND n.id=? AND n.bloqueo_token=? AND n.estado='PROCESANDO' AND n.bloqueo_hasta>NOW() AND p.estado='ENVIADA' AND p.vence_at>NOW() AND p.version=? AND p.correo_cliente=? AND p.id=? AND n.destinatario=? AND n.idempotencia=? AND n.tipo='COTIZACION_EMITIDA' AND n.plantilla='cotizacion' AND n.canal='CORREO' AND n.verificacion_id IS NULL`,[fila.id,token,datos.p.version,fila.destinatario,datos.p.id,fila.destinatario,fila.idempotencia]);
  if(!vigente||!habilitado()||!cotizacionesActivas()) throw new Error('Envio no autorizado');
  return notificarCotizacion(datos.p,pdf);
 }
 async function enviarOtraNotificacion(fila,token){
  // El despachador autorizado debe verificar el destinatario y el origen de los datos.
  const [[vigente]]=await db.execute(`SELECT id FROM tienda_notificaciones WHERE id=? AND bloqueo_token=? AND estado='PROCESANDO' AND bloqueo_hasta>NOW() AND canal='CORREO' AND verificacion_id IS NULL AND tipo=? AND destinatario=?`,[fila.id,token,fila.tipo,fila.destinatario]);
  if(!vigente||!habilitado()||typeof enviarNotificacion!=='function')throw new Error('Envio no autorizado');
  return enviarNotificacion(fila);
 }
 async function procesarNotificaciones(){
  if(!habilitado())return 0;
  await db.execute(`UPDATE tienda_notificaciones SET estado='FALLIDA',ultimo_error='Resultado de envio incierto; requiere conciliacion',bloqueo_token=NULL,bloqueo_hasta=NULL,proximo_intento=NULL WHERE estado='PROCESANDO' AND bloqueo_hasta<=CURRENT_TIMESTAMP`);
  let procesadas=0;
  for(let i=0;i<10;i++){
   if(!habilitado()||deteniendo)break;
   const token=randomUUID();
   const tipos=[];
   if(cotizacionesActivas())tipos.push('COTIZACION_EMITIDA');
   if(typeof enviarNotificacion==='function')tipos.push(...TIPOS_ADICIONALES);
   if(!tipos.length)break;
   const marcadores=tipos.map(()=>'?').join(',');
   const [reclamo]=await db.execute(`UPDATE tienda_notificaciones SET estado='PROCESANDO',bloqueo_token=?,bloqueo_hasta=DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 10 MINUTE),intentos=intentos+1,ultimo_intento=CURRENT_TIMESTAMP WHERE estado='PENDIENTE' AND canal='CORREO' AND verificacion_id IS NULL AND intentos<max_intentos AND proximo_intento<=CURRENT_TIMESTAMP AND tipo IN (${marcadores}) ORDER BY proximo_intento,id LIMIT 1`,[token,...tipos]);
   if(!reclamo.affectedRows)break;
   if(reclamo.affectedRows!==1)throw new Error('Reclamo de notificacion inconsistente');
   const [filas]=await db.execute("SELECT * FROM tienda_notificaciones WHERE bloqueo_token=? AND estado='PROCESANDO'",[token]);
   if(filas.length!==1)throw new Error('Reclamo de notificacion inconsistente');
   const fila=filas[0];let resultado;
   try{
    resultado=await (fila.tipo==='COTIZACION_EMITIDA'?enviarCotizacion(fila,token):enviarOtraNotificacion(fila,token));
    if(resultado?.omitida===true){
     const [omitida]=await db.execute("UPDATE tienda_notificaciones SET estado='CANCELADA',ultimo_error='Evento comercial superado; no enviado',proximo_intento=NULL,bloqueo_token=NULL,bloqueo_hasta=NULL WHERE id=? AND bloqueo_token=? AND estado='PROCESANDO'",[fila.id,token]);
     if(omitida.affectedRows!==1)throw new Error('Notificación obsoleta requiere conciliación');
     procesadas++;continue;
    }
    if(resultado?.ok!==true)throw new Error('Resultado de envio no confirmado');
   }catch(error){
    const reintentar=error?.reintentoSeguro===true&&Number(fila.intentos)<Number(fila.max_intentos);
    const [guardado]=await db.execute(`UPDATE tienda_notificaciones SET estado=?,ultimo_error=?,proximo_intento=IF(?=1,DATE_ADD(CURRENT_TIMESTAMP,INTERVAL 5 MINUTE),NULL),bloqueo_token=NULL,bloqueo_hasta=NULL WHERE id=? AND bloqueo_token=? AND estado='PROCESANDO'`,[reintentar?'PENDIENTE':'FALLIDA',reintentar?'Fallo previo al envio':'Fallo o resultado incierto; revisar',Number(reintentar),fila.id,token]);
    if(guardado.affectedRows!==1)throw new Error('Envio requiere conciliacion');
    procesadas++;continue;
   }
   const proveedorId=typeof resultado.messageId==='string'?resultado.messageId.slice(0,255)||null:null;
   const [guardado]=await db.execute(`UPDATE tienda_notificaciones SET estado='ENVIADA',fecha_envio=CURRENT_TIMESTAMP,proveedor_id=?,ultimo_error=NULL,proximo_intento=NULL,bloqueo_token=NULL,bloqueo_hasta=NULL WHERE id=? AND bloqueo_token=? AND estado='PROCESANDO'`,[proveedorId,fila.id,token]);
   if(guardado.affectedRows!==1)throw new Error('Envio requiere conciliacion');
   procesadas++;
  }return procesadas;
 }
 function ejecutar(nombre){
  if(typeof nombre!=='string'||(nombre!=='notificaciones'&&!Object.hasOwn(SQL,nombre)))throw new Error('Tarea comercial desconocida');
  if(enCurso.has(nombre))return enCurso.get(nombre);
  const trabajo=Promise.resolve().then(async()=>{if(nombre==='notificaciones')return procesarNotificaciones();const [r]=await db.execute(SQL[nombre]);return r.affectedRows;}).finally(()=>enCurso.delete(nombre));
  enCurso.set(nombre,trabajo);return trabajo;
 }
 function programar(nombre,expresion){
  const ciclo=generacion;
  tareas.push(cron.schedule(expresion,async()=>{
   if(!iniciado||ciclo!==generacion)return;
   try{await ejecutar(nombre);}catch(error){logger.error('[Tienda] Error en tarea '+nombre,{codigo:error?.code||'ERROR'});}
  },{timezone:ZONA,noOverlap:true}));
 }
 function iniciar(){if(iniciado||deteniendo)return false;iniciado=true;generacion++;try{programar('verificaciones','* * * * *');programar('cotizaciones','*/5 * * * *');if(habilitado())programar('notificaciones','* * * * *');return true;}catch(error){detener().catch(()=>{});throw error;}}
 function detener(){
  if(deteniendo)return deteniendo;
  iniciado=false;
  const destrucciones=tareas.splice(0).map(tarea=>{
   try{return Promise.resolve(tarea.destroy());}catch(error){return Promise.reject(error);}
  });
  deteniendo=(async()=>{
   const resultados=await Promise.allSettled(destrucciones);
   await Promise.allSettled([...enCurso.values()]);
   const fallo=resultados.find(r=>r.status==='rejected');
   if(fallo)throw fallo.reason;
  })().finally(()=>{deteniendo=null;});
  return deteniendo;
 }
 return {iniciar,detener,ejecutar};
}
// Activacion explicita desde app.js; mantener ambas banderas deshabilitadas hasta pruebas.
module.exports={crearTareas};