'use strict';
// Usar la conexión y transacción de la operación. No pasar cuerpos HTTP.
const ENTIDADES = new Set(['PRODUCTO','MATERIAL','CATEGORIA','VARIANTE','IMAGEN','PRECIO','PEDIDO','COTIZACION','CLIENTE','INVENTARIO','PAGO','ENTREGA','CANCELACION','DEVOLUCION','CONFIGURACION']);
const ACCIONES = new Set(['CREAR','ACTUALIZAR','ACTIVAR','DESACTIVAR','CAMBIAR_ESTADO','IMPORTAR','EXPORTAR','VERIFICAR','ANULAR','AJUSTAR','RESERVAR','LIBERAR','DESPACHAR','ELIMINAR']);
const CAMPOS = new Set(['id','codigo','categoria_id','producto_id','material_id','variante_id','pedido_id','cotizacion_id','sede_id','activo','visible','estado','orden','unidad','precio','precio_por_unidad','cantidad','stock_fisico','stock_reservado','stock_minimo','existencia','reservado','monto','subtotal','descuento','iva','total','fecha_inicio','fecha_fin','version','principal','cantidad_base','tipo_precio','modalidad','moneda','incluye_iva','porcentaje_iva','impuesto','costo_envio','requiere_cotizacion','creados','actualizados','omitidos']);
const CAMPOS_TEXTO = new Set(['codigo','estado','unidad','fecha_inicio','fecha_fin','tipo_precio','modalidad','moneda']);
const CATALOGO = {
  PRODUCTO:{nombre:150,descripcion:16000},
  MATERIAL:{nombre:150,descripcion:16000,tipo_material:100,proceso:100,color:100,referencia:255},
  CATEGORIA:{nombre:150,descripcion:16000,tipo:20},
  VARIANTE:{nombre:150,color:100,tamano:100,presentacion:100},
  IMAGEN:{proveedor:20}
};
function idPositivo(valor,campo){
  if(typeof valor!=='number'&&(typeof valor!=='string'||!/^\d+$/.test(valor))) throw new TypeError(`${campo} inválido`);
  const n=Number(valor);
  if(!Number.isSafeInteger(n)||n<1||n>2147483647) throw new TypeError(`${campo} inválido`);
  return n;
}
function resumenSeguro(datos,entidad){
  if(datos==null)return null;
  if(typeof datos!=='object'||Array.isArray(datos))throw new TypeError('Resumen de auditoría inválido');
  const salida={};
  const textos=CATALOGO[entidad]||{};
  for(const campo of Object.keys(datos)){
    const esTextoCatalogo=Object.hasOwn(textos,campo);
    if(!esTextoCatalogo&&!CAMPOS.has(campo))continue;
    // Los códigos de clientes y otras entidades personales no se registran.
    if(campo==='codigo'&&!['PRODUCTO','MATERIAL','VARIANTE','CATEGORIA','PRECIO'].includes(entidad))continue;
    // Registrar únicamente valores propios; no ejecutar getters del objeto.
    const propiedad=Object.getOwnPropertyDescriptor(datos,campo);
    if(!propiedad||!Object.hasOwn(propiedad,'value'))continue;
    const valor=propiedad.value;
    if(esTextoCatalogo){
      if(valor===null)salida[campo]=null;
      else if(typeof valor==='string'){
        salida[campo]=valor.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,' ')
          .slice(0,textos[campo]).replace(/[\uD800-\uDBFF]$/,'');
      }
      continue;
    }
    if(valor===null||typeof valor==='boolean'||(typeof valor==='number'&&Number.isFinite(valor)))salida[campo]=valor;
    else if(valor instanceof Date&&Number.isFinite(valor.getTime())&&['fecha_inicio','fecha_fin'].includes(campo))salida[campo]=valor.toISOString();
    else if(typeof valor==='string'&&valor.length<=100&&(CAMPOS_TEXTO.has(campo)?/^[\p{L}\p{N} _./:+-]*$/u.test(valor):/^-?\d+(\.\d+)?$/.test(valor)))salida[campo]=valor;
  }
  return JSON.stringify(salida);
}
async function registrarAuditoria(conexion,evento){
  if(!conexion||typeof conexion.execute!=='function')throw new TypeError('Conexión requerida');
  if(!evento||typeof evento!=='object'||Array.isArray(evento))throw new TypeError('Evento requerido');
  const usuarioId=idPositivo(evento.usuarioId,'Usuario');
  const empleadoId=idPositivo(evento.empleadoId,'Empleado');
  // No convertir objetos arbitrarios a texto al validar datos internos.
  if(typeof evento.entidad!=='string'||typeof evento.accion!=='string')throw new TypeError('Entidad o acción no permitida');
  const entidad=evento.entidad.toUpperCase();
  const accion=evento.accion.toUpperCase();
  if(!ENTIDADES.has(entidad)||!ACCIONES.has(accion))throw new TypeError('Entidad o acción no permitida');
  const registroId=evento.registroId==null&&['IMPORTAR','EXPORTAR'].includes(accion)?null:idPositivo(evento.registroId,'Registro');
  const descripcion=`${entidad}${registroId===null?'':` #${registroId}`} - ${accion}`;
  const [resultado]=await conexion.execute(
    `INSERT INTO centro_actividad (usuario_id, empleado_id, accion, modulo, descripcion, valor_anterior, valor_nuevo) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [usuarioId,empleadoId,accion,'Gestion Comercial',descripcion,resumenSeguro(evento.anterior,entidad),resumenSeguro(evento.nuevo,entidad)]
  );
  return resultado.insertId;
}
module.exports={registrarAuditoria};