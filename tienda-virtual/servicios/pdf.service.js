'use strict';
const PDFDocument = require('pdfkit');
const cantidad = new Intl.NumberFormat('es-CO',{maximumFractionDigits:3});
const texto = (v,max=300) => String(v ?? '').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,max);
function valorDecimal(v) {return typeof v==='string'||(typeof v==='number'&&Number.isFinite(v));}
function idValido(v) {
  if(typeof v!=='number'&&(typeof v!=='string'||!/^\d+$/.test(v)))return false;
  const n=Number(v);
  return Number.isSafeInteger(n)&&n>0&&n<=2147483647;
}
function mismoRegistro(a,b) {return idValido(a)&&idValido(b)&&String(a)===String(b);}
function moneda(v) {
  if(v == null) return 'Por definir';
  if(!valorDecimal(v)||!/^\d{1,13}(\.\d{1,2})?$/.test(String(v))) throw new Error('Monto de pedido inválido');
  const [entero,decimal='']=String(v).split('.');
  return '$ '+BigInt(entero).toLocaleString('es-CO')+','+decimal.padEnd(2,'0');
}
function cantidadValida(v) {
  if(!valorDecimal(v)||!/^\d{1,12}(\.\d{1,3})?$/.test(String(v)) || Number(v)<=0) throw new Error('Cantidad de pedido inválida');
  const [entero,decimal='']=String(v).split('.');
  const fraccion=decimal.replace(/0+$/,'');
  return BigInt(entero).toLocaleString('es-CO')+(fraccion?','+fraccion:'');
}
function iva(d) {
  if(d.incluye_iva==null || d.porcentaje_iva==null) return 'IVA pendiente de configuración';
  if(!valorDecimal(d.incluye_iva)||!valorDecimal(d.porcentaje_iva)||!['0','1'].includes(String(d.incluye_iva)) || !/^\d{1,3}(\.\d{1,2})?$/.test(String(d.porcentaje_iva)) || Number(d.porcentaje_iva)>100) throw new Error('IVA de pedido inválido');
  return 'IVA '+(Number(d.incluye_iva)===1?'incluido':'no incluido')+' ('+cantidad.format(Number(d.porcentaje_iva))+' %)';
}
function fecha(v) {
  if(typeof v==='string'){
    const dia=v.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    if(dia){
      const calendario=new Date(dia+'T00:00:00Z');
      if(!Number.isFinite(calendario.getTime())||calendario.toISOString().slice(0,10)!==dia)throw new Error('Fecha de pedido inválida');
    }
    if(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(v)){
      const base=v.slice(0,19);
      const local=new Date(base.replace(' ','T')+'Z');
      if(!Number.isFinite(local.getTime())||local.toISOString().slice(0,19).replace('T',' ')!==base)throw new Error('Fecha de pedido inválida');
      return v+' (Bogotá)';
    }
  }else if(!(v instanceof Date)&&!(typeof v==='number'&&Number.isFinite(v)))throw new Error('Fecha de pedido inválida');
  const d=new Date(v);
  if(!Number.isFinite(d.getTime())) throw new Error('Fecha de pedido inválida');
  return new Intl.DateTimeFormat('es-CO',{dateStyle:'medium',timeStyle:'short',timeZone:'America/Bogota'}).format(d)+' (Bogotá)';
}
// Exclusivamente datos persistidos y autorizados por el servidor.
async function generarComprobantePedido(pedido, detalles, tributacion = null) {
  if(!pedido || !idValido(pedido.id) || typeof pedido.numero!=='string' || !/^PM-[A-F0-9]{24}$/.test(pedido.numero) || pedido.moneda!=='COP' || !Array.isArray(detalles) || !detalles.length || detalles.length>1000) throw new Error('Pedido inválido');
  if(detalles.some(d=>!d||!mismoRegistro(d.pedido_id,pedido.id))) throw new Error('Detalle ajeno al pedido');
  const doc=new PDFDocument({size:'A4',margin:44,bufferPages:true,info:{Title:'Comprobante de pedido',Author:'Procesados Margarita S.A.S.'}});
  return new Promise((resolve,reject)=>{
    const chunks=[];
    doc.on('data',c=>chunks.push(c));
    doc.once('error',reject);
    doc.once('end',()=>resolve(Buffer.concat(chunks)));
    const verde='#013726', gris='#475569', ancho=doc.page.width-88;
    function encabezado(){
      doc.font('Helvetica-Bold').fontSize(17).fillColor(verde).text('PROCESADOS MARGARITA S.A.S.',44,44,{width:ancho});
      doc.font('Helvetica').fontSize(11).fillColor(gris).text('Comprobante de registro de pedido');
      doc.moveDown(.5).fontSize(10).text(texto(pedido.numero));
      doc.moveDown(.7);
    }
    function espacio(h){if(doc.y+h>doc.page.height-75){doc.addPage();encabezado();}}
    function campo(k,v){
      const s=k?k+': '+v:v;
      doc.font('Helvetica').fontSize(10);
      espacio(doc.heightOfString(s,{width:ancho})+8);
      doc.font('Helvetica').fontSize(10).fillColor('#17251f').text(s,{width:ancho}).moveDown(.25);
    }
    function seccion(t){espacio(80);doc.moveDown(.5).font('Helvetica-Bold').fontSize(12).fillColor(verde).text(t).moveDown(.4);}
    try{
      encabezado();
      campo('Fecha de registro',fecha(pedido.created_at));
      campo('Estado',texto(pedido.estado).replace(/_/g,' '));
      campo('Cliente',texto(pedido.nombre_cliente,200));
      if(pedido.razon_social) campo('Razón social',texto(pedido.razon_social,200));
      campo('Correo',texto(pedido.correo_cliente,254));
      if(pedido.telefono_cliente) campo('Teléfono',texto(pedido.telefono_cliente,50));
      campo('Entrega',texto(pedido.modalidad_entrega).replace(/_/g,' '));
      if(pedido.departamento) campo('Departamento',texto(pedido.departamento,100));
      if(pedido.ciudad) campo('Ciudad',texto(pedido.ciudad,100));
      if(pedido.direccion && pedido.modalidad_entrega==='DOMICILIO') campo('Dirección',texto(pedido.direccion,255));
      seccion('Detalle de artículos');
      for(const [i,d] of detalles.entries()){
        const titulo=`${i+1}. ${texto(d.nombre,150)}${d.codigo?' | Código: '+texto(d.codigo,80):''}`;
        const lineas=[`Cantidad: ${cantidadValida(d.cantidad)} ${texto(d.unidad,30)}`];
        const pendiente=Number(d.requiere_cotizacion)===1;
        if(d.precio_unitario!=null){
          const modalidad=d.modalidad==='LOTE'?'Precio por lote':d.modalidad==='UNITARIO'?'Precio unitario':'Precio registrado';
          lineas.push(`${modalidad}${pendiente?' de referencia':''} (${cantidadValida(d.cantidad_base)} ${texto(d.unidad,30)}): ${moneda(d.precio_unitario)} | ${iva(d)}`);
        }
        if(d.subtotal!=null && d.impuesto!=null && d.total!=null){
          lineas.push(`Subtotal sin IVA${pendiente?' de referencia':''}: ${moneda(d.subtotal)} | Descuento: ${moneda(d.descuento)} | IVA: ${moneda(d.impuesto)}`);
          lineas.push(`Total del artículo${pendiente?' de referencia':''}: ${moneda(d.total)}`);
        }
        if(pendiente) lineas.push('Pendiente de cotización y confirmación comercial; los valores mostrados no son definitivos.');
        doc.font('Helvetica-Bold').fontSize(11);
        const h=doc.heightOfString(titulo,{width:ancho});
        doc.font('Helvetica').fontSize(10);
        espacio(h+lineas.reduce((a,s)=>a+doc.heightOfString(s,{width:ancho})+8,0)+24);
        doc.font('Helvetica-Bold').fontSize(11).fillColor(verde).text(titulo,{width:ancho});
        for(const s of lineas) campo('',s);
        doc.moveDown(.5);
      }
      seccion('Resumen económico (COP)');
      const hayValorados=detalles.some(d=>d.subtotal!=null && d.impuesto!=null && d.total!=null);
      const hayPendientes=Number(pedido.requiere_cotizacion)===1||detalles.some(d=>Number(d.requiere_cotizacion)===1);
      campo(hayPendientes?'Subtotal parcial de referencia sin IVA':'Subtotal sin IVA de artículos valorados',hayValorados?moneda(pedido.subtotal):'Pendiente de cotización');
      campo('Descuentos registrados',hayValorados?moneda(pedido.descuento):'No determinados');
      campo(hayPendientes?'IVA parcial de referencia':'IVA de artículos valorados',hayValorados?moneda(pedido.impuesto):'Pendiente de cotización');
      campo('Envío',moneda(pedido.costo_envio));
      campo(hayPendientes?'Total registrado (no definitivo)':'Total del pedido',moneda(pedido.total));
      if(hayPendientes) campo('Cotización','El pedido requiere revisión comercial; los importes de referencia no constituyen un total definitivo.');
      seccion('Impuestos y retenciones');
      // Solo se aceptan liquidaciones persistidas, conciliadas por el backend.
      if(tributacion?.estado==='REGISTRADA' && pedido.total!=null){
        const centavos=v=>{moneda(v);if(v==null) throw new Error('Monto tributario faltante');const [a,b='']=String(v).split('.');return BigInt(a)*100n+BigInt(b.padEnd(2,'0'));};
        const total=centavos(pedido.total), ivaTotal=centavos(tributacion.iva);
        const fuente=centavos(tributacion.retefuente), ica=centavos(tributacion.reteica);
        if(ivaTotal!==centavos(pedido.impuesto)||total!==centavos(tributacion.total_venta)||total!==centavos(pedido.subtotal)-centavos(pedido.descuento)+ivaTotal+centavos(pedido.costo_envio)||fuente+ica!==centavos(tributacion.retenciones)||total-fuente-ica!==centavos(tributacion.neto_recibir)) throw new Error('Liquidación tributaria inconsistente');
        campo('IVA incluido en el total de venta',moneda(tributacion.iva));
        campo('Retefuente','- '+moneda(tributacion.retefuente));
        campo('ReteICA','- '+moneda(tributacion.reteica));
        campo(hayPendientes?'Total de venta de referencia':'Total de venta',moneda(pedido.total));
        campo('Total retenciones',moneda(tributacion.retenciones));
        campo(hayPendientes?'Neto a recibir de referencia':'Neto a recibir',moneda(tributacion.neto_recibir));
      } else {
        campo('Liquidación tributaria','Pendiente de revisión o no disponible en este comprobante.');
        campo('Neto a recibir','Por determinar');
      }
      if(pedido.observaciones) {seccion('Observaciones');campo('',texto(pedido.observaciones,1000));}
      seccion('Información importante');
      campo('Alcance','Este documento acredita el registro del pedido. No es factura, comprobante de pago ni garantía de disponibilidad o entrega.');
      if(pedido.total==null) campo('Total definitivo','Pendiente de confirmación comercial.');
      const paginas=doc.bufferedPageRange();
      for(let i=paginas.start;i<paginas.start+paginas.count;i++){
        doc.switchToPage(i);
        doc.font('Helvetica').fontSize(9).fillColor(gris).text(`Página ${i-paginas.start+1} de ${paginas.count}`,44,doc.page.height-60,{width:ancho,align:'right',lineBreak:false});
      }
      doc.end();
    }catch(e){reject(e);doc.destroy();}
  });
}

// Cotizaciones: exclusivamente datos persistidos y autorizados por el backend.
async function generarCotizacion(cotizacion, detalles, tributacion = null) {
  if(!cotizacion || !idValido(cotizacion.id) || typeof cotizacion.numero!=='string' || !cotizacion.numero.trim() || cotizacion.moneda!=='COP' || !Array.isArray(detalles) || detalles.length>1000 || detalles.some(d=>!d||!mismoRegistro(d.cotizacion_id,cotizacion.id))) throw new Error('Cotización o detalle inválido');
  const doc=new PDFDocument({size:'A4',margin:44,bufferPages:true,info:{Title:'Cotización comercial',Author:'Procesados Margarita S.A.S.'}});
  return new Promise((resolve,reject)=>{
    const chunks=[]; doc.on('data',c=>chunks.push(c)); doc.once('error',reject); doc.once('end',()=>resolve(Buffer.concat(chunks)));
    const ancho=doc.page.width-88, verde='#013726';
    function encabezado(){doc.font('Helvetica-Bold').fontSize(17).fillColor(verde).text('PROCESADOS MARGARITA S.A.S.',44,44,{width:ancho});doc.fontSize(12).text('Cotización comercial');doc.font('Helvetica').fontSize(10).text(texto(cotizacion.numero,80)+' | Versión '+texto(cotizacion.version,20)).moveDown();}
    function espacio(h){if(doc.y+h>doc.page.height-75){doc.addPage();encabezado();}}
    function campo(k,v){const t=k+': '+v;doc.font('Helvetica').fontSize(10);espacio(Math.min(650,doc.heightOfString(t,{width:ancho})+12));doc.fillColor('#17251f').text(t,{width:ancho}).moveDown(.25);}
    function seccion(t){espacio(65);doc.moveDown(.5).font('Helvetica-Bold').fontSize(12).fillColor(verde).text(t).moveDown(.4);}
    try{
      encabezado();
      campo('Estado',texto(cotizacion.estado).replace(/_/g,' '));
      campo('Cliente',texto(cotizacion.nombre_cliente,200));campo('Correo',texto(cotizacion.correo_cliente,254));
      if(cotizacion.telefono_cliente) campo('Teléfono',texto(cotizacion.telefono_cliente,50));
      campo('Fecha de registro',fecha(cotizacion.created_at));
      campo('Fecha de envío',cotizacion.enviada_at?fecha(cotizacion.enviada_at):'No registrada');
      campo('Vigencia hasta',cotizacion.vence_at?fecha(cotizacion.vence_at):'Por definir');
      seccion('Artículos cotizados');
      if(!detalles.length) campo('Artículos','Sin artículos registrados');
      for(const [i,d] of detalles.entries()){
        seccion(`${i+1}. ${texto(d.nombre,150)}`);
        if(d.codigo) campo('Código',texto(d.codigo,80));
        if(d.descripcion) campo('Descripción',texto(d.descripcion,500));
        campo('Cantidad',cantidadValida(d.cantidad)+' '+texto(d.unidad,30));
        campo(d.modalidad==='LOTE'?'Precio por lote':'Precio unitario',moneda(d.precio_unitario)+' / '+cantidadValida(d.cantidad_base)+' '+texto(d.unidad,30));
        campo('Subtotal',moneda(d.subtotal));campo('Descuento',moneda(d.descuento));
        campo('IVA registrado por artículo',moneda(d.impuesto));campo('Total registrado por artículo',moneda(d.total));
        if(d.observacion) campo('Observación',texto(d.observacion,500));
      }
      seccion('Resumen económico (COP)');
      campo('Subtotal',moneda(cotizacion.subtotal));campo('Descuento',moneda(cotizacion.descuento));campo('Envío',moneda(cotizacion.costo_envio));
      if(tributacion?.estado==='REGISTRADA'){
        const c=v=>{moneda(v);if(v==null)throw new Error('Monto faltante');const [a,b='']=String(v).split('.');return BigInt(a)*100n+BigInt(b.padEnd(2,'0'));};
        const total=c(cotizacion.total), iv=c(tributacion.iva), rf=c(tributacion.retefuente), ri=c(tributacion.reteica);
        if(iv!==c(cotizacion.impuesto)||total!==c(tributacion.total_venta)||total!==c(cotizacion.subtotal)-c(cotizacion.descuento)+iv+c(cotizacion.costo_envio)||rf+ri!==c(tributacion.retenciones)||total-rf-ri!==c(tributacion.neto_recibir))throw new Error('Liquidación inconsistente');
        campo('IVA (suma)',moneda(tributacion.iva));campo('Total de venta',moneda(cotizacion.total));campo('Retefuente (resta)','- '+moneda(tributacion.retefuente));campo('ReteICA (resta)','- '+moneda(tributacion.reteica));campo('Total retenciones',moneda(tributacion.retenciones));campo('Neto a recibir',moneda(tributacion.neto_recibir));
      }else{campo('Liquidación tributaria','Pendiente de revisión');campo('Total registrado (no definitivo)',moneda(cotizacion.total));campo('Neto a recibir','Por determinar');}
      if(cotizacion.condiciones){seccion('Condiciones comerciales');campo('Condiciones',texto(cotizacion.condiciones,4000));}
      seccion('Alcance');campo('Documento','Cotización comercial. No constituye factura ni comprobante de pago. Su estado y vigencia corresponden al registro consultado.');
      const paginas=doc.bufferedPageRange();for(let i=paginas.start;i<paginas.start+paginas.count;i++){doc.switchToPage(i);doc.font('Helvetica').fontSize(9).fillColor('#475569').text(`Página ${i-paginas.start+1} de ${paginas.count}`,44,doc.page.height-60,{width:ancho,align:'right',lineBreak:false});}doc.end();
    }catch(e){reject(e);doc.destroy();}
  });
}
module.exports={generarComprobantePedido,generarCotizacion};