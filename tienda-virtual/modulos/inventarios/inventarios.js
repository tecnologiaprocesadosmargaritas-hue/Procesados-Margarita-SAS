'use strict';

/**
 * Procesados Margarita S.A.S. | Gestión Comercial — Inventarios
 * Contrato: /api/tienda/admin/inventarios.
 * Requiere ComercialAPI, ComercialUI y ComercialUtils.
 * Los cálculos locales son estimaciones. La API valida saldos, permisos,
 * versión, idempotencia, unidad, movimientos, auditoría y transacciones.
 */
(() => {
    const A = window.ComercialAPI, UI = window.ComercialUI, U = window.ComercialUtils;
    const $ = nombre => document.getElementById('inventarios' + nombre);
    const MODULO = 'inventarios';
    const MAX = 999999999999999n;
    const TIPOS = Object.freeze({PRODUCTO:'Producto base',MATERIAL:'Material base',VARIANTE:'Variante'});
    const MOV = Object.freeze({
        ENTRADA:'Entrada',SALIDA:'Salida',AJUSTE_ENTRADA:'Ajuste de entrada',AJUSTE_SALIDA:'Ajuste de salida',
        RESERVA:'Reserva',LIBERACION:'Liberación',DESPACHO:'Despacho',DEVOLUCION:'Devolución',
        TRASLADO_ENTRADA:'Traslado de entrada',TRASLADO_SALIDA:'Traslado de salida'
    });
    const MANUALES = ['ENTRADA','SALIDA','AJUSTE_ENTRADA','AJUSTE_SALIDA'];
    const VISTAS = ['Existencias','Movimientos','Sedes'];
    const OPERACIONES = ['Crear','Configurar','RegistrarMovimiento','Traslado'];
    const nombresGuardar = Object.fromEntries(OPERACIONES.map(p=>[p,$(p+'Guardar').textContent.trim()]));
    if (!A || !UI || !U) {
        $('Mensaje').textContent = 'No se cargaron los servicios compartidos. Recarga la página.';
        return;
    }

    // Estado de consultas y de escritura. Las mutaciones nunca se abortan
    // desde esta pantalla ni se reintentan automáticamente.
    const lecturas = new Map();
    const estado = {
        sedes:[], listo:false, vista:'Existencias', resumenFiltro:{}, resumen:null,
        listado:{limite:25}, historial:{limite:25}, movimientos:{limite:25},
        paginas:{}, idDetalle:null, ficha:null, seleccion:null, consultaArticulos:null,
        origen:null, destino:null, operacion:null, escribiendo:false, pendiente:null, avisoIncierto:null, actualizandoOperacion:false,accesoBloqueado:false,conciliacionesBloqueadas:new Set()
    };
    const set = (id, valor) => { $(id).textContent = valor==null||valor===''?'—':String(valor); };
    const put = (prefijo, valores) => { for (const [clave, valor] of Object.entries(valores)) set(prefijo+clave,valor); };
    const ocultar = (id, valor=true) => { $(id).hidden=valor; };
    const deshabilitar = (ids, valor=true) => { for (const id of ids) $(id).disabled=valor; };
    const ocupado = (id, valor) => $(id).setAttribute('aria-busy',String(valor));
    const msg = (id, texto, tipo='info') => UI.mensaje($(id),texto,tipo);
    const limpiarMsg = id => UI.limpiarMensaje($(id));
    const activo = v => [1,'1',true,'SI'].includes(v);
    const siNo = v => v==null?'—':activo(v)?'Sí':'No';
    const igual = (a,b) => String(a)===String(b);
    const id = v => {
        if (!/^[1-9]\d*$/.test(String(v)) || !Number.isSafeInteger(Number(v)) || Number(v)>2147483647)
            throw new Error('Identificador inválido.');
        return Number(v);
    };
    const nombre = i => [i.nombre,i.variante].filter(Boolean).join(' — ') || 'Artículo '+i.articulo_id;
    const sedeNombre = n => estado.sedes.find(s=>igual(s.id,n))?.nombre || ('Sede #'+n);
    const textoEstado = v => v==null?'—':activo(v)?'Activo':'Inactivo';
    const textoAlerta = r => !activo(r.activo)?'No aplica':activo(r.stock_bajo)?'Stock bajo o mínimo':'Normal';
    const descripcionError = e => e instanceof A.ErrorAPI?e.message:'No fue posible completar la consulta.';
    const fdatos = f => Object.fromEntries([...new FormData($(f))].filter(([,v])=>v!==''));
    const get = async (ruta='',consulta={},signal) => {
        if(estado.accesoBloqueado)throw new Error('Acceso no disponible.');
        const r = await A.get(MODULO,ruta,consulta,{signal});
        if (!r || !r.datos || typeof r.datos!=='object') throw new Error('Respuesta incompleta.');
        return r.datos;
    };

    // Precisión decimal sin flotantes. Las cantidades de un registro son
    // DECIMAL(15,3); los totales agregados pueden superar ese ancho.
    function cantidadInterna(v, unidad, positiva=false) {
        if (typeof v==='number'&&!Number.isSafeInteger(v)) throw new Error('Cantidad sin precisión garantizada.');
        const s=String(v??'').trim().replace(',','.');
        if (!/^\d{1,12}(?:\.\d{1,3})?$/.test(s)) throw new Error('Introduce hasta 12 dígitos enteros y 3 decimales, sin separador de miles.');
        const [a,b='']=s.split('.');
        const n=BigInt(a)*1000n+BigInt(b.padEnd(3,'0'));
        if (n>MAX || (positiva&&n===0n)) throw new Error(positiva?'La cantidad debe ser mayor que cero.':'Cantidad fuera del rango permitido.');
        if (String(unidad).trim().toUpperCase()==='UND'&&n%1000n!==0n) throw new Error('La unidad UND solo admite cantidades enteras.');
        return n;
    }
    function decimal(n) {
        if (typeof n!=='bigint'||n<0n||n>MAX) throw new Error('El saldo calculado está fuera del rango permitido.');
        return (n/1000n).toString()+'.'+String(n%1000n).padStart(3,'0');
    }
    function formato(v, escala=3) {
        if (v==null||v==='') return '—';
        if (typeof v==='number'&&!Number.isSafeInteger(v)) throw new Error('Valor numérico sin precisión garantizada.');
        const s=String(v);
        if (!/^-?\d+(?:\.\d+)?$/.test(s)) throw new Error('Valor decimal no válido.');
        const [a,b='']=s.split('.');
        if (b.length>escala&&/[1-9]/.test(b.slice(escala))) throw new Error('Escala inesperada.');
        const f=b.slice(0,escala).replace(/0+$/,'');
        return a.replace(/\B(?=(\d{3})+(?!\d))/g,'.')+(f?','+f:'');
    }
    const cantidad = v=>formato(v,3);
    const conteo = v=>formato(v,0);
    const q = k=>r=>cantidad(r[k]);
    const n = k=>r=>conteo(r[k]);
    function saldo(i,validarUnidad=true) {
        const unidad=validarUnidad?i.unidad:undefined;
        const e=cantidadInterna(i.existencia,unidad),r=cantidadInterna(i.reservado,unidad);
        if (r>e || cantidadInterna(i.disponible,unidad)!==e-r) throw new Error('Saldo inconsistente; requiere revisión.');
        return {e,r,d:e-r};
    }
    function calcular(i, c, entrada) {
        const s=saldo(i);
        if (!entrada&&c>s.d) throw new Error('La cantidad supera la existencia disponible. No se pueden utilizar reservas.');
        const e=entrada?s.e+c:s.e-c;
        return {ExistenciaNueva:cantidad(decimal(e)),ReservaNueva:cantidad(decimal(s.r)),DisponibleNuevo:cantidad(decimal(e-s.r))};
    }
    function fecha(v) {
        if (v==null||v==='') return '—';
        // Este backend entrega DATETIME local mediante DATE_FORMAT. No
        // reconstruirlo como UTC ni usar la zona del computador cliente.
        const m=/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(String(v));
        if (m) {
            try { const [h,mi,s]=m[2].split(':').map(Number); if(h>23||mi>59||s>59)throw new Error(); return U.formatoFecha(m[1])+' '+m[2]; }
            catch { return 'Fecha inválida'; }
        }
        try { return U.formatoFechaHora(v); } catch { return 'Fecha sin zona válida'; }
    }
    function textoValidado(v,min,max,etiqueta,multilinea=false) {
        try { return U.texto(v,{min,max,multilinea,opcional:min===0}); }
        catch { throw new Error(etiqueta+' debe contener '+(min?min+' a ':'hasta ')+max+' caracteres válidos.'); }
    }
    function fechasValidas(consulta) {
        if (consulta.desde) U.fecha(consulta.desde);
        if (consulta.hasta) U.fecha(consulta.hasta);
        if (consulta.desde&&consulta.hasta&&consulta.desde>consulta.hasta)
            throw new Error('La fecha inicial no puede superar la final.');
    }

    // Lecturas cancelables: los resultados obsoletos nunca reemplazan una
    // consulta nueva ni una ficha que ya se cerró.
    function cancelar(clave) { lecturas.get(clave)?.abort(); lecturas.delete(clave); }
    function lectura(clave) {
        cancelar(clave);
        const control=new AbortController();
        lecturas.set(clave,control);
        return {signal:control.signal,vigente:()=>lecturas.get(clave)===control&&!control.signal.aborted,
            terminar:()=>{if(lecturas.get(clave)===control)lecturas.delete(clave);}};
    }
    function paginacion(datos) {
        const p=datos?.paginacion;
        if (!Array.isArray(datos?.registros)||!p||![p.total,p.pagina,p.limite,p.paginas].every(Number.isSafeInteger)||
            p.total<0||p.pagina<1||p.limite<1||p.paginas<0||Math.ceil(p.total/p.limite)!==p.paginas)
            throw new Error('Paginación inválida.');
        return p;
    }
    function resetPagina(prefijo,nav) {
        delete estado.paginas[prefijo]; ocultar(nav);
        deshabilitar([prefijo+'Anterior',prefijo+'Siguiente']);
        set(prefijo+'Pagina','Sin resultados consultados.');
    }
    function mostrarPagina(prefijo,nav,p) {
        estado.paginas[prefijo]=p.pagina;
        ocultar(nav,false);
        set(prefijo+'Pagina',p.paginas?'Página '+p.pagina+' de '+p.paginas:'Sin resultados');
        deshabilitar([prefijo+'Anterior'],p.pagina<=1);
        deshabilitar([prefijo+'Siguiente'],p.pagina>=p.paginas);
    }
    function vincularPagina(prefijo,fn) {
        $(prefijo+'Anterior').addEventListener('click',()=>{const p=estado.paginas[prefijo];if(p>1)fn(p-1);});
        $(prefijo+'Siguiente').addEventListener('click',()=>{const p=estado.paginas[prefijo];if(p&&!$(prefijo+'Siguiente').disabled)fn(p+1);});
    }
    const boton = (texto,accion,deshabilitado=false)=>UI.boton(texto,accion,{deshabilitado,clase:'inventarios-boton inventarios-boton-secundario'});
    function etiqueta(texto,tipo) {
        const s=document.createElement('span');
        s.className='inventarios-estado';s.dataset.estado=tipo;s.textContent=texto;
        return s;
    }
    const columnasLista=['sede','codigo','nombre','variante','unidad',q('existencia'),q('reservado'),q('disponible'),q('stock_minimo'),
        r=>etiqueta(textoAlerta(r),!activo(r.activo)?'inactivo':activo(r.stock_bajo)?'advertencia':'normal'),
        r=>etiqueta(textoEstado(r.activo),activo(r.activo)?'activo':'inactivo'),r=>boton('Ver detalle',()=>abrirDetalle(r.id))];
    const columnasMov=['id',r=>fecha(r.created_at),r=>MOV[r.tipo]||r.tipo,q('cantidad'),q('existencia_anterior'),q('existencia_nueva'),
        q('reservado_anterior'),q('reservado_nuevo'),'motivo','referencia','actor','usuario_id','pedido_detalle_id','grupo_operacion'];
    const columnasHist=['id',r=>fecha(r.created_at),'inventario_id',r=>sedeNombre(r.sede_id),r=>MOV[r.tipo]||r.tipo,'unidad',
        q('cantidad'),q('existencia_anterior'),q('existencia_nueva'),q('reservado_anterior'),q('reservado_nuevo'),
        'motivo','referencia','actor','usuario_id','pedido_detalle_id','grupo_operacion',r=>boton('Ver inventario',()=>abrirDetalle(r.inventario_id))];
    const columnasSedes=['sede','unidad',n('registros'),q('existencia'),q('reservado'),q('disponible'),n('stock_bajo')];
    async function tablaPaginada({clave,ruta,consulta,pagina,prefijo,nav,cuerpo,total,mensaje,resultados,columnas,vacio}) {
        const l=lectura(clave);
        resetPagina(prefijo,nav); limpiarMsg(mensaje);if(total)set(total,'Consultando…');
        UI.tabla($(cuerpo),[],columnas,'Consultando…');ocupado(resultados,true);
        try {
            const datos=await get(ruta,{...consulta,pagina},l.signal);
            if(!l.vigente())return;
            const p=paginacion(datos);
            if(p.pagina!==pagina)throw new Error('La página recibida no coincide con la consulta.');
            if(pagina>Math.max(1,p.paginas)) {
                return tablaPaginada({clave,ruta,consulta,pagina:Math.max(1,p.paginas),prefijo,nav,cuerpo,total,mensaje,resultados,columnas,vacio});
            }
            UI.tabla($(cuerpo),datos.registros,columnas,vacio);
            if(total)set(total,conteo(p.total)+' registros encontrados');
            mostrarPagina(prefijo,nav,p);return true;
        }catch(e){
            if(l.vigente()){UI.tabla($(cuerpo),[],columnas,'Consulta no disponible.');if(total)set(total,'Sin resultados disponibles.');msg(mensaje,descripcionError(e),'error');}return false;
        }finally{if(l.vigente()){ocupado(resultados,false);l.terminar();}}
    }
    const listar=(pagina=1)=>tablaPaginada({clave:'listado',ruta:'',consulta:estado.listado,pagina,prefijo:'Listado',nav:'Paginacion',cuerpo:'Filas',
        total:'Total',mensaje:'Mensaje',resultados:'Resultados',columnas:columnasLista,vacio:'No hay inventarios para estos filtros.'});
    const historial=(pagina=1)=>tablaPaginada({clave:'historial',ruta:'movimientos',consulta:estado.historial,pagina,prefijo:'Historial',nav:'HistorialPaginacion',cuerpo:'HistorialFilas',
        total:'HistorialTotal',mensaje:'HistorialMensaje',resultados:'HistorialResultados',columnas:columnasHist,vacio:'No hay movimientos para estos filtros.'});
    const movimientos=(pagina=1)=>{
        if(!estado.ficha||!$('DetalleModal').open)return;
        return tablaPaginada({clave:'movimientos',ruta:estado.idDetalle+'/movimientos',consulta:estado.movimientos,pagina,prefijo:'Movimientos',
            nav:'MovimientosPaginacion',cuerpo:'Movimientos',total:'MovimientosTotal',mensaje:'MovimientosMensaje',resultados:'MovimientosResultados',
            columnas:columnasMov,vacio:'No hay movimientos para estos filtros.'});
    };

    function sedeOpciones(campo,soloActivas=false,excluir=null) {
        const filas=estado.sedes.filter(s=>(!soloActivas||activo(s.activo))&&!igual(s.id,excluir))
            .map(s=>({...s,etiqueta:s.nombre+(s.ciudad?' — '+s.ciudad:'')+(!activo(s.activo)?' (Inactiva)':'')}));
        UI.opciones($(campo),filas,{etiqueta:'etiqueta',inicial:soloActivas?'Selecciona una sede activa':'Todas las sedes'});
    }
    function mostrarAlertas() {
        const lista=$('AlertasLista'), frag=document.createDocumentFragment();
        const agregar=t=>{const li=document.createElement('li');li.textContent=t;frag.append(li);return li;};
        if(estado.resumen){
            const r=estado.resumen.indicadores;
            if(BigInt(String(r.stock_bajo))>0n)agregar(conteo(r.stock_bajo)+' registros activos con stock bajo o en el mínimo.');
            if(BigInt(String(r.agotados))>0n)agregar(conteo(r.agotados)+' registros activos sin disponibilidad.');
        }
        if(estado.avisoIncierto){
            const li=agregar(estado.avisoIncierto);
            li.append(' ',boton('He revisado el registro',()=>{if(UI.confirmar('Confirma que verificaste el estado actual del inventario antes de realizar otra operación.')){estado.avisoIncierto=null;mostrarAlertas();if(estado.ficha)mostrarFicha(estado.ficha);}}));
        }
        if(estado.pendiente){
            const li=agregar('Hay una operación cuyo resultado aún no está confirmado. No registres una nueva operación equivalente.');
            if(estado.pendiente.repetible)li.append(' ',boton('Retomar solicitud original',()=>retomarPendiente()));
        }
        lista.replaceChildren(frag);ocultar('Alertas',!lista.childElementCount);
    }
    const indicadores={Registros:'registros',Activos:'activos',Inactivos:'inactivos',StockBajo:'stock_bajo',Agotados:'agotados',Reservas:'con_reservas'};
    const alcanceResumen=()=>estado.resumenFiltro.sede_id?'Sede: '+sedeNombre(estado.resumenFiltro.sede_id):'Todas las sedes';
    async function resumen(){
        const l=lectura('resumen');
        estado.resumen=null;ocultar('Resumen',false);
        for(const k of Object.keys(indicadores))set('Indicador'+k,'—');
        deshabilitar(['IrRegistros','IrActivos','IrInactivos','IrStockBajo']);
        set('ResumenAlcance',alcanceResumen());set('SedesAlcance',alcanceResumen()+' · Inventarios activos, agrupados por unidad');
        msg('ResumenMensaje','Consultando resumen…');msg('SedesMensaje','Consultando resumen…');ocupado('SedesResultados',true);
        UI.tabla($('SedesFilas'),[],columnasSedes,'Consultando…');mostrarAlertas();
        try{
            const d=await get('resumen',estado.resumenFiltro,l.signal);if(!l.vigente())return;
            if(!d.indicadores||!Array.isArray(d.por_sede_unidad))throw new Error('Resumen incompleto.');
            for(const [k,v] of Object.entries(indicadores)){
                const valor=d.indicadores[v];if(!/^\d+$/.test(String(valor)))throw new Error('Indicador inválido.');
                set('Indicador'+k,conteo(valor));
            }
            UI.tabla($('SedesFilas'),d.por_sede_unidad,columnasSedes,'No hay inventarios activos para esta sede.');
            estado.resumen=d;set('Fecha','Última consulta: '+fecha(d.fecha_consulta)+' (hora Colombia)');
            deshabilitar(['IrRegistros','IrActivos','IrInactivos','IrStockBajo'],false);
            limpiarMsg('ResumenMensaje');limpiarMsg('SedesMensaje');mostrarAlertas();return true;
        }catch(e){if(l.vigente()){estado.resumen=null;for(const k of Object.keys(indicadores))set('Indicador'+k,'—');
            UI.tabla($('SedesFilas'),[],columnasSedes,'Resumen no disponible.');msg('ResumenMensaje',descripcionError(e),'error');msg('SedesMensaje',descripcionError(e),'error');mostrarAlertas();}return false;}
        finally{if(l.vigente()){ocupado('SedesResultados',false);l.terminar();}}
    }
    function cambiarVista(vista,cargar=true){
        if(!VISTAS.includes(vista))return;
        estado.vista=vista;
        for(const v of VISTAS){const b=$('Tab'+v);b.setAttribute('aria-selected',String(v===vista));b.tabIndex=v===vista?0:-1;ocultar('Vista'+v,v!==vista);}
        if(cargar){if(vista==='Movimientos')historial(estado.paginas.Historial||1);
            else if(vista==='Sedes')resumen();else listar(estado.paginas.Listado||1);}
    }
    function irListado(filtros){
        $('Buscar').value='';$('Tipo').value='';$('Limite').value='25';
        $('Sede').value=estado.resumenFiltro.sede_id||'';
        $('Activo').value=filtros.activo||'';$('StockBajo').value=filtros.stock_bajo||'';
        estado.listado=fdatos('Filtros');cambiarVista('Existencias',false);listar();
    }
    function actualizarGeneral(){
        if(estado.accesoBloqueado)return Promise.resolve(false);
        const tareas=[resumen(),listar(estado.paginas.Listado||1)];
        if(estado.vista==='Movimientos')tareas.push(historial(estado.paginas.Historial||1));
        return Promise.allSettled(tareas).then(rs=>rs.every(r=>r.status==='fulfilled'&&r.value===true));
    }
    // Ficha y conciliación
    const accionesFicha=['DetalleRegistrarMovimiento','DetalleTrasladar','DetalleConfigurar','DetalleConciliar'];
    function fichaValida(d,esperado){
        if(!d||!d.inventario||!igual(d.inventario.id,esperado)||!Object.hasOwn(TIPOS,d.inventario.tipo)||
            !/^[a-f0-9]{64}$/.test(d.version_control)||!d.inventario.unidad)
            throw new Error('Ficha de inventario incompleta.');
        saldo(d.inventario,false);return d;
    }
    function saldoOperable(d){
        try{saldo(d.inventario);return activo(d.coincide_ultimo_movimiento)&&!estado.conciliacionesBloqueadas.has(String(d.inventario.id));}
        catch{return false;}
    }
    function operable(d){
        const i=d.inventario;
        return saldoOperable(d)&&activo(i.activo)&&activo(i.sede_activa)&&activo(i.articulo_padre_activo)&&
            (i.tipo!=='VARIANTE'||activo(i.variante_activa));
    }
    function mostrarFicha(d){
        const i=d.inventario,s=saldo(i,false);
        put('Detalle',{
            Nombre:nombre(i),Identificador:'Inventario #'+i.id,SedeNombre:'Sede: '+i.sede,
            Estado:textoEstado(i.activo),Alerta:textoAlerta(i),Existencia:cantidad(i.existencia),Reservado:cantidad(i.reservado),
            Disponible:cantidad(i.disponible),StockMinimo:cantidad(i.stock_minimo),Id:i.id,SedeId:i.sede_id,
            Tipo:TIPOS[i.tipo],ArticuloId:i.articulo_id,Codigo:i.codigo,Variante:i.variante,Unidad:i.unidad,
            Creado:fecha(i.created_at),Actualizado:fecha(i.updated_at),CreadoPor:i.creado_por,ActualizadoPor:i.actualizado_por,
            UltimoMovimiento:d.ultimo_movimiento_id
        });
        $('DetalleEstado').dataset.estado=activo(i.activo)?'activo':'inactivo';
        $('DetalleAlerta').dataset.estado=activo(i.stock_bajo)&&activo(i.activo)?'advertencia':'normal';
        const cadenaValida=saldoOperable(d);
        msg('DetalleCadena',cadenaValida?'El saldo coincide con el último movimiento registrado.':
            'El saldo o la cadena requiere revisión. Verifica la conciliación antes de realizar operaciones.',cadenaValida?'exito':'advertencia');
        ocultar('DetalleFicha',false);
        deshabilitar(['DetalleActualizar','DetalleConciliar','MovimientosControles','MovimientosConsultar'],false);
        deshabilitar(['DetalleRegistrarMovimiento'],!operable(d)||!!estado.pendiente||!!estado.avisoIncierto);
        deshabilitar(['DetalleTrasladar'],!operable(d)||s.d===0n||!!estado.pendiente||!!estado.avisoIncierto||
            !estado.sedes.some(x=>activo(x.activo)&&!igual(x.id,i.sede_id)));
        deshabilitar(['DetalleConfigurar'],!saldoOperable(d)||!!estado.pendiente||!!estado.avisoIncierto);
    }
    function limpiarDetalle(){
        for(const k of ['detalle','movimientos','conciliacion','accion'])cancelar(k);
        estado.ficha=null;deshabilitar(accionesFicha);deshabilitar(['DetalleActualizar','MovimientosControles','MovimientosConsultar','ConciliacionActualizar']);
        ocultar('DetalleFicha');ocultar('Conciliacion');ocultar('ConciliacionResultado');ocultar('ConciliacionAdvertencia');
        resetPagina('Movimientos','MovimientosPaginacion');UI.tabla($('Movimientos'),[],columnasMov,'Pendiente de consulta.');
        set('MovimientosTotal','Sin resultados consultados.');limpiarMsg('MovimientosMensaje');
    }
    async function cargarDetalle(){
        if(!$('DetalleModal').open||estado.idDetalle==null)return;
        const esperado=estado.idDetalle;
        limpiarDetalle();
        const l=lectura('detalle');msg('DetalleMensaje','Consultando inventario…');ocupado('DetalleFicha',true);
        try{
            const d=fichaValida(await get(String(esperado),{},l.signal),esperado);
            if(!l.vigente()||!$('DetalleModal').open)return;
            estado.ficha=d;mostrarFicha(d);limpiarMsg('DetalleMensaje');return await movimientos();
        }catch(e){if(l.vigente()){
            msg('DetalleMensaje',descripcionError(e),'error');
            // La ficha se oculta si los datos no son confiables; se puede cerrar y volver a abrir.
            estado.ficha=null;ocultar('DetalleFicha');
        }return false;}finally{if(l.vigente()){ocupado('DetalleFicha',false);l.terminar();}}
    }
    async function abrirDetalle(v){
        if(estado.accesoBloqueado||estado.operacion||estado.escribiendo)return;
        try{estado.idDetalle=id(v);}catch{return;}
        estado.ficha=null;estado.movimientos={limite:25};$('MovimientosFiltros').reset();
        if(!$('DetalleModal').open)UI.abrirModal($('DetalleModal'));
        return cargarDetalle();
    }
    async function conciliar(){
        if(!estado.ficha||!$('DetalleModal').open)return;
        const l=lectura('conciliacion'),esperado=estado.idDetalle;ocultar('Conciliacion',false);ocultar('ConciliacionResultado');
        ocultar('ConciliacionAdvertencia');deshabilitar(['ConciliacionActualizar']);msg('ConciliacionMensaje','Verificando saldos y cadena de movimientos…');
        try{
            const d=await get(esperado+'/conciliacion',{},l.signal);
            if(!l.vigente())return;
            const i=d.inventario,h=d.historial,r=d.reservas;
            if(!i||!h||!r||!igual(i.id,esperado)||!['CONCILIADO','REQUIERE_REVISION'].includes(d.estado))throw new Error('Conciliación inválida.');
            put('Conciliacion',{Movimientos:conteo(h.movimientos),Rupturas:conteo(h.rupturas),Invalidos:conteo(h.movimientos_invalidos),
                ExistenciaActual:cantidad(i.existencia),ExistenciaHistorica:cantidad(h.existencia_historica),CoincideExistencia:siNo(h.coincide_existencia),
                ReservadoActual:cantidad(i.reservado),ReservadoHistorico:cantidad(h.reservado_historico),CoincideReservado:siNo(h.coincide_reservado),
                CoincideUltimo:siNo(d.coincide_ultimo_movimiento),LineasMovimientos:conteo(r.lineas_con_movimientos),LineasNegativas:conteo(r.lineas_negativas),
                LineasReservadas:conteo(r.lineas_reservadas),ReservadoPedidos:cantidad(r.reservado_de_pedidos),CoincideReservas:siNo(r.coincide_reservas)});
            const correcta=d.estado==='CONCILIADO';
            msg('ConciliacionEstado',correcta?'Conciliado':'Requiere revisión',correcta?'exito':'advertencia');
            if(!correcta)msg('ConciliacionAdvertencia','No corrijas el saldo manualmente. Revisa movimientos, reservas y sus documentos relacionados.','advertencia');
            ocultar('ConciliacionResultado',false);limpiarMsg('ConciliacionMensaje');
            // Si la conciliación detecta anomalías, exigir revisión de la ficha.
            if(!correcta){
                estado.conciliacionesBloqueadas.add(String(esperado));
                deshabilitar(['DetalleRegistrarMovimiento','DetalleTrasladar','DetalleConfigurar']);
            }else{
                estado.conciliacionesBloqueadas.delete(String(esperado));
                if(estado.ficha&&igual(estado.idDetalle,esperado))mostrarFicha(estado.ficha);
            }
        }catch(e){if(l.vigente())msg('ConciliacionMensaje',descripcionError(e),'error');}
        finally{if(l.vigente()){deshabilitar(['ConciliacionActualizar'],false);l.terminar();}}
    }

    // Selección paginada de artículos: no se confunde el ID de catálogo
    // con el ID de inventario, ni un artículo base con sus variantes.
    function limpiarSeleccion(){
        estado.seleccion=null;$('CrearArticuloId').value='';ocultar('CrearSeleccion');
        set('CrearCantidadAyuda','Selecciona un artículo para determinar su unidad.');
        $('CrearConfirmar').checked=false;deshabilitar(['CrearQuitarArticulo','CrearGuardar']);
    }
    function reiniciarArticulos(){
        cancelar('articulos');estado.consultaArticulos=null;limpiarSeleccion();
        resetPagina('CrearArticulos','CrearArticulosPaginacion');
        UI.tabla($('CrearArticulosFilas'),[],columnasArticulos,'Selecciona sede y tipo de artículo.');
        ocupado('CrearArticulosResultados',false);limpiarMsg('CrearArticulosMensaje');
        deshabilitar(['CrearBuscarBoton'],!$('CrearSede').value||!$('CrearTipo').value);
    }
    function seleccionarArticulo(r){
        if(estado.escribiendo||estado.pendiente||!estado.consultaArticulos||!$('CrearModal').open)return;
        const c=estado.consultaArticulos;
        if(!igual(c.sede_id,$('CrearSede').value)||c.tipo!==$('CrearTipo').value||r.tipo!==c.tipo||r.inventario_id!=null||!r.unidad)return;
        estado.seleccion=Object.freeze({...r,sede_id:c.sede_id});
        $('CrearArticuloId').value=String(id(r.id));
        put('CrearSeleccion',{Id:r.id,Nombre:r.nombre,Codigo:r.codigo,Unidad:r.unidad});
        ocultar('CrearSeleccion',false);deshabilitar(['CrearQuitarArticulo'],false);
        set('CrearCantidadAyuda',String(r.unidad).trim().toUpperCase()==='UND'?'UND: solo cantidades enteras.':'Unidad: '+r.unidad+'; admite hasta tres decimales.');
        $('CrearConfirmar').checked=false;validarFormulario('Crear');
    }
    function verExistente(r){
        if(estado.escribiendo||estado.pendiente)return;
        cerrarOperacion('Crear');abrirDetalle(r.inventario_id);
    }
    const columnasArticulos=['id','codigo','nombre','nombre_base','unidad',r=>r.inventario_id==null?'Sin inventario':'#'+r.inventario_id,
        r=>r.inventario_id==null?boton('Seleccionar',()=>seleccionarArticulo(r)):boton('Ver inventario',()=>verExistente(r))];
    async function articulos(pagina=1,nueva=false){
        if(!$('CrearModal').open||estado.escribiendo||estado.pendiente)return;
        if(nueva||!estado.consultaArticulos){
            reiniciarArticulos();
            try{
                const tipo=$('CrearTipo').value;
                if(!Object.hasOwn(TIPOS,tipo))throw new Error('Selecciona el tipo de artículo.');
                estado.consultaArticulos={sede_id:id($('CrearSede').value),tipo,buscar:$('CrearBuscar').value.trim(),limite:25};
            }catch(e){msg('CrearArticulosMensaje',e.message,'advertencia');return;}
        }
        return tablaPaginada({clave:'articulos',ruta:'articulos',consulta:estado.consultaArticulos,pagina,prefijo:'CrearArticulos',
            nav:'CrearArticulosPaginacion',cuerpo:'CrearArticulosFilas',mensaje:'CrearArticulosMensaje',resultados:'CrearArticulosResultados',
            columnas:columnasArticulos,vacio:'No hay artículos activos que coincidan.'});
    }

    // Preparación de cada diálogo. Se consulta una versión nueva al abrir
    // una acción desde la ficha, antes de mostrar el formulario editable.
    function nuevaOperacionPermitida(){
        if(estado.accesoBloqueado||!estado.listo||estado.escribiendo||estado.operacion||estado.actualizandoOperacion)return false;
        if(estado.pendiente||estado.avisoIncierto){msg('Mensaje','Primero resuelve la solicitud pendiente.','advertencia');return false;}
        return true;
    }
    function abrirFormulario(p){
        estado.operacion=p;
        const f=$(p+'Formulario');f.reset();
        limpiarMsg(p+'Mensaje');limpiarMsg(p+'Error');
        $(p+'Guardar').textContent=nombresGuardar[p];
        deshabilitar([p+'Campos'],false);deshabilitar([p+'Guardar']);
        deshabilitar([p+'Cancelar','Cerrar'+p],false);
        UI.abrirModal($(p+'Modal'));
    }
    function abrirCrear(){
        if(!nuevaOperacionPermitida())return;
        abrirFormulario('Crear');sedeOpciones('CrearSede',true);$('CrearSede').value='';
        reiniciarArticulos();$('CrearStockMinimo').value='0.000';
        if(!estado.sedes.some(s=>activo(s.activo)))msg('CrearMensaje','No existen sedes activas.','advertencia');
        validarFormulario('Crear');
    }
    async function prepararOperacion(p){
        if(!nuevaOperacionPermitida()||!estado.ficha||!$('DetalleModal').open)return;
        const esperado=estado.idDetalle,l=lectura('accion');
        const botones=['DetalleRegistrarMovimiento','DetalleTrasladar','DetalleConfigurar','DetalleActualizar','DetalleConciliar'];
        deshabilitar(botones);msg('DetalleMensaje','Actualizando la ficha antes de continuar…');
        try{
            const d=fichaValida(await get(String(esperado),{},l.signal),esperado);
            if(!l.vigente()||!$('DetalleModal').open)return;
            estado.ficha=d;mostrarFicha(d);limpiarMsg('DetalleMensaje');
            ocultar('Conciliacion');ocultar('ConciliacionResultado');
            if(!saldoOperable(d))throw new Error('El saldo requiere conciliación antes de modificarlo.');
            if(p!=='Configurar'&&!operable(d))throw new Error('La sede, el artículo y el inventario deben estar activos.');
            if(p==='Traslado'&&saldo(d.inventario).d===0n)throw new Error('No hay existencia disponible para trasladar.');
            if(p==='Traslado'&&!estado.sedes.some(s=>activo(s.activo)&&!igual(s.id,d.inventario.sede_id)))throw new Error('No hay otra sede activa.');
            // Generar UUID antes de abrir: si el contexto no es seguro, no
            // mostrar un formulario que no podrá enviar la solicitud.
            const uuid=p==='Configurar'?null:U.uuid();
            estado.origen=d;estado.destino=null;abrirFormulario(p);
            const i=d.inventario;
            if(p==='Configurar'){
                $('ConfigurarVersionControl').value=d.version_control;
                put('Configurar',{InventarioId:i.id,Articulo:nombre(i),Sede:i.sede,Unidad:i.unidad,Existencia:cantidad(i.existencia),Reservado:cantidad(i.reservado)});
                $('ConfigurarStockMinimo').value=decimal(cantidadInterna(i.stock_minimo,i.unidad));
                $('ConfigurarActivo').value=activo(i.activo)?'1':'0';
                if(saldo(i).e!==0n||saldo(i).r!==0n)msg('ConfigurarBloqueo','No se puede desactivar mientras exista inventario físico o reservado.','advertencia');
                else limpiarMsg('ConfigurarBloqueo');
                set('ConfigurarAyuda','El mínimo se expresa en '+i.unidad+'. No modifica el saldo.');
            }else if(p==='RegistrarMovimiento'){
                $('RegistrarMovimientoVersionControl').value=d.version_control;$('RegistrarMovimientoIdempotencia').value=uuid;
                put('RegistrarMovimiento',{InventarioId:i.id,Articulo:nombre(i),Sede:i.sede,Unidad:i.unidad,
                    Existencia:cantidad(i.existencia),Reservado:cantidad(i.reservado),Disponible:cantidad(i.disponible)});
                set('RegistrarMovimientoCantidadAyuda','Unidad: '+i.unidad+(String(i.unidad).trim().toUpperCase()==='UND'?'; solo cantidades enteras.':'; hasta tres decimales.'));
                ocultar('RegistrarMovimientoEstimacion');
            }else{
                $('TrasladoOrigenId').value=String(i.id);$('TrasladoVersionOrigen').value=d.version_control;$('TrasladoIdempotencia').value=uuid;
                put('TrasladoOrigen',{Inventario:i.id,Articulo:nombre(i),Sede:i.sede,Unidad:i.unidad,Existencia:cantidad(i.existencia),
                    Reserva:cantidad(i.reservado),Disponible:cantidad(i.disponible)});
                sedeOpciones('TrasladoSedeDestino',true,i.sede_id);$('TrasladoSedeDestino').value='';
                set('TrasladoAyuda','Unidad: '+i.unidad+'. El traslado no modifica reservas.');
                reiniciarDestino();
            }
            validarFormulario(p);
        }catch(e){if(l.vigente()){
            msg('DetalleMensaje',e instanceof A.ErrorAPI?e.message:e.message||'No fue posible preparar la operación.','error');
            if(estado.operacion===p)cerrarOperacion(p);
        }}finally{if(l.vigente()){l.terminar();if(estado.ficha&&!estado.operacion)mostrarFicha(estado.ficha);}}
    }
    function reiniciarDestino(){
        cancelar('destino');estado.destino=null;
        $('TrasladoVersionDestino').value='';
        UI.opciones($('TrasladoDestinoId'),[],{inicial:'Consulta los inventarios compatibles'});
        deshabilitar(['TrasladoDestinoId']);deshabilitar(['TrasladoConsultarDestino'],!$('TrasladoSedeDestino').value);
        ocultar('TrasladoDestinoFicha');ocultar('TrasladoSinDestino');ocultar('TrasladoEstimacion');
        limpiarMsg('TrasladoDestinoMensaje');$('TrasladoConfirmar').checked=false;deshabilitar(['TrasladoGuardar']);
    }
    async function buscarDestino(){
        if(!estado.origen||!$('TrasladoModal').open||estado.escribiendo||estado.pendiente)return;
        reiniciarDestino();
        const l=lectura('destino');deshabilitar(['TrasladoConsultarDestino']);msg('TrasladoDestinoMensaje','Buscando inventario compatible…');
        try{
            const o=estado.origen.inventario,sede=id($('TrasladoSedeDestino').value);
            if(igual(o.sede_id,sede))throw new Error('Selecciona otra sede.');
            const buscar=o.variante||o.nombre||o.codigo||'';
            // /articulos identifica el artículo exacto y devuelve su ID de
            // inventario en esa sede. La API mantiene el nivel base/variante.
            const consulta={tipo:o.tipo,sede_id:sede,buscar,limite:100};
            let r=null;
            for(let pagina=1;pagina<=1000;pagina++){
                const d=await get('articulos',{...consulta,pagina},l.signal);
                if(!l.vigente())return;
                const p=paginacion(d);
                r=d.registros.find(a=>a.tipo===o.tipo&&igual(a.id,o.articulo_id))||null;
                if(r||pagina>=p.paginas)break;
                if(pagina===1000)throw new Error('No fue posible completar la búsqueda. Revisa el artículo en Catálogo.');
            }
            if(!r||r.inventario_id==null){
                ocultar('TrasladoSinDestino',false);msg('TrasladoDestinoMensaje','No se encontró un inventario para el mismo artículo en esa sede.','advertencia');return;
            }
            const d=fichaValida(await get(String(id(r.inventario_id)),{},l.signal),r.inventario_id);
            if(!l.vigente()||!$('TrasladoModal').open||!igual(sede,$('TrasladoSedeDestino').value))return;
            const i=d.inventario;
            if(!operable(d)||i.tipo!==o.tipo||!igual(i.articulo_id,o.articulo_id)||i.unidad!==o.unidad||
                !igual(i.sede_id,sede)||igual(i.id,o.id))
                throw new Error('El destino no está habilitado o no coincide con el artículo y la unidad del origen.');
            estado.destino=d;
            UI.opciones($('TrasladoDestinoId'),[{id:i.id,nombre:'#'+i.id+' · '+nombre(i)}],{inicial:null,seleccionado:i.id});
            $('TrasladoDestinoId').value=String(i.id);$('TrasladoVersionDestino').value=d.version_control;
            deshabilitar(['TrasladoDestinoId'],false);
            put('TrasladoDestino',{Inventario:i.id,Articulo:nombre(i),SedeNombre:i.sede,Unidad:i.unidad,
                Existencia:cantidad(i.existencia),Reserva:cantidad(i.reservado),Disponible:cantidad(i.disponible)});
            ocultar('TrasladoDestinoFicha',false);limpiarMsg('TrasladoDestinoMensaje');validarFormulario('Traslado');
        }catch(e){if(l.vigente())msg('TrasladoDestinoMensaje',e instanceof A.ErrorAPI?e.message:e.message||'No fue posible consultar el destino.','error');}
        finally{if(l.vigente()){deshabilitar(['TrasladoConsultarDestino'],false);l.terminar();}}
    }
    function construirSolicitud(p,previsualizar=false){
        const confirmar=$(p+'Confirmar').checked===true;
        const exigirConfirmacion=()=>{if(!previsualizar&&!confirmar)throw new Error('Confirma expresamente la operación.');};
        if(p==='Crear'){
            const a=estado.seleccion,sede=id($('CrearSede').value),tipo=$('CrearTipo').value;
            if(!a||!igual(a.sede_id,sede)||a.tipo!==tipo||!igual(a.id,$('CrearArticuloId').value))throw new Error('Selecciona un artículo para esta sede.');
            exigirConfirmacion();
            return {ruta:'',metodo:'POST',datos:{sede_id:sede,tipo,articulo_id:id(a.id),
                stock_minimo:decimal(cantidadInterna($('CrearStockMinimo').value,a.unidad)),confirmar:true}};
        }
        const origen=estado.origen;
        if(!origen)throw new Error('Actualiza la ficha antes de continuar.');
        const i=origen.inventario;
        if(p==='Configurar'){
            const a=$('ConfigurarActivo').value;
            if(!['0','1'].includes(a))throw new Error('Selecciona el estado del inventario.');
            const s=saldo(i);
            if(a==='0'&&(s.e!==0n||s.r!==0n))throw new Error('Solo se puede desactivar un inventario con saldo físico y reservado en cero.');
            if(a==='1'&&!activo(i.activo)&&(!activo(i.sede_activa)||!activo(i.articulo_padre_activo)||(i.tipo==='VARIANTE'&&!activo(i.variante_activa))))
                throw new Error('No se puede activar un inventario con sede o artículo inactivos.');
            exigirConfirmacion();
            return {ruta:String(i.id),metodo:'PATCH',datos:{version_control:origen.version_control,
                stock_minimo:decimal(cantidadInterna($('ConfigurarStockMinimo').value,i.unidad)),activo:a==='1',confirmar:true}};
        }
        const c=cantidadInterna($(p+'Cantidad').value,i.unidad,true);
        if(p==='RegistrarMovimiento'){
            const tipo=$('RegistrarMovimientoTipo').value;
            if(!MANUALES.includes(tipo))throw new Error('Selecciona un movimiento manual permitido.');
            const nuevo=calcular(i,c,['ENTRADA','AJUSTE_ENTRADA'].includes(tipo));
            put('RegistrarMovimiento',nuevo);ocultar('RegistrarMovimientoEstimacion',false);
            const motivo=textoValidado($('RegistrarMovimientoMotivo').value,5,500,'El motivo',true);
            const referencia=textoValidado($('RegistrarMovimientoReferencia').value,0,100,'La referencia');
            exigirConfirmacion();
            return {ruta:i.id+'/movimientos',metodo:'POST',datos:{version_control:origen.version_control,
                idempotencia:$('RegistrarMovimientoIdempotencia').value,tipo,cantidad:decimal(c),motivo,referencia,confirmar:true}};
        }
        const destino=estado.destino;
        if(!destino||!igual(destino.inventario.id,$('TrasladoDestinoId').value)||!igual(destino.inventario.sede_id,$('TrasladoSedeDestino').value))
            throw new Error('Consulta y selecciona un inventario de destino compatible.');
        const d=destino.inventario;
        if(d.tipo!==i.tipo||!igual(d.articulo_id,i.articulo_id)||d.unidad!==i.unidad||igual(d.sede_id,i.sede_id)||igual(d.id,i.id))
            throw new Error('El destino debe pertenecer al mismo artículo, unidad y otra sede.');
        put('TrasladoOrigen',calcular(i,c,false));put('TrasladoDestino',calcular(d,c,true));ocultar('TrasladoEstimacion',false);
        const motivo=textoValidado($('TrasladoMotivo').value,5,500,'El motivo',true);
        const referencia=textoValidado($('TrasladoReferencia').value,0,100,'La referencia');
        exigirConfirmacion();
        return {ruta:'traslados',metodo:'POST',datos:{origen_id:id(i.id),destino_id:id(d.id),version_control_origen:origen.version_control,
            version_control_destino:destino.version_control,cantidad:decimal(c),motivo,referencia,
            idempotencia:$('TrasladoIdempotencia').value,confirmar:true}};
    }
    function validarFormulario(p,mostrarError=false){
        if(estado.accesoBloqueado||estado.operacion!==p||estado.escribiendo||estado.pendiente)return;
        if(p==='RegistrarMovimiento')ocultar('RegistrarMovimientoEstimacion');
        if(p==='Traslado')ocultar('TrasladoEstimacion');
        try{
            construirSolicitud(p,true);
            deshabilitar([p+'Guardar'],!$(p+'Confirmar').checked);
            limpiarMsg(p+'Error');return true;
        }catch(e){
            deshabilitar([p+'Guardar']);
            if(mostrarError)msg(p+'Error',e.message,'advertencia');
            else limpiarMsg(p+'Error');
            return false;
        }
    }

    // Escrituras: una sola operación en curso. Ante un resultado incierto,
    // se conserva el cuerpo exacto de movimiento/traslado en memoria.
    // No se persisten motivos ni otros datos operativos en almacenamiento web.
    function bloquearOperacion(p,bloquear){
        deshabilitar([p+'Campos',p+'Guardar',p+'Cancelar','Cerrar'+p],bloquear);
        ocupado(p+'Formulario',bloquear);
    }
    function cerrarOperacion(p,forzar=false){
        if(estado.operacion!==p||estado.escribiendo)return;
        if(!forzar&&estado.pendiente?.prefijo===p&&estado.pendiente.repetible){
            if(!UI.confirmar('El resultado sigue sin confirmarse. Puedes consultar los movimientos y retomar exactamente la misma solicitud mientras esta página permanezca abierta. ¿Cerrar el formulario?'))return;
        }
        if(p==='Crear')cancelar('articulos');
        if(p==='Traslado')cancelar('destino');
        estado.operacion=null;
        if(!$(p+'Modal').open)return;
        UI.cerrarModal($(p+'Modal'));
        if(!estado.pendiente){estado.origen=null;estado.destino=null;estado.seleccion=null;}
        if(estado.ficha&&$('DetalleModal').open)mostrarFicha(estado.ficha);
    }
    function incierto(error){
        const codigos=['COMMIT_INCIERTO','COMERCIAL_COMMIT_INCIERTO','RESPUESTA_INVALIDA','ACCESO_REQUERIDO'];
        return !(error instanceof A.ErrorAPI)||!error.status||error.status===408||error.status>=500||
            codigos.includes(error.codigo)||codigos.includes(error.code);
    }
    function congelar(p,solicitud){
        const datos=Object.freeze({...solicitud.datos});
        return Object.freeze({prefijo:p,ruta:solicitud.ruta,metodo:solicitud.metodo,datos,
            repetible:typeof datos.idempotencia==='string',idDetalle:estado.idDetalle});
    }
    function mostrarPendiente(p){
        const anterior=estado.pendiente;
        if(!anterior||anterior.prefijo!==p)return;
        deshabilitar([p+'Campos']);deshabilitar([p+'Cancelar','Cerrar'+p],false);
        $(p+'Guardar').textContent='Reintentar misma solicitud';
        deshabilitar([p+'Guardar'],!anterior.repetible);
        msg(p+'Mensaje','No se pudo confirmar el resultado. Conservamos la solicitud original sin cambiar su clave ni su contenido. Consulta el historial o vuelve a enviar exactamente esta solicitud. No crees otra equivalente.','advertencia');
        mostrarAlertas();
    }
    function retomarPendiente(){
        const x=estado.pendiente;
        if(estado.accesoBloqueado||!x?.repetible||estado.escribiendo||estado.operacion)return;
        estado.operacion=x.prefijo;
        UI.abrirModal($(x.prefijo+'Modal'));mostrarPendiente(x.prefijo);
    }
    function confirmarRespuesta(p,r,solicitud){
        if(!r||!(r.ok===true||r.success===true)||!r.datos||typeof r.datos!=='object')throw new Error('Resultado no confirmado.');
        const d=r.datos,b=solicitud.datos;
        if(p==='Crear'){
            const i=d.inventario;
            if(!i||!igual(i.sede_id,b.sede_id)||i.tipo!==b.tipo||!igual(i.articulo_id,b.articulo_id))throw new Error('Creación no confirmada.');
            fichaValida(d,id(i.id));
            if(cantidadInterna(i.stock_minimo,i.unidad)!==cantidadInterna(b.stock_minimo,i.unidad)||
                !activo(i.activo)||saldo(i).e!==0n||saldo(i).r!==0n)throw new Error('Creación no confirmada.');
        }else if(p==='Configurar'){
            fichaValida(d,id(solicitud.ruta));
            const i=d.inventario;
            if(![true,false,1,0,'1','0'].includes(i.activo)||activo(i.activo)!==b.activo||
                cantidadInterna(i.stock_minimo,i.unidad)!==cantidadInterna(b.stock_minimo,i.unidad))
                throw new Error('Configuración no confirmada.');
        }else if(p==='RegistrarMovimiento'){
            if(!d.movimiento||typeof d.repetido!=='boolean'||!igual(d.movimiento.inventario_id,solicitud.ruta.split('/')[0])||
                d.movimiento.tipo!==b.tipo||cantidadInterna(d.movimiento.cantidad)!==cantidadInterna(b.cantidad))throw new Error('Movimiento no confirmado.');
        }else{
            if(d.grupo_operacion!==b.idempotencia||!Array.isArray(d.movimientos)||d.movimientos.length!==2||typeof d.repetido!=='boolean'||
                !d.movimientos.some(x=>x.tipo==='TRASLADO_SALIDA'&&igual(x.inventario_id,b.origen_id))||
                !d.movimientos.some(x=>x.tipo==='TRASLADO_ENTRADA'&&igual(x.inventario_id,b.destino_id))||
                !d.movimientos.every(x=>cantidadInterna(x.cantidad)===cantidadInterna(b.cantidad)))
                throw new Error('Traslado no confirmado.');
        }
        return d;
    }
    async function enviarOperacion(p){
        if(estado.accesoBloqueado||estado.escribiendo||estado.operacion!==p)return;
        const previa=estado.pendiente;
        if(previa&&(previa.prefijo!==p||!previa.repetible))return;
        let solicitud;
        try{
            if(previa)solicitud=previa;
            else{
                if(!$(p+'Formulario').reportValidity())return;
                solicitud=congelar(p,construirSolicitud(p));
            }
        }catch(e){msg(p+'Error',e.message,'advertencia');return;}
        estado.escribiendo=true;bloquearOperacion(p,true);limpiarMsg(p+'Error');msg(p+'Mensaje','Registrando operación. No cierres ni recargues esta página…');
        let confirmada=false;
        try{
            const r=solicitud.metodo==='PATCH'?await A.patch(MODULO,solicitud.ruta,solicitud.datos):
                await A.post(MODULO,solicitud.ruta,solicitud.datos);
            const d=confirmarRespuesta(p,r,solicitud);
            confirmada=true;
            if(estado.accesoBloqueado){estado.pendiente=null;estado.escribiendo=false;return;}
            estado.actualizandoOperacion=true;estado.pendiente=null;estado.escribiendo=false;bloquearOperacion(p,false);
            cerrarOperacion(p,true);mostrarAlertas();
            const mensaje=r.mensaje||r.message||'Operación realizada correctamente.';
            // No confiar en el saldo estimado ni en una ficha anterior:
            // refrescar tanto los indicadores como el registro y su historial.
            const actualizado=await actualizarGeneral();
            if(estado.accesoBloqueado){estado.actualizandoOperacion=false;return;}
            let fichaActualizada=true;
            if(p==='Crear'){fichaActualizada=await abrirDetalle(d.inventario.id);}
            else if(previa&&solicitud.idDetalle!=null&&!igual(estado.idDetalle,solicitud.idDetalle)){fichaActualizada=await abrirDetalle(solicitud.idDetalle);}
            else if($('DetalleModal').open){fichaActualizada=await cargarDetalle();}
            if(estado.accesoBloqueado){estado.actualizandoOperacion=false;return;}
            const lecturaOk=actualizado&&fichaActualizada;
            const aviso=lecturaOk?mensaje:mensaje+' No se actualizaron todos los datos. Consulta el inventario; no repitas la operación.';
            msg('Mensaje',aviso,lecturaOk?'exito':'advertencia');
            if($('DetalleModal').open&&estado.ficha)msg('DetalleMensaje',aviso,lecturaOk?'exito':'advertencia');
            estado.actualizandoOperacion=false;
        }catch(e){
            estado.actualizandoOperacion=false;estado.escribiendo=false;
            if(estado.accesoBloqueado){
                if(!confirmada&&solicitud.repetible)estado.pendiente=solicitud;
                if(!confirmada&&!solicitud.repetible)estado.avisoIncierto='Consulta el estado del inventario antes de repetir la operación.';
                return;
            }
            // Una respuesta ya confirmada no se convierte en una escritura incierta
            // por un fallo posterior al actualizar la interfaz.
            if(confirmada){
                estado.pendiente=null;
                if(estado.operacion===p){
                    bloquearOperacion(p,false);
                    cerrarOperacion(p,true);
                }
                if($('DetalleModal').open)limpiarDetalle();
                const aviso='La operación fue confirmada, pero no se pudo actualizar la pantalla. Consulta nuevamente el inventario; no repitas la operación.';
                msg('Mensaje',aviso,'advertencia');
                if($('DetalleModal').open)msg('DetalleMensaje',aviso,'advertencia');
                return;
            }
            bloquearOperacion(p,false);
            if(previa||incierto(e)){
                if(solicitud.repetible){
                    estado.pendiente=solicitud;mostrarPendiente(p);
                    msg(p+'Error',e instanceof A.ErrorAPI?e.message:'La respuesta de la operación no fue concluyente.','advertencia');
                }else{
                    // Crear/configurar no ofrecen replay idempotente: cerrar
                    // y consultar el estado antes de intentar cambiarlo de nuevo.
                    const aviso='El resultado no pudo confirmarse. No repitas la creación o configuración sin verificar el inventario actual. Consulta el registro y su historial.';
                    estado.avisoIncierto=aviso;cerrarOperacion(p,true);mostrarAlertas();await actualizarGeneral();
                    if($('DetalleModal').open)await cargarDetalle();
                    if(estado.accesoBloqueado)return;
                    if(estado.ficha)mostrarFicha(estado.ficha);
                    msg('Mensaje',aviso,'advertencia');if($('DetalleModal').open)msg('DetalleMensaje',aviso,'advertencia');
                }
                return;
            }
            if(e.status===409){
                estado.actualizandoOperacion=true;cerrarOperacion(p,true);await actualizarGeneral();
                if($('DetalleModal').open)await cargarDetalle();
                if(estado.accesoBloqueado){estado.actualizandoOperacion=false;return;}
                msg('Mensaje',e.message,'advertencia');if($('DetalleModal').open)msg('DetalleMensaje',e.message,'advertencia');
                estado.actualizandoOperacion=false;return;
            }
            msg(p+'Error',descripcionError(e),'error');validarFormulario(p);
            // No borrar el mensaje que devolvió la API durante la validación.
            msg(p+'Error',descripcionError(e),'error');
        }
    }

    // Eventos de navegación, filtros, controles de escritura y modales.
    for(const v of VISTAS){
        $('Tab'+v).addEventListener('click',()=>cambiarVista(v));
        $('Tab'+v).addEventListener('keydown',e=>{
            const i=VISTAS.indexOf(v);
            const j={ArrowLeft:(i+VISTAS.length-1)%VISTAS.length,ArrowRight:(i+1)%VISTAS.length,Home:0,End:VISTAS.length-1}[e.key];
            if(j===undefined)return;e.preventDefault();cambiarVista(VISTAS[j]);$('Tab'+VISTAS[j]).focus();
        });
    }
    function filtros(form,clave,fn,mensaje,validar=()=>{}){
        $(form).addEventListener('submit',e=>{
            e.preventDefault();try{const q=fdatos(form);validar(q);estado[clave]=q;fn();}
            catch(error){msg(mensaje,error.message||'Filtros inválidos.','advertencia');}
        });
        $(form).addEventListener('reset',()=>{
            estado[clave]={limite:25};
            if(estado.listo&&(clave!=='movimientos'||estado.ficha))fn();
        });
    }
    filtros('Filtros','listado',listar,'Mensaje');
    filtros('HistorialFiltros','historial',historial,'HistorialMensaje',q=>{if(q.inventario_id)id(q.inventario_id);fechasValidas(q);});
    filtros('MovimientosFiltros','movimientos',movimientos,'MovimientosMensaje',fechasValidas);
    $('ResumenFiltros').addEventListener('submit',e=>{e.preventDefault();estado.resumenFiltro=fdatos('ResumenFiltros');resumen();});
    $('IrRegistros').addEventListener('click',()=>irListado({}));
    $('IrActivos').addEventListener('click',()=>irListado({activo:'1'}));
    $('IrInactivos').addEventListener('click',()=>irListado({activo:'0'}));
    $('IrStockBajo').addEventListener('click',()=>irListado({activo:'1',stock_bajo:'1'}));
    $('SedesActualizar').addEventListener('click',resumen);
    $('Actualizar').addEventListener('click',actualizarGeneral);
    vincularPagina('Listado',listar);vincularPagina('Historial',historial);vincularPagina('Movimientos',movimientos);
    vincularPagina('CrearArticulos',p=>articulos(p));
    $('DetalleActualizar').addEventListener('click',cargarDetalle);
    $('DetalleConciliar').addEventListener('click',conciliar);
    $('ConciliacionActualizar').addEventListener('click',conciliar);
    $('DetalleModal').addEventListener('close',()=>{
        if($('DetalleModal').open)return;
        limpiarDetalle();estado.idDetalle=null;
    });
    $('Nuevo').addEventListener('click',abrirCrear);
    $('DetalleConfigurar').addEventListener('click',()=>prepararOperacion('Configurar'));
    $('DetalleRegistrarMovimiento').addEventListener('click',()=>prepararOperacion('RegistrarMovimiento'));
    $('DetalleTrasladar').addEventListener('click',()=>prepararOperacion('Traslado'));
    for(const campo of ['CrearSede','CrearTipo'])$(campo).addEventListener('change',reiniciarArticulos);
    $('CrearBuscar').addEventListener('input',reiniciarArticulos);
    $('CrearBuscar').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();articulos(1,true);}});
    $('CrearBuscarBoton').addEventListener('click',()=>articulos(1,true));
    $('CrearQuitarArticulo').addEventListener('click',limpiarSeleccion);
    $('TrasladoSedeDestino').addEventListener('change',reiniciarDestino);
    $('TrasladoConsultarDestino').addEventListener('click',buscarDestino);
    for(const p of OPERACIONES){
        $(p+'Formulario').addEventListener('submit',e=>{e.preventDefault();enviarOperacion(p);});
        $(p+'Formulario').addEventListener('input',e=>{
            if(e.target!==$(p+'Confirmar'))$(p+'Confirmar').checked=false;
            validarFormulario(p);
        });
        $(p+'Formulario').addEventListener('change',e=>{
            if(e.target!==$(p+'Confirmar'))$(p+'Confirmar').checked=false;
            validarFormulario(p);
        });
        $(p+'Cancelar').addEventListener('click',()=>cerrarOperacion(p));
        $('Cerrar'+p).addEventListener('click',e=>{e.preventDefault();cerrarOperacion(p);});
        $(p+'Modal').addEventListener('cancel',e=>{e.preventDefault();cerrarOperacion(p);});
        $(p+'Modal').addEventListener('close',()=>{
            if($(p+'Modal').open||estado.operacion!==p)return;
            estado.operacion=null;
            if(p==='Crear')cancelar('articulos');
            if(p==='Traslado')cancelar('destino');
        });
    }
    window.addEventListener('beforeunload',e=>{
        if(estado.escribiendo||estado.pendiente||estado.avisoIncierto){e.preventDefault();e.returnValue='';}
    });
    window.addEventListener('pagehide',()=>{for(const k of [...lecturas.keys()])cancelar(k);});
    window.addEventListener('pageshow',e=>{if(e.persisted&&estado.listo&&!estado.escribiendo){
        actualizarGeneral();if($('DetalleModal').open&&!estado.operacion)cargarDetalle();
    }});
    window.addEventListener('comercial:acceso',()=>{
        // No se cancela una escritura ya enviada. Su resultado se procesa
        // sin volver a habilitar formularios ni mostrar información privada.
        if(estado.accesoBloqueado)return;
        estado.accesoBloqueado=true;estado.listo=false;
        for(const k of [...lecturas.keys()])cancelar(k);
        estado.operacion=null;estado.ficha=null;estado.origen=null;estado.destino=null;estado.seleccion=null;
        for(const p of OPERACIONES){
            deshabilitar([p+'Campos',p+'Guardar']);
            if($(p+'Modal').open)UI.cerrarModal($(p+'Modal'));
        }
        if($('DetalleModal').open)UI.cerrarModal($('DetalleModal'));
        deshabilitar(['Nuevo','Actualizar','TabExistencias','TabMovimientos','TabSedes']);
        $('Contenido').before($('Mensaje'));ocultar('Contenido');
        msg('Mensaje','Acceso no disponible. Revisa tu sesión y permisos. Si había una operación en curso, consulta el historial antes de repetirla.','advertencia');
    });
    async function iniciar(){
        const controles=['Nuevo','Actualizar','TabExistencias','TabMovimientos','TabSedes','ResumenControles','ResumenConsultar',
            'Controles','Consultar','HistorialControles','HistorialConsultar','SedesActualizar'];
        ocupado('Contenido',true);msg('Mensaje','Cargando opciones de inventario…');
        const l=lectura('iniciar');
        try{
            const d=await get('opciones',{},l.signal);
            if(!l.vigente())return;
            if(!Array.isArray(d.sedes)||!Array.isArray(d.tipos)||!Object.keys(TIPOS).every(x=>d.tipos.includes(x))||
                !Array.isArray(d.movimientos_manuales)||!MANUALES.every(x=>d.movimientos_manuales.includes(x)))
                throw new Error('Opciones incompletas.');
            estado.sedes=d.sedes;
            for(const k of ['Sede','ResumenSede','HistorialSede'])sedeOpciones(k);
            set('Fecha','Última consulta: '+fecha(d.fecha_consulta)+' (hora Colombia)');
            estado.listo=true;deshabilitar(controles,false);deshabilitar(['Nuevo'],!estado.sedes.some(s=>activo(s.activo)));
            limpiarMsg('Mensaje');await actualizarGeneral();
        }catch(e){
            if(l.vigente()){
                msg('Mensaje',descripcionError(e)+' Recarga la página para reintentar.','error');
                deshabilitar(controles);
            }
        }finally{if(l.vigente()){ocupado('Contenido',false);l.terminar();}}
    }
    iniciar();
})();