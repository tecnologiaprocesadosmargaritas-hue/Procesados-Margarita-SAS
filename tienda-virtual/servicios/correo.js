'use strict';
const nodemailer = require('nodemailer');
const fs = require('node:fs/promises');
const path = require('node:path');
const { domainToASCII } = require('node:url');
const plantillas = path.join(__dirname, '..', 'plantillas');
let transporte;
function correo(valor) {
    if (typeof valor !== 'string' || /[\x00-\x1f\x7f]/.test(valor)) throw new Error('Correo no válido');
    const s = valor.trim();
    if (Buffer.byteLength(s) > 254 || !/^[^\s@,;<>"()\\:\[\]]+@[^\s@,;<>"()\\:\[\]]+\.[^\s@,;<>"()\\:\[\]]+$/.test(s)) throw new Error('Correo no válido');
    const [local,dominio]=s.split('@');
    if (Buffer.byteLength(local)>64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
        dominio.split('.').some(e=>!e || e.startsWith('-') || e.endsWith('-') || /[^\p{L}\p{N}\p{M}-]/u.test(e) || e.length>63)) throw new Error('Correo no válido');
    const ascii=domainToASCII(dominio);
    if (!ascii || ascii.length>253 || ascii.split('.').some(x=>!x || x.length>63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(x)) ||
        Buffer.byteLength(local+'@'+ascii)>254) throw new Error('Correo no válido');
    return local+'@'+ascii.toLowerCase();
}
function cabecera(valor, max=200) {
    if (typeof valor !== 'string' || /[\x00-\x1f\x7f]/.test(valor) || !valor.trim() || valor.length>max) throw new Error('Cabecera de correo no válida');
    return valor.trim();
}
function smtp() {
    if (!transporte) {
        const user = correo(process.env.EMAIL_USER);
        if (!process.env.EMAIL_PASS) throw new Error('Falta EMAIL_PASS');
        transporte = nodemailer.createTransport({host:'smtp.hostinger.com',port:465,secure:true,tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},auth:{user,pass:process.env.EMAIL_PASS},connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000,disableFileAccess:true,disableUrlAccess:true});
    }
    return transporte;
}
function escapar(v) { return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
const formatos = Object.freeze({propietario:'pedido-propietario.html',confirmado:'pedido-confirmado.html',rechazado:'pedido-rechazado.html',verificacion:'codigo-verificacion.html',cancelacion:'codigo-cancelacion.html',cotizacion:'cotizacion.html',cancelacionSolicitada:'cancelacion-solicitada.html',cancelacionAprobada:'cancelacion-aprobada.html',cancelacionRechazada:'cancelacion-rechazada.html',recibido:'pedido-recibido.html',cancelacionPropietario:'cancelacion-propietario.html'});
async function renderizar(tipo, datos) {
    if (tipo === 'texto') return undefined;
    if (!Object.hasOwn(formatos,tipo)) throw new Error('Plantilla no autorizada');
    let plantilla;
    try { plantilla = await fs.readFile(path.join(plantillas,formatos[tipo]),'utf8'); }
    catch(e) {
        if(e?.code!=='ENOENT') throw e;
        console.error('[Comercial] Plantilla de correo no encontrada:',tipo);
        return undefined;
    }
    // Una plantilla vacía o con variables desconocidas utiliza el texto alternativo.
    if (!plantilla.trim()) return undefined;
    if (/{{/.test(plantilla.replace(/{{\s*[a-zA-Z0-9_]+\s*}}/g,''))) return undefined;
    let incompleta=false;
    const html=plantilla.replace(/{{\s*([a-zA-Z0-9_]+)\s*}}/g,(_,k)=>{
        if (!Object.hasOwn(datos,k)) { incompleta=true; return ''; }
        return escapar(datos[k]);
    });
    return incompleta ? undefined : html;
}
async function enviar(tipo, destino, asunto, datos, texto, pdf) {
    const to=correo(destino);
    const subject=cabecera(asunto);
    const from={name:cabecera(process.env.NOMBRE_REMITENTE || 'Procesados Margarita S.A.S.'),address:correo(process.env.EMAIL_USER)};
    if (typeof texto !== 'string' || !texto.trim()) throw new Error('Mensaje requerido');
    if (pdf != null && (!Buffer.isBuffer(pdf) || pdf.length < 5 || pdf.subarray(0,5).toString() !== '%PDF-' || pdf.length > 10*1024*1024)) throw new Error('PDF no válido');
    let html;
    try { html=await renderizar(tipo,datos); }
    catch(e) {
        // Únicamente errores transitorios de lectura, anteriores a cualquier SMTP.
        if (['EAGAIN','EBUSY','EMFILE','ENFILE'].includes(e?.code)) {
            const fallo=new Error('No fue posible preparar la plantilla de correo.',{cause:e});
            fallo.code='TIENDA_PLANTILLA_TEMPORAL';
            fallo.reintentoSeguro=true;
            throw fallo;
        }
        throw e;
    }
    const mensaje={from,to:{address:to},subject,text:texto,html,disableFileAccess:true,disableUrlAccess:true};
    if (pdf != null) mensaje.attachments=[{filename:tipo === 'cotizacion' ? 'cotizacion.pdf' : 'comprobante.pdf',content:pdf,contentType:'application/pdf'}];
    // No reintentar aquí: una respuesta SMTP perdida no garantiza que el envío falló.
    const clienteSMTP=smtp();
    const info=await clienteSMTP.sendMail(mensaje);
    // Confirmar la aceptación del destinatario solicitado, no de otro buzón.
    if (!Array.isArray(info?.accepted) || !info.accepted.some(d => typeof d === 'string' && d.toLowerCase() === to.toLowerCase())) {
        throw new Error('SMTP no confirmó la aceptación del destinatario');
    }
    return {ok:true,messageId:typeof info.messageId==='string'?info.messageId:null};
}
function datosPedido(pedido) {
    if (!pedido || typeof pedido !== 'object' || Array.isArray(pedido)) throw new Error('Pedido no válido');
    if(typeof pedido.numero!=='string' && !(typeof pedido.numero==='number' && Number.isFinite(pedido.numero))) throw new Error('Número de documento no válido');
    const numero=cabecera(String(pedido.numero),100);
    return {numero,numero_pedido:numero,cliente:String(pedido.nombre_cliente ?? pedido.cliente ?? ''),correo:pedido.correo_cliente ?? pedido.correo,telefono:pedido.telefono_cliente ?? pedido.telefono ?? '',telefono_empresa:process.env.TELEFONO_EMPRESA || process.env.EMPRESA_TELEFONO || '',empresa:'Procesados Margarita S.A.S.'};
}
async function notificarPedidoPropietario(pedido) {
    const d=datosPedido(pedido);
    return enviar('propietario',process.env.CORREO_PROPIETARIO,'Nueva solicitud comercial '+d.numero,d,`Nueva solicitud ${d.numero}. Cliente: ${d.cliente}. Consulte el ERP para revisar el detalle.`);
}
async function notificarPedidoConfirmado(pedido,pdf) {
    const d=datosPedido(pedido);
    return enviar('confirmado',d.correo,'Pedido confirmado '+d.numero,d,`Hola ${d.cliente}. Su pedido ${d.numero} fue confirmado. Esta notificación no acredita el pago ni constituye una factura.`,pdf);
}
async function notificarPedidoRechazado(pedido,motivo) {
    const d={...datosPedido(pedido),motivo:String(motivo ?? '').slice(0,2000)};
    return enviar('rechazado',d.correo,'Actualización de pedido '+d.numero,d,`Hola ${d.cliente}. Su pedido ${d.numero} fue rechazado. Motivo: ${d.motivo}`);
}
async function enviarCodigoVerificacion(destino,codigo,minutos=5,finalidad) {
    if ((typeof codigo!=='string' && !Number.isSafeInteger(codigo)) || !/^\d{6}$/.test(String(codigo)) || !Number.isInteger(minutos) || minutos<1 || minutos>60) throw new Error('Código o vigencia no válidos');
    if (finalidad!==undefined && !['PEDIDO','CONSULTA_PEDIDO','CANCELACION','COTIZACION'].includes(finalidad)) throw new Error('Finalidad de verificación no válida');
    if (finalidad === 'CANCELACION') return enviar('cancelacion',destino,'Código de seguridad para cancelación',{codigo:String(codigo),minutos},`Tu código para solicitar la cancelación es ${codigo}. Vence en ${minutos} minutos. No lo compartas. Si no solicitaste la cancelación, ignora este mensaje. El código no cancela el pedido por sí solo.`);
    return enviar('verificacion',destino,'Código de verificación',{codigo:String(codigo),minutos},`Su código de verificación es ${codigo}. Vence en ${minutos} minutos. No lo comparta. Si no solicitó la verificación, ignore este mensaje.`);
}
// Las fechas SQL sin zona horaria siguen el contrato comercial de Bogotá.
function fechaCotizacion(valor) {
    if (typeof valor==='string') {
        const dia=valor.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
        if (dia) {
            const calendario=new Date(dia+'T00:00:00Z');
            if (!Number.isFinite(calendario.getTime()) || calendario.toISOString().slice(0,10)!==dia) throw new Error('Vigencia de cotización inválida o vencida');
        }
        if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(valor)) {
            const local=valor.replace(' ','T'), base=local.slice(0,19);
            const control=new Date(base+'Z');
            if (!Number.isFinite(control.getTime()) || control.toISOString().slice(0,19)!==base) throw new Error('Vigencia de cotización inválida o vencida');
            return new Date(local+'-05:00');
        }
    } else if (!(valor instanceof Date) && !(typeof valor==='number' && Number.isFinite(valor))) {
        throw new Error('Vigencia de cotización inválida o vencida');
    }
    return new Date(valor);
}
async function notificarCotizacion(cotizacion,pdf) {
    const d=datosPedido(cotizacion);
    // Solo comunicar versiones emitidas y persistidas; nunca borradores.
    if (cotizacion.estado !== 'ENVIADA' || (typeof cotizacion.version!=='number' && (typeof cotizacion.version!=='string' || !/^\d+$/.test(cotizacion.version))) || !Number.isSafeInteger(Number(cotizacion.version)) || Number(cotizacion.version)<1 || !cotizacion.enviada_at || !cotizacion.vence_at || cotizacion.total == null) throw new Error('Cotización no emitida o incompleta');
    const inicio=fechaCotizacion(cotizacion.enviada_at), fin=fechaCotizacion(cotizacion.vence_at);
    if (!Number.isFinite(inicio.getTime()) || !Number.isFinite(fin.getTime()) || fin<=inicio || fin<=new Date()) throw new Error('Vigencia de cotización inválida o vencida');
    if (!Buffer.isBuffer(pdf)) throw new Error('PDF de cotización requerido');
    const vence=new Intl.DateTimeFormat('es-CO',{dateStyle:'long',timeStyle:'short',timeZone:'America/Bogota'}).format(fin);
    const datos={...d,numero_cotizacion:d.numero,version:String(cotizacion.version),vigencia:vence,vence_at:vence};
    // La respuesta electrónica se habilitará en una ruta independiente con verificación.
    return enviar('cotizacion',d.correo,'Cotización '+d.numero+' - versión '+datos.version,datos,`Hola ${d.cliente}. Adjuntamos la cotización ${d.numero}, versión ${datos.version}, vigente hasta ${vence} (hora de Colombia). Revise los artículos, condiciones y valores del documento. Una cotización no constituye factura, confirmación de pedido ni comprobante de pago.`,pdf);
}
// Usar exclusivamente pedidos recuperados de MySQL, después de confirmar la transacción.
async function notificarPedidoRecibido(pedido,pdf) {
    const d=datosPedido(pedido);
    return enviar('recibido',d.correo,'Solicitud recibida '+d.numero,d,`Hola ${d.cliente}. Hemos recibido su solicitud ${d.numero}. Está pendiente de revisión comercial. Este mensaje no confirma el pedido ni el pago y no constituye una factura.`,pdf);
}
async function enviarComprobantePedido(pedido,pdf) {
    const d=datosPedido(pedido);
    if (!Buffer.isBuffer(pdf)) throw new Error('Comprobante requerido');
    return enviar('texto',d.correo,'Comprobante de solicitud '+d.numero,d,`Hola ${d.cliente}. Adjuntamos el comprobante de su solicitud ${d.numero}. No constituye factura ni acredita el pago.`,pdf);
}
async function notificarCancelacionSolicitada(pedido) {
    const d=datosPedido(pedido);
    return enviar('cancelacionSolicitada',d.correo,'Solicitud de cancelación '+d.numero,d,`Hola ${d.cliente}. Recibimos su solicitud de cancelación del pedido ${d.numero}. Está pendiente de revisión; el pedido aún no ha sido cancelado.`);
}
// Invocar solo después de confirmar en MySQL la resolución correspondiente.
async function notificarCancelacionAprobada(pedido) {
    const d=datosPedido(pedido);
    if (pedido.estado !== 'CANCELADO') throw new Error('El pedido aún no está cancelado');
    return enviar('cancelacionAprobada',d.correo,'Cancelación aprobada '+d.numero,d,`Hola ${d.cliente}. La cancelación de su pedido ${d.numero} fue aprobada y el pedido está cancelado. Este mensaje no acredita una devolución de dinero.`);
}
async function notificarCancelacionRechazada(pedido,motivo) {
    if (typeof motivo !== 'string' || !motivo.trim() || motivo.trim().length > 2000) throw new Error('Motivo de rechazo requerido (máximo 2000 caracteres)');
    const d={...datosPedido(pedido),motivo:motivo.trim()};
    return enviar('cancelacionRechazada',d.correo,'Cancelación no aprobada '+d.numero,d,`Hola ${d.cliente}. La solicitud de cancelación del pedido ${d.numero} no fue aprobada. Motivo: ${d.motivo}. Consulte con nuestro equipo comercial el estado actual del pedido.`);
}
async function notificarCancelacionPropietario(pedido) {
    const d=datosPedido(pedido);
    return enviar('cancelacionPropietario',process.env.CORREO_PROPIETARIO,'Solicitud de cancelación '+d.numero,d,`Se recibió una solicitud de cancelación del pedido ${d.numero}. Consulte el ERP para revisar el detalle.`);
}
async function verificarSMTP() { return (await smtp().verify())===true; }

// Cola durable: solo identificadores, nunca OTP, cuerpos HTML ni motivos libres.
const EVENTOS_COLA=Object.freeze({
 PEDIDO_RECIBIDO:{plantilla:'pedido-recibido',asunto:'Solicitud recibida',estados:['PENDIENTE','EN_COTIZACION','COTIZADO']},
 PEDIDO_PROPIETARIO:{plantilla:'pedido-propietario',asunto:'Nueva solicitud comercial',estados:['PENDIENTE','EN_COTIZACION','COTIZADO'],interno:true},
 PEDIDO_CONFIRMADO:{plantilla:'pedido-confirmado',asunto:'Pedido confirmado',estados:['CONFIRMADO','EN_PREPARACION','LISTO_PARA_ENTREGA','DESPACHADO','ENTREGADO','COMPLETADO']},
 PEDIDO_RECHAZADO:{plantilla:'pedido-rechazado',asunto:'Actualización de pedido',estados:['RECHAZADO']},
 CANCELACION_SOLICITADA:{plantilla:'cancelacion-solicitada',asunto:'Solicitud de cancelación recibida',estado:'SOLICITADA'},
 CANCELACION_PROPIETARIO:{plantilla:'cancelacion-propietario',asunto:'Solicitud de cancelación',estado:'SOLICITADA',interno:true},
 CANCELACION_APROBADA:{plantilla:'cancelacion-aprobada',asunto:'Cancelación aprobada',estado:'APROBADA'},
 CANCELACION_RECHAZADA:{plantilla:'cancelacion-rechazada',asunto:'Cancelación no aprobada',estado:'RECHAZADA'}
});
const TIPOS_NOTIFICACIONES=Object.freeze(Object.keys(EVENTOS_COLA));
function idCola(v) {
 if(typeof v!=='number'&&(typeof v!=='string'||!/^\d+$/.test(v)))throw new Error('Identificador de notificación no válido');
 const n=Number(v);
 if(!Number.isSafeInteger(n)||n<1||n>2147483647)throw new Error('Identificador de notificación no válido');
 return n;
}
function correoCoincide(a,b) {
 try{return correo(a).toLowerCase()===correo(b).toLowerCase();}catch{return false;}
}
function destinoEvento(config,correoCliente){
 try{return correo(config.interno?process.env.CORREO_PROPIETARIO:correoCliente);}catch{return null;}
}
// Usar exclusivamente dentro de la transacción que registra el evento.
// La idempotencia se apoya en el índice único real de tienda_notificaciones.
async function encolarNotificacion(c,tipo,p,x=null,usuario=null){
 if(typeof tipo!=='string'||!Object.hasOwn(EVENTOS_COLA,tipo))throw new Error('Evento no integrado');
 const config=EVENTOS_COLA[tipo],pedidoId=idCola(p.id),clienteId=idCola(p.cliente_id);
 const esCancelacion=tipo.startsWith('CANCELACION_');
 const cancelacionId=esCancelacion?idCola(x?.id):null;
 const actor=esCancelacion?x.actor:null;
 if(esCancelacion&&!['CLIENTE','ADMINISTRADOR'].includes(actor))throw new Error('Actor de cancelación inválido');
 const verific=esCancelacion&&actor==='CLIENTE'?x.verificacion_id:p.verificacion_id;
 if(verific==null)return 'NO_PROGRAMADA_CORREO_NO_VERIFICADO';
 const finalidad=esCancelacion&&actor==='CLIENTE'?'CANCELACION':'PEDIDO';
 const [[v]]=await c.execute(`SELECT v.correo,v.estado,v.finalidad,v.cliente_id,cl.correo AS correo_actual,cl.correo_verificado_at
 FROM tienda_verificaciones v JOIN tienda_clientes cl ON cl.id=v.cliente_id WHERE v.id=? AND cl.id=?`,[idCola(verific),clienteId]);
 if(!v||v.estado!=='CONSUMIDA'||v.finalidad!==finalidad||!v.correo_verificado_at||
 !correoCoincide(v.correo,p.correo_cliente)||!correoCoincide(v.correo_actual,p.correo_cliente))return 'NO_PROGRAMADA_CORREO_NO_VERIFICADO';
 const destinatario=destinoEvento(config,p.correo_cliente);
 if(!destinatario)return 'NO_PROGRAMADA_DESTINATARIO_NO_CONFIGURADO';
 const clave=tipo+':'+(esCancelacion?cancelacionId:pedidoId);
 const [[previa]]=await c.execute('SELECT id FROM tienda_notificaciones WHERE idempotencia=? FOR UPDATE',[clave]);
 if(previa)return 'YA_PROGRAMADA';
 const meta=esCancelacion?{pedido_id:pedidoId,cancelacion_id:cancelacionId}:{pedido_id:pedidoId};
 await c.execute(`INSERT INTO tienda_notificaciones
 (idempotencia,cliente_id,pedido_id,tipo,canal,destinatario,asunto,plantilla,datos,estado,proximo_intento,creado_por)
 VALUES (?,?,?,?,'CORREO',?,?,?,?,'PENDIENTE',NOW(),?)`,
 [clave,clienteId,pedidoId,tipo,destinatario,config.asunto,config.plantilla,JSON.stringify(meta),usuario==null?null:idCola(usuario)]);
 return 'PENDIENTE_DESPACHADOR';
}
function crearDespachadorNotificaciones(db){
 if(!db||typeof db.execute!=='function')throw new TypeError('Conexión MySQL requerida para notificaciones');
 return async function despachar(fila){
  if(process.env.TIENDA_NOTIFICACIONES_HABILITADAS!=='true')throw new Error('Notificaciones deshabilitadas');
  if(!fila||typeof fila!=='object'||Array.isArray(fila)||typeof fila.tipo!=='string'||!Object.hasOwn(EVENTOS_COLA,fila.tipo))throw new Error('Tipo de notificación no integrado');
  const config=EVENTOS_COLA[fila.tipo],id=idCola(fila.id),pedidoId=idCola(fila.pedido_id),clienteId=idCola(fila.cliente_id);
  const esCancelacion=fila.tipo.startsWith('CANCELACION_'),token=fila.bloqueo_token;
  if(typeof token!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)||
  fila.estado!=='PROCESANDO'||fila.canal!=='CORREO'||fila.plantilla!==config.plantilla||fila.verificacion_id!=null)throw new Error('Notificación no reclamada o incompatible');
  const meta=typeof fila.datos==='string'?JSON.parse(fila.datos):fila.datos;
  if(!meta||typeof meta!=='object'||Array.isArray(meta)||idCola(meta.pedido_id)!==pedidoId)throw new Error('Datos de notificación incompatibles');
  const cancelacionId=esCancelacion?idCola(meta.cancelacion_id):null;
  const clave=fila.tipo+':'+(esCancelacion?cancelacionId:pedidoId);
  if(fila.idempotencia!==clave)throw new Error('Identidad de notificación incompatible');
  const columnas=esCancelacion?'x.estado AS estado_cancelacion,x.respuesta,x.actor,':'';
  const union=esCancelacion?'JOIN tienda_cancelaciones x ON x.id=? AND x.pedido_id=p.id':'';
  const referencia=esCancelacion?"CASE WHEN x.actor='CLIENTE' THEN x.verificacion_id ELSE p.verificacion_id END":'p.verificacion_id';
  const [rows]=await db.execute(`SELECT p.id,p.numero,p.estado,p.nombre_cliente,p.correo_cliente,p.telefono_cliente,
  n.destinatario,c.correo AS correo_actual,c.correo_verificado_at,${columnas}
  v.correo AS correo_verificado,v.estado AS estado_verificacion,v.finalidad,
  (SELECT h.observacion FROM tienda_pedidos_estados h WHERE h.pedido_id=p.id AND h.estado_nuevo='RECHAZADO'
    ORDER BY h.id DESC LIMIT 1) AS motivo_rechazo
  FROM tienda_notificaciones n JOIN tienda_pedidos p ON p.id=n.pedido_id AND p.cliente_id=n.cliente_id
  JOIN tienda_clientes c ON c.id=p.cliente_id ${union}
  JOIN tienda_verificaciones v ON v.id=${referencia} AND v.cliente_id=c.id
  WHERE n.id=? AND n.pedido_id=? AND n.cliente_id=? AND n.bloqueo_token=? AND n.bloqueo_hasta>CURRENT_TIMESTAMP
  AND n.estado='PROCESANDO' AND n.tipo=? AND n.plantilla=? AND n.idempotencia=? AND n.canal='CORREO'
  AND n.verificacion_id IS NULL AND n.cotizacion_id IS NULL`,
  [...(esCancelacion?[cancelacionId]:[]),id,pedidoId,clienteId,token,fila.tipo,config.plantilla,clave]);
  if(!Array.isArray(rows)||rows.length!==1)throw new Error('Notificación sin respaldo comercial vigente');
  const p=rows[0],finalidad=esCancelacion&&p.actor==='CLIENTE'?'CANCELACION':'PEDIDO';
  if(p.estado_verificacion!=='CONSUMIDA'||p.finalidad!==finalidad||!p.correo_verificado_at||
    !correoCoincide(p.destinatario,fila.destinatario)||!correoCoincide(p.destinatario,destinoEvento(config,p.correo_cliente))||
    !correoCoincide(p.correo_cliente,p.correo_actual)||!correoCoincide(p.correo_cliente,p.correo_verificado))throw new Error('Destinatario no autorizado');
  // Una notificación obsoleta no debe emitir mensajes comerciales incorrectos.
  if(esCancelacion){
   if(!['CLIENTE','ADMINISTRADOR'].includes(p.actor)||p.estado_cancelacion!==config.estado||
    (config.estado==='APROBADA'&&p.estado!=='CANCELADO')||(config.estado==='SOLICITADA'&&p.estado==='CANCELADO'))return {omitida:true};
  }else if(!config.estados.includes(p.estado))return {omitida:true};
  if(process.env.TIENDA_NOTIFICACIONES_HABILITADAS!=='true')throw new Error('Notificaciones deshabilitadas');
  switch(fila.tipo){
   case 'PEDIDO_RECIBIDO':return notificarPedidoRecibido(p);
   case 'PEDIDO_PROPIETARIO':return notificarPedidoPropietario(p);
   case 'PEDIDO_CONFIRMADO':return notificarPedidoConfirmado(p);
   case 'PEDIDO_RECHAZADO':if(!p.motivo_rechazo?.trim())throw new Error('Motivo de rechazo no registrado');return notificarPedidoRechazado(p,p.motivo_rechazo);
   case 'CANCELACION_SOLICITADA':return notificarCancelacionSolicitada(p);
   case 'CANCELACION_PROPIETARIO':return notificarCancelacionPropietario(p);
   case 'CANCELACION_APROBADA':return notificarCancelacionAprobada(p);
   case 'CANCELACION_RECHAZADA':return notificarCancelacionRechazada(p,p.respuesta);
   default:throw new Error('Evento no integrado');
  }
 };
}

module.exports={TIPOS_NOTIFICACIONES,encolarNotificacion,crearDespachadorNotificaciones,notificarPedidoPropietario,notificarPedidoConfirmado,notificarPedidoRechazado,enviarCodigoVerificacion,notificarCotizacion,verificarSMTP,notificarPedidoRecibido,enviarComprobantePedido,notificarCancelacionSolicitada,notificarCancelacionPropietario,notificarCancelacionAprobada,notificarCancelacionRechazada};
