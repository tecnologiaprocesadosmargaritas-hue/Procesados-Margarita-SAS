'use strict';
const crypto = require('node:crypto');
const sharp = require('sharp');
const fs = require('node:fs/promises');
const path = require('node:path');
const db = require('../../DB');
const { conTransaccion } = require('../compartidos/backend/transacciones');
const TIPOS = {PRODUCTO:['tienda_productos','producto_id'], MATERIAL:['tienda_materiales','material_id'], VARIANTE:['tienda_variantes','variante_id']};
function error(message,status=400){return Object.assign(new Error(message),{status});}
// Nuevas fotos en el VPS; las referencias históricas LOCAL/CLOUDINARY se conservan.
const CARPETAS = Object.freeze({PRODUCTO:'productos',MATERIAL:'materiales',VARIANTE:'variantes'});
const PREFIJO_IMAGENES = '/tienda-recursos/img/almacen';
function directorioImagenes(){
  const configurado=process.env.TIENDA_IMAGENES_DIR?.trim();
  if(configurado){
    if(!path.isAbsolute(configurado))throw error('El directorio de imágenes debe ser absoluto',503);
    const raiz=path.resolve(configurado);
    if(raiz===path.parse(raiz).root)throw error('Directorio de imágenes inválido',503);
    return raiz;
  }
  if(process.env.NODE_ENV==='production')throw error('Falta configurar TIENDA_IMAGENES_DIR',503);
  // Desarrollo: dentro de uploads privado, no de la carpeta de recursos públicos.
  return path.resolve(__dirname,'..','..','uploads','tienda-imagenes');
}
function rutaImagenLocal(url){
  return typeof url==='string'&&/^\/tienda-recursos\/img\/almacen\/(productos|materiales|variantes)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/.test(url);
}
async function borrarArchivo(archivo){
  try{await fs.unlink(archivo);}
  catch(e){if(e?.code!=='ENOENT')console.error('[Comercial] No se pudo limpiar una imagen local:',e?.code||'ERROR');}
}
async function guardarImagenLocal(tipo,contenido){
  const raiz=directorioImagenes(),carpeta=CARPETAS[tipo];
  const directorio=path.join(raiz,carpeta);
  const nombre=crypto.randomUUID()+'.webp';
  const archivo=path.join(directorio,nombre);
  const temporal=path.join(directorio,'.'+nombre+'.tmp');
  let temporalCreado=false,handle;
  try{
    await fs.mkdir(directorio,{recursive:true,mode:0o750});
    // No seguir enlaces simbólicos de las carpetas administradas por la aplicación.
    for(const d of [raiz,directorio]){
      const st=await fs.lstat(d);
      if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Directorio inseguro');
    }
    handle=await fs.open(temporal,'wx',0o640);
    temporalCreado=true;
    await handle.writeFile(contenido);
    await handle.sync();
    await handle.close();
    handle=null;
    // Publicación atómica sin sobrescribir un archivo existente.
    await fs.link(temporal,archivo);
    return {archivo,url:PREFIJO_IMAGENES+'/'+carpeta+'/'+nombre};
  }catch(e){
    console.error('[Comercial] No se pudo almacenar la imagen local:',e?.code||'ERROR');
    throw error('Almacenamiento de imágenes temporalmente no disponible',503);
  }finally{
    if(handle)await handle.close().catch(()=>{});
    if(temporalCreado)await borrarArchivo(temporal);
  }
}

function idValido(v){
  if(!['number','string'].includes(typeof v)||(typeof v==='string'&&!/^\d+$/.test(v)))throw error('Identificador inválido');
  const n=Number(v);
  if(!Number.isSafeInteger(n)||n<1||n>2147483647)throw error('Identificador inválido');
  return n;
}
function destino(tipo,id){if(typeof tipo!=='string'||!Object.hasOwn(TIPOS,tipo))throw error('Tipo de artículo inválido');return [...TIPOS[tipo],idValido(id)];}
function validar({texto_alt,principal,orden,activo}){
  if(texto_alt!==undefined&&(typeof texto_alt!=='string'||texto_alt.length>255))throw error('Texto alternativo inválido');
  if(orden!==undefined&&(!Number.isInteger(orden)||orden<0||orden>100000))throw error('Orden inválido');
  for(const v of [principal,activo])if(v!==undefined&&typeof v!=='boolean')throw error('Indicador inválido');
}
async function bloquear(c,tabla,col,id,imagenId){
  const [a]=await c.execute(`SELECT id FROM ${tabla} WHERE id=? FOR UPDATE`,[id]);
  if(!a.length)throw error('Artículo no encontrado',404);
  if(imagenId===undefined)return;
  const [r]=await c.execute(`SELECT * FROM tienda_imagenes WHERE id=? AND ${col}=? FOR UPDATE`,[imagenId,id]);
  if(!r.length)throw error('Imagen no encontrada',404);
  return r[0];
}
async function principalUnica(c,col,id,usuario){
  await c.execute(`UPDATE tienda_imagenes SET principal=0,actualizado_por=? WHERE ${col}=? AND principal=1`,[usuario,id]);
}
// Reemplazar crea una nueva referencia y conserva la anterior inactiva.
async function subirImagen({tipo,id,buffer,texto_alt='',principal=false,orden=0,usuario_id,reemplazar_id}){
  const [tabla,col,articulo]=destino(tipo,id);id=articulo;usuario_id=idValido(usuario_id);
  if(reemplazar_id!==undefined)reemplazar_id=idValido(reemplazar_id);
  validar({texto_alt,principal,orden});
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>5*1024*1024)throw error('Imagen inválida o superior a 5 MB');
  const [existe]=await db.execute(`SELECT id FROM ${tabla} WHERE id=?`,[id]);
  if(!existe.length)throw error('Artículo no encontrado',404);
  let limpio;
  try{
    const img=sharp(buffer,{limitInputPixels:25000000,failOn:'error'});
    const meta=await img.metadata();
    if(!['jpeg','png','webp'].includes(meta.format)||(meta.pages||1)>1)throw error('Solo JPEG, PNG o WebP estáticos');
    limpio=await img.rotate().resize({width:2000,height:2000,fit:'inside',withoutEnlargement:true}).webp({quality:90}).toBuffer();
  }catch{throw error('No se pudo validar la imagen');}
  let guardada;
  try{
    // Completar el archivo antes de abrir la transacción MySQL.
    guardada=await guardarImagenLocal(tipo,limpio);
    return await conTransaccion(db,async c=>{
      const anterior=await bloquear(c,tabla,col,id,reemplazar_id);
      if(anterior&&!Number(anterior.activo))throw error('La imagen a reemplazar no está activa',409);
      if(anterior){principal=principal||Boolean(Number(anterior.principal));orden=Number(anterior.orden);await c.execute('UPDATE tienda_imagenes SET activo=0,principal=0,actualizado_por=? WHERE id=?',[usuario_id,anterior.id]);}
      if(principal)await principalUnica(c,col,id,usuario_id);
      const [r]=await c.execute(`INSERT INTO tienda_imagenes (${col},proveedor,url,public_id,texto_alt,orden,principal,activo,creado_por,actualizado_por) VALUES (?,'LOCAL',?,NULL,?,?,?,1,?,?)`,[id,guardada.url,texto_alt.trim(),orden,Number(principal),usuario_id,usuario_id]);
      return {id:r.insertId,url:guardada.url,public_id:null,reemplazada_id:anterior?.id??null};
    });
  }catch(e){
    // Con COMMIT incierto no borrar: MySQL quizá ya referencia el archivo.
    // En un fallo seguro, eliminar exclusivamente el nuevo archivo de esta operación.
    if(guardada&&e?.code!=='COMERCIAL_COMMIT_INCIERTO')await borrarArchivo(guardada.archivo);
    throw e;
  }
}
async function editarImagen({tipo,id,imagen_id,usuario_id,texto_alt,orden,principal,activo}){
  const [tabla,col,articulo]=destino(tipo,id);imagen_id=idValido(imagen_id);usuario_id=idValido(usuario_id);
  validar({texto_alt,orden,principal,activo});
  return conTransaccion(db,async c=>{
    const a=await bloquear(c,tabla,col,articulo,imagen_id);
    const nuevaActiva=activo??Boolean(Number(a.activo));
    const nuevaPrincipal=principal??Boolean(Number(a.principal));
    if(!nuevaActiva&&principal===true)throw error('Una imagen inactiva no puede ser principal');
    const p=nuevaActiva&&nuevaPrincipal;
    if(p)await principalUnica(c,col,articulo,usuario_id);
    await c.execute('UPDATE tienda_imagenes SET texto_alt=?,orden=?,principal=?,activo=?,actualizado_por=? WHERE id=?',[texto_alt===undefined?a.texto_alt:texto_alt.trim(),orden??a.orden,Number(p),Number(nuevaActiva),usuario_id,imagen_id]);
    const [r]=await c.execute('SELECT id,url,texto_alt,orden,principal,activo FROM tienda_imagenes WHERE id=?',[imagen_id]);
    return r[0];
  });
}
async function desactivarImagen({id,usuario_id}){
  id=idValido(id);usuario_id=idValido(usuario_id);
  const [r]=await db.execute('SELECT producto_id,material_id,variante_id FROM tienda_imagenes WHERE id=?',[id]);
  if(!r.length)throw error('Imagen no encontrada',404);
  const tipos=Object.keys(TIPOS).filter(t=>r[0][TIPOS[t][1]]!=null);
  if(!tipos.length)throw error('Imagen sin artículo asociado',409);
  if(tipos.length!==1)throw error('Imagen con asociación de artículo inválida',409);
  const [tipo]=tipos;
  return editarImagen({tipo,id:r[0][TIPOS[tipo][1]],imagen_id:id,usuario_id,activo:false,principal:false});
}
module.exports={subirImagen,desactivarImagen,editarImagen,directorioImagenes,PREFIJO_IMAGENES,rutaImagenLocal};