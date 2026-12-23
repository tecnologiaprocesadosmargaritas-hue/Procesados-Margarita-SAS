'use strict';
// PROCESADOS MARGARITA S.A.S. | Gestión Comercial — Administración.
// El backend conserva la autoridad sobre permisos, vigencias, referencias,
// auditoría y estados. No se guardan tokens ni datos privados en localStorage.
(() => {
const A=window.ComercialAPI,U=window.ComercialUtils,UI=window.ComercialUI;
const MODULO='administracion';
const $=s=>document.getElementById('adm'+s);
if(!A||!U||!UI||typeof A.get!=='function'||typeof A.post!=='function'||typeof A.put!=='function'||typeof UI.tabla!=='function'){
    const m=$('Mensaje');if(m){m.hidden=false;m.textContent='No se cargaron los componentes de Administración comercial. Actualiza la página.';}
    return;
}
const tabs=['Resumen','Configuraciones','Tarifas','Notificaciones','Verificaciones','Autorizaciones','Historial'];
const modalidades=['PORCENTAJE','POR_MIL'];
const conceptos={IVA:'SUMA',RETEFUENTE:'RESTA',RETEICA:'RESTA'};
const activo=v=>v===true||v===1||v==='1';
const inactivo=v=>v===false||v===0||v==='0';
const igual=(a,b)=>String(a)===String(b);
const estado=v=>v==null?'—':String(v).replaceAll('_',' ');
const texto=v=>v==null||v===''?'—':String(v);
const esToken=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const idValido=v=>['number','string'].includes(typeof v)&&/^[1-9]\d{0,9}$/.test(String(v))&&Number(v)<=2147483647;
const num=v=>v!=null&&/^\d+$/.test(String(v))?String(v).replace(/\B(?=(\d{3})+(?!\d))/g,'.'):'—';
const moneda=v=>{try{return v==null?'—':U.moneda(v);}catch{return 'Monto no disponible';}};
const error=e=>typeof A.ErrorAPI==='function'&&e instanceof A.ErrorAPI?e.message:'No fue posible completar la operación.';
const msg=(id,t,k='info')=>UI.mensaje($(id),t,k);
const clear=id=>UI.limpiarMensaje($(id));
const set=(id,v)=>{$(id).textContent=texto(v);};
const formData=f=>Object.fromEntries([...new FormData(f)].filter(([,v])=>v!==''));
const rango=q=>(!q.desde||fechaValida(q.desde))&&(!q.hasta||fechaValida(q.hasta))&&(!q.desde||!q.hasta||q.desde<=q.hasta);
function exigir(c,m='Respuesta administrativa incompleta.'){if(!c)throw new Error(m);}
function fecha(v){
if(v==null||v==='')return '—';
const m=/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(String(v));
// DATETIME SQL: el backend consulta la sesión local de MySQL.
if(m)return m[3]+'/'+m[2]+'/'+m[1]+(m[4]?' '+m[4]+':'+m[5]+':'+m[6]:'');
try{return U.formatoFechaHora(v);}catch{return 'Fecha no disponible';}
}
function fechaValida(v){try{return typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number(v.slice(0,4))>=1000&&U.fecha(v)===v;}catch{return false;}}
function tasaExacta(v){
    if(typeof v!=='string'&&!Number.isSafeInteger(v))throw new Error('Usa una tarifa decimal exacta.');
    const s=String(v).trim();
    if(!/^\d{1,3}(?:\.\d{1,6})?$/.test(s))throw new Error('Tarifa inválida: máximo tres enteros y seis decimales.');
    const [a,b='']=s.split('.');
    return a.replace(/^0+(?=\d)/,'')+'.'+b.padEnd(6,'0');
}
function tasa(v){
try{
const [a,b='']=tasaExacta(v).split('.');
return a.replace(/\B(?=(\d{3})+(?!\d))/g,'.')+(b.replace(/0+$/,'')?','+b.replace(/0+$/,''):'');
}catch{return '—';}
}
function etiquetaTasa(r){return tasa(r.tarifa)+(r.escala==='POR_MIL'?' ‰':r.escala==='PORCENTAJE'?' %':'');}
function badge(v){
const span=document.createElement('span');
const mapa={ACTIVO:'exito',VIGENTE:'exito',ENVIADA:'exito',VERIFICADA:'exito',CONSUMIDA:'exito',SI:'exito',
PENDIENTE:'pendiente',PROCESANDO:'pendiente',FUTURA:'pendiente',FALLIDA:'error',BLOQUEADA:'error',NO:'neutral',
INACTIVO:'neutral',VENCIDA:'cerrado',EXPIRADA:'cerrado',ANULADA:'cerrado',CANCELADA:'cerrado'};
span.className='adm-badge adm-badge--'+(Object.hasOwn(mapa,v)?mapa[v]:'neutral');
span.textContent=estado(v);return span;
}
const badgeActivo=v=>badge(activo(v)?'ACTIVO':inactivo(v)?'INACTIVO':null);
function pares(id,filas){
const frag=document.createDocumentFragment();
for(const [k,v] of filas){
const dt=document.createElement('dt'),dd=document.createElement('dd');
dt.textContent=k;
if(v instanceof Node)dd.append(v);else dd.textContent=texto(v);
frag.append(dt,dd);
}
$(id).replaceChildren(frag);
}
function boton(t,fn,clase='adm-detalle-boton'){
return UI.boton(t,()=>{if(iniciado&&!accesoBloqueado&&!ocupado) return fn();},{clase});
}
function ponerOpciones(sel,filas,inicial){
const anterior=sel.value;
UI.opciones(sel,filas.map(x=>({id:x.id,nombre:x.nombre})),{inicial,seleccionado:anterior});
}
const columnasImpuestos=['codigo','nombre',r=>estado(r.efecto),r=>badgeActivo(r.activo)];
const columnasResumenNot=[r=>badge(r.estado),r=>num(r.cantidad)];
const columnasResumenVer=[r=>badge(r.estado_efectivo),r=>num(r.cantidad)];
const columnasConf=['nombre',r=>r.id===null?badge('SIN CONFIGURAR'):badgeActivo(r.activo),r=>{
if(r.tipo==='entero')return r.valor==null?'—':num(r.valor)+' días';
if(!Array.isArray(r.valor))return 'Formato no disponible';
return num(r.valor.filter(x=>x?.activo===true).length)+' / '+num(r.valor.length)+' activas';
},r=>fecha(r.updated_at),r=>boton(r.id===null?'Configurar':'Editar',()=>abrirConf(r.clave))];
const listas={
Tarifas:{ruta:'tarifas',columnas:['id','codigo_impuesto','nombre',etiquetaTasa,r=>estado(r.escala),r=>moneda(r.base_minima),'jurisdiccion',r=>fecha(r.vigencia_inicio),r=>fecha(r.vigencia_fin),r=>badge(r.estado_vigencia),r=>badgeActivo(r.activo),r=>boton('Ver detalle',()=>abrirTarifa(r.id))]},
Notificaciones:{ruta:'notificaciones',columnas:['id','tipo','canal','pedido_id','cotizacion_id',r=>badge(r.estado),r=>num(r.intentos)+' / '+num(r.max_intentos),r=>fecha(r.proximo_intento),r=>fecha(r.fecha_envio),r=>fecha(r.created_at),r=>boton('Ver detalle',()=>abrirNotificacion(r.id))]},
Verificaciones:{ruta:'verificaciones',columnas:['id','cliente_id',r=>estado(r.finalidad),r=>badge(r.estado),r=>badge(r.estado_efectivo),r=>num(r.intentos)+' / '+num(r.max_intentos),r=>fecha(r.created_at),r=>fecha(r.expira_at),r=>fecha(r.verificada_at),r=>fecha(r.consumida_at)]},
Historial:{ruta:'historial',columnas:['id','usuario_id','empleado_id',r=>estado(r.accion),'modulo','descripcion',r=>fecha(r.fecha)]},
Autorizaciones:{ruta:'autorizaciones/resumen',sinPagina:true,columnas:['version_politica','finalidad',r=>num(r.total),r=>num(r.aceptadas_sin_revocacion),r=>num(r.no_aceptadas),r=>num(r.revocadas)]}
};
for(const l of Object.values(listas))Object.assign(l,{consulta:l.sinPagina?{}:{limite:'25'},pagina:1,cargada:false,control:null});
let pestaña='Resumen',opciones=null,impuestos=[],hoy=null,iniciado=false,iniciando=false;
let resumenControl=null,confControl=null,impControl=null,exportando=false,refrescando=false;
let resumenCargado=false,confCargada=false,ctx=null,ocupado=false,accesoBloqueado=false;
const dialogos=['Configuracion','TarifaNueva','TarifaDetalle','NotificacionDetalle'];

// ==================== RESUMEN Y LECTURAS ====================
async function cargarResumen(){
    if(accesoBloqueado)return;
    resumenControl?.abort();const control=resumenControl=new AbortController();
    resumenCargado=false;$('ResumenContenido').hidden=true;
    $('FechaConsulta').textContent='Consultando indicadores…';clear('ResumenMensaje');
    try{
        const {datos}=await A.get(MODULO,'resumen',{}, {signal:control.signal});
        if(control!==resumenControl||control.signal.aborted)return;
        exigir(datos?.totales&&datos?.servicios&&Array.isArray(datos.notificaciones)&&Array.isArray(datos.verificaciones));
        const indicadores={
            Configuraciones:'configuraciones',ImpuestosActivos:'impuestos_activos',Tarifas:'tarifas',
            TarifasVigentes:'tarifas_vigentes',CondicionesPendientes:'condiciones_pendientes',
            Autorizaciones:'autorizaciones',AutorizacionesSinRevocacion:'autorizaciones_sin_revocacion',Eventos:'eventos'
        };
        for(const [k,v] of Object.entries(indicadores))set('Indicador'+k,num(datos.totales[v]));
        set('IndicadorBloqueosVencidos',num(datos.bloqueos_vencidos));
        const servicios={PedidosHabilitados:'pedidos_habilitados',NotificacionesHabilitadas:'notificaciones_habilitadas',
            EnvioCotizacionesHabilitado:'envio_cotizaciones_habilitado',OtpConfigurado:'otp_configurado',
            PoliticaConfigurada:'politica_configurada',OrigenAdminConfigurado:'origen_admin_configurado',
            OrigenPublicoConfigurado:'origen_publico_configurado'};
        for(const [k,v] of Object.entries(servicios)){
            const z=datos.servicios[v];$('Servicio'+k).replaceChildren(badge(z===true?'SI':z===false?'NO':null));
        }
        const desfase=datos.desfase_minutos;
        set('ServicioDesfaseMinutos',/^-?\d+$/.test(String(desfase))?desfase:'—');
        if(fechaValida(datos.hoy))hoy=datos.hoy;
        UI.tabla($('ResumenNotificacionesFilas'),datos.notificaciones,columnasResumenNot,'Sin notificaciones.');
        UI.tabla($('ResumenVerificacionesFilas'),datos.verificaciones,columnasResumenVer,'Sin verificaciones.');
        $('FechaConsulta').textContent='Última consulta: '+fecha(datos.ahora);
        $('ResumenContenido').hidden=false;resumenCargado=true;
        if(Number(desfase)!==-300)msg('ResumenMensaje','La zona horaria de MySQL no coincide con el desfase de Colombia comprobado previamente. Verifica el servidor antes de operar.','advertencia');
    }catch(e){if(control===resumenControl&&!control.signal.aborted){
        $('FechaConsulta').textContent='Indicadores no disponibles.';msg('ResumenMensaje',error(e),'error');
        // El mensaje global permanece visible incluso en otra pestaña.
        if(pestaña!=='Resumen')msg('Mensaje','No se pudo actualizar el resumen administrativo.','advertencia');
    }}
}
function aplicarImpuestos(filas){
    exigir(Array.isArray(filas));
    impuestos=filas;
    ponerOpciones($('TarifasImpuesto'),impuestos.map(x=>({id:x.id,nombre:x.codigo+' — '+x.nombre})),'Todos');
    UI.tabla($('ImpuestosFilas'),impuestos,columnasImpuestos,'No hay conceptos tributarios registrados.');
    $('TarifasNueva').disabled=!impuestos.some(impuestoValido);
}
function impuestoValido(x){return x&&idValido(x.id)&&activo(x.activo)&&Object.hasOwn(conceptos,x.codigo)&&conceptos[x.codigo]===x.efecto;}
async function cargarImpuestos(){
    if(accesoBloqueado)return false;
    impControl?.abort();const c=impControl=new AbortController();
    $('TarifasNueva').disabled=true;
    try{
        const {datos}=await A.get(MODULO,'impuestos',{}, {signal:c.signal});
        if(c!==impControl||c.signal.aborted)return false;
        aplicarImpuestos(datos.impuestos);return true;
    }catch(e){if(c===impControl&&!c.signal.aborted){
        impuestos=[];UI.tabla($('ImpuestosFilas'),[],columnasImpuestos,'Conceptos no disponibles.');
        msg('TarifasMensaje',error(e),'error');
    }return false;}
}
async function cargarConfiguraciones(){
    if(accesoBloqueado)return;
    confControl?.abort();const c=confControl=new AbortController();
    confCargada=false;clear('ConfiguracionesMensaje');$('ConfiguracionesTotal').textContent='';
    $('ConfiguracionesTabla').setAttribute('aria-busy','true');
    $('ConfiguracionesActualizar').disabled=true;
    UI.tabla($('ConfiguracionesFilas'),[],columnasConf,'Consultando…');
    try{
        const {datos}=await A.get(MODULO,'configuraciones',{}, {signal:c.signal});
        if(c!==confControl||c.signal.aborted)return;
        exigir(Array.isArray(datos?.configuraciones));
        UI.tabla($('ConfiguracionesFilas'),datos.configuraciones,columnasConf,'Sin configuraciones administrables.');
        $('ConfiguracionesTotal').textContent=num(datos.configuraciones.length)+' parámetros disponibles';
        confCargada=true;
    }catch(e){if(c===confControl&&!c.signal.aborted){
        UI.tabla($('ConfiguracionesFilas'),[],columnasConf,'Consulta no disponible.');
        msg('ConfiguracionesMensaje',error(e),'error');
    }}finally{if(c===confControl){$('ConfiguracionesTabla').removeAttribute('aria-busy');$('ConfiguracionesActualizar').disabled=accesoBloqueado;}}
}
async function listar(n,pagina=1){
    if(accesoBloqueado||!Object.hasOwn(listas,n))return;
    const l=listas[n];l.control?.abort();const c=l.control=new AbortController();
    const actual=()=>l.control===c&&!c.signal.aborted;
    l.cargada=false;clear(n+'Mensaje');$(n+'Total').textContent='';
    if(!l.sinPagina)$(n+'Paginacion').replaceChildren();
    $(n+'Tabla').setAttribute('aria-busy','true');
    UI.tabla($(n+'Filas'),[],l.columnas,'Consultando…');
    if(n==='Historial')$('HistorialExportar').disabled=true;
    try{
        const {datos}=await A.get(MODULO,l.ruta,l.sinPagina?l.consulta:{...l.consulta,pagina},{signal:c.signal});
        if(!actual())return;
        exigir(Array.isArray(datos?.registros));
        if(l.sinPagina){
            $(n+'Total').textContent=num(datos.registros.length)+' grupos de autorización';
        }else{
            const pg=datos.paginacion;
            exigir(pg&&Number.isSafeInteger(pg.pagina)&&Number.isSafeInteger(pg.paginas)&&pg.pagina>=1&&pg.paginas>=0&&Number.isSafeInteger(pg.total)&&pg.total>=0);
            if(pagina>Math.max(1,pg.paginas))return listar(n,Math.max(1,pg.paginas));
            l.pagina=pg.pagina;
            $(n+'Total').textContent=num(pg.total)+' registros';
            UI.paginacion($(n+'Paginacion'),{pagina:pg.pagina,totalPaginas:pg.paginas},p=>listar(n,p));
        }
        UI.tabla($(n+'Filas'),datos.registros,l.columnas,'No hay registros para estos filtros.');
        l.cargada=true;
    }catch(e){if(actual()){
        UI.tabla($(n+'Filas'),[],l.columnas,'Consulta no disponible.');msg(n+'Mensaje',error(e),'error');
    }}finally{if(actual()){
        $(n+'Tabla').removeAttribute('aria-busy');
        if(n==='Historial')$('HistorialExportar').disabled=!l.cargada||exportando;
    }}
}
async function cargarPestaña(n,forzar=false){
    if(n==='Resumen'){if(forzar||!resumenCargado)await cargarResumen();return;}
    if(n==='Configuraciones'){if(forzar||!confCargada)await cargarConfiguraciones();return;}
    const l=listas[n];
    if(forzar||!l.cargada){
        await listar(n,l.pagina);
        if(n==='Tarifas')await cargarImpuestos();
    }
}
function mostrarPestaña(n,foco=false){
    if(ocupado||!iniciado||accesoBloqueado||!tabs.includes(n))return;
    pestaña=n;
    for(const k of tabs){
        const a=k===n;$(k+'Tab').setAttribute('aria-selected',String(a));
        $(k+'Tab').tabIndex=a?0:-1;$(k+'Panel').hidden=!a;
    }
    if(foco)$(n+'Tab').focus();
    cargarPestaña(n);
}
for(const n of tabs){
    $(n+'Tab').addEventListener('click',()=>mostrarPestaña(n));
    $(n+'Tab').addEventListener('keydown',e=>{
        const i=tabs.indexOf(n),k={ArrowRight:tabs[(i+1)%tabs.length],ArrowLeft:tabs[(i+tabs.length-1)%tabs.length],Home:tabs[0],End:tabs.at(-1)}[e.key];
        if(k){e.preventDefault();mostrarPestaña(k,true);}
    });
}
for(const [n,l] of Object.entries(listas)){
    const f=$(n+'Filtros');
    f.addEventListener('submit',e=>{
        e.preventDefault();if(!iniciado||accesoBloqueado||ocupado||!f.reportValidity())return;const q=formData(f);
        if(!rango(q)){msg(n+'Mensaje','Verifica las fechas y que la inicial no supere la final.','error');return;}
        l.consulta=q;listar(n,1);
    });
    f.addEventListener('reset',e=>{if(!iniciado||accesoBloqueado||ocupado){e.preventDefault();return;}l.consulta=l.sinPagina?{}:{limite:'25'};listar(n,1);});
}
$('ConfiguracionesActualizar').addEventListener('click',cargarConfiguraciones);
$('HistorialExportar').addEventListener('click',async()=>{
    const l=listas.Historial;
    if(exportando||!l.cargada||accesoBloqueado||!iniciado||ocupado)return;
    exportando=true;$('HistorialExportar').disabled=true;clear('HistorialMensaje');
    const {limite,pagina,...q}=l.consulta;
    try{
        await A.descargar(MODULO,'historial/exportar',q,'historial-comercial.xlsx');
        if(!accesoBloqueado)msg('HistorialMensaje','Exportación de los filtros aplicados preparada.','exito');
    }catch(e){if(!accesoBloqueado)msg('HistorialMensaje',error(e),'error');}
    finally{exportando=false;$('HistorialExportar').disabled=accesoBloqueado||!l.cargada;}
});

// ==================== CICLO DE VIDA DE LOS DIÁLOGOS ====================
const actual=c=>!accesoBloqueado&&c&&ctx===c&&!c.control.signal.aborted&&$(c.tipo+'Modal').open;
const preparado=c=>actual(c)&&c.datos&&!c.bloqueado&&!ocupado;
function desactivarDialogos(){
    for(const id of ['Configuracion','TarifaNueva','TarifaEstado','TarifaCierre','NotificacionCancelar']){
        $(id+'Controles').disabled=true;$(id+'Guardar').disabled=true;
    }
    for(const id of ['ConfiguracionAgregarOpcion','TarifaDetalleActivar','TarifaDetalleDesactivar','TarifaDetalleCerrarVigencia','NotificacionDetalleCancelarEnvio'])$(id).disabled=true;
}
function comenzar(tipo,id=null){
    if(accesoBloqueado||!iniciado||ocupado||ctx||dialogos.some(k=>$(k+'Modal').open))return null;
    desactivarDialogos();
    const c=ctx={tipo,id,control:new AbortController(),datos:null,bloqueado:false,operacion:null};
    clear(tipo+'Mensaje');$(tipo+'Subtitulo').textContent='';
    if(tipo!=='TarifaNueva')$(tipo+'Contenido').hidden=true;
    UI.abrirModal($(tipo+'Modal'));return c;
}
function cerrar(c=ctx){
    if(ocupado||!actual(c))return;
    const necesitaConsulta=c.bloqueado;
    c.control.abort();ctx=null;desactivarDialogos();UI.cerrarModal($(c.tipo+'Modal'));
    if(necesitaConsulta){
        msg('Mensaje','La operación anterior requiere verificación. Consulta el listado antes de repetirla.','advertencia');
        cargarPestaña(pestaña,true);
    }
}
for(const k of dialogos){
    $(k+'Cerrar').addEventListener('click',()=>{if(ctx?.tipo===k)cerrar(ctx);});
    $(k+'Modal').addEventListener('cancel',e=>{
        e.preventDefault();if(!ocupado&&ctx?.tipo===k)cerrar(ctx);
    });
    $(k+'Modal').addEventListener('close',()=>{
        if(ctx?.tipo===k&&!$(k+'Modal').open){ctx.control.abort();ctx=null;desactivarDialogos();}
    });
}
for(const k of ['Configuracion','TarifaNueva'])$(k+'Cancelar').addEventListener('click',()=>cerrar());
function sincronizar(){
    desactivarDialogos();
    const c=ctx;
    for(const k of dialogos)$(k+'Cerrar').disabled=ocupado;
    if(!preparado(c))return;
    switch(c.tipo){
        case 'Configuracion':
            $('ConfiguracionControles').disabled=false;
            $('ConfiguracionAgregarOpcion').disabled=c.datos.tipo==='entero';
            $('ConfiguracionGuardar').disabled=!$('ConfiguracionConfirmar').checked;
            break;
        case 'TarifaNueva':
            $('TarifaNuevaControles').disabled=false;
            $('TarifaNuevaGuardar').disabled=!$('TarifaNuevaConfirmar').checked;
            break;
        case 'TarifaDetalle':{
            const p=capacidadesTarifa(c);
            $('TarifaDetalleActivar').disabled=!!c.operacion||!p.activar;
            $('TarifaDetalleDesactivar').disabled=!!c.operacion||!p.desactivar;
            $('TarifaDetalleCerrarVigencia').disabled=!!c.operacion||!p.cerrar;
            if(c.operacion==='TarifaEstado'){
                $('TarifaEstadoControles').disabled=false;
                $('TarifaEstadoGuardar').disabled=!$('TarifaEstadoConfirmar').checked||(c.activar&&!$('TarifaEstadoRevision').checked);
            }
            if(c.operacion==='TarifaCierre'){
                $('TarifaCierreControles').disabled=false;
                $('TarifaCierreGuardar').disabled=!$('TarifaCierreConfirmar').checked;
            }
            break;
        }
        case 'NotificacionDetalle':
            $('NotificacionDetalleCancelarEnvio').disabled=!!c.operacion||!c.datos.puede_cancelar;
            if(c.operacion==='NotificacionCancelar'){
                $('NotificacionCancelarControles').disabled=false;
                $('NotificacionCancelarGuardar').disabled=!$('NotificacionCancelarConfirmar').checked;
            }
    }
}
for(const k of ['Configuracion','TarifaNueva','TarifaEstado','TarifaCierre','NotificacionCancelar']){
    $(k+'Confirmar').addEventListener('change',sincronizar);
}
$('TarifaEstadoRevision').addEventListener('change',sincronizar);
function bloqueoEscritura(e){
    const status=Number(e?.status??e?.statusCode);
    const codigos=['COMERCIAL_COMMIT_INCIERTO','COMMIT_INCIERTO','RESPUESTA_INVALIDA','ACCESO_REQUERIDO','TIMEOUT','NETWORK_ERROR'];
    return typeof A.ErrorAPI!=='function'||!(e instanceof A.ErrorAPI)||!Number.isInteger(status)||status<400||
        [401,403,404,408,409].includes(status)||status>=500||codigos.includes(e.code)||codigos.includes(e.codigo);
}
// Las escrituras nunca se reintentan desde el navegador. Si la respuesta
// es incierta, se bloquea el formulario y se exige una nueva consulta.
function validarGuardado(resultado,c,formulario){
    const x=resultado?.datos;
    exigir((resultado?.ok===true||resultado?.success===true)&&x&&idValido(x.id)&&esToken(x.version_control),'Respuesta de guardado inesperada.');
    if(formulario==='Configuracion'){
        exigir(x.clave===c.id&&(c.datos.id===null||igual(x.id,c.datos.id)),'La configuración devuelta no coincide.');
    }else if(formulario==='TarifaNueva'){
        exigir(inactivo(x.activo),'La tarifa nueva no fue confirmada como inactiva.');
    }else{
        exigir(igual(x.id,c.id),'El registro guardado no coincide.');
        if(formulario==='TarifaEstado')exigir(c.activar?activo(x.activo):inactivo(x.activo),'Estado de tarifa no confirmado.');
        if(formulario==='TarifaCierre')exigir(x.vigencia_fin===c.finSolicitado,'La fecha de cierre no fue confirmada.');
        if(formulario==='NotificacionCancelar')exigir(x.estado==='CANCELADA'&&x.puede_cancelar===false,'Cancelación de notificación no confirmada.');
    }
    return x;
}
async function escribir(c,formulario,trabajo,tab){
    if(!preparado(c))return;
    ocupado=true;sincronizar();clear(formulario+'Mensaje');
    let resultado=null,fallo=null;
    try{resultado=await trabajo();validarGuardado(resultado,c,formulario);}
    catch(e){fallo=e;}
    finally{ocupado=false;}
    if(!actual(c))return;
    if(fallo){
        c.bloqueado=bloqueoEscritura(fallo);
        const aviso=c.bloqueado?' Cierra este diálogo y vuelve a consultar antes de repetir la operación.':'';
        msg(formulario+'Mensaje',error(fallo)+aviso,'error');
        if(c.bloqueado){
            // No ocultar el error si la sección de una operación está abierta.
            if(tab==='Configuraciones')confCargada=false;
            else if(listas[tab])listas[tab].cargada=false;
        }
        sincronizar();return;
    }
    const mensaje=resultado.mensaje||resultado.message||'Operación completada correctamente.';
    cerrar(c);sincronizar();
    await Promise.allSettled([cargarResumen(),cargarPestaña(tab,true)]);
    if(accesoBloqueado)return;
    const actualizado=tab==='Configuraciones'?confCargada:listas[tab]?.cargada;
    if(actualizado)msg(tab+'Mensaje',mensaje,'exito');
    else msg('Mensaje',mensaje+' No fue posible actualizar el listado. Consulta antes de repetir.','advertencia');
}

// ==================== CONFIGURACIONES ====================
function normal(v){return v.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('es-CO');}
function valorOpcion(c,v){
    if(c.datos.tipo==='iva')return U.porcentaje(v);
    return U.texto(v,{max:c.datos.max});
}
function validarConfig(x){
    exigir(x&&typeof x.clave==='string'&&Object.hasOwn(opciones.configuraciones,x.clave));
    exigir(x.id===null?x.version_control===null:idValido(x.id)&&esToken(x.version_control));
    exigir(typeof x.activo==='boolean');
    const def=opciones.configuraciones[x.clave];
    exigir(def&&x.tipo===def.tipo&&['lista','iva','entero'].includes(x.tipo));
    if(x.tipo==='entero'){
        exigir(x.id===null&&x.valor===null||Number.isInteger(x.valor)&&x.valor>=1&&x.valor<=365);
    }else{
        exigir(Array.isArray(x.valor)&&x.valor.length<=500);
        const vistos=new Set();
        for(const item of x.valor){
            exigir(item&&typeof item.valor==='string'&&typeof item.activo==='boolean'&&Object.keys(item).every(k=>['valor','activo'].includes(k)));
            const val=x.tipo==='iva'?U.porcentaje(item.valor):U.texto(item.valor,{max:def.max});
            exigir(val===item.valor&&!vistos.has(normal(val)),'La configuración anterior necesita revisión antes de editar.');
            vistos.add(normal(val));
        }
    }
    return {...x,max:def.max};
}
async function abrirConf(clave){
    if(!opciones||typeof clave!=='string'||!Object.hasOwn(opciones.configuraciones,clave)||!/^[a-z_]+$/.test(clave))return;
    const c=comenzar('Configuracion',clave);if(!c)return;
    $('ConfiguracionFormulario').reset();clear('ConfiguracionOpcionesMensaje');
    try{
        const {datos}=await A.get(MODULO,'configuraciones/'+clave,{}, {signal:c.control.signal});
        if(!actual(c))return;
        exigir(datos.clave===clave);
        c.datos=validarConfig(datos);c.items=Array.isArray(datos.valor)?datos.valor.map(x=>({...x,existente:true})):[];
        const x=c.datos;
        set('ConfiguracionSubtitulo',x.nombre);
        pares('ConfiguracionDatos',[['Clave',x.clave],['Registro',x.id??'Sin configurar'],['Última actualización',fecha(x.updated_at)],['Estado',badgeActivo(x.activo)]]);
        $('ConfiguracionLista').hidden=x.tipo==='entero';$('ConfiguracionEntero').hidden=x.tipo!=='entero';
        $('ConfiguracionDias').disabled=x.tipo!=='entero';
        $('ConfiguracionDias').value=x.tipo==='entero'&&x.valor!=null?String(x.valor):'';
        $('ConfiguracionNuevaOpcion').disabled=x.tipo==='entero';
        $('ConfiguracionNuevaOpcion').maxLength=x.tipo==='iva'?6:(x.max||100);
        $('ConfiguracionNuevaOpcion').inputMode=x.tipo==='iva'?'decimal':'text';
        $('ConfiguracionNuevaOpcion').value='';
        $('ConfiguracionDescripcion').value=x.descripcion??'';
        $('ConfiguracionActivo').checked=activo(x.activo);
        if(x.tipo!=='entero')renderOpciones(c);
        $('ConfiguracionContenido').hidden=false;sincronizar();
    }catch(e){if(actual(c)){c.datos=null;msg('ConfiguracionMensaje',error(e),'error');sincronizar();}}
}
function cambioConf(){ $('ConfiguracionConfirmar').checked=false;sincronizar(); }
function renderOpciones(c){
    UI.tabla($('ConfiguracionOpcionesFilas'),c.items,[
        'valor',r=>badgeActivo(r.activo),r=>{
            const grupo=document.createElement('div');grupo.className='adm-opcion-acciones';
            grupo.append(boton(r.activo?'Desactivar':'Activar',()=>{
                if(!preparado(c))return;r.activo=!r.activo;renderOpciones(c);cambioConf();
            },'adm-secundario'));
            if(!r.existente)grupo.append(boton('Quitar nueva',()=>{
                if(!preparado(c))return;c.items=c.items.filter(x=>x!==r);renderOpciones(c);cambioConf();
            },'adm-peligro'));
            return grupo;
        }
    ],'Sin opciones registradas.');
}
function agregarOpcion(){
    const c=ctx;if(!preparado(c)||c.tipo!=='Configuracion'||c.datos.tipo==='entero')return;
    clear('ConfiguracionOpcionesMensaje');
    const entrada=$('ConfiguracionNuevaOpcion');
    try{
        exigir(c.items.length<500,'Máximo 500 opciones.');
        const v=valorOpcion(c,entrada.value.trim());
        exigir(!c.items.some(x=>normal(x.valor)===normal(v)),'Esta opción ya existe.');
        c.items.push({valor:v,activo:true,existente:false});entrada.value='';renderOpciones(c);cambioConf();entrada.focus();
    }catch(e){msg('ConfiguracionOpcionesMensaje',e.message||'Opción inválida.','error');}
}
$('ConfiguracionAgregarOpcion').addEventListener('click',agregarOpcion);
$('ConfiguracionNuevaOpcion').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();agregarOpcion();}});
for(const k of ['ConfiguracionDias','ConfiguracionDescripcion','ConfiguracionActivo','ConfiguracionNuevaOpcion']){
    $(k).addEventListener('input',cambioConf);
}
$('ConfiguracionFormulario').addEventListener('submit',e=>{
    e.preventDefault();const c=ctx;if(!preparado(c)||c.tipo!=='Configuracion'||!e.currentTarget.reportValidity())return;
    try{
        let valor;
        if(c.datos.tipo==='entero'){
            valor=Number($('ConfiguracionDias').value);
            exigir(Number.isInteger(valor)&&valor>=1&&valor<=365,'Indica una vigencia de 1 a 365 días.');
        }else{
            exigir(!$('ConfiguracionNuevaOpcion').value.trim(),'Agrega o limpia la opción que escribiste antes de guardar.');
            valor=c.items.map(x=>({valor:x.valor,activo:x.activo}));
            exigir(!$('ConfiguracionActivo').checked||valor.some(x=>x.activo),'Una configuración activa requiere una opción activa.');
        }
        const datos={valor,descripcion:U.texto($('ConfiguracionDescripcion').value,{max:500,opcional:true,multilinea:true}),
            activo:$('ConfiguracionActivo').checked,confirmar:$('ConfiguracionConfirmar').checked,version_control:c.datos.version_control};
        if(!datos.confirmar||!UI.confirmar('¿Guardar los cambios de esta configuración?'))return;
        escribir(c,'Configuracion',()=>A.put(MODULO,'configuraciones/'+c.id,datos),'Configuraciones');
    }catch(e2){msg('ConfiguracionMensaje',e2.message,'error');}
});

// ==================== TARIFAS ====================
function conceptoPorId(id){return impuestos.find(x=>igual(x.id,id));}
function escalaPara(i){return i.codigo==='RETEICA'?'POR_MIL':'PORCENTAJE';}
function sincronizarEscala(){
    const i=conceptoPorId($('TarifaNuevaImpuesto').value),sel=$('TarifaNuevaEscala');
    const escala=impuestoValido(i)?escalaPara(i):'';
    for(const o of sel.options)o.disabled=!!escala&&o.value!==''&&o.value!==escala;
    sel.value=escala;
    $('TarifaNuevaJurisdiccion').required=i?.codigo==='RETEICA';
}
$('TarifasNueva').addEventListener('click',()=>{
    if(!impuestos.some(impuestoValido))return;
    const c=comenzar('TarifaNueva');if(!c)return;
    $('TarifaNuevaFormulario').reset();c.datos={nueva:true};
    ponerOpciones($('TarifaNuevaImpuesto'),impuestos.filter(impuestoValido).map(x=>({id:x.id,nombre:x.codigo+' — '+x.nombre})),'Selecciona un impuesto');
    $('TarifaNuevaImpuesto').value='';sincronizarEscala();
    set('TarifaNuevaSubtitulo','Registro inicial inactivo');
    sincronizar();
});
$('TarifaNuevaImpuesto').addEventListener('change',sincronizarEscala);
$('TarifaNuevaFormulario').addEventListener('input',e=>{
    if(e.target!==$('TarifaNuevaConfirmar')){$('TarifaNuevaConfirmar').checked=false;sincronizar();}
});
$('TarifaNuevaFormulario').addEventListener('submit',e=>{
    e.preventDefault();const c=ctx;if(!preparado(c)||c.tipo!=='TarifaNueva'||!e.currentTarget.reportValidity())return;
    try{
        const i=conceptoPorId($('TarifaNuevaImpuesto').value);
        exigir(impuestoValido(i),'Selecciona un impuesto activo compatible.');
        const escala=$('TarifaNuevaEscala').value;
        exigir(modalidades.includes(escala)&&escala===escalaPara(i),'Escala incompatible con el concepto.');
        const tarifa=tasaExacta($('TarifaNuevaValor').value);
        exigir(BigInt(tarifa.replace('.',''))<=(escala==='POR_MIL'?1000000000n:100000000n),'Tarifa fuera del rango técnico del sistema.');
        const base=$('TarifaNuevaBaseMinima').value;
        const desde=U.fecha($('TarifaNuevaDesde').value),hasta=$('TarifaNuevaHasta').value?U.fecha($('TarifaNuevaHasta').value):null;
        exigir(fechaValida(desde)&&(!hasta||fechaValida(hasta)&&hasta>=desde),'La fecha final no puede ser anterior a la inicial.');
        const datos={
            impuesto_id:Number(i.id),nombre:U.texto($('TarifaNuevaNombre').value,{max:150}),
            tarifa,escala,base_minima:base?U.precio(base):null,
            jurisdiccion:U.texto($('TarifaNuevaJurisdiccion').value,{max:150,opcional:i.codigo!=='RETEICA'}),
            condiciones:U.texto($('TarifaNuevaCondiciones').value,{max:4000,multilinea:true}),
            vigencia_inicio:desde,vigencia_fin:hasta,confirmar:$('TarifaNuevaConfirmar').checked
        };
        if(!datos.confirmar||!UI.confirmar('¿Registrar esta tarifa como inactiva? No será aplicada automáticamente.'))return;
        escribir(c,'TarifaNueva',()=>A.post(MODULO,'tarifas',datos),'Tarifas');
    }catch(e2){msg('TarifaNuevaMensaje',e2.message,'error');}
});
function fechaAnterior(v){
    const t=new Date(U.fecha(v)+'T00:00:00Z');t.setUTCDate(t.getUTCDate()-1);
    return t.toISOString().slice(0,10);
}
function capacidadesTarifa(c){
    const t=c.datos.tarifa,r=c.datos.referencias,i=conceptoPorId(t.impuesto_id);
    const estadoConocido=activo(t.activo)||inactivo(t.activo);
    const fechaCorrecta=fechaValida(hoy)&&fechaValida(t.vigencia_inicio)&&(!t.vigencia_fin||fechaValida(t.vigencia_fin));
    const min=fechaCorrecta?(t.vigencia_inicio>hoy?t.vigencia_inicio:hoy):null;
    const sinReferencias=['condiciones','pedidos','cotizaciones'].every(k=>r[k]!==null&&/^0+$/.test(String(r[k])));
    const base=estadoConocido&&impuestoValido(i)&&fechaCorrecta&&esToken(t.version_control);
    return {
        activar:base&&inactivo(t.activo)&&(!t.vigencia_fin||t.vigencia_fin>=hoy),
        desactivar:base&&activo(t.activo)&&sinReferencias,
        cerrar:base&&activo(t.activo)&&(!t.vigencia_fin||t.vigencia_fin>min),min
    };
}
function resetTarifaDetalle(c){
    c.operacion=null;c.activar=null;
    for(const k of ['TarifaEstado','TarifaCierre']){
        $(k+'Formulario').reset();$(k+'Seccion').hidden=true;clear(k+'Mensaje');
    }
    $('TarifaEstadoRevisionGrupo').hidden=true;$('TarifaEstadoRevision').disabled=true;
    $('TarifaEstadoRevision').required=false;$('TarifaCierreHasta').min='1000-01-01';$('TarifaCierreHasta').max='9999-12-31';
}
async function abrirTarifa(id){
    if(!idValido(id))return;
    const c=comenzar('TarifaDetalle',id);if(!c)return;
    resetTarifaDetalle(c);
    try{
        const {datos}=await A.get(MODULO,'tarifas/'+id,{}, {signal:c.control.signal});
        if(!actual(c))return;
        const t=datos?.tarifa,r=datos?.referencias;
        exigir(t&&r&&igual(t.id,id)&&esToken(t.version_control));
        c.datos=datos;
        const i=conceptoPorId(t.impuesto_id);
        set('TarifaDetalleSubtitulo','Tarifa #'+id+' — '+t.nombre);
        pares('TarifaDetalleDatos',[
            ['ID',t.id],['Impuesto',i?i.codigo+' — '+i.nombre:t.impuesto_id],['Nombre',t.nombre],
            ['Tarifa',etiquetaTasa(t)],['Escala',estado(t.escala)],['Base mínima (COP)',moneda(t.base_minima)],
            ['Jurisdicción',t.jurisdiccion],['Sustento y condiciones',t.condiciones],['Inicio',fecha(t.vigencia_inicio)],
            ['Fin',fecha(t.vigencia_fin)],['Vigencia',badge(t.estado_vigencia)],['Estado',badgeActivo(t.activo)],
            ['Creado por (ID)',t.creado_por],['Registro',fecha(t.created_at)]
        ]);
        pares('TarifaDetalleReferencias',[['Condiciones de clientes',num(r.condiciones)],['Liquidaciones de pedidos',num(r.pedidos)],['Liquidaciones de cotizaciones',num(r.cotizaciones)]]);
        $('TarifaDetalleContenido').hidden=false;sincronizar();
    }catch(e){if(actual(c)){c.datos=null;msg('TarifaDetalleMensaje',error(e),'error');sincronizar();}}
}
function abrirEstadoTarifa(activar){
    const c=ctx;if(!preparado(c)||c.tipo!=='TarifaDetalle'||c.operacion)return;
    const caps=capacidadesTarifa(c);
    if(activar?!caps.activar:!caps.desactivar)return;
    resetTarifaDetalle(c);c.operacion='TarifaEstado';c.activar=activar;
    set('TarifaEstadoDecision',activar?'Activar tarifa #'+c.id:'Desactivar tarifa #'+c.id);
    $('TarifaEstadoRevisionGrupo').hidden=!activar;
    $('TarifaEstadoRevision').disabled=!activar;$('TarifaEstadoRevision').required=activar;
    $('TarifaEstadoSeccion').hidden=false;sincronizar();$('TarifaEstadoSeccion').scrollIntoView({block:'nearest'});
}
$('TarifaDetalleActivar').addEventListener('click',()=>abrirEstadoTarifa(true));
$('TarifaDetalleDesactivar').addEventListener('click',()=>abrirEstadoTarifa(false));
$('TarifaDetalleCerrarVigencia').addEventListener('click',()=>{
    const c=ctx;if(!preparado(c)||c.tipo!=='TarifaDetalle'||c.operacion)return;
    const p=capacidadesTarifa(c);if(!p.cerrar)return;
    resetTarifaDetalle(c);c.operacion='TarifaCierre';
    $('TarifaCierreHasta').min=p.min;
    if(c.datos.tarifa.vigencia_fin)$('TarifaCierreHasta').max=fechaAnterior(c.datos.tarifa.vigencia_fin);
    $('TarifaCierreSeccion').hidden=false;sincronizar();$('TarifaCierreSeccion').scrollIntoView({block:'nearest'});
});
for(const k of ['TarifaEstado','TarifaCierre'])$(k+'Cancelar').addEventListener('click',()=>{
    if(!preparado(ctx)||ctx.tipo!=='TarifaDetalle')return;
    resetTarifaDetalle(ctx);sincronizar();
});
$('TarifaCierreHasta').addEventListener('input',()=>{$('TarifaCierreConfirmar').checked=false;sincronizar();});
$('TarifaEstadoFormulario').addEventListener('submit',e=>{
    e.preventDefault();const c=ctx;
    if(!preparado(c)||c.tipo!=='TarifaDetalle'||c.operacion!=='TarifaEstado'||!e.currentTarget.reportValidity())return;
    const p=capacidadesTarifa(c);if(c.activar?!p.activar:!p.desactivar)return;
    const datos={activo:c.activar,version_control:c.datos.tarifa.version_control,confirmar:$('TarifaEstadoConfirmar').checked,
        confirmar_revision:c.activar&&$('TarifaEstadoRevision').checked};
    if(!datos.confirmar||(c.activar&&!datos.confirmar_revision))return;
    if(!UI.confirmar(c.activar?'¿Activar la tarifa después de la revisión tributaria?':'¿Desactivar esta tarifa sin referencias?'))return;
    escribir(c,'TarifaEstado',()=>A.post(MODULO,'tarifas/'+c.id+'/estado',datos),'Tarifas');
});
$('TarifaCierreFormulario').addEventListener('submit',e=>{
    e.preventDefault();const c=ctx;
    if(!preparado(c)||c.tipo!=='TarifaDetalle'||c.operacion!=='TarifaCierre'||!e.currentTarget.reportValidity())return;
    try{
        const p=capacidadesTarifa(c),t=c.datos.tarifa,fin=U.fecha($('TarifaCierreHasta').value);
        exigir(p.cerrar&&fechaValida(fin)&&fin>=p.min&&(!t.vigencia_fin||fin<t.vigencia_fin),'Selecciona una nueva fecha válida de cierre.');
        const datos={vigencia_fin:fin,version_control:t.version_control,confirmar:$('TarifaCierreConfirmar').checked};
        if(!datos.confirmar||!UI.confirmar('¿Confirmar el nuevo último día de vigencia: '+fecha(fin)+'?'))return;
        c.finSolicitado=fin;
        escribir(c,'TarifaCierre',()=>A.post(MODULO,'tarifas/'+c.id+'/cerrar-vigencia',datos),'Tarifas');
    }catch(e2){msg('TarifaCierreMensaje',e2.message,'error');}
});

// ==================== NOTIFICACIONES ====================
function resetNot(c){
    c.operacion=null;$('NotificacionCancelarFormulario').reset();
    $('NotificacionCancelarSeccion').hidden=true;clear('NotificacionCancelarMensaje');
}
async function abrirNotificacion(id){
    if(!idValido(id))return;
    const c=comenzar('NotificacionDetalle',id);if(!c)return;
    resetNot(c);
    try{
        const {datos:x}=await A.get(MODULO,'notificaciones/'+id,{}, {signal:c.control.signal});
        if(!actual(c))return;
        exigir(x&&igual(x.id,id)&&esToken(x.version_control));
        c.datos=x;
        set('NotificacionDetalleSubtitulo','Notificación #'+id);
        pares('NotificacionDetalleDatos',[
            ['ID',x.id],['Tipo',x.tipo],['Canal',x.canal],['Plantilla',x.plantilla],['Estado',badge(x.estado)],
            ['Cliente ID',x.cliente_id],['Pedido ID',x.pedido_id],['Cotización ID',x.cotizacion_id],
            ['Verificación ID',x.verificacion_id],['Intentos',num(x.intentos)+' / '+num(x.max_intentos)],
            ['Próximo intento',fecha(x.proximo_intento)],['Bloqueo hasta',fecha(x.bloqueo_hasta)],
            ['Último intento',fecha(x.ultimo_intento)],['Fecha de envío',fecha(x.fecha_envio)],
            ['Registro',fecha(x.created_at)],['Última actualización',fecha(x.updated_at)]
        ]);
        $('NotificacionDetalleContenido').hidden=false;sincronizar();
    }catch(e){if(actual(c)){c.datos=null;msg('NotificacionDetalleMensaje',error(e),'error');sincronizar();}}
}
$('NotificacionDetalleCancelarEnvio').addEventListener('click',()=>{
    const c=ctx;if(!preparado(c)||c.tipo!=='NotificacionDetalle'||c.operacion||c.datos.puede_cancelar!==true||c.datos.estado!=='PENDIENTE'||c.datos.verificacion_id!==null)return;
    resetNot(c);c.operacion='NotificacionCancelar';
    $('NotificacionCancelarSeccion').hidden=false;sincronizar();$('NotificacionCancelarSeccion').scrollIntoView({block:'nearest'});
});
$('NotificacionCancelarCancelar').addEventListener('click',()=>{
    if(!preparado(ctx)||ctx.tipo!=='NotificacionDetalle')return;
    resetNot(ctx);sincronizar();
});
$('NotificacionCancelarFormulario').addEventListener('submit',e=>{
    e.preventDefault();const c=ctx;
    if(!preparado(c)||c.tipo!=='NotificacionDetalle'||c.operacion!=='NotificacionCancelar'||!e.currentTarget.reportValidity())return;
    const x=c.datos;
    if(x.puede_cancelar!==true||x.estado!=='PENDIENTE'||x.verificacion_id!==null)return;
    const datos={version_control:x.version_control,confirmar:$('NotificacionCancelarConfirmar').checked};
    if(!datos.confirmar||!UI.confirmar('¿Cancelar esta notificación pendiente? No se modifica el pedido.'))return;
    escribir(c,'NotificacionCancelar',()=>A.post(MODULO,'notificaciones/'+c.id+'/cancelar',datos),'Notificaciones');
});

// ==================== INICIO, ACTUALIZACIÓN Y NAVEGACIÓN ====================
let inicioControl=null;
async function iniciar(){
    if(iniciando||ocupado||accesoBloqueado)return;
    iniciando=true;$('Actualizar').disabled=true;clear('Mensaje');
    const c=inicioControl=new AbortController();
    try{
        const {datos}=await A.get(MODULO,'opciones',{}, {signal:c.signal});
        if(c.signal.aborted||inicioControl!==c)return;
        exigir(datos&&datos.configuraciones&&Array.isArray(datos.impuestos)&&fechaValida(datos.hoy));
        opciones=datos;hoy=datos.hoy;aplicarImpuestos(datos.impuestos);
        iniciado=true;
        for(const n of tabs)$(n+'Tab').disabled=false;
        for(const n of Object.keys(listas))$(n+'Controles').disabled=false;
        $('ConfiguracionesActualizar').disabled=false;
        await cargarResumen();
    }catch(e){if(!c.signal.aborted){iniciado=false;msg('Mensaje',error(e)+' Usa Actualizar para volver a consultar.','error');}}
    finally{if(inicioControl===c){iniciando=false;$('Actualizar').disabled=accesoBloqueado;}}
}
$('Actualizar').addEventListener('click',async()=>{
    if(accesoBloqueado||ocupado||refrescando||iniciando||ctx)return;
    if(!iniciado){await iniciar();return;}
    refrescando=true;$('Actualizar').disabled=true;clear('Mensaje');
    try{
        if(pestaña==='Resumen')await cargarResumen();
        else await Promise.allSettled([cargarResumen(),cargarPestaña(pestaña,true)]);
    }finally{refrescando=false;$('Actualizar').disabled=accesoBloqueado;}
});
function abortarLecturas(){
    inicioControl?.abort();resumenControl?.abort();confControl?.abort();impControl?.abort();
    for(const l of Object.values(listas))l.control?.abort();
}
function perderAcceso(){
    if(accesoBloqueado)return;
    accesoBloqueado=true;iniciado=false;abortarLecturas();
    if(ctx)ctx.control.abort();
    ctx=null;opciones=null;impuestos=[];hoy=null;
    desactivarDialogos();
    for(const k of dialogos){
        const m=$(k+'Modal');if(m.open)m.close();
        if(k!=='TarifaNueva')$(k+'Contenido').hidden=true;
    }
    for(const n of tabs){$(n+'Tab').disabled=true;$(n+'Panel').hidden=true;}
    for(const n of Object.keys(listas)){$(n+'Controles').disabled=true;listas[n].cargada=false;$(n+'Filas').replaceChildren();if(!listas[n].sinPagina)$(n+'Paginacion').replaceChildren();}
    for(const n of ['ConfiguracionesFilas','ImpuestosFilas','ResumenNotificacionesFilas','ResumenVerificacionesFilas','ConfiguracionOpcionesFilas','ConfiguracionDatos','TarifaDetalleDatos','TarifaDetalleReferencias','NotificacionDetalleDatos'])$(n).replaceChildren();
    for(const n of ['Actualizar','ConfiguracionesActualizar','TarifasNueva','HistorialExportar'])$(n).disabled=true;
    $('FechaConsulta').textContent='Acceso no disponible.';
    msg('Mensaje','Acceso no disponible. Revisa tu sesión y permisos. Si había una operación en curso, verifica su resultado antes de repetirla.','advertencia');
}
window.addEventListener('comercial:acceso',perderAcceso);
window.addEventListener('beforeunload',e=>{if(ocupado){e.preventDefault();e.returnValue='';}});
window.addEventListener('pagehide',()=>{
    abortarLecturas();
    if(ctx&&!ocupado)cerrar(ctx);
});
window.addEventListener('pageshow',e=>{
    if(!e.persisted)return;
    // Un regreso desde BFCache no debe reutilizar fichas o tokens obsoletos.
    if(ocupado||accesoBloqueado){perderAcceso();return;}
    if(ctx)cerrar(ctx);
    iniciado=false;iniciando=false;refrescando=false;resumenCargado=false;confCargada=false;
    for(const l of Object.values(listas))l.cargada=false;
    pestaña='Resumen';
    for(const k of tabs){$(k+'Tab').setAttribute('aria-selected',String(k===pestaña));$(k+'Tab').tabIndex=k===pestaña?0:-1;$(k+'Panel').hidden=k!==pestaña;$(k+'Tab').disabled=true;}
    for(const n of Object.keys(listas))$(n+'Controles').disabled=true;
    iniciar();
});
iniciar();

})();