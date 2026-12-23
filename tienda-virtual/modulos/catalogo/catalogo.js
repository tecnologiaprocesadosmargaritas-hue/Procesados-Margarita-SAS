'use strict';

// Procesados Margarita S.A.S. | Gestión Comercial / Catálogo
// Contrato: catalogo.html + catalogo.routes.js + ComercialAPI/UI/Utils.
(() => {
const MODULO = 'catalogo';
const API = window.ComercialAPI;
const UI = window.ComercialUI;
const U = window.ComercialUtils;
const $ = id => document.getElementById(id);
const el = nombre => $('catalogo' + nombre);
const RUTAS = Object.freeze(Object.assign(Object.create(null),{ PRODUCTO:'productos', MATERIAL:'materiales' }));
const VISTAS = ['PRODUCTO','MATERIAL','CATEGORIAS','PRECIOS','EXCEL'];
const TIPOS = Object.freeze({PRODUCTO:'Producto',MATERIAL:'Material',VARIANTE:'Variante',AMBOS:'Ambos'});
const estado = {
vista:'PRODUCTO', opciones:null, articulo:null, imagenObjetivo:null,
precioObjetivo:null, selector:null, excel:null, fotoActual:null, edicionFotoTurno:null, grupoPrecio:null, categoriaContenido:null, eliminacion:null,
paginas:{articulos:1,categorias:1,variantes:1,precios:1,selector:1,grupoPrecio:1,categoriaContenido:1},
solicitudes:new Map(), ocupados:new Set(), bloqueado:false, previewURL:null, previewArticuloURL:null,
generacion:0, revisionPendiente:false, actualizando:false
};

const campo = (f,n) => f.elements.namedItem(n);
const valor = (f,n) => String(campo(f,n)?.value ?? '').trim();
const opcional = (f,n) => valor(f,n) || null;
const check = (f,n) => Boolean(campo(f,n)?.checked);
const si = v => v === true || v === 1 || v === '1';
const texto = (v,fallback='—') => v == null || v === '' ? fallback : String(v);
const etiqueta = v => TIPOS[v] || texto(v);
function id(v) {
    const n = Number(v);
    if (!/^\d+$/.test(String(v)) || !Number.isSafeInteger(n) || n<1 || n>2147483647) throw new Error('Identificador inválido.');
    return n;
}
function version(v) {
    if (typeof v !== 'string' || !/^[0-9a-f]{64}$/i.test(v)) throw new Error('Versión de registro inválida. Actualiza la información.');
    return v;
}
function exacto(v, escala) {
    const s = String(v).trim().replace(',','.');
    return escala === 3 ? U.cantidad(s) : U.precio(s);
}
function positiva(v) {
    const s = exacto(v,3);
    if (BigInt(s.replace('.','')) <= 0n) throw new Error('La cantidad debe ser mayor que cero.');
    return s;
}
function fechaSQL(v) {
    if (!v) return null;
    const s = v.replace('T',' ');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) throw new Error('Fecha y hora inválidas.');
    if(Number(s.slice(0,4))<1000) throw new Error('Fecha fuera del rango permitido.');
    U.fecha(s.slice(0,10));
    const [h,m,seg=0] = s.slice(11).split(':').map(Number);
    if (h>23 || m>59 || seg>59) throw new Error('Hora inválida.');
    return s.length === 16 ? s+':00' : s;
}
function fechaVisible(v) {
    if (!v) return '—';
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(String(v))) {
        return U.formatoFecha(String(v).slice(0,10))+' '+String(v).slice(11,16);
    }
    try { return U.formatoFechaHora(v); } catch { return texto(v); }
}
const cantidad = v => v == null ? '—' : U.formatoCantidad(v);
const moneda = (v,divisa='COP') => v == null ? '—' : (divisa==='COP' ? U.moneda(v) : divisa+' '+U.moneda(v).replace(/^\$\s*/, ''));
function etiquetaEstado(v, activo='Activo', inactivo='Inactivo') {
    const s = document.createElement('span');
    s.className = 'catalogo-estado';
    s.dataset.estado = si(v) ? 'activo' : 'inactivo';
    s.textContent = si(v) ? activo : inactivo;
    return s;
}
// Identidad visual de las acciones. Conserva el texto, eventos y permisos originales.
const ICONOS_ACCION = Object.freeze({
    'Ver':['ver','fa-eye'], 'Editar':['editar','fa-pen-to-square'],
    'Precios':['precios','fa-tags'], 'Eliminar':['eliminar','fa-trash-can'],
    'Ver historial':['historial','fa-clock-rotate-left'], 'Nuevo precio':['nuevo','fa-plus'],
    'Cerrar vigencia':['cerrar','fa-calendar-xmark'], 'Cancelar programado':['cancelar','fa-ban'],
    'Imágenes':['imagenes','fa-images'], 'Reemplazar':['reemplazar','fa-arrows-rotate'],
    'Desactivar':['desactivar','fa-power-off'], 'Seleccionar':['seleccionar','fa-check'],
    'Elegir':['seleccionar','fa-check']
});
function rotularBoton(b,t,icono) {
    const i=document.createElement('i'), span=document.createElement('span');
    i.className='fa-solid '+icono; i.setAttribute('aria-hidden','true');
    span.textContent=t; b.replaceChildren(i,span);
}
function boton(t,fn,deshabilitado=false) {
    const b=UI.boton(t,()=>{if(!estado.bloqueado&&!estado.ocupados.size) return fn();},{deshabilitado,clase:'catalogo-accion'});
    const estilo=Object.hasOwn(ICONOS_ACCION,t)?ICONOS_ACCION[t]:null;
    if(estilo){b.dataset.accionVisual=estilo[0];rotularBoton(b,t,estilo[1]);}
    return b;
}
function acciones(...botones) {
    const div=document.createElement('div'); div.className='catalogo-acciones';
    div.append(...botones.filter(Boolean)); return div;
}
function asignar(f,d) {
    for (const [k,v] of Object.entries(d)) {
        const c=campo(f,k); if(!c) continue;
        if(c.type==='checkbox') c.checked=si(v);
        else c.value=v==null?'':String(v);
    }
}
function consulta(f) {
    return Object.fromEntries([...new FormData(f)].filter(([,v])=>typeof v==='string'&&v!==''));
}
function msg(destino,tipo,mensaje) { UI.mensaje(el(destino),mensaje,tipo); }
function limpiar(destino) { UI.limpiarMensaje(el(destino)); }
function detalleError(e) {
    if (typeof API.ErrorAPI==='function' && e instanceof API.ErrorAPI) return e.message;
    // Solo errores propios de validación llegan aquí; no mostrar stacks.
    return e instanceof Error ? e.message : 'No fue posible completar la operación.';
}
function abortar(clave) {
    estado.solicitudes.get(clave)?.abort();
    estado.solicitudes.delete(clave);
}
function abortarTodo() {
    for(const c of estado.solicitudes.values()) c.abort();
    estado.solicitudes.clear();
}
function accesoPerdido() {
    estado.bloqueado=true; estado.generacion++; abortarTodo();
    estado.opciones=null; estado.articulo=null; estado.imagenObjetivo=null;
    estado.precioObjetivo=null; estado.selector=null; estado.excel=null;
    liberarPreview();
    limpiarFotoArticulo();
    for(const d of document.querySelectorAll('dialog[open]')) d.close();
    for(const n of ['ArticulosFilas','CategoriasFilas','VariantesFilas','ImagenesLista','PreciosFilas','SelectorFilas','ExcelFilas','FichaDatos']) el(n).replaceChildren();
    el('Ficha').hidden=true; el('ExcelRevision').hidden=true;
    el('Contenido').hidden=true;
    msg('Mensaje','error','Acceso no disponible. Comprueba tu sesión y tus permisos antes de continuar.');
}
window.addEventListener('comercial:acceso',accesoPerdido);

// Una consulta anterior no puede sobrescribir una selección nueva.
async function leer(clave,ruta,filtros,destino,aplicar) {
    if(estado.bloqueado) return false;
    abortar(clave);
    const c=new AbortController(); estado.solicitudes.set(clave,c);
    if(destino) msg(destino,'info','Consultando información…');
    try {
        const r=await API.get(MODULO,ruta,filtros,{signal:c.signal});
        if(c.signal.aborted || estado.solicitudes.get(clave)!==c || estado.bloqueado) return false;
        await aplicar(r.datos);
        if(destino && estado.solicitudes.get(clave)===c) limpiar(destino);
        return true;
    } catch(e) {
        if(c.signal.aborted || estado.solicitudes.get(clave)!==c || estado.bloqueado) return false;
        if(destino) msg(destino,'error',detalleError(e));
        else msg('Mensaje','error',detalleError(e));
        return false;
    } finally {
        if(estado.solicitudes.get(clave)===c) estado.solicitudes.delete(clave);
    }
}
function resultadoIncierto(e) {
    const status=Number(e?.status??e?.statusCode);
    const codigos=['COMMIT_INCIERTO','COMERCIAL_COMMIT_INCIERTO','RESPUESTA_INVALIDA','ACCESO_REQUERIDO','TIMEOUT','NETWORK_ERROR'];
    return typeof API.ErrorAPI!=='function'||!(e instanceof API.ErrorAPI)||!Number.isInteger(status)||status<400||status===408||status>=500||
        codigos.includes(e.code)||codigos.includes(e.codigo);
}
function requiereConciliacion(){
    estado.revisionPendiente=true;
    accesoPerdido();
    msg('Mensaje','advertencia','El resultado de la operación es incierto. Consulta el catálogo y verifica si se guardó antes de repetirla. Usa Actualizar para volver a consultar.');
}
// Las escrituras no se reintentan automáticamente.
async function escribir(contenedor,destino,tarea,despues,{mutacion=true}={}) {
    if(estado.bloqueado || estado.ocupados.size) return;
    estado.ocupados.add(contenedor);
    const turno=estado.generacion;
    const controles=[...contenedor.querySelectorAll('button,input,select,textarea')];
    if(contenedor.matches('button,input')) controles.push(contenedor);
    const previos=controles.map(c=>[c,c.disabled]);
    const busy=contenedor.getAttribute('aria-busy');
    contenedor.setAttribute('aria-busy','true');
    // La lectura del formulario funciona incluso con controles deshabilitados:
    // las cargas multipart se construyen expresamente en cada operación.
    controles.forEach(c=>{c.disabled=true;});
    limpiar(destino);
    let confirmado=false;
    try {
        await tarea();
        confirmado=true;
    } catch(e) {
        if(mutacion&&resultadoIncierto(e)){
            requiereConciliacion();
        }else if(!estado.bloqueado && turno===estado.generacion) msg(destino,'error',detalleError(e));
    } finally {
        previos.forEach(([c,v])=>{c.disabled=v;});
        if(busy===null) contenedor.removeAttribute('aria-busy');
        else contenedor.setAttribute('aria-busy',busy);
        estado.ocupados.delete(contenedor);
        if(!estado.bloqueado&&estado.excel)sincronizarConfirmacionExcel();
    }
    if(confirmado && !estado.bloqueado && turno===estado.generacion) {
        try { await despues?.(); }
        catch { msg('Mensaje','advertencia','La operación fue confirmada, pero no se pudo actualizar la pantalla. Usa Actualizar; no repitas el registro.'); }
    }
}
function formulario(n,errores,preparar,guardar,finalizar) {
    const f=el(n);
    f.addEventListener('submit',e=>{
        e.preventDefault();
        if(estado.ocupados.size || estado.bloqueado || !f.reportValidity()) return;
        let datos;
        try { datos=preparar(f); }
        catch(err){ msg(errores,'error',detalleError(err)); return; }
        escribir(f,errores,()=>guardar(datos),()=>finalizar(datos,f));
    });
}
function abrir(n,error) { if(error) limpiar(error); UI.abrirModal(el(n)); }
function cerrar(n) { UI.cerrarModal(el(n)); }

function mostrarPagina(datos,cuerpo,columnas,clave,paginador,recargar,totalId) {
    const p=datos?.paginacion, filas=datos?.registros;
    if(!Array.isArray(filas) || !p) throw new Error('Respuesta de listado inválida.');
    const pagina=Number(p.pagina), paginas=Number(p.paginas), total=Number(p.total);
    if(![pagina,paginas,total].every(Number.isSafeInteger)||pagina<1||paginas<0||total<0) throw new Error('Paginación inválida.');
    if(pagina>Math.max(1,paginas)) { estado.paginas[clave]=Math.max(1,paginas); queueMicrotask(recargar); return; }
    estado.paginas[clave]=pagina;
    UI.tabla(el(cuerpo),filas,columnas,'No hay registros.');
    // Los encabezados siguen siendo semánticos; las etiquetas visibles se
    // añaden únicamente para la presentación en tarjetas de pantallas estrechas.
    if(['ArticulosFilas','CategoriasFilas','PreciosFilas','PrecioGrupoFilas','CategoriaContenidoFilas'].includes(cuerpo)){
        const tbody=el(cuerpo), tabla=tbody.closest('table');
        tabla.classList.add('catalogo-tabla-adaptable');
        tabla.setAttribute('role','table');
        tabla.tHead?.setAttribute('role','rowgroup');
        tbody.setAttribute('role','rowgroup');
        const cabeceras=Array.from(tabla.tHead?.rows[0]?.cells||[]);
        cabeceras.forEach(th=>{th.setAttribute('role','columnheader');th.scope='col';});
        tabla.tHead?.rows[0]?.setAttribute('role','row');
        for(const fila of tbody.rows){
            fila.setAttribute('role','row');
            Array.from(fila.cells).forEach((celda,i)=>{
                celda.setAttribute('role','cell');
                if(celda.colSpan>1||!cabeceras[i])return;
                const etiqueta=document.createElement('span');
                etiqueta.className='catalogo-celda-etiqueta';
                etiqueta.setAttribute('aria-hidden','true');
                etiqueta.textContent=cabeceras[i].textContent.trim();
                celda.prepend(etiqueta);
            });
        }
    }
    UI.paginacion(el(paginador),{pagina,totalPaginas:paginas},n=>{estado.paginas[clave]=n;recargar();});
    if(totalId) el(totalId).textContent=String(total)+' registros';
}

function listaCategorias(tipo,seleccion,alternativa) {
    const registros=(estado.opciones?.categorias||[]).filter(c=>c.tipo===tipo||c.tipo==='AMBOS');
    if(seleccion && !registros.some(c=>String(c.id)===String(seleccion))) {
        registros.push({id:seleccion,nombre:alternativa||'Categoría actual #'+seleccion});
    }
    return registros;
}
function opcionesUnidad(select,actual=null,heredar=false) {
    const registros=(estado.opciones?.unidades||[]).map(v=>({id:v,nombre:v}));
    if(actual && !registros.some(v=>v.id===actual)) registros.push({id:actual,nombre:actual+' (unidad actual)'});
    UI.opciones(select,registros,{inicial:heredar?'Heredar unidad del artículo':'Seleccione unidad',seleccionado:actual??''});
}
function filtrosCategoria() {
    const s=el('ArticuloFiltroCategoria');
    UI.opciones(s,listaCategorias(estado.vista),{inicial:'Todas las categorías',seleccionado:s.value});
}
async function opciones() {
    return leer('opciones','opciones',{},'OpcionesMensaje',d=>{
        if(!Array.isArray(d?.categorias)||!Array.isArray(d?.unidades)) throw new Error('Opciones de catálogo incompletas.');
        estado.opciones=d; filtrosCategoria();
    });
}

function objetivo(tipo,r) {
    if(!Object.hasOwn(TIPOS,tipo)||tipo==='AMBOS') throw new Error('Tipo de artículo inválido.');
    return {tipo,id:id(r.id),nombre:texto(r.nombre,etiqueta(tipo)+' #'+r.id),unidad:r.unidad??null};
}
function tituloObjetivo(o) {return o ? etiqueta(o.tipo)+' · '+o.nombre+' (#'+o.id+')' : 'Todos los artículos';}
function claveObjetivo(o) {return o ? o.tipo+':'+o.id : '';}
function objetivoPrecio(r) {
    for(const t of ['PRODUCTO','MATERIAL','VARIANTE']) {
        const n=r[t.toLowerCase()+'_id'];
        if(n!=null) return objetivo(t,{id:n,nombre:estado.precioObjetivo?.tipo===t&&estado.precioObjetivo.id===Number(n)?estado.precioObjetivo.nombre:r.nombre??r.articulo_nombre,unidad:r.unidad});
    }
    throw new Error('Precio sin artículo asociado.');
}
function imagenURL(v) {
    if(typeof v!=='string'||!v||/[\\\x00-\x20]/.test(v)) return null;
    try {
        const u=new URL(v,location.origin);
        if(u.username||u.password) return null;
        if(/^https:\/\//i.test(v)&&u.protocol==='https:'&&u.host==='res.cloudinary.com') return u.href;
        if(u.origin!==location.origin||!v.startsWith('/')||v.startsWith('//')) return null;
        if(/%2f|%5c|%2e|%25/i.test(v)||v.split('/').some(p=>p==='..'||p==='.')||u.search||u.hash) return null;
        // Almacenamiento persistente en Hostinger: solo rutas WebP generadas por el servidor.
        if(u.pathname==='/tienda-recursos/img/almacen'||u.pathname.startsWith('/tienda-recursos/img/almacen/')) {
            return /^\/tienda-recursos\/img\/almacen\/(productos|materiales|variantes)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/.test(v)?u.href:null;
        }
        return /^\/(tienda-recursos\/img|img)\/[^/].*/.test(u.pathname)?u.href:null;
    } catch {return null;}
}
function imagen(v,alt='Imagen de catálogo') {
    const u=imagenURL(v);
    const caja=document.createElement('span'); caja.className='catalogo-miniatura';
    if(!u){caja.textContent='Sin imagen';return caja;}
    const img=document.createElement('img');
    img.alt=alt;img.loading='lazy';img.decoding='async';img.referrerPolicy='no-referrer';
    img.addEventListener('error',()=>{caja.textContent='Imagen no disponible';},{once:true});
    img.src=u;caja.append(img);return caja;
}

async function cargarArticulos() {
    const tipo=estado.vista;if(!RUTAS[tipo]) return;
    const filtros={...consulta(el('ArticulosFiltros')),pagina:estado.paginas.articulos};
    limpiarListado('ArticulosFilas','ArticulosPaginacion','ArticulosTotal');
    return leer('articulos',RUTAS[tipo],filtros,'ArticulosMensaje',d=>{
        if(estado.vista!==tipo) return;
        mostrarPagina(d,'ArticulosFilas',[
            r=>imagen(typeof r.imagen==='string'?r.imagen:r.imagen?.url,r.nombre),
            r=>texto(r.codigo), 'nombre',r=>texto(r.categoria??r.categoria_nombre),r=>texto(r.unidad),
            r=>etiquetaEstado(r.activo),r=>etiquetaEstado(r.visible,'Visible','Oculto'),
            r=>acciones(boton('Ver',()=>abrirFicha(tipo,r.id)),boton('Editar',()=>editarArticulo(tipo,r.id)),boton('Precios',()=>irPrecios(objetivo(tipo,r))),botonEliminar(()=>abrirEliminar(tipo,r)))
        ],'articulos','ArticulosPaginacion',cargarArticulos,'ArticulosTotal');
    });
}
async function editarArticulo(tipo,n) {
    if(estado.bloqueado||estado.ocupados.size||estado.vista!==tipo||!RUTAS[tipo]) return;
    const turno=Symbol();estado.edicionFotoTurno=turno;
    await leer('editar-articulo',RUTAS[tipo]+'/'+id(n),{},'ArticulosMensaje',async r=>{
        await leer('editar-foto','imagenes',{tipo,articulo_id:id(n)},'ArticulosMensaje',fotos=>{
            if(estado.edicionFotoTurno!==turno||estado.vista!==tipo)return;
            if(!Array.isArray(fotos))throw new Error('Listado de fotografías inválido.');
            const actuales=fotos.filter(f=>si(f.activo)).sort((a,b)=>Number(si(b.principal))-Number(si(a.principal))||Number(a.orden)-Number(b.orden)||Number(a.id)-Number(b.id));
            abrirArticulo(tipo,r,actuales[0]??null);
        });
    });
}
// Fotografía opcional del artículo nuevo. La galería original sigue disponible.
function liberarPreviewArticulo() {
    const url=estado.previewArticuloURL;
    estado.previewArticuloURL=null;
    if(url) URL.revokeObjectURL(url);
    el('ArticuloImagenPreview')?.removeAttribute('src');
    if(el('ArticuloImagenPrevisualizacion')) el('ArticuloImagenPrevisualizacion').hidden=true;
    if(el('ArticuloImagenVacia')) el('ArticuloImagenVacia').hidden=false;
}
function limpiarFotoArticulo() {
    liberarPreviewArticulo();
    const archivo=el('ArticuloImagenArchivo');
    if(!archivo) return;
    archivo.value='';
    archivo.setCustomValidity('');
    el('ArticuloImagenAlt').value='';
    el('ArticuloImagenNombre').textContent='';
    el('ArticuloImagenNombre').hidden=true;
    el('ArticuloImagenQuitar').disabled=true;
    el('ArticuloImagenQuitar').hidden=true;
    limpiar('ArticuloImagenError');
}
function restaurarFotoActual(){
    const actual=estado.fotoActual;
    const url=imagenURL(actual?.url);
    el('ArticuloImagenAlt').value=actual?.texto_alt??'';
    if(url){
        el('ArticuloImagenPreview').src=url;
        el('ArticuloImagenPrevisualizacion').hidden=false;
        el('ArticuloImagenVacia').hidden=true;
        el('ArticuloImagenNombre').textContent='Fotografía actual';
        el('ArticuloImagenNombre').hidden=false;
    }
}
function configurarFotoArticulo(nuevo,actual=null) {
    if(!el('ArticuloImagenCampos')) return;
    estado.fotoActual=actual;
    limpiarFotoArticulo();
    const grupo=el('ArticuloImagenCampos');
    grupo.hidden=grupo.disabled=false;
    el('ArticuloImagenArchivo').disabled=false;
    el('ArticuloImagenAlt').disabled=false;
    el('ArticuloImagenEtiqueta').textContent=nuevo||!actual?'Seleccionar fotografía':'Reemplazar fotografía';
    restaurarFotoActual();
}
if(el('ArticuloImagenArchivo')) {
    const archivo=el('ArticuloImagenArchivo');
    const preview=el('ArticuloImagenPreview');
    archivo.addEventListener('change',()=>{
        liberarPreviewArticulo();
        limpiar('ArticuloImagenError');
        archivo.setCustomValidity('');
        const seleccionado=archivo.files?.[0];
        const quitar=el('ArticuloImagenQuitar'), nombre=el('ArticuloImagenNombre');
        quitar.hidden=quitar.disabled=!seleccionado;
        nombre.textContent=seleccionado ? seleccionado.name : '';
        nombre.hidden=!seleccionado;
        if(!seleccionado){restaurarFotoActual();return;}
        try {
            const foto=archivoImagen(el('ArticuloFormulario'));
            estado.previewArticuloURL=URL.createObjectURL(foto);
            preview.src=estado.previewArticuloURL;
            el('ArticuloImagenPrevisualizacion').hidden=false;
            el('ArticuloImagenVacia').hidden=true;
        } catch(error) {
            archivo.setCustomValidity(detalleError(error));
            msg('ArticuloImagenError','error',detalleError(error));
        }
    });
    preview.addEventListener('error',()=>{
        if(!estado.previewArticuloURL || !archivo.files?.length) return;
        liberarPreviewArticulo();
        const aviso='La fotografía no se puede visualizar. Selecciona otra imagen o quítala.';
        archivo.setCustomValidity(aviso);
        msg('ArticuloImagenError','error',aviso);
    });
    el('ArticuloImagenQuitar').addEventListener('click',()=>{
        if(estado.ocupados.size||estado.bloqueado) return;
        limpiarFotoArticulo();restaurarFotoActual();
        archivo.focus();
    });
    el('ArticuloDialogo').addEventListener('close',()=>{
        if(!el('ArticuloDialogo').open){estado.fotoActual=null;limpiarFotoArticulo();}
    });
}
function abrirArticulo(tipo,r=null,actual=null) {
    if(estado.bloqueado||estado.ocupados.size||estado.vista!==tipo||!RUTAS[tipo])return;
    if(!estado.opciones) return msg('ArticulosMensaje','error','Las opciones no están disponibles.');
    const f=el('ArticuloFormulario');f.reset();
    configurarFotoArticulo(!r,actual);
    el('ArticuloDialogoTitulo').textContent=(r?'Editar ':'Nuevo ')+etiqueta(tipo).toLowerCase();
    const mat=el('ArticuloMaterialCampos');mat.hidden=mat.disabled=tipo!=='MATERIAL';
    UI.opciones(el('ArticuloCategoria'),listaCategorias(tipo,r?.categoria_id,r?.categoria),{inicial:'Sin categoría',seleccionado:r?.categoria_id??''});
    opcionesUnidad(el('ArticuloUnidad'),r?.unidad);
    asignar(f,{id:r?.id,version:r?.version,tipo,codigo:r?.codigo,nombre:r?.nombre,categoria_id:r?.categoria_id,unidad:r?.unidad,descripcion:r?.descripcion,
        activo:r?.activo??true,visible:r?.visible??false,tipo_material:r?.tipo_material,proceso:r?.proceso,color:r?.color,referencia:r?.referencia});
    el('ArticuloActivo').disabled=!r;
    el('ArticuloVisible').disabled=!r||!el('ArticuloActivo').checked;
    abrir('ArticuloDialogo','ArticuloError');
    const cuerpo=f.querySelector('.catalogo-articulo-cuerpo');
    if(cuerpo)cuerpo.scrollTop=0;
}
el('ArticuloActivo').addEventListener('change',()=>{
    if(!el('ArticuloActivo').checked) el('ArticuloVisible').checked=false;
    el('ArticuloVisible').disabled=!el('ArticuloActivo').checked||!valor(el('ArticuloFormulario'),'id');
});
formulario('ArticuloFormulario','ArticuloError',f=>{
    const tipo=valor(f,'tipo'); if(!RUTAS[tipo]) throw new Error('Tipo de artículo inválido.');
    const n=opcional(f,'id');
    const datos={codigo:opcional(f,'codigo'),nombre:U.texto(valor(f,'nombre'),{max:150}),categoria_id:valor(f,'categoria_id')?id(valor(f,'categoria_id')):null,
        unidad:U.texto(valor(f,'unidad'),{max:30}),descripcion:opcional(f,'descripcion'),activo:n?check(f,'activo'):true,visible:n?check(f,'visible'):false};
    if(tipo==='MATERIAL') for(const k of ['tipo_material','proceso','color','referencia']) datos[k]=opcional(f,k);
    if(!datos.activo&&datos.visible) throw new Error('Un artículo inactivo no puede ser visible.');
    if(n) datos.version=version(valor(f,'version'));
    // Capturar el archivo antes de deshabilitar el formulario.
    const foto=campo(f,'archivo')?.files?.length ? archivoImagen(f) : null;
    const alt=foto ? U.texto(valor(f,'texto_alt'),{max:255,opcional:true})||datos.nombre : null;
    const actual=n?estado.fotoActual:null;
    const editarAlt=!!actual&&!foto&&valor(f,'texto_alt')!==String(actual.texto_alt??'');
    return {tipo,n,datos,foto,alt,actual,editarAlt,nuevoAlt:valor(f,'texto_alt')};
},guardarArticuloConFoto,async x=>{
    cerrar('ArticuloDialogo');
    if(estado.vista===x.tipo) await cargarArticulos();
    if((x.foto||x.editarAlt)&&x.idGuardado && estado.vista===x.tipo) {
        await abrirFicha(x.tipo,x.idGuardado);
    } else if(estado.articulo?.tipo===x.tipo&&estado.articulo.id===Number(x.n)) {
        await abrirFicha(x.tipo,x.n);
    }
    if(x.avisoImagen) msg('Mensaje','advertencia',x.avisoImagen);
    else msg('Mensaje','exito',x.foto?'Artículo y fotografía guardados correctamente.':'Artículo guardado correctamente.');
});
async function guardarArticuloConFoto(x) {
    msg('ArticuloError','info','Guardando artículo…');
    const respuesta=x.n?await API.put(MODULO,RUTAS[x.tipo]+'/'+id(x.n),x.datos):await API.post(MODULO,RUTAS[x.tipo],x.datos);
    if(!x.foto&&!x.editarAlt) return respuesta;
    // Confirmar el ID: una foto fallida nunca provoca que se repita el alta.
    x.idGuardado=id(respuesta?.datos?.id);
    const avisoBase='Artículo #'+x.idGuardado+' guardado correctamente. ';
    if(estado.bloqueado) {
        x.avisoImagen=avisoBase+'No se pudo iniciar la carga por falta de acceso. Revisa Imágenes al recuperar la sesión.';
        msg('Mensaje','advertencia',x.avisoImagen);
        return respuesta;
    }
    try {
        msg('ArticuloError','info','Artículo registrado. Guardando fotografía principal…');
        if(x.editarAlt){
            await API.patch(MODULO,'imagenes/'+id(x.actual.id),{tipo:x.tipo,articulo_id:x.idGuardado,texto_alt:x.nuevoAlt});
            return respuesta;
        }
        const fd=new FormData();
        fd.append('archivo',x.foto);
        fd.append('tipo',x.tipo);
        fd.append('articulo_id',String(x.idGuardado));
        fd.append('texto_alt',x.alt);
        fd.append('orden','0');
        fd.append('principal','true');
        if(x.actual)fd.append('reemplazar_id',String(id(x.actual.id)));
        const imagenGuardada=await API.subir(MODULO,'imagenes',fd);
        id(imagenGuardada?.datos?.id);
    } catch(error) {
        // El artículo ya existe. Ni repetir el alta ni reenviar automáticamente
        // una subida cuyo resultado podría haber sido confirmado por MySQL.
        x.avisoImagen=avisoBase+(resultadoIncierto(error)
            ? 'No se pudo confirmar la fotografía. Consulta la sección Imágenes antes de intentar agregarla nuevamente.'
            : 'No se guardó la fotografía. Puedes agregarla desde la ficha del artículo, en Imágenes.');
        if(estado.bloqueado) msg('Mensaje','advertencia',x.avisoImagen);
    }
    return respuesta;
}

function cerrarFicha() {
    for(const k of ['ficha','variantes','imagenes','editar-articulo']) abortar(k);
    estado.articulo=null;estado.imagenObjetivo=null;
    el('Ficha').hidden=true;
    el('FichaDatos').replaceChildren();el('VariantesFilas').replaceChildren();el('ImagenesLista').replaceChildren();
}
async function abrirFicha(tipo,n) {
    if(estado.ocupados.size) return;
    cerrarFicha();
    await leer('ficha',RUTAS[tipo]+'/'+id(n),{},'ArticulosMensaje',async r=>{
        if(estado.vista!==tipo) return;
        estado.articulo=objetivo(tipo,r);estado.imagenObjetivo=estado.articulo;
        estado.paginas.variantes=1;
        el('FichaTitulo').textContent=r.nombre;
        el('FichaResumen').textContent=etiqueta(tipo)+' · '+texto(r.codigo,'Sin código')+' · '+(si(r.activo)?'Activo':'Inactivo');
        const dl=el('FichaDatos');dl.replaceChildren();
        const campos=[['Código',r.codigo],['Unidad',r.unidad],['Categoría',(estado.opciones?.categorias||[]).find(c=>String(c.id)===String(r.categoria_id))?.nombre??(r.categoria_id?'#'+r.categoria_id:null)],['Descripción',r.descripcion],['Visible',si(r.visible)?'Sí':'No']];
        if(tipo==='MATERIAL') campos.push(['Tipo de material',r.tipo_material],['Proceso',r.proceso],['Color',r.color],['Referencia',r.referencia]);
        for(const [k,v] of campos){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=texto(v);dl.append(dt,dd);}
        el('Ficha').hidden=false;
        await Promise.all([cargarVariantes(),cargarImagenes()]);
    });
}

async function cargarVariantes() {
    const o=estado.articulo;if(!o)return;
    limpiarListado('VariantesFilas','VariantesPaginacion');
    return leer('variantes','variantes',{tipo:o.tipo,articulo_id:o.id,pagina:estado.paginas.variantes,limite:25},'VariantesMensaje',d=>{
        if(claveObjetivo(o)!==claveObjetivo(estado.articulo))return;
        mostrarPagina(d,'VariantesFilas',[
            r=>texto(r.codigo),'nombre',r=>texto(r.color),r=>texto(r.tamano),r=>texto(r.presentacion),r=>texto(r.unidad??o.unidad),r=>cantidad(r.cantidad_presentacion),r=>etiquetaEstado(r.activo),
            r=>acciones(boton('Editar',()=>abrirVariante(r)),boton('Precios',()=>irPrecios(objetivo('VARIANTE',{...r,unidad:r.unidad??o.unidad}))),boton('Imágenes',()=>elegirImagenes(objetivo('VARIANTE',r))))
        ],'variantes','VariantesPaginacion',cargarVariantes);
    });
}
function abrirVariante(r=null) {
    const o=estado.articulo;if(!o||estado.ocupados.size)return;
    const f=el('VarianteFormulario');f.reset();
    el('VarianteDialogoTitulo').textContent=r?'Editar variante':'Nueva variante';
    el('VariantePadre').textContent=tituloObjetivo(o);
    opcionesUnidad(el('VarianteUnidad'),r?.unidad,true);
    asignar(f,{id:r?.id,version:r?.version,tipo:o.tipo,articulo_id:o.id,codigo:r?.codigo,nombre:r?.nombre,color:r?.color,tamano:r?.tamano,presentacion:r?.presentacion,
        unidad:r?.unidad,cantidad_presentacion:r?.cantidad_presentacion??'1.000',activo:r?.activo??true});
    abrir('VarianteDialogo','VarianteError');
}
formulario('VarianteFormulario','VarianteError',f=>{
    const n=opcional(f,'id'),datos={codigo:opcional(f,'codigo'),nombre:U.texto(valor(f,'nombre'),{max:150}),color:opcional(f,'color'),tamano:opcional(f,'tamano'),presentacion:opcional(f,'presentacion'),
        unidad:opcional(f,'unidad'),cantidad_presentacion:positiva(valor(f,'cantidad_presentacion')),activo:check(f,'activo')};
    if(n) datos.version=version(valor(f,'version'));
    else Object.assign(datos,{tipo:valor(f,'tipo'),articulo_id:id(valor(f,'articulo_id'))});
    return {n,datos};
},x=>x.n?API.put(MODULO,'variantes/'+id(x.n),x.datos):API.post(MODULO,'variantes',x.datos),async()=>{
    cerrar('VarianteDialogo');msg('Mensaje','exito','Variante guardada correctamente.');await cargarVariantes();
});

async function cargarCategorias() {
    limpiarListado('CategoriasFilas','CategoriasPaginacion','CategoriasTotal');
    return leer('categorias','categorias',{...consulta(el('CategoriasFiltros')),pagina:estado.paginas.categorias},'CategoriasMensaje',d=>{
        mostrarPagina(d,'CategoriasFilas',['id','nombre',r=>texto(r.descripcion),r=>etiqueta(r.tipo),'orden',r=>etiquetaEstado(r.activo),
            r=>acciones(boton('Ver',()=>abrirContenidoCategoria(r)),boton('Editar',()=>leer('editar-categoria','categorias/'+id(r.id),{},'CategoriasMensaje',abrirCategoria)),botonEliminar(()=>abrirEliminar('CATEGORIA',r)))],
            'categorias','CategoriasPaginacion',cargarCategorias,'CategoriasTotal');
    });
}
function abrirCategoria(r=null){
    if(estado.bloqueado||estado.ocupados.size||estado.vista!=='CATEGORIAS')return;
    const f=el('CategoriaFormulario');f.reset();
    el('CategoriaDialogoTitulo').textContent=r?'Editar categoría':'Nueva categoría';
    asignar(f,{id:r?.id,version:r?.version,nombre:r?.nombre,descripcion:r?.descripcion,tipo:r?.tipo??'PRODUCTO',orden:r?.orden??0,activo:r?.activo??true});
    abrir('CategoriaDialogo','CategoriaError');
}
formulario('CategoriaFormulario','CategoriaError',f=>{
    const n=opcional(f,'id'),orden=Number(valor(f,'orden'));
    if(!Number.isSafeInteger(orden)||orden < 0||orden>2147483647) throw new Error('Orden inválido.');
    const datos={nombre:U.texto(valor(f,'nombre'),{max:150}),descripcion:opcional(f,'descripcion'),tipo:valor(f,'tipo'),orden,activo:check(f,'activo')};
    if(n)datos.version=version(valor(f,'version'));
    return {n,datos};
},x=>x.n?API.put(MODULO,'categorias/'+id(x.n),x.datos):API.post(MODULO,'categorias',x.datos),async()=>{
    cerrar('CategoriaDialogo');msg('Mensaje','exito','Categoría guardada correctamente.');
    await Promise.all([opciones(),cargarCategorias()]);
});

function cambiarObjetivoPrecio(o) {
    estado.precioObjetivo=o||null;estado.paginas.precios=1;
    el('PrecioObjetivo').textContent=tituloObjetivo(o);
    el('PrecioNuevo').disabled=false;
    el('PrecioQuitarObjetivo').hidden=el('PrecioQuitarObjetivo').disabled=!o;
}
function irPrecios(o) {if(estado.ocupados.size||estado.bloqueado)return;cambiarObjetivoPrecio(o);cambiarVista('PRECIOS');}
function ivaTexto(r) {
    if(r.incluye_iva==null||r.porcentaje_iva==null)return 'Pendiente';
    return (si(r.incluye_iva)?'Incluido':'Adicional')+' · '+U.formatoPorcentaje(r.porcentaje_iva);
}
function estadoPrecio(r) {
    if(!si(r.activo))return 'Inactivo';
    if(si(r.vigente))return 'Vigente';
    return esFuturo(r)?'Programado':'No vigente';
}
function esFuturo(r) {
    const s=String(r.fecha_inicio??'');
    if(!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s))return false;
    // Solo orienta la interfaz. El servidor decide con su propio reloj.
    const ahora=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
    const p=Object.fromEntries(ahora.map(x=>[x.type,x.value]));
    return s.replace('T',' ')>`${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
function rangoPrecio(min,max){
    if(min==null)return '—';
    return String(min)===String(max)?moneda(min):moneda(min)+' – '+moneda(max);
}
function modalidadResumen(r,tipo){
    const caja=document.createElement('div');caja.className='catalogo-precio-resumen';caja.dataset.modalidadVisual=tipo.toLowerCase();
    const valor=document.createElement('strong'),detalle=document.createElement('small');
    valor.textContent=tipo==='UNITARIO'?rangoPrecio(r.unitario_min,r.unitario_max):rangoPrecio(r.lote_min,r.lote_max);
    detalle.textContent=String(tipo==='UNITARIO'?r.unitarios:r.lotes)+' registros';
    caja.append(valor,detalle);return caja;
}
async function cargarPrecios(){
    const o=estado.precioObjetivo;
    const filtros={...consulta(el('PreciosFiltros')),pagina:estado.paginas.precios,...(o?{tipo:o.tipo,articulo_id:o.id}:{})};
    limpiarListado('PreciosFilas','PreciosPaginacion','PreciosTotal');
    return leer('precios','precios/agrupados',filtros,'PreciosMensaje',d=>{
        if(claveObjetivo(o)!==claveObjetivo(estado.precioObjetivo))return;
        mostrarPagina(d,'PreciosFilas',[
            r=>tituloObjetivo(objetivoPrecio(r)),'tipo_precio',
            r=>modalidadResumen(r,'UNITARIO'),r=>modalidadResumen(r,'LOTE'),
            r=>String(r.registros)+' registros',
            r=>acciones(boton('Ver historial',()=>abrirGrupoPrecio(r)),boton('Nuevo precio',()=>abrirPrecio(objetivoPrecio(r),null,r.tipo_precio)))
        ],'precios','PreciosPaginacion',cargarPrecios,'PreciosTotal');
        el('PreciosTotal').textContent=String(d.paginacion.total)+' grupos';
    });
}
async function abrirGrupoPrecio(r){
    estado.grupoPrecio={objetivo:objetivoPrecio(r),tipo_precio:r.tipo_precio};estado.paginas.grupoPrecio=1;
    el('PrecioGrupoTitulo').textContent='Precios · '+estado.grupoPrecio.objetivo.nombre;
    el('PrecioGrupoResumen').textContent=tituloObjetivo(estado.grupoPrecio.objetivo)+' · '+r.tipo_precio;
    abrir('PrecioGrupoDialogo','PrecioGrupoMensaje');await cargarGrupoPrecio();
}
async function cargarGrupoPrecio(){
    const g=estado.grupoPrecio;if(!g||!el('PrecioGrupoDialogo').open)return;
    limpiarListado('PrecioGrupoFilas','PrecioGrupoPaginacion');
    return leer('grupo-precio','precios',{tipo:g.objetivo.tipo,articulo_id:g.objetivo.id,tipo_precio:g.tipo_precio,pagina:estado.paginas.grupoPrecio,limite:25},'PrecioGrupoMensaje',d=>{
        if(estado.grupoPrecio!==g)return;
        mostrarPagina(d,'PrecioGrupoFilas',[
            r=>r.modalidad==='LOTE'?'Mayorista':'Unitario',r=>cantidad(r.cantidad_base)+' '+texto(r.unidad),r=>moneda(r.precio,r.moneda),ivaTexto,
            r=>fechaVisible(r.fecha_inicio)+' — '+fechaVisible(r.fecha_fin),estadoPrecio,
            r=>acciones(boton('Ver',()=>verPrecio(r,g.objetivo)),
                boton('Editar',()=>abrirPrecio(g.objetivo,r),r.moneda!=='COP'||!si(r.activo)||(!si(r.vigente)&&!esFuturo(r))),
                boton('Cerrar vigencia',()=>abrirCierrePrecio(r),!si(r.activo)||!si(r.vigente)),
                boton('Cancelar programado',()=>cancelarPrecio(r),!si(r.activo)||!esFuturo(r)),
                botonEliminar(()=>abrirEliminar('PRECIO',r)))
        ],'grupoPrecio','PrecioGrupoPaginacion',cargarGrupoPrecio);
    });
}
function verPrecio(r,o){
    const dl=el('PrecioDetalleDatos');dl.replaceChildren();
    for(const [k,v] of [['Artículo',tituloObjetivo(o)],['ID',r.id],['Tipo',r.tipo_precio],['Modalidad',r.modalidad],['Cantidad base',cantidad(r.cantidad_base)+' '+texto(r.unidad)],['Precio',moneda(r.precio,r.moneda)],['IVA',ivaTexto(r)],['Desde',fechaVisible(r.fecha_inicio)],['Hasta',fechaVisible(r.fecha_fin)],['Estado',estadoPrecio(r)],['Observación',r.observacion]]){
        const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=texto(v);dl.append(dt,dd);
    }
    abrir('PrecioDetalleDialogo');
}
async function refrescarPrecios(){await Promise.all([cargarPrecios(),cargarGrupoPrecio()]);}
el('PrecioGrupoNuevo').addEventListener('click',()=>{const g=estado.grupoPrecio;if(g)abrirPrecio(g.objetivo,null,g.tipo_precio);});
el('PrecioGrupoDialogo').addEventListener('close',()=>{if(!el('PrecioGrupoDialogo').open){abortar('grupo-precio');estado.grupoPrecio=null;}});
function sincronizarPrecio(){
    const ambos=el('PrecioModalidad').value==='AMBOS';
    const un=el('PrecioModalidad').value==='UNITARIO'||ambos;
    el('PrecioMayoristaCampos').hidden=el('PrecioMayoristaCampos').disabled=!ambos;
    for(const n of ['PrecioMayoristaCantidad','PrecioMayoristaValor'])el(n).required=ambos;
    el('PrecioValorEtiqueta').textContent=un?'Precio por unidad *':'Valor total del lote *';
    if(un) el('PrecioCantidad').value='1.000';
    el('PrecioCantidad').readOnly=un||!!valor(el('PrecioFormulario'),'reemplazar_id');
    const pendiente=el('PrecioIVA').value==='PENDIENTE';
    el('PrecioPorcentajeIVA').disabled=pendiente;
    el('PrecioPorcentajeIVA').required=!pendiente;
    if(pendiente) el('PrecioPorcentajeIVA').value='';
}
function quitarReemplazo(){
    asignar(el('PrecioFormulario'),{reemplazar_id:'',reemplazar_version:''});
    el('PrecioReemplazo').hidden=true;el('PrecioReemplazoTexto').textContent='';
    el('PrecioMoneda').value='COP';
    for(const k of ['tipo_precio','modalidad','moneda']) {const c=campo(el('PrecioFormulario'),k);if(c)c.disabled=false;}
    sincronizarPrecio();
}
function abrirPrecio(o,r=null,tipoPrecio='VENTA'){
    if(!o||estado.bloqueado||estado.ocupados.size)return;
    if(r&&r.moneda!=='COP')return msg('PreciosMensaje','error','Solo se pueden registrar nuevos precios en COP. El precio histórico conserva su moneda original.');
    const f=el('PrecioFormulario');f.reset();quitarReemplazo();
    el('PrecioDialogoTitulo').textContent=r?'Editar precio (nueva vigencia)':'Nuevo precio';
    el('PrecioFormularioObjetivo').textContent=tituloObjetivo(o);
    asignar(f,{tipo:o.tipo,articulo_id:o.id,tipo_precio:r?.tipo_precio??tipoPrecio,modalidad:r?.modalidad??'AMBOS',cantidad_base:r?.cantidad_base??'1.000',
        precio:r?.precio,moneda:'COP',
        configuracion_iva:r?.incluye_iva==null||r?.porcentaje_iva==null?'PENDIENTE':si(r.incluye_iva)?'INCLUIDO':'ADICIONAL',porcentaje_iva:r?.porcentaje_iva,
        fecha_inicio:'',fecha_fin:'',observacion:''});
    if(r){
        asignar(f,{reemplazar_id:r.id,reemplazar_version:r.version});
        el('PrecioReemplazoTexto').textContent='Se reemplazará el precio #'+r.id+' · '+moneda(r.precio,r.moneda)+'. Se conservará su historial.';
        el('PrecioReemplazo').hidden=false;
        for(const k of ['tipo_precio','modalidad','moneda']) campo(f,k).disabled=true;
    }
    sincronizarPrecio();
    if(r)el('PrecioCantidad').readOnly=true;
    abrir('PrecioDialogo','PrecioError');
}
el('PrecioModalidad').addEventListener('change',sincronizarPrecio);
el('PrecioIVA').addEventListener('change',sincronizarPrecio);
el('PrecioReemplazoQuitar').addEventListener('click',quitarReemplazo);
formulario('PrecioFormulario','PrecioError',f=>{
    const iva=valor(f,'configuracion_iva');
    if(valor(f,'moneda')!=='COP')throw new Error('Solo se admiten nuevos precios en COP.');
    if(!['PENDIENTE','INCLUIDO','ADICIONAL'].includes(iva))throw new Error('Configuración de IVA inválida.');
    const inicio=fechaSQL(valor(f,'fecha_inicio')),fin=fechaSQL(valor(f,'fecha_fin'));
    if(inicio&&fin&&fin<=inicio)throw new Error('La fecha final debe ser posterior al inicio.');
    const datos={tipo:valor(f,'tipo'),articulo_id:id(valor(f,'articulo_id')),tipo_precio:valor(f,'tipo_precio'),modalidad:valor(f,'modalidad'),
        cantidad_base:['UNITARIO','AMBOS'].includes(valor(f,'modalidad'))?'1.000':positiva(valor(f,'cantidad_base')),precio:exacto(valor(f,'precio'),2),moneda:valor(f,'moneda'),
        incluye_iva:iva==='PENDIENTE'?null:iva==='INCLUIDO',porcentaje_iva:iva==='PENDIENTE'?null:U.porcentaje(valor(f,'porcentaje_iva').replace(',','.')),
        fecha_inicio:inicio,fecha_fin:fin,observacion:opcional(f,'observacion')};
    if(valor(f,'reemplazar_id'))Object.assign(datos,{reemplazar_id:id(valor(f,'reemplazar_id')),reemplazar_version:version(valor(f,'reemplazar_version'))});
    if(datos.modalidad==='AMBOS'){
        if(datos.reemplazar_id)throw new Error('Edita cada vigencia de forma individual.');
        return {precios:[{...datos,modalidad:'UNITARIO'},{...datos,modalidad:'LOTE',cantidad_base:positiva(valor(f,'mayorista_cantidad')),precio:exacto(valor(f,'mayorista_precio'),2)}]};
    }
    return datos;
},d=>API.post(MODULO,d.precios?'precios/conjunto':'precios',d),async()=>{
    cerrar('PrecioDialogo');msg('Mensaje','exito','Precio registrado con su historial.');await refrescarPrecios();
});
function abrirCierrePrecio(r){
    const f=el('PrecioCerrarFormulario');f.reset();
    asignar(f,{id:r.id,version:r.version,fecha_fin:''});
    el('PrecioCerrarResumen').textContent='Precio #'+r.id+' · '+moneda(r.precio,r.moneda)+' · '+tituloObjetivo(objetivoPrecio(r));
    abrir('PrecioCerrarDialogo','PrecioCerrarError');
}
formulario('PrecioCerrarFormulario','PrecioCerrarError',f=>({n:id(valor(f,'id')),datos:{version:version(valor(f,'version')),fecha_fin:fechaSQL(valor(f,'fecha_fin'))}}),
    x=>API.patch(MODULO,'precios/'+x.n+'/cerrar',x.datos),async()=>{
        cerrar('PrecioCerrarDialogo');msg('Mensaje','exito','Vigencia actualizada.');await refrescarPrecios();
    });
function cancelarPrecio(r){
    if(estado.ocupados.size||!UI.confirmar('¿Cancelar el precio programado #'+r.id+'? Se conservará el historial.'))return;
    escribir(el('PrecioGrupoDialogo').open?el('PrecioGrupoDialogo'):el('PanelPrecios'),el('PrecioGrupoDialogo').open?'PrecioGrupoMensaje':'PreciosMensaje',()=>API.patch(MODULO,'precios/'+id(r.id)+'/cancelar',{version:version(r.version)}),async()=>{msg('Mensaje','exito','Precio programado cancelado.');await refrescarPrecios();});
}

function elegirImagenes(o){
    if(estado.bloqueado||estado.ocupados.size)return;
    estado.imagenObjetivo=o;
    el('ImagenesLista').replaceChildren();cargarImagenes();
}
async function cargarImagenes(){
    const o=estado.imagenObjetivo;if(!o)return;
    el('ImagenesLista').replaceChildren();
    el('ImagenesObjetivo').textContent=tituloObjetivo(o);
    el('ImagenesEnArticulo').hidden=o.tipo!=='VARIANTE';
    return leer('imagenes','imagenes',{tipo:o.tipo,articulo_id:o.id},'ImagenesMensaje',d=>{
        if(claveObjetivo(o)!==claveObjetivo(estado.imagenObjetivo))return;
        if(!Array.isArray(d))throw new Error('Listado de imágenes inválido.');
        const frag=document.createDocumentFragment();
        for(const r of d){
            const tarjeta=document.createElement('article');tarjeta.className='catalogo-imagen';
            const titulo=document.createElement('strong');titulo.textContent=texto(r.texto_alt,'Imagen #'+r.id);
            const meta=document.createElement('p');meta.textContent=texto(r.proveedor)+' · Orden '+r.orden+(si(r.principal)?' · Principal':'');
            tarjeta.append(imagen(r.url,r.texto_alt||o.nombre),titulo,meta,etiquetaEstado(r.activo),
                acciones(boton('Editar',()=>abrirEditarImagen(o,r)),boton('Reemplazar',()=>abrirImagen(o,r),!si(r.activo)),
                    boton('Desactivar',()=>desactivarImagen(o,r),!si(r.activo))));
            frag.append(tarjeta);
        }
        if(!d.length){const p=document.createElement('p');p.textContent='No hay imágenes registradas.';frag.append(p);}
        el('ImagenesLista').replaceChildren(frag);
    });
}
function liberarPreview(){
    if(estado.previewURL) URL.revokeObjectURL(estado.previewURL);
    estado.previewURL=null;
    el('ImagenPreview')?.removeAttribute('src');
    if(el('ImagenPrevisualizacion'))el('ImagenPrevisualizacion').hidden=true;
}
function archivoImagen(f){
    const a=campo(f,'archivo')?.files?.[0];
    if(!a||a.size<=0||a.size>5*1024*1024||!['image/jpeg','image/png','image/webp'].includes(a.type))throw new Error('Selecciona una imagen JPEG, PNG o WebP de hasta 5 MB.');
    return a;
}
el('ImagenArchivo').addEventListener('change',()=>{
    liberarPreview();limpiar('ImagenError');
    if(!el('ImagenArchivo').files.length)return;
    try{
        const a=archivoImagen(el('ImagenFormulario'));
        estado.previewURL=URL.createObjectURL(a);el('ImagenPreview').src=estado.previewURL;el('ImagenPrevisualizacion').hidden=false;
    }catch(e){msg('ImagenError','error',detalleError(e));}
});
el('ImagenDialogo').addEventListener('close',()=>{if(!el('ImagenDialogo').open)liberarPreview();});
function abrirImagen(o,r=null){
    if(!o||estado.ocupados.size)return;
    liberarPreview();const f=el('ImagenFormulario');f.reset();
    el('ImagenDialogoTitulo').textContent=r?'Reemplazar imagen':'Nueva imagen';
    el('ImagenFormularioObjetivo').textContent=tituloObjetivo(o);
    asignar(f,{tipo:o.tipo,articulo_id:o.id,reemplazar_id:r?.id,texto_alt:r?.texto_alt??'',orden:r?.orden??0,principal:r?.principal??false});
    abrir('ImagenDialogo','ImagenError');
}
function ordenImagen(f){
    const v=Number(valor(f,'orden'));
    if(!Number.isInteger(v)||v<0||v>100000)throw new Error('Orden de imagen inválido (0 a 100000).');
    return v;
}
formulario('ImagenFormulario','ImagenError',f=>{
    const fd=new FormData();
    fd.append('archivo',archivoImagen(f));
    fd.append('tipo',valor(f,'tipo'));fd.append('articulo_id',String(id(valor(f,'articulo_id'))));
    fd.append('texto_alt',valor(f,'texto_alt'));fd.append('orden',String(ordenImagen(f)));
    fd.append('principal',check(f,'principal')?'true':'false');
    if(valor(f,'reemplazar_id'))fd.append('reemplazar_id',String(id(valor(f,'reemplazar_id'))));
    return fd;
},d=>API.subir(MODULO,'imagenes',d),async()=>{
    cerrar('ImagenDialogo');msg('Mensaje','exito','Imagen guardada correctamente.');await Promise.all([cargarImagenes(),cargarArticulos()]);
});
function abrirEditarImagen(o,r){
    if(estado.bloqueado||estado.ocupados.size)return;
    const f=el('ImagenEditarFormulario');f.reset();
    asignar(f,{id:r.id,tipo:o.tipo,articulo_id:o.id,texto_alt:r.texto_alt,orden:r.orden,principal:r.principal,activo:r.activo});
    const p=campo(f,'principal');p.disabled=!check(f,'activo');
    abrir('ImagenEditarDialogo','ImagenEditarError');
}
campo(el('ImagenEditarFormulario'),'activo').addEventListener('change',()=>{
    const f=el('ImagenEditarFormulario'),p=campo(f,'principal');if(!check(f,'activo'))p.checked=false;p.disabled=!check(f,'activo');
});
formulario('ImagenEditarFormulario','ImagenEditarError',f=>({n:id(valor(f,'id')),datos:{tipo:valor(f,'tipo'),articulo_id:id(valor(f,'articulo_id')),
    texto_alt:valor(f,'texto_alt'),orden:ordenImagen(f),principal:check(f,'principal')&&check(f,'activo'),activo:check(f,'activo')}}),
    x=>API.patch(MODULO,'imagenes/'+x.n,x.datos),async()=>{
        cerrar('ImagenEditarDialogo');msg('Mensaje','exito','Imagen actualizada.');await Promise.all([cargarImagenes(),cargarArticulos()]);
    });
function desactivarImagen(o,r){
    if(!UI.confirmar('¿Desactivar la imagen #'+r.id+'? Se conservará su registro.'))return;
    escribir(el('ImagenesLista'),'ImagenesMensaje',()=>API.patch(MODULO,'imagenes/'+id(r.id),{tipo:o.tipo,articulo_id:o.id,activo:false,principal:false}),async()=>{msg('Mensaje','exito','Imagen desactivada.');await Promise.all([cargarImagenes(),cargarArticulos()]);});
}

// Selector reutilizable: precios y elección explícita de registros Excel.
async function abrirSelector({tipo=null,titulo='Seleccionar artículo',elegir}){
    if(estado.ocupados.size)return;
    const f=el('SelectorFormulario');f.reset();
    estado.selector={tipo,elegir};estado.paginas.selector=1;
    el('SelectorTitulo').textContent=titulo;
    el('SelectorTipo').disabled=!!tipo;el('SelectorTipo').value=tipo??(RUTAS[estado.vista]?estado.vista:'PRODUCTO');
    el('SelectorFilas').replaceChildren();el('SelectorPaginacion').replaceChildren();
    abrir('SelectorDialogo','SelectorMensaje');await cargarSelector();
}
async function cargarSelector(){
    const s=estado.selector;if(!s)return;
    const tipo=s.tipo||el('SelectorTipo').value;
    if(!RUTAS[tipo])return;
    limpiarListado('SelectorFilas','SelectorPaginacion');
    return leer('selector',RUTAS[tipo],{buscar:el('SelectorBuscar').value.trim(),pagina:estado.paginas.selector,limite:25},'SelectorMensaje',d=>{
        if(estado.selector!==s)return;
        mostrarPagina(d,'SelectorFilas',['id',r=>texto(r.codigo),'nombre',r=>texto(r.unidad),r=>etiquetaEstado(r.activo),
            r=>boton('Seleccionar',()=>{
                if(estado.selector!==s)return;
                cerrar('SelectorDialogo');s.elegir(tipo,r);
            })],'selector','SelectorPaginacion',cargarSelector);
    });
}
el('SelectorFormulario').addEventListener('submit',e=>{e.preventDefault();estado.paginas.selector=1;cargarSelector();});
el('SelectorTipo').addEventListener('change',()=>{estado.paginas.selector=1;cargarSelector();});
el('SelectorDialogo').addEventListener('close',()=>{
    if(el('SelectorDialogo').open)return;
    abortar('selector');estado.selector=null;
    el('SelectorFilas').replaceChildren();el('SelectorPaginacion').replaceChildren();
});

function limpiarExcel({archivo=false}={}){
    estado.excel=null;
    el('ExcelRevision').hidden=true;
    el('ExcelConfirmar').disabled=true;
    el('ExcelConfirmarAdvertencias').checked=false;
    el('ExcelAceptarAdvertencias').hidden=true;
    el('ExcelFilas').replaceChildren();
    for(const n of ['ExcelErroresLista','ExcelAdvertenciasLista','ExcelResumen'])el(n).replaceChildren();
    el('ExcelErrores').hidden=el('ExcelAdvertencias').hidden=true;
    if(archivo)el('ExcelArchivo').value='';
    limpiar('ExcelMensaje');
}
function archivoExcel(){
    const archivo=el('ExcelArchivo').files?.[0],tipo=el('ExcelTipo').value;
    if(!RUTAS[tipo])throw new Error('Selecciona un tipo de catálogo.');
    if(!archivo||archivo.size<=0||archivo.size>5*1024*1024||!/\.xlsx$/i.test(archivo.name))throw new Error('Selecciona un archivo .xlsx de hasta 5 MB.');
    return {archivo,tipo};
}
function mostrarIncidencias(nombre,incidencias){
    const cont=el(nombre),lista=el(nombre+'Lista');lista.replaceChildren();
    for(const i of incidencias){
        const n=document.createElement(lista.matches('ul,ol')?'li':'p');
        n.textContent='Fila '+texto(i.fila)+': '+texto(i.mensaje);
        lista.append(n);
    }
    cont.hidden=!incidencias.length;
}
function sincronizarConfirmacionExcel(){
    const x=estado.excel;
    const valido=!!x && !x.errores.length && x.filas.length>0 && x.filas.some(r=>['CREAR','ACTUALIZAR'].includes(x.acciones.get(r.fila)?.tipo)) &&
        (!x.advertencias.length||el('ExcelConfirmarAdvertencias').checked) &&
        x.filas.every(r=>{
            const a=x.acciones.get(r.fila);
            if(!a?.tipo)return false;
            if(a.tipo==='OMITIR')return true;
            const unidad=a.unidad||(a.tipo==='ACTUALIZAR'?a.registro?.unidad:null);
            const autorizada=!!unidad&&(estado.opciones?.unidades||[]).includes(unidad);
            if(a.tipo==='ACTUALIZAR')return !!a.registro && (autorizada||unidad===a.registro.unidad&&!!unidad);
            if(a.tipo==='CREAR')return autorizada;
            return false;
        }) && new Set(x.filas.filter(r=>x.acciones.get(r.fila)?.tipo==='ACTUALIZAR').map(r=>x.acciones.get(r.fila).registro.id)).size === x.filas.filter(r=>x.acciones.get(r.fila)?.tipo==='ACTUALIZAR').length;
    el('ExcelConfirmar').disabled=!valido||estado.ocupados.size>0;
    return valido;
}
function renderExcel(){
    const x=estado.excel;if(!x)return;
    const fragmento=document.createDocumentFragment();
    for(const r of x.filas){
        const a=x.acciones.get(r.fila);
        const tr=document.createElement('tr');
        const celdas=Array.from({length:8},()=>document.createElement('td'));
        celdas[0].textContent=String(r.fila);celdas[1].textContent=texto(r.datos.codigo);celdas[2].textContent=texto(r.datos.nombre);
        celdas[3].textContent=[r.datos.tipo_material,r.datos.proceso,r.datos.color,r.datos.referencia].filter(Boolean).join(' · ')||texto(r.datos.descripcion);
        const u=document.createElement('select');u.setAttribute('aria-label','Unidad fila '+r.fila);
        const lista=(estado.opciones?.unidades||[]).map(v=>({id:v,nombre:v}));
        if(a.registro?.unidad&&!lista.some(v=>v.id===a.registro.unidad))lista.push({id:a.registro.unidad,nombre:a.registro.unidad+' (unidad actual)'});
        if(r.datos.unidad && !lista.some(v=>v.id===r.datos.unidad)) lista.push({id:r.datos.unidad,nombre:r.datos.unidad+' (revisar unidad de origen)'});
        UI.opciones(u,lista,{inicial:a.registro?.unidad?'Conservar unidad '+a.registro.unidad:'Seleccione unidad',seleccionado:a.unidad??''});
        u.disabled=a.tipo==='OMITIR';
        u.addEventListener('change',()=>{a.unidad=u.value;sincronizarConfirmacionExcel();});celdas[4].append(u);
        const accion=document.createElement('select');accion.setAttribute('aria-label','Acción fila '+r.fila);
        accion.append(new Option('Seleccione acción',''),new Option('Crear','CREAR'),new Option('Actualizar','ACTUALIZAR'),new Option('Omitir','OMITIR'));
        accion.value=a.tipo;
        accion.addEventListener('change',()=>{a.tipo=accion.value;a.registro=null;a.confirmar_codigo_repetido=false;renderExcel();});
        celdas[5].append(accion);
        if(a.tipo==='ACTUALIZAR'){
            const s=document.createElement('span');s.textContent=a.registro?'#'+a.registro.id+' · '+a.registro.nombre:'Sin registro seleccionado';
            celdas[6].append(s,boton('Elegir',()=>abrirSelector({tipo:x.tipo,titulo:'Elegir registro para fila '+r.fila,elegir:(_tipo,reg)=>{
                if(estado.excel!==x)return;
                if([...x.acciones.values()].some(otra=>otra!==a&&otra.tipo==='ACTUALIZAR'&&otra.registro?.id===reg.id)){
                    msg('ExcelMensaje','error','El registro #'+reg.id+' ya se seleccionó en otra fila.');return;
                }
                a.registro={id:id(reg.id),version:version(reg.version),nombre:reg.nombre,unidad:reg.unidad};
                renderExcel();
            }})));
        }else celdas[6].textContent='—';
        if(a.tipo==='CREAR'&&r.datos.codigo){
            const l=document.createElement('label'),c=document.createElement('input');c.type='checkbox';c.checked=a.confirmar_codigo_repetido;
            c.addEventListener('change',()=>{a.confirmar_codigo_repetido=c.checked;});
            l.append(c,document.createTextNode(' Permitir código repetido'));celdas[7].append(l);
        }else celdas[7].textContent='—';
        tr.append(...celdas);fragmento.append(tr);
    }
    el('ExcelFilas').replaceChildren(fragmento);sincronizarConfirmacionExcel();
}
function aplicarPrevisualizacion(d,entrada){
    if(d?.tipo!==entrada.tipo||!Array.isArray(d.filas)||d.filas.length>5000||!Array.isArray(d.errores)||!Array.isArray(d.advertencias)||!/^[0-9a-f]{64}$/.test(d.sha256??''))
        throw new Error('Previsualización inválida.');
    const acciones=new Map();
    for(const r of d.filas){
        if(!Number.isSafeInteger(r.fila)||r.fila<2||!r.datos||acciones.has(r.fila))throw new Error('Fila de importación inválida.');
        acciones.set(r.fila,{tipo:'',registro:null,unidad:r.datos.unidad??'',confirmar_codigo_repetido:false});
    }
    estado.excel={...d,...entrada,acciones};
    el('ExcelResumen').textContent=d.filas.length+' filas · '+d.errores.length+' errores · '+d.advertencias.length+' advertencias · Hoja: '+texto(d.hoja);
    mostrarIncidencias('ExcelErrores',d.errores);mostrarIncidencias('ExcelAdvertencias',d.advertencias);
    el('ExcelAceptarAdvertencias').hidden=!d.advertencias.length;
    el('ExcelConfirmarAdvertencias').checked=false;
    el('ExcelRevision').hidden=false;
    renderExcel();
    if(d.errores.length)msg('ExcelMensaje','advertencia','Corrige los errores del archivo y vuelve a previsualizarlo.');
    else msg('ExcelMensaje','exito','Archivo revisado. Selecciona una acción para cada fila; aún no se ha guardado nada.');
}
el('ExcelFormulario').addEventListener('submit',e=>{
    e.preventDefault();
    if(estado.ocupados.size||estado.bloqueado)return;
    let entrada;
    try{entrada=archivoExcel();}
    catch(err){msg('ExcelMensaje','error',detalleError(err));return;}
    limpiarExcel();
    const fd=new FormData();fd.append('archivo',entrada.archivo);fd.append('tipo',entrada.tipo);
    let d;
    escribir(el('PanelExcel'),'ExcelMensaje',async()=>{const r=await API.subir(MODULO,'excel/previsualizar',fd);d=r.datos;},()=>{
        if(el('ExcelArchivo').files?.[0]!==entrada.archivo||el('ExcelTipo').value!==entrada.tipo)return;
        try{aplicarPrevisualizacion(d,entrada);}catch(e){limpiarExcel();msg('ExcelMensaje','error',detalleError(e));}
    },{mutacion:false});
});
for(const n of ['ExcelTipo','ExcelArchivo'])el(n).addEventListener('change',()=>limpiarExcel());
el('ExcelLimpiar').addEventListener('click',()=>limpiarExcel({archivo:true}));
el('ExcelConfirmarAdvertencias').addEventListener('change',sincronizarConfirmacionExcel);
function marcarExcel(tipo){
    const x=estado.excel;if(!x||estado.ocupados.size)return;
    if(!UI.confirmar(tipo==='CREAR'?'¿Marcar todas las filas para crear registros nuevos? Los códigos existentes requerirán confirmación individual.':'¿Marcar todas las filas para omitirlas?'))return;
    for(const a of x.acciones.values()){a.tipo=tipo;a.registro=null;a.confirmar_codigo_repetido=false;}
    renderExcel();
}
el('ExcelMarcarCrear').addEventListener('click',()=>marcarExcel('CREAR'));
el('ExcelMarcarOmitir').addEventListener('click',()=>marcarExcel('OMITIR'));
el('ExcelConfirmar').addEventListener('click',()=>{
    const x=estado.excel;
    if(!x||!sincronizarConfirmacionExcel()||estado.ocupados.size)return;
    const acciones={};let crear=0,actualizar=0,omitir=0;
    try {
        const actual=archivoExcel();
        if(actual.archivo!==x.archivo||actual.tipo!==x.tipo)throw new Error('El archivo o el tipo cambió. Repite la previsualización.');
        for(const r of x.filas){
            const a=x.acciones.get(r.fila),d={tipo:a.tipo};
            if(a.tipo==='OMITIR'){omitir++;}
            else {
                // No inventar precios ni unidades. Una unidad de origen que no esté
                // autorizada debe corregirse en la elección o en el Excel.
                const unidad=a.unidad||(a.tipo==='ACTUALIZAR'?a.registro?.unidad:null);
                if(!unidad)throw new Error('Falta unidad en fila '+r.fila+'.');
                d.unidad=unidad;
                if(a.tipo==='ACTUALIZAR'){actualizar++;d.id=id(a.registro.id);d.version=version(a.registro.version);}
                else{crear++;d.confirmar_codigo_repetido=a.confirmar_codigo_repetido===true;}
            }
            acciones[r.fila]=d;
        }
        if(!crear&&!actualizar)throw new Error('Selecciona al menos una fila para crear o actualizar.');
    }catch(e){msg('ExcelMensaje','error',detalleError(e));return;}
    if(!UI.confirmar('¿Confirmar importación? '+crear+' nuevos, '+actualizar+' actualizaciones y '+omitir+' omitidos. No se importarán precios.'))return;
    const fd=new FormData();fd.append('archivo',x.archivo);fd.append('tipo',x.tipo);fd.append('sha256',x.sha256);
    fd.append('confirmar_advertencias',el('ExcelConfirmarAdvertencias').checked?'true':'false');
    fd.append('acciones',JSON.stringify(acciones));
    let resultado;
    escribir(el('PanelExcel'),'ExcelMensaje',async()=>{const r=await API.subir(MODULO,'excel/importar',fd,{timeout:180000});resultado=r.datos;},()=>{
        limpiarExcel({archivo:true});
        const resumen=['creados','actualizados','omitidos'].every(k=>/^\d+$/.test(String(resultado?.[k]??'')));
        msg('ExcelMensaje','exito',resumen?'Importación confirmada. Creados: '+resultado.creados+' · Actualizados: '+resultado.actualizados+' · Omitidos: '+resultado.omitidos+'.':'Importación confirmada. Consulta el catálogo para verificar los registros.');
    });
});
el('ExcelExportar').addEventListener('click',()=>{
    escribir(el('ExcelExportar'),'ExcelMensaje',()=>API.descargar(MODULO,'excel/exportar',{},'catalogo-comercial.xlsx',{timeout:120000}),
        ()=>msg('ExcelMensaje','exito','Archivo Excel generado.'),{mutacion:false});
});

// Confirmación de eliminación definitiva y consulta de categorías.
function botonEliminar(fn){
    const b=boton('Eliminar',fn);b.classList.add('catalogo-peligro');return b;
}
function abrirEliminar(tipo,r){
    if(estado.bloqueado||estado.ocupados.size)return;
    estado.eliminacion={tipo,registro:r};
    const f=el('EliminarFormulario');f.reset();el('EliminarPassword').type='password';
    el('EliminarMostrar').textContent='Mostrar';el('EliminarMostrar').setAttribute('aria-pressed','false');
    const nombre=tipo==='PRECIO'?'Precio #'+r.id+' · '+moneda(r.precio,r.moneda):texto(r.nombre);
    el('EliminarTitulo').textContent='Eliminar '+(tipo==='CATEGORIA'?'categoría':tipo==='PRECIO'?'precio':etiqueta(tipo).toLowerCase());
    el('EliminarResumen').textContent=nombre;
    el('EliminarAdvertencia').textContent=tipo==='PRECIO'?'Esta acción es irreversible. Los precios asociados a pedidos o cotizaciones están protegidos.':tipo==='CATEGORIA'?'Esta acción es irreversible. Si contiene artículos, debes reasignarlos.':'Esta acción es irreversible. El artículo y sus referencias de catálogo sin uso se eliminarán. El historial comercial e inventarios están protegidos.';
    el('EliminarDestinoCampos').hidden=tipo!=='CATEGORIA';el('EliminarDestino').disabled=tipo!=='CATEGORIA';
    UI.opciones(el('EliminarDestino'),(estado.opciones?.categorias||[]).filter(c=>Number(c.id)!==Number(r.id)),{inicial:'Sin reasignar (solo categoría vacía)',seleccionado:''});
    abrir('EliminarDialogo','EliminarError');
}
el('EliminarMostrar').addEventListener('click',()=>{
    const p=el('EliminarPassword');const visible=p.type==='password';p.type=visible?'text':'password';
    el('EliminarMostrar').textContent=visible?'Ocultar':'Mostrar';el('EliminarMostrar').setAttribute('aria-pressed',String(visible));
});
el('EliminarDialogo').addEventListener('close',()=>{
    if(!el('EliminarDialogo').open){el('EliminarFormulario').reset();el('EliminarPassword').type='password';estado.eliminacion=null;}
});
formulario('EliminarFormulario','EliminarError',f=>{
    const x=estado.eliminacion;if(!x)throw new Error('Selecciona un registro.');
    const password=campo(f,'password').value;
    if(!password||new TextEncoder().encode(password).length>72)throw new Error('Introduce una contraseña válida.');
    const datos={version:version(x.registro.version),password};
    if(x.tipo==='CATEGORIA')datos.categoria_destino_id=valor(f,'categoria_destino_id')?id(valor(f,'categoria_destino_id')):null;
    campo(f,'password').value='';
    return {...x,datos};
},async x=>{
    const ruta=x.tipo==='CATEGORIA'?'categorias':x.tipo==='PRECIO'?'precios':RUTAS[x.tipo];
    try {x.resultado=await API.eliminar(MODULO,ruta+'/'+id(x.registro.id),x.datos);}
    finally {x.datos.password='';}
},async x=>{
    cerrar('EliminarDialogo');
    if(x.tipo==='CATEGORIA'){
        if(el('CategoriaContenidoDialogo').open)cerrar('CategoriaContenidoDialogo');
        await Promise.all([opciones(),cargarCategorias()]);
    }else if(x.tipo==='PRECIO')await refrescarPrecios();
    else {
        if(estado.articulo?.tipo===x.tipo&&estado.articulo.id===Number(x.registro.id))cerrarFicha();
        if(estado.precioObjetivo)cambiarObjetivoPrecio(null);
        await cargarArticulos();
    }
    const pendientes=Number(x.resultado?.datos?.limpieza?.pendientes??0);
    msg('Mensaje',pendientes?'advertencia':'exito',x.resultado?.mensaje||'Registro eliminado definitivamente.');
});
async function abrirContenidoCategoria(r){
    estado.categoriaContenido=id(r.id);estado.paginas.categoriaContenido=1;
    el('CategoriaContenidoTitulo').textContent='Categoría · '+texto(r.nombre);
    el('CategoriaContenidoResumen').replaceChildren();
    abrir('CategoriaContenidoDialogo','CategoriaContenidoMensaje');await cargarContenidoCategoria();
}
async function cargarContenidoCategoria(){
    const n=estado.categoriaContenido;if(!n||!el('CategoriaContenidoDialogo').open)return;
    limpiarListado('CategoriaContenidoFilas','CategoriaContenidoPaginacion');
    return leer('contenido-categoria','categorias/'+n+'/contenido',{pagina:estado.paginas.categoriaContenido,limite:25},'CategoriaContenidoMensaje',d=>{
        if(estado.categoriaContenido!==n)return;
        const resumen=el('CategoriaContenidoResumen');resumen.replaceChildren();
        for(const tipo of ['PRODUCTO','MATERIAL']){
            const x=d.resumen[tipo];const caja=document.createElement('article');caja.className='catalogo-contenido-kpi';
            const a=document.createElement('span'),b=document.createElement('strong'),c=document.createElement('small');
            a.textContent=tipo==='PRODUCTO'?'Productos':'Materiales';b.textContent=String(x.total);c.textContent=x.activos+' activos · '+x.inactivos+' inactivos · '+x.visibles+' visibles';
            caja.append(a,b,c);resumen.append(caja);
        }
        mostrarPagina(d,'CategoriaContenidoFilas',[r=>imagen(r.imagen,r.nombre),'nombre',r=>etiqueta(r.tipo),'unidad',r=>etiquetaEstado(r.activo),
            r=>boton('Ver',()=>{cerrar('CategoriaContenidoDialogo');cambiarVista(r.tipo);abrirFicha(r.tipo,r.id);})],
            'categoriaContenido','CategoriaContenidoPaginacion',cargarContenidoCategoria);
    });
}
el('CategoriaContenidoDialogo').addEventListener('close',()=>{if(!el('CategoriaContenidoDialogo').open){abortar('contenido-categoria');estado.categoriaContenido=null;}});

// Navegación, filtros y carga inicial.
function limpiarListado(cuerpo,paginador,total){
    el(cuerpo).replaceChildren();el(paginador).replaceChildren();
    if(total)el(total).textContent='—';
}
function cambiarVista(vista){
    if(estado.bloqueado||estado.ocupados.size||!VISTAS.includes(vista))return;
    const anterior=estado.vista;
    for(const k of ['articulos','categorias','precios','editar-categoria','editar-foto'])abortar(k);
    estado.edicionFotoTurno=null;
    if(anterior!==vista&&RUTAS[anterior])cerrarFicha();
    estado.vista=vista;
    el('PanelArticulos').hidden=!RUTAS[vista];
    el('PanelCategorias').hidden=vista!=='CATEGORIAS';
    el('PanelPrecios').hidden=vista!=='PRECIOS';
    el('PanelExcel').hidden=vista!=='EXCEL';
    for(const b of el('Navegacion').querySelectorAll('[data-vista]')){
        const activo=b.dataset.vista===vista;b.setAttribute('aria-pressed',String(activo));b.classList.toggle('activo',activo);
    }
    if(RUTAS[vista]){
        if(anterior!==vista){el('ArticulosFiltros').reset();estado.paginas.articulos=1;}
        filtrosCategoria();el('ArticulosTitulo').textContent=vista==='PRODUCTO'?'Productos':'Materiales';
        rotularBoton(el('ArticuloNuevo'),vista==='PRODUCTO'?'Nuevo producto':'Nuevo material','fa-plus');
        el('ArticulosFilas').replaceChildren();el('ArticulosPaginacion').replaceChildren();
        cargarArticulos();
    }else if(vista==='CATEGORIAS')cargarCategorias();
    else if(vista==='PRECIOS')cargarPrecios();
}
function filtro(form,limpiarBtn,clave,recargar,extra){
    const f=el(form);
    f.addEventListener('submit',e=>{e.preventDefault();if(estado.bloqueado||estado.ocupados.size)return;estado.paginas[clave]=1;extra?.();recargar();});
    el(limpiarBtn).addEventListener('click',()=>{if(estado.bloqueado||estado.ocupados.size)return;f.reset();estado.paginas[clave]=1;extra?.();recargar();});
}
filtro('ArticulosFiltros','ArticuloLimpiar','articulos',cargarArticulos,cerrarFicha);
filtro('CategoriasFiltros','CategoriaLimpiar','categorias',cargarCategorias);
filtro('PreciosFiltros','PrecioLimpiar','precios',cargarPrecios);
el('Navegacion').addEventListener('click',e=>{
    const b=e.target.closest('[data-vista]');if(b&&el('Navegacion').contains(b))cambiarVista(b.dataset.vista);
});
el('ArticuloNuevo').addEventListener('click',()=>abrirArticulo(estado.vista));
el('CategoriaNueva').addEventListener('click',()=>abrirCategoria());
el('FichaCerrar').addEventListener('click',()=>{if(!estado.ocupados.size)cerrarFicha();});
el('FichaEditar').addEventListener('click',()=>{const o=estado.articulo;if(o)editarArticulo(o.tipo,o.id);});
el('FichaPrecios').addEventListener('click',()=>{if(estado.articulo)irPrecios(estado.articulo);});
el('VarianteNueva').addEventListener('click',()=>abrirVariante());
el('ImagenNueva').addEventListener('click',()=>abrirImagen(estado.imagenObjetivo));
el('ImagenesEnArticulo').addEventListener('click',()=>{if(estado.articulo)elegirImagenes(estado.articulo);});
el('PrecioNuevo').addEventListener('click',()=>{
    if(estado.precioObjetivo)return abrirPrecio(estado.precioObjetivo);
    abrirSelector({tipo:null,titulo:'Selecciona el artículo para registrar precios',elegir:(tipo,r)=>{const o=objetivo(tipo,r);cambiarObjetivoPrecio(o);cargarPrecios();abrirPrecio(o);}});
});
el('PrecioSeleccionar').addEventListener('click',()=>abrirSelector({tipo:null,titulo:'Seleccionar artículo para precios',elegir:(tipo,r)=>{cambiarObjetivoPrecio(objetivo(tipo,r));cargarPrecios();}}));
el('PrecioQuitarObjetivo').addEventListener('click',()=>{if(estado.bloqueado||estado.ocupados.size)return;cambiarObjetivoPrecio(null);cargarPrecios();});
for(const b of document.querySelectorAll('[data-catalogo-cerrar]')){
    b.addEventListener('click',()=>{
        if(estado.ocupados.size)return;
        const d=b.closest('dialog');if(d)UI.cerrarModal(d);
    });
}
for(const d of document.querySelectorAll('dialog')){
    d.addEventListener('cancel',e=>{if(estado.ocupados.size)e.preventDefault();});
}
async function actualizar(){
    if(estado.ocupados.size||estado.actualizando)return;
    estado.actualizando=true;
    estado.bloqueado=false;estado.generacion++;abortarTodo();
    el('Actualizar').disabled=true;el('Contenido').hidden=true;
    msg('Mensaje','info','Cargando catálogo comercial…');
    try{
        if(!await opciones()){
            if(!estado.bloqueado)msg('Mensaje','error','No fue posible cargar las opciones del catálogo. Intenta actualizar.');
            return;
        }
        el('Contenido').hidden=false;
        if(!estado.opciones.unidades.length)msg('Mensaje','advertencia','No hay unidades de medida configuradas. Antes de crear artículos, configura sus unidades.');
        else if(estado.revisionPendiente)msg('Mensaje','advertencia','Verifica si la operación anterior quedó registrada antes de volver a crear o modificar datos.');
        else limpiar('Mensaje');
        const ficha=estado.articulo;
        cambiarVista(estado.vista);
        if(ficha&&RUTAS[estado.vista]&&ficha.tipo===estado.vista)await abrirFicha(ficha.tipo,ficha.id);
    }finally{estado.actualizando=false;el('Actualizar').disabled=false;}
}
el('Actualizar').addEventListener('click',actualizar);
window.addEventListener('pagehide',()=>{estado.generacion++;abortarTodo();liberarPreview();});
window.addEventListener('pageshow',e=>{if(e.persisted){for(const d of document.querySelectorAll('dialog[open]'))d.close();cerrarFicha();limpiarExcel();actualizar();}});
cambiarObjetivoPrecio(null);
actualizar();

})();