'use strict';
const ExcelJS = require('exceljs');
const crypto = require('node:crypto');
const db = require('../../DB');
const { registrarAuditoria } = require('./auditoria.service');
const CAMPOS = {codigo:80,nombre:150,descripcion:16000,unidad:30,tipo_material:100,proceso:100,color:100,referencia:255};
const normalizar = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,'_');
const alias = {codigo:'codigo',nombre:'nombre',descripcion:'descripcion',unidad:'unidad',tipo_de_material:'tipo_material',tipo_material:'tipo_material',proceso:'proceso',color:'color',columna1:'referencia',referencia:'referencia',precio:'precio',precio_por_unidad:'precio'};
function error(message,status=400){return Object.assign(new Error(message),{status});}
// Los fallos de limpieza no deben ocultar el resultado de la importación.
function descartarConexion(c){
  try{c.destroy();}
  catch(e){console.error('[Comercial] Falló descarte de conexión Excel:',e?.code||e?.name||'ERROR_DESCONOCIDO');}
}
function tipoValido(tipo){if(!['PRODUCTO','MATERIAL'].includes(tipo))throw error('Tipo de catálogo inválido');}
function texto(c){if(c.value==null)return '';if(typeof c.value==='object'&&!Array.isArray(c.value.richText))throw error('Celda con fórmula, fecha u objeto no admitido');return c.text.trim();}
async function previsualizarImportacion(buffer,tipo){
  tipoValido(tipo);
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>5*1024*1024)throw error('Archivo inválido o superior a 5 MB');
  const libro=new ExcelJS.Workbook();
  try{await libro.xlsx.load(buffer);}catch{throw error('Archivo Excel inválido o dañado');}
  const nombreHoja=tipo==='PRODUCTO'?'productos':'materiales';
  const hoja=libro.worksheets.find(h=>normalizar(h.name)===nombreHoja)||libro.worksheets[0];
  if(!hoja||hoja.rowCount>5001||hoja.columnCount>50)throw error('Hoja ausente o excede 5000 filas y 50 columnas');
  const columnas=new Map();
  hoja.getRow(1).eachCell((c,i)=>{const encabezado=normalizar(texto(c));const k=Object.hasOwn(alias,encabezado)?alias[encabezado]:null;if(k){if(columnas.has(k))throw error('Encabezado duplicado: '+k);columnas.set(k,i);}});
  if(!columnas.has('nombre')&&!(tipo==='MATERIAL'&&columnas.has('tipo_material')))throw error('Falta encabezado Nombre o Tipo de material');
  const filas=[],errores=[],advertencias=[],codigos=new Map();
  for(let n=2;n<=hoja.rowCount;n++){
    const r=hoja.getRow(n),datos={};
    try{
      for(const [k,i] of columnas)datos[k]=texto(r.getCell(i))||null;
      if(!Object.values(datos).some(v=>v!==null))continue;
      if(tipo==='PRODUCTO'&&['tipo_material','proceso','color','referencia'].some(k=>datos[k]!=null))throw error('Fila con datos de material');
      if(datos.codigo&&typeof r.getCell(columnas.get('codigo')).value==='number')advertencias.push({fila:n,mensaje:'Código numérico: comprobar ceros iniciales'});
      if(tipo==='MATERIAL'&&!datos.nombre){datos.nombre=datos.referencia||[datos.tipo_material,datos.proceso,datos.color].filter(Boolean).join(' ');advertencias.push({fila:n,mensaje:'Nombre propuesto; revisar antes de guardar'});}
      if(!datos.nombre)throw error('Nombre obligatorio');
      for(const [k,max] of Object.entries(CAMPOS))if(datos[k]&&datos[k].length>max)throw error(k+' excede '+max+' caracteres');
      if(datos.precio!=null)advertencias.push({fila:n,mensaje:'Precio de origen informativo; no se importará como precio comercial'});
      if(datos.codigo){const clave=datos.codigo.toUpperCase();if(codigos.has(clave))advertencias.push({fila:n,mensaje:'Código repetido con fila '+codigos.get(clave)+'; no se fusiona'});else codigos.set(clave,n);}else advertencias.push({fila:n,mensaje:'Sin código comercial'});
      filas.push({fila:n,datos});
    }catch(e){errores.push({fila:n,mensaje:e.message});}
  }
  return {tipo,hoja:hoja.name,sha256:crypto.createHash('sha256').update(buffer).digest('hex'),filas,errores,advertencias};
}
// Confirmación explícita de la misma versión del archivo revisado.
// Las actualizaciones requieren ID explícito por fila; nunca se deducen por código.
async function importarCatalogo({buffer,tipo,sha256,usuarioId,empleadoId,confirmarAdvertencias=false,acciones={}}){
  const p=await previsualizarImportacion(buffer,tipo);
  if(p.sha256!==sha256)throw error('El archivo cambió; repetir previsualización',409);
  if(p.errores.length||!p.filas.length)throw error('Corregir errores o archivo vacío');
  if(p.advertencias.length&&confirmarAdvertencias!==true)throw error('Confirmar advertencias antes de importar');
  for(const v of [usuarioId,empleadoId])if(!Number.isSafeInteger(v)||v<1||v>2147483647)throw error('Usuario o empleado inválido');
  if(!acciones||typeof acciones!=='object'||Array.isArray(acciones))throw error('Acciones inválidas');
  const tabla=tipo==='PRODUCTO'?'tienda_productos':'tienda_materiales';
  const campos=Object.keys(CAMPOS).filter(k=>tipo==='MATERIAL'||!['tipo_material','proceso','color','referencia'].includes(k));
  const c=await db.getConnection();let descartada=false,bloqueado=false,iniciada=false,confirmando=false;
  const lock='pm_importacion_catalogo';
  try{
    const [[l]]=await c.execute('SELECT GET_LOCK(?,10) AS obtenido',[lock]);if(Number(l.obtenido)!==1)throw error('Otra importación en curso',409);bloqueado=true;
    await c.beginTransaction();iniciada=true;
    const clave='importacion_'+tipo.toLowerCase()+'_'+p.sha256;
    const [prev]=await c.execute('SELECT id FROM tienda_configuracion WHERE clave=? FOR UPDATE',[clave]);if(prev.length)throw error('Este archivo ya fue importado',409);
    const resultado={creados:0,actualizados:0,omitidos:0};const usados=new Set();
    for(const {fila,datos} of p.filas){
      const a=Object.hasOwn(acciones,String(fila))?acciones[fila]:null;
      if(!a||!['CREAR','ACTUALIZAR','OMITIR'].includes(a.tipo))throw error('Seleccionar acción explícita para fila '+fila);
      if(a.tipo==='OMITIR'){resultado.omitidos++;continue;}
      const d=Object.fromEntries(campos.filter(k=>Object.hasOwn(datos,k)).map(k=>[k,datos[k]]));
      let anterior=null,registroId;
      if(a.tipo==='ACTUALIZAR'){
        if(!Number.isSafeInteger(a.id)||a.id<1||a.id>2147483647||usados.has(a.id))throw error('ID de actualización inválido o repetido en fila '+fila);
        usados.add(a.id);const [r]=await c.execute(`SELECT * FROM ${tabla} WHERE id=? FOR UPDATE`,[a.id]);anterior=r[0];if(!anterior)throw error('Registro no encontrado en fila '+fila,404);
        if(typeof a.updated_at!=='string')throw error('Se requiere versión del registro en fila '+fila);
        const [[version]]=await c.execute(`SELECT DATE_FORMAT(updated_at,'%Y-%m-%d %H:%i:%s') AS version FROM ${tabla} WHERE id=?`,[a.id]);if(version.version!==a.updated_at)throw error('Registro modificado desde la revisión, fila '+fila,409);
        registroId=a.id;await c.execute(`UPDATE ${tabla} SET ${Object.keys(d).map(k=>k+'=?').join(',')},actualizado_por=? WHERE id=?`,[...Object.values(d),usuarioId,registroId]);resultado.actualizados++;
      }else{
        if(d.codigo){const [r]=await c.execute(`SELECT id FROM ${tabla} WHERE codigo=? FOR UPDATE`,[d.codigo]);if(r.length&&a.confirmarCodigoRepetido!==true)throw error('Código existente; confirmar creación separada en fila '+fila,409);}
        const [r]=await c.execute(`INSERT INTO ${tabla} (${Object.keys(d).join(',')},activo,visible,creado_por,actualizado_por) VALUES (${Object.keys(d).map(()=>'?').join(',')},1,0,?,?)`,[...Object.values(d),usuarioId,usuarioId]);registroId=r.insertId;resultado.creados++;
      }
      await registrarAuditoria(c,{usuarioId,empleadoId,entidad:tipo,accion:anterior?'ACTUALIZAR':'CREAR',registroId,anterior,nuevo:anterior?{...anterior,...d}:{...d,activo:1,visible:0}});
    }
    await c.execute('INSERT INTO tienda_configuracion (clave,valor,descripcion,activo,actualizado_por) VALUES (?,?,?,1,?)',[clave,JSON.stringify(resultado),'Control de importación Excel',usuarioId]);
    await registrarAuditoria(c,{usuarioId,empleadoId,entidad:tipo,accion:'IMPORTAR',nuevo:resultado});
    confirmando=true;
    await c.commit();iniciada=false;
    return resultado;
  }catch(e){
    if(confirmando){
      descartada=true;descartarConexion(c);
      const incierto=new Error('No se pudo confirmar el resultado de la importación.',{cause:e});
      incierto.code='COMERCIAL_COMMIT_INCIERTO';
      throw incierto;
    }
    if(iniciada){
      try{await c.rollback();iniciada=false;}
      catch(falloRollback){
        console.error('[Comercial] Falló rollback Excel:',falloRollback?.code||falloRollback?.name||'ERROR_DESCONOCIDO');
        descartada=true;descartarConexion(c);
      }
    }else{
      // GET_LOCK o BEGIN pueden haber fallado sin devolver un estado fiable.
      descartada=true;descartarConexion(c);
    }
    if(e?.fatal&&!descartada){descartada=true;descartarConexion(c);}
    throw e;
  }finally{
    if(!descartada){
      if(bloqueado){
        try{const [[r]]=await c.execute('SELECT RELEASE_LOCK(?) AS liberado',[lock]);if(Number(r.liberado)!==1)throw new Error('Bloqueo de importación no liberado');}
        catch(e){
          descartada=true;descartarConexion(c);
          console.error('[Comercial] Falló liberación de bloqueo Excel:',e?.code||e?.name||'ERROR_DESCONOCIDO');
        }
      }
      if(!descartada){
        try{c.release();}
        catch(e){
          console.error('[Comercial] Falló liberación de conexión Excel:',e?.code||e?.name||'ERROR_DESCONOCIDO');
          descartarConexion(c);
        }
      }
    }
  }
}
async function exportarCatalogo(){
  const libro=new ExcelJS.Workbook();
  for(const [nombre,tabla,campos] of [
    ['Productos','tienda_productos',['id','codigo','nombre','descripcion','unidad','categoria_id','activo','visible']],
    ['Materiales','tienda_materiales',['id','codigo','nombre','descripcion','tipo_material','proceso','color','referencia','unidad','categoria_id','activo','visible']],
    ['Precios','tienda_precios_historial',['id','producto_id','material_id','variante_id','tipo_precio','modalidad','cantidad_base','unidad','precio','moneda','incluye_iva','porcentaje_iva','fecha_inicio','fecha_fin','activo']]
  ]){
    const [rows]=await db.query(`SELECT ${campos.join(',')} FROM ${tabla} ORDER BY id`);
    const hoja=libro.addWorksheet(nombre);hoja.columns=campos.map(k=>({header:k,key:k,width:k==='descripcion'?45:22}));
    hoja.addRows(rows);hoja.views=[{state:'frozen',ySplit:1}];hoja.autoFilter={from:{row:1,column:1},to:{row:1,column:campos.length}};
    hoja.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};hoja.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF032B1D'}};
    if(campos.includes('codigo'))hoja.getColumn('codigo').numFmt='@';
    // Mantener DECIMAL como texto exacto si el driver lo entrega como cadena.
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
module.exports={previsualizarImportacion,importarCatalogo,exportarCatalogo};