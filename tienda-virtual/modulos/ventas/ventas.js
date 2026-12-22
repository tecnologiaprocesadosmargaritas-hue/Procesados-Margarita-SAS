'use strict';

/* PROCESADOS MARGARITA S.A.S. — Gestión Comercial / Ventas
 * Contrato: ventas.html, ventas.routes.js y ComercialAPI / ComercialUI / ComercialUtils.
 * Los cálculos del navegador son estimaciones. Los permisos, saldos, precios, impuestos,
 * movimientos de inventario y transacciones los valida y decide el servidor.
 */
(() => {
    const API = window.ComercialAPI, UI = window.ComercialUI, U = window.ComercialUtils;
    const MODULO = 'ventas';
    const el = n => document.getElementById('ventas' + n);
    const VISTAS = ['PEDIDOS', 'COTIZACIONES', 'PAGOS'];
    const PREF = { PEDIDOS:'Pedidos', COTIZACIONES:'Cotizaciones', PAGOS:'Pagos' };
    const FICHA = { Pedido:'pedidos', Cotizacion:'cotizaciones', Pago:'pagos' };
    const ESTADOS = Object.freeze({
        PENDIENTE:'Pendiente', EN_COTIZACION:'En cotización', COTIZADO:'Cotizado',
        CONFIRMADO:'Confirmado', EN_PREPARACION:'En preparación', LISTO_PARA_ENTREGA:'Listo para entrega',
        DESPACHADO:'Despachado', ENTREGADO:'Entregado', CANCELADO:'Cancelado', RECHAZADO:'Rechazado',
        SOLICITADA:'Solicitada', BORRADOR:'Borrador', ENVIADA:'Emitida', ACEPTADA:'Aceptada',
        RECHAZADA:'Rechazada', VENCIDA:'Vencida', CANCELADA:'Cancelada', SUSTITUIDA:'Sustituida',
        VERIFICADO:'Verificado', ANULADO:'Anulado', LISTA:'Lista', DESPACHADA:'Despachada',
        ENTREGADA:'Entregada', PROGRAMADA:'Programada', APROBADA:'Aprobada', RETIRADA:'Retirada',
        COMPLETADA:'Completada', PROCESANDO:'Procesando', FALLIDA:'Fallida',
        APLICA:'Aplica', NO_APLICA:'No aplica', REGISTRADA:'Registrada', PENDIENTE_REVISION:'Pendiente de revisión',
        RECOGIDA:'Recogida en sede', DOMICILIO:'Domicilio', POR_DEFINIR:'Por definir',
        UNITARIO:'Unitario', LOTE:'Lote', RESERVA:'Reserva', LIBERACION:'Liberación',
        DESPACHO:'Despacho', DEVOLUCION:'Devolución', DEVOLUCION_ARTICULO:'Devolución de artículo',
        REEMBOLSO:'Reembolso', ADMINISTRADOR:'Administrador', CLIENTE:'Cliente', SISTEMA:'Sistema',
        IVA:'IVA', RETEFUENTE:'ReteFuente', RETEICA:'ReteICA'
    });
    const PREVIOS = ['PENDIENTE','EN_COTIZACION','COTIZADO'];
    const ADMITEN_PAGO = ['CONFIRMADO','EN_PREPARACION','LISTO_PARA_ENTREGA'];
    const IMPUESTOS = ['IVA','RETEFUENTE','RETEICA'];
    const MAX_MONTO = 999999999999999n;
    const MAX_LINEAS = 450;
    const s = {
        vista:'PEDIDOS', opciones:null, ficha:null, accion:null, dialogo:null, ocupado:false,
        bloqueado:false, solicitudes:new Map(), resumenTurno:0, reinicioFiltro:false,
        listas:Object.fromEntries(VISTAS.map(v=>[v,{pagina:1,paginas:0,total:0,filtros:{limite:25},cargada:false}])),
        intentosPago:new Map(), estimacionReloj:null
    };
    class Validacion extends Error {}
    const fallo = m => { throw new Validacion(m); };
    const exige = (cond,m) => { if(!cond) fallo(m); };
    const texto = v => v == null || v === '' ? '—' : String(v);
    const etiqueta = v => Object.hasOwn(ESTADOS,v) ? ESTADOS[v] : texto(v);
    const si = v => v === true || v === 1 || v === '1';
    const no = v => v === false || v === 0 || v === '0';
    const siNo = v => si(v) ? 'Sí' : no(v) ? 'No' : '—';
    const nombreEstado = v => v === 'ENVIADA' ? 'Enviada' : etiqueta(v);
    const campo = (f,n) => f.elements.namedItem(n);
    const valor = (f,n) => String(campo(f,n)?.value ?? '').trim();
    const checked = (f,n) => campo(f,n)?.checked === true;
    const igual = (a,b) => String(a)===String(b);
    function id(v) {
        const n=Number(v);
        exige(/^\d+$/.test(String(v))&&Number.isSafeInteger(n)&&n>0&&n<=2147483647,'Identificador inválido.');
        return n;
    }
    function version(v) {
        exige(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),'La ficha no contiene una versión válida. Actualízala.');
        return v;
    }
    function entero(v,min,max,nombre) {
        exige(/^\d+$/.test(String(v))&&Number.isSafeInteger(Number(v))&&Number(v)>=min&&Number(v)<=max,nombre+' está fuera del rango permitido.');
        return Number(v);
    }
    function palabra(v,n,max,min=1,opcional=false,multilinea=true) {
        const t=String(v??'').trim();
        if(!t&&opcional)return null;
        const patron=multilinea?/\x00|[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/:/[\x00-\x1f\x7f]/;
        exige([...t].length>=min&&[...t].length<=max&&!patron.test(t),n+' contiene caracteres inválidos o excede la longitud permitida.');
        return t;
    }
    const motivo = (f,n='motivo') => palabra(valor(f,n),'Motivo o justificación',1000,5);
    function confirmar(f,n) {
        exige(checked(f,n),'Debes confirmar expresamente la operación.');
        return true;
    }
    function decimal(v,escala=2,precision=15) {
        exige(typeof v!=='number'||Number.isSafeInteger(v)&&v>=0,'El servidor debe entregar los decimales exactos como texto.');
        const t=String(v??'').trim().replace(',','.');
        exige(/^\d+(?:\.\d+)?$/.test(t),'Introduce un decimal no negativo, sin separadores de miles.');
        const [a,b='']=t.split('.'), e=a.replace(/^0+(?=\d)/,'');
        exige(e.length<=precision-escala&&b.length<=escala,'El valor excede la precisión permitida.');
        return escala?e+'.'+b.padEnd(escala,'0'):e;
    }
    const cents = v => BigInt(decimal(v).replace('.',''));
    const cant = v => BigInt(decimal(v,3).replace('.',''));
    function monto(v,positivo=false) {
        const x=decimal(v);exige(!positivo||cents(x)>0n,'El monto debe ser mayor que cero.');return x;
    }
    const opcMonto = v => v===''?null:monto(v);
    function formato(n,escala=2) {
        exige(typeof n==='bigint'&&n>=0n&&n<=MAX_MONTO,'El importe excede el rango permitido.');
        const b=10n**BigInt(escala);return n/b+'.'+String(n%b).padStart(escala,'0');
    }
    function redondear(n,d) {exige(n>=0n&&d>0n,'Cálculo inválido.');return(n+d/2n)/d;}
    function moneda(v,divisa='COP') {
        if(v==null||v==='')return '—';
        try {
            const m=U.moneda(decimal(v));
            return divisa==='COP'?m+' COP':m.replace(/^\$\s*/,'')+' '+texto(divisa);
        }catch{return 'Importe inválido';}
    }
    function cantidad(v){try{return v==null?'—':U.formatoCantidad(decimal(v,3));}catch{return 'Cantidad inválida';}}
    function tasa(v,escala) {
        if(v==null)return '—';
        try {
            const t=decimal(v,6,9).replace(/\.?0+$/,'');
            return (t||'0').replace('.',',')+(escala==='POR_MIL'?' ‰':' %');
        } catch{return 'Tarifa inválida';}
    }
    function fechaSQL(v) {
        const t=String(v??'').replace('T',' ');
        exige(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(t),'Fecha y hora inválidas.');
        try {U.fecha(t.slice(0,10));}catch{fallo('Fecha inválida.');}
        const [h,m,seg=0]=t.slice(11).split(':').map(Number);
        exige(h<24&&m<60&&seg<60,'Hora inválida.');
        return t.length===16?t+':00':t;
    }
    function fecha(v) {
        if(v==null||v==='')return '—';
        try {
            if(/^\d{4}-\d{2}-\d{2}$/.test(String(v)))return U.formatoFecha(v);
            if(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(String(v))) {
                const sql=fechaSQL(v);return U.formatoFecha(sql.slice(0,10))+' '+sql.slice(11,19);
            }
            return U.formatoFechaHora(v);
        }catch{return 'Fecha no válida';}
    }
    function ahoraColombia() {
        const f=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
        const p=Object.fromEntries(f.formatToParts(new Date()).map(x=>[x.type,x.value]));
        return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute+':'+p.second;
    }
    function poner(n,v){el(n).textContent=texto(v);}
    function varios(pref,datos){for(const [k,v] of Object.entries(datos))poner(pref+k,v);}
    function mensaje(n,t,m){UI.mensaje(el(n),m,t);}
    function limpiar(n){UI.limpiarMensaje(el(n));}
    const avisoError = e => e instanceof API.ErrorAPI||e instanceof Validacion ? e.message : 'No fue posible completar la operación. Actualiza la información.';
    function lista(v,n='registros'){exige(Array.isArray(v),'Respuesta incompleta: '+n+'.');return v;}
    function registro(v,n='registro'){exige(v&&typeof v==='object'&&!Array.isArray(v),'Respuesta incompleta: '+n+'.');return v;}
    function datos(r){return registro(r?.datos,'datos');}
    function tabla(n,filas,cols,vacio='Sin registros.') {UI.tabla(el(n+'Filas'),lista(filas),cols,vacio);}
    function tablaVacia(n,t) {
        const b=el(n+'Filas'), tr=document.createElement('tr'), td=document.createElement('td');
        td.colSpan=b.closest('table').tHead.rows[0].cells.length;td.textContent=t;tr.append(td);b.replaceChildren(tr);
    }
    function estadoEtiqueta(v,etq=etiqueta) {
        const n=document.createElement('span');n.className='ventas-estado';n.dataset.estado=String(v??'').toLowerCase();
        n.textContent=etq(v);return n;
    }
    function estadoFijo(n,v){poner(n,etiqueta(v));el(n).dataset.estado=String(v??'').toLowerCase();}
    function boton(label,fn) {return UI.boton(label,()=>{if(!s.bloqueado&&!s.ocupado)fn();},{clase:'ventas-boton ventas-boton-secundario ventas-boton-tabla'});}
    const ver = (k,n,l='Ver detalle') => boton(l,()=>abrirFicha(k,id(n)));
    function activar(n,habilitado,ocultar=false) {
        const b=el(n);b.disabled=!habilitado||s.bloqueado||s.ocupado;
        if(ocultar)b.hidden=!habilitado;
    }
    function rellenar(f,values) {
        for(const [k,v] of Object.entries(values)){
            const c=campo(f,k);if(!c)continue;
            if(c.type==='checkbox')c.checked=v===true;
            else c.value=v==null?'':String(v);
        }
    }
    function opciones(select,rows,placeholder) {
        UI.opciones(select,rows,{valor:'valor',etiqueta:'nombre',inicial:placeholder,seleccionado:select.value});
    }
    function seleccionar(n,values,placeholder='Selecciona'){
        opciones(el(n),values.map(v=>typeof v==='string'?{valor:v,nombre:etiqueta(v)}:v),placeholder);
    }
    function nombreSede(v){
        if(v==null)return '—';
        const r=s.opciones?.sedes.find(x=>igual(x.id,v));return r?r.nombre+(r.ciudad?' · '+r.ciudad:''):'#'+v;
    }
    function sedeActiva(v){return si(v)||v==='SI';}
    function sedes(activas=false){
        return (s.opciones?.sedes||[]).filter(x=>!activas||sedeActiva(x.activo)).map(x=>({valor:id(x.id),nombre:nombreSede(x.id)+(sedeActiva(x.activo)?'':' (inactiva)')}));
    }
    function abortar(clave){s.solicitudes.get(clave)?.abort();s.solicitudes.delete(clave);}
    function abortarTodo(){for(const c of s.solicitudes.values())c.abort();s.solicitudes.clear();}
    function vigente(clave,c){return !s.bloqueado&&!c.signal.aborted&&s.solicitudes.get(clave)===c;}
    function iniciarLectura(clave){abortar(clave);const c=new AbortController();s.solicitudes.set(clave,c);return c;}
    function terminarLectura(clave,c){if(s.solicitudes.get(clave)===c)s.solicitudes.delete(clave);}
    function vigilarAccion(a){return s.accion===a&&s.dialogo===a.nombre&&!a.c.signal.aborted&&!s.bloqueado;}
    function esIncierto(e){
        return !(e instanceof API.ErrorAPI)||!e.status||e.status===408||e.status>=500||e.code==='COMERCIAL_COMMIT_INCIERTO'||e.codigo==='COMERCIAL_COMMIT_INCIERTO';
    }

    // ============================================================
    // Consultas, indicadores, filtros, paginación y navegación.
    // ============================================================
    async function consultarOpciones(){
        const clave='opciones',c=iniciarLectura(clave);
        try{
            const d=datos(await API.get(MODULO,'opciones',{}, {signal:c.signal}));
            if(!vigente(clave,c))return false;
            s.opciones={...d,sedes:lista(d.sedes,'sedes'),tarifas:lista(d.tarifas,'tarifas'),metodos_historicos:lista(d.metodos_historicos,'métodos')};
            seleccionar('PedidosSede',sedes(),'Todas las sedes');
            const frag=document.createDocumentFragment();
            for(const m of d.metodos_historicos){const o=document.createElement('option');o.value=String(m);frag.append(o);}
            el('MetodosHistoricos').replaceChildren(frag);
            mostrarAlertas();return true;
        }catch(e){
            if(vigente(clave,c)){s.opciones=null;mostrarAlertas('No se pudo consultar la configuración. Actualiza antes de realizar operaciones.');}
            return false;
        }finally{terminarLectura(clave,c);}
    }
    function mostrarAlertas(extra){
        const avisos=[];
        if(extra)avisos.push(extra);
        if(s.opciones){
            const sin=s.opciones.tarifas.filter(t=>String(t.tarifas_activas)==='0').map(t=>etiqueta(t.codigo));
            if(sin.length)avisos.push('Sin tarifas activas registradas para: '+sin.join(', ')+'. La aplicación o no aplicación se verifica por cliente.');
            if(s.opciones.notificaciones_habilitadas!==true)avisos.push('El envío automático de cotizaciones no está habilitado.');
        }
        const frag=document.createDocumentFragment();
        avisos.forEach(a=>{const li=document.createElement('li');li.textContent=a;frag.append(li);});
        el('AlertasLista').replaceChildren(frag);el('Alertas').hidden=!avisos.length;
    }
    function sumarEstado(rows,k,Estado){
        let total=0n;
        for(const r of lista(rows))if(r[k]===Estado){
            exige(/^\d+$/.test(String(r.cantidad))&&!(typeof r.cantidad==='number'&&!Number.isSafeInteger(r.cantidad)),'Conteo inválido.');
            total+=BigInt(r.cantidad);
        }
        return total.toString().replace(/\B(?=(\d{3})+(?!\d))/g,'.');
    }
    async function consultarResumen(){
        const clave='resumen',c=iniciarLectura(clave);el('Indicadores').hidden=true;
        try{
            const d=datos(await API.get(MODULO,'resumen',{}, {signal:c.signal}));
            if(!vigente(clave,c))return false;
            varios('Indicador',{
                Pedidos:sumarEstado(d.pedidos,'estado','PENDIENTE'),
                Cotizaciones:sumarEstado(d.cotizaciones,'estado_efectivo','ENVIADA'),
                Pagos:sumarEstado(d.pagos,'estado','PENDIENTE'),
                Entregas:sumarEstado(d.pedidos,'estado','LISTO_PARA_ENTREGA')
            });
            poner('Fecha','Última consulta: '+fecha(d.fecha?.ahora)+' (Colombia)');
            el('Indicadores').hidden=false;
            for(const n of ['IrPedidosPendientes','IrCotizacionesVigentes','IrPagosPendientes','IrEntregas'])activar(n,true);
            return true;
        }catch(e){if(vigente(clave,c)){el('Indicadores').hidden=true;poner('Fecha','Sin resumen actualizado.');}return false;}
        finally{terminarLectura(clave,c);}
    }
    function leerFiltros(v){
        const f=el(PREF[v]+'Filtros'),b={limite:entero(valor(f,'limite'),1,100,'Registros por página')};
        for(const k of ['buscar','estado','desde','hasta','pedido_id','cliente_id','sede_id','metodo']){
            const t=valor(f,k);if(!campo(f,k)||!t)continue;
            if(k.endsWith('_id')) b[k]=id(t);
            else if(k==='desde'||k==='hasta'){try{b[k]=U.fecha(t);}catch{fallo('Fecha de búsqueda inválida.');}}
            else b[k]=palabra(t,k,k==='metodo'?50:150,1,false,false);
        }
        exige(!b.desde||!b.hasta||b.desde<=b.hasta,'La fecha inicial no puede ser posterior a la final.');
        return b;
    }
    function columnasLista(v){
        if(v==='PEDIDOS')return [
            'numero','nombre_cliente',r=>estadoEtiqueta(r.estado),r=>si(r.requiere_cotizacion)?'Requiere cotización':'Pedido',
            r=>etiqueta(r.modalidad_entrega),r=>moneda(r.total,r.moneda),r=>fecha(r.created_at),r=>ver('Pedido',r.id)
        ];
        if(v==='COTIZACIONES')return [
            'numero','version','pedido_id','nombre_cliente',r=>estadoEtiqueta(r.estado_efectivo||r.estado),
            r=>moneda(r.total,r.moneda),r=>fecha(r.vence_at),r=>fecha(r.created_at),r=>ver('Cotizacion',r.id)
        ];
        return ['id','pedido_numero','nombre_cliente',r=>texto(r.metodo)+' / '+texto(r.referencia),
            r=>estadoEtiqueta(r.estado),r=>moneda(r.monto,r.moneda),r=>fecha(r.fecha_pago),r=>ver('Pago',r.id)];
    }
    async function consultarLista(v,pagina=1,reajuste=true){
        if(s.bloqueado)return false;
        const k=PREF[v],l=s.listas[v],clave='lista:'+v,c=iniciarLectura(clave);
        l.cargada=false;activar(k+'Anterior',false);activar(k+'Siguiente',false);
        el(k+'Resultados').setAttribute('aria-busy','true');tablaVacia(k,'Consultando registros…');
        mensaje(k+'Mensaje','info','Consultando '+k.toLowerCase()+'…');
        try{
            const d=datos(await API.get(MODULO,v.toLowerCase(),{...l.filtros,pagina},{signal:c.signal}));
            if(!vigente(clave,c))return false;
            const pg=registro(d.paginacion,'paginación'),rows=lista(d.registros);
            exige([pg.total,pg.pagina,pg.limite,pg.paginas].every(Number.isSafeInteger)&&pg.total>=0&&pg.pagina>=1&&pg.limite>=1&&pg.paginas>=0&&pg.paginas===Math.ceil(pg.total/pg.limite),'Paginación inválida.');
            if(pg.pagina>Math.max(1,pg.paginas)&&reajuste)return await consultarLista(v,Math.max(1,pg.paginas),false);
            tabla(k,rows,columnasLista(v),'No hay registros con estos filtros.');
            Object.assign(l,{pagina:pg.pagina,paginas:pg.paginas,total:pg.total,cargada:true});
            poner(k+'Pagina',pg.total?'Página '+pg.pagina+' de '+pg.paginas+' · '+pg.total+' registros':'Sin resultados.');
            activar(k+'Anterior',pg.pagina>1);activar(k+'Siguiente',pg.pagina<pg.paginas);limpiar(k+'Mensaje');
            return true;
        }catch(e){
            if(vigente(clave,c)){
                tablaVacia(k,'No fue posible consultar los registros.');
                poner(k+'Pagina','Sin resultados consultados.');
                mensaje(k+'Mensaje','error',avisoError(e));
            }return false;
        }finally{if(vigente(clave,c))el(k+'Resultados').setAttribute('aria-busy','false');terminarLectura(clave,c);}
    }
    function cambiarVista(v,consultar=true){
        if(!VISTAS.includes(v)||s.ocupado||s.bloqueado)return;
        s.vista=v;
        for(const x of VISTAS){const a=el('Tab'+PREF[x]);a.setAttribute('aria-selected',String(x===v));a.tabIndex=x===v?0:-1;el('Vista'+PREF[x]).hidden=x!==v;}
        if(consultar&&!s.listas[v].cargada)consultarLista(v,1);
    }
    function filtroRapido(v,e){
        if(s.ocupado||s.bloqueado)return;
        const f=el(PREF[v]+'Filtros');s.reinicioFiltro=true;try{f.reset();}finally{s.reinicioFiltro=false;}rellenar(f,{estado:e,limite:25});
        s.listas[v].filtros={estado:e,limite:25};cambiarVista(v,false);consultarLista(v,1);
    }
    async function actualizar(global=true){
        if(s.bloqueado||s.ocupado)return false;
        activar('Actualizar',false);el('Contenido').setAttribute('aria-busy','true');
        if(global)mensaje('Mensaje','info','Actualizando información comercial…');
        const n=++s.resumenTurno;
        const [a,b]=await Promise.all([consultarOpciones(),consultarResumen()]);
        if(s.bloqueado||n!==s.resumenTurno)return false;
        for(const v of VISTAS)if(v!==s.vista)s.listas[v].cargada=false;
        const c=await consultarLista(s.vista,s.listas[s.vista].pagina);
        if(s.bloqueado||n!==s.resumenTurno)return false;
        el('Contenido').setAttribute('aria-busy','false');activar('Actualizar',true);
        if(global)mensaje('Mensaje',a&&b&&c?'exito':'advertencia',a&&b&&c?'Información comercial actualizada.':'Hay consultas pendientes. Revisa los avisos y vuelve a actualizar.');
        return a&&b&&c;
    }

    // ============================================================
    // Fichas de pedido, cotización y pago. Sin HTML de datos externos.
    // ============================================================
    function mostrarDialogo(k){
        const previo=s.dialogo;s.dialogo=k;
        if(previo&&previo!==k&&el(previo+'Dialogo').open)UI.cerrarModal(el(previo+'Dialogo'));
        UI.abrirModal(el(k+'Dialogo'));
    }
    function cerrarDialogo(){
        const actual=s.dialogo;s.dialogo=null;
        if(actual&&el(actual+'Dialogo').open)UI.cerrarModal(el(actual+'Dialogo'));
    }
    function limpiarFicha(){
        if(s.ficha){
            const k=s.ficha.tipo, root=el(k+'Ficha');
            root.hidden=true;
            for(const dd of root.querySelectorAll('dd'))dd.textContent='—';
            for(const tb of root.querySelectorAll('tbody'))tb.replaceChildren();
            const numero=el(k+'Numero');if(numero)numero.textContent='—';
        }
        s.ficha=null;
    }
    function cerrarEditor(){
        const a=s.accion;if(!a)return;
        a.c.abort();clearTimeout(s.estimacionReloj);s.accion=null;
        const f=el(a.nombre+'Formulario');f.reset();for(const x of f.querySelectorAll('input[type="hidden"]'))x.value='';el(a.nombre+'Campos').disabled=true;el(a.nombre+'Guardar').disabled=true;
        if(a.nombre==='LiquidarCotizacion'){
            el('LiquidarCotizacionLineas').replaceChildren();el('LiquidarCotizacionFiscalFilas').replaceChildren();
            el('LiquidarCotizacionFiscal').hidden=true;el('LiquidarCotizacionContexto').hidden=true;el('LiquidarCotizacionEstimacion').hidden=true;
        }
    }
    function columnasDetalle(divisa,cot=false){
        const col=[r=>texto(r.nombre)+(r.codigo?' · '+r.codigo:''),r=>cantidad(r.cantidad),'unidad',r=>etiqueta(r.modalidad),r=>cantidad(r.cantidad_base),
            r=>moneda(r.precio_unitario,divisa),r=>siNo(r.incluye_iva),r=>tasa(r.porcentaje_iva,'PORCENTAJE'),
            r=>moneda(r.subtotal,divisa),r=>moneda(r.descuento,divisa),r=>moneda(r.impuesto,divisa),r=>moneda(r.total,divisa)];
        if(cot)col.push('observacion');return col;
    }
    function mostrarLiquidacion(k,p,l){
        registro(l,'liquidación');const m=v=>moneda(v,p.moneda);
        varios(k,{Moneda:p.moneda,Subtotal:m(p.subtotal),Descuento:m(p.descuento),CostoEnvio:m(p.costo_envio),IVA:m(p.impuesto),Total:m(p.total),
            ReteFuente:m(l.retefuente),ReteICA:m(l.reteica),Retenciones:m(l.retenciones),Neto:m(l.neto_recibir)});
        mensaje(k+'LiquidacionEstado',l.estado==='REGISTRADA'?'exito':'advertencia',l.estado==='REGISTRADA'?'Liquidación registrada y conciliada.':(l.motivo||'Liquidación pendiente de revisión.'));
        tabla(k+'Impuestos',l.conceptos,[r=>etiqueta(r.codigo),r=>etiqueta(r.decision),'alcance',r=>m(r.base_calculo),r=>tasa(r.tarifa,r.escala),r=>m(r.monto),'justificacion']);
    }
    function mostrarSaldo(k,b,divisa){
        const m=v=>moneda(v,divisa),t=registro(b,'saldo');
        const comunes={Reembolsos:m(t.reembolsos),RecibidoNeto:m(t.recibido_neto),SaldoPendiente:m(t.saldo_pendiente),SaldoRegistrar:m(t.saldo_para_registrar),Excedente:m(t.excedente)};
        if(k==='Pedido')varios(k,{...comunes,PagosVerificados:m(t.pagos_verificados),PagosPendientes:m(t.pagos_pendientes)});
        else varios(k,{...comunes,Neto:m(t.neto_por_pagar),Verificados:m(t.pagos_verificados),Pendientes:m(t.pagos_pendientes)});
    }
    function cero(x){return x!=null&&cents(x)===0n;}
    function positivo(x){return x!=null&&cents(x)>0n;}
    function siguiente(p){
        return ({CONFIRMADO:'EN_PREPARACION',EN_PREPARACION:'LISTO_PARA_ENTREGA',LISTO_PARA_ENTREGA:p.modalidad_entrega==='RECOGIDA'?'ENTREGADO':p.modalidad_entrega==='DOMICILIO'?'DESPACHADO':null,DESPACHADO:'ENTREGADO'})[p.estado]||null;
    }
    function reglasPedido(f){
        const p=f.pedido, previo=PREVIOS.includes(p.estado),c=lista(f.cotizaciones),pagos=lista(f.pagos),dev=lista(f.devoluciones);
        const cancelada=lista(f.cancelaciones).some(x=>['SOLICITADA','APROBADA'].includes(x.estado));
        const devoluciones=dev.some(x=>!['RECHAZADA','CANCELADA'].includes(x.estado));
        const financiera=pagos.some(x=>['PENDIENTE','VERIFICADO'].includes(x.estado));
        const inventario=lista(f.inventario).some(x=>['RESERVA','LIBERACION','DESPACHO','DEVOLUCION'].includes(x.tipo));
        const cotActiva=c.some(x=>['SOLICITADA','BORRADOR','ENVIADA','ACEPTADA'].includes(x.estado));
        const ofertaAceptada=!c.length||(c.filter(x=>x.estado==='ACEPTADA').length===1&&!c.some(x=>['SOLICITADA','BORRADOR','ENVIADA'].includes(x.estado)));
        const listo=f.liquidacion.estado==='REGISTRADA'&&p.moneda==='COP';
        const puede=!!s.opciones&&!cancelada&&!devoluciones&&p.moneda==='COP';
        const saldo=f.saldo,proximo=siguiente(p);
        const conciliado=listo&&cero(saldo.saldo_pendiente)&&cero(saldo.excedente)&&!pagos.some(x=>x.estado==='PENDIENTE')&&pagos.every(x=>x.estado!=='VERIFICADO'||x.gasto_diario_id!=null);
        const sinOperacion=puede&&previo&&!financiera&&!inventario;
        return {cancelada,devoluciones,financiera,inventario,listo,conciliado,proximo,
            CrearCotizacion:sinOperacion&&!c.length&&!f.liquidacion.conceptos.length&&f.detalle.length>0,
            ConfirmarPedido:sinOperacion&&listo&&no(p.requiere_cotizacion)&&ofertaAceptada&&!f.entregas.length&&sedes(true).length>0,
            RechazarPedido:sinOperacion&&!cotActiva,
            EstadoPedido:puede&&!!proximo&&conciliado&&f.entregas.length===1,
            RegistrarPago:puede&&listo&&ADMITEN_PAGO.includes(p.estado)&&cero(saldo.excedente)&&positivo(saldo.saldo_para_registrar)};
    }
    function mostrarPedido(f){
        const p=registro(f.pedido),r=reglasPedido(f);
        varios('Pedido',{
            Numero:p.numero,Creado:'Registrado: '+fecha(p.created_at),ClienteId:p.cliente_id,NombreCliente:p.nombre_cliente,
            CorreoCliente:p.correo_cliente,TelefonoCliente:p.telefono_cliente,TipoDocumento:p.tipo_documento,NumeroDocumento:p.numero_documento,
            RazonSocial:p.razon_social,Modalidad:etiqueta(p.modalidad_entrega),Sede:nombreSede(p.sede_id),Departamento:p.departamento,
            Ciudad:p.ciudad,Direccion:p.direccion,RequiereCotizacion:siNo(p.requiere_cotizacion),Observaciones:p.observaciones
        });
        estadoFijo('PedidoEstado',p.estado);
        tabla('PedidoDetalle',f.detalle,columnasDetalle(p.moneda));
        mostrarLiquidacion('Pedido',p,f.liquidacion);mostrarSaldo('Pedido',f.saldo,p.moneda);
        tabla('PedidoPagos',f.pagos,['id','metodo','referencia',x=>estadoEtiqueta(x.estado),x=>moneda(x.monto,x.moneda),x=>fecha(x.fecha_pago),'gasto_diario_id',x=>ver('Pago',x.id)]);
        tabla('PedidoCotizaciones',f.cotizaciones,['numero','version',x=>estadoEtiqueta(x.estado),x=>moneda(x.total,p.moneda),x=>fecha(x.vence_at),x=>ver('Cotizacion',x.id)]);
        tabla('PedidoEntregas',f.entregas,['id',x=>estadoEtiqueta(x.estado),x=>etiqueta(x.modalidad),x=>nombreSede(x.sede_id),'transportadora','guia',x=>fecha(x.fecha_programada),x=>fecha(x.fecha_despacho),x=>fecha(x.fecha_entrega)]);
        tabla('PedidoInventario',f.inventario,['id','inventario_id','pedido_detalle_id',x=>etiqueta(x.tipo),x=>cantidad(x.cantidad),x=>fecha(x.created_at)]);
        tabla('PedidoHistorial',f.historial,[x=>fecha(x.created_at),x=>etiqueta(x.estado_anterior),x=>etiqueta(x.estado_nuevo),x=>etiqueta(x.actor),'usuario_id','observacion']);
        tabla('PedidoCancelaciones',f.cancelaciones,['id',x=>estadoEtiqueta(x.estado),x=>etiqueta(x.actor),'motivo']);
        tabla('PedidoDevoluciones',f.devoluciones,['id',x=>etiqueta(x.tipo),x=>estadoEtiqueta(x.estado),'pago_id',x=>cantidad(x.cantidad),x=>moneda(x.monto_reembolso,x.moneda),'gasto_diario_id']);
        activar('PedidoActualizar',true);
        activar('PedidoNuevaCotizacion',r.CrearCotizacion,true);activar('PedidoConfirmar',r.ConfirmarPedido,true);
        activar('PedidoEstadoCambiar',r.EstadoPedido,true);activar('PedidoRegistrarPago',r.RegistrarPago,true);
        activar('PedidoRechazar',r.RechazarPedido,true);activar('PedidoComprobante',true,true);
        const avisos=[];
        if(r.cancelada)avisos.push('Existe una cancelación pendiente o aprobada. Consulta Servicio al Cliente.');
        if(r.devoluciones)avisos.push('Existen devoluciones o reembolsos que requieren conciliación.');
        if(!r.listo)avisos.push('La liquidación del pedido requiere revisión comercial o tributaria.');
        if(r.proximo&&!r.conciliado)avisos.push('Para avanzar en la preparación o entrega se requiere conciliar el pago completo.');
        if(!s.opciones)avisos.push('Actualiza la configuración general antes de realizar operaciones.');
        const intento=s.intentosPago.get(id(p.id));
        if(intento?.incierto){
            const hallado=f.pagos.find(x=>x.metodo===intento.datos.metodo&&x.referencia===intento.datos.referencia&&x.moneda==='COP'&&x.fecha_pago===intento.datos.fecha_pago&&cents(x.monto)===cents(intento.datos.monto));
            if(hallado){s.intentosPago.delete(id(p.id));avisos.push('Se encontró un pago con la referencia e importe del intento anterior. Consulta su ficha #' + hallado.id + '; no lo registres nuevamente.');}
            else avisos.push('El resultado del intento previo de pago fue incierto. Solo se permite volver a enviar los mismos datos con su misma clave, después de revisar el estado.');
        }
        const frag=document.createDocumentFragment();for(const a of avisos){const li=document.createElement('li');li.textContent=a;frag.append(li);}
        el('PedidoAvisosLista').replaceChildren(frag);el('PedidoAvisos').hidden=!avisos.length;
    }
    function reglasCotizacion(f){
        const q=f.cotizacion, versiones=lista(f.versiones),procesando=lista(f.notificaciones).some(x=>x.estado==='PROCESANDO');
        const vinculada=q.pedido_id!=null;
        const ultima=versiones.length>0&&igual(versiones[0].id,q.id)&&!versiones.some(x=>x.estado==='ACEPTADA'&&!igual(x.id,q.id));
        const puede=!!s.opciones&&vinculada&&ultima&&q.moneda==='COP',borrador=['SOLICITADA','BORRADOR'].includes(q.estado);
        const liquidada=f.liquidacion.estado==='REGISTRADA',efect= q.estado_efectivo||q.estado;
        let decisiones=[];
        if(puede&&!procesando){
            if(borrador)decisiones=['CANCELADA'];
            else if(q.estado==='ENVIADA')decisiones=efect==='VENCIDA'?['VENCIDA','CANCELADA']:[...(liquidada?['ACEPTADA']:[]),'RECHAZADA','CANCELADA'];
        }
        return {vinculada,ultima,procesando,decisiones,LiquidarCotizacion:puede&&borrador,
            EmitirCotizacion:puede&&q.estado==='BORRADOR'&&liquidada&&!procesando,
            ResolverCotizacion:decisiones.length>0,
            VersionCotizacion:puede&&!procesando&&['ENVIADA','VENCIDA','RECHAZADA','CANCELADA'].includes(q.estado)&&Number(q.version)<200,
            pdf:!borrador&&!!q.enviada_at&&!!q.vence_at&&liquidada};
    }
    function mostrarCotizacion(f){
        const q=registro(f.cotizacion),r=reglasCotizacion(f);
        varios('Cotizacion',{Numero:q.numero,Version:'Versión '+q.version,PedidoId:q.pedido_id,ClienteId:q.cliente_id,NombreCliente:q.nombre_cliente,
            CorreoCliente:q.correo_cliente,TelefonoCliente:q.telefono_cliente,Creada:fecha(q.created_at),Enviada:fecha(q.enviada_at),
            Vence:fecha(q.vence_at),Respondida:fecha(q.respondida_at),Condiciones:q.condiciones,Observaciones:q.observaciones});
        estadoFijo('CotizacionEstado',q.estado_efectivo||q.estado);
        tabla('CotizacionDetalle',f.detalle,columnasDetalle(q.moneda,true));mostrarLiquidacion('Cotizacion',q,f.liquidacion);
        tabla('CotizacionVersiones',f.versiones,['version','numero',x=>estadoEtiqueta(x.estado),x=>moneda(x.total,q.moneda),x=>fecha(x.enviada_at),x=>fecha(x.vence_at),x=>ver('Cotizacion',x.id)]);
        tabla('CotizacionNotificaciones',f.notificaciones,['id',x=>estadoEtiqueta(x.estado,nombreEstado),'intentos','max_intentos',x=>fecha(x.fecha_envio)]);
        activar('CotizacionActualizar',true);activar('CotizacionAbrirPedido',r.vinculada,true);activar('CotizacionValorar',r.LiquidarCotizacion,true);
        activar('CotizacionEmitir',r.EmitirCotizacion,true);activar('CotizacionResolver',r.ResolverCotizacion,true);activar('CotizacionNuevaVersion',r.VersionCotizacion,true);
        activar('CotizacionPDF',r.pdf,true);
        const ms=[];
        if(!r.vinculada)ms.push('Cotización independiente: pendiente de integrar la verificación de su solicitud de origen. Disponible solo para consulta.');
        if(!r.ultima)ms.push('Solo la última versión no sustituida puede modificarse.');
        if(r.procesando)ms.push('La notificación está en procesamiento. Consulta su estado antes de resolver o sustituir la oferta.');
        if(!s.opciones)ms.push('Actualiza la configuración general antes de realizar operaciones.');
        el('CotizacionBloqueo').hidden=!ms.length;if(ms.length)poner('CotizacionBloqueo',ms.join(' '));
    }
    function datosPagoValidos(g,p){
        try{
            // La hora actual y la conciliación definitiva se validan en el servidor.
            return typeof g.referencia==='string'&&!!g.referencia.trim()&&
                fechaSQL(g.fecha_pago)>=fechaSQL(p.created_at)&&positivo(g.monto);
        }catch{return false;}
    }
    function reglasPago(f){
        const g=f.pago,p=f.pedido,t=f.saldo;
        const pendiente=g.estado==='PENDIENTE'&&g.gasto_diario_id==null;
        return {VerificarPago:!!s.opciones&&pendiente&&ADMITEN_PAGO.includes(p.estado)&&g.moneda==='COP'&&p.moneda==='COP'&&f.liquidacion.estado==='REGISTRADA'&&
            datosPagoValidos(g,p)&&cero(t.excedente)&&t.saldo_pendiente!=null&&cents(g.monto)<=cents(t.saldo_pendiente),
            ResolverPago:!!s.opciones&&pendiente};
    }
    function mostrarPago(f){
        const g=registro(f.pago),p=registro(f.pedido),m=moneda(g.monto,g.moneda),r=reglasPago(f);
        varios('Pago',{Numero:'Pago #'+g.id,MontoPrincipal:m,PedidoId:g.pedido_id,PedidoNumero:g.pedido_numero,Cliente:g.nombre_cliente,Metodo:g.metodo,
            Referencia:g.referencia,Moneda:g.moneda,Monto:m,Fecha:fecha(g.fecha_pago),Creado:fecha(g.created_at),VerificadoPor:g.verificado_por,
            FechaVerificacion:fecha(g.fecha_verificacion),GastoId:g.gasto_diario_id,TieneComprobante:siNo(g.tiene_comprobante),Observacion:g.observacion});
        estadoFijo('PagoEstado',g.estado);mostrarSaldo('Pago',f.saldo,p.moneda);
        mensaje('PagoLiquidacionEstado',f.liquidacion.estado==='REGISTRADA'?'exito':'advertencia',f.liquidacion.estado==='REGISTRADA'?'Liquidación del pedido registrada.':f.liquidacion.motivo||'Liquidación pendiente.');
        activar('PagoActualizar',true);activar('PagoAbrirPedido',true,true);activar('PagoDescargarComprobante',si(g.tiene_comprobante),true);
        activar('PagoVerificar',r.VerificarPago,true);activar('PagoResolver',r.ResolverPago,true);
        const ms=[];
        if(g.estado==='VERIFICADO'&&!g.gasto_diario_id)ms.push('Pago verificado sin ingreso asociado. Requiere conciliación administrativa.');
        if(g.estado==='PENDIENTE'&&!r.VerificarPago)ms.push(!datosPagoValidos(g,p)?'El pago tiene una fecha, referencia o importe incompatible. Revisa el registro antes de verificarlo.':'La verificación no está disponible para este estado o saldo. Consulta el pedido.');
        el('PagoAviso').hidden=!ms.length;if(ms.length)poner('PagoAviso',ms.join(' '));
    }
    async function abrirFicha(k,n,notificacion){
        if(s.bloqueado||s.ocupado||!Object.hasOwn(FICHA,k))return false;
        n=id(n);abortar('ficha');abortar('descarga');cerrarEditor();limpiarFicha();
        el(k+'Ficha').hidden=true;el(k+'Ficha').setAttribute('aria-busy','true');
        mostrarDialogo(k);mensaje(k+'Mensaje','info','Consultando detalle…');
        const clave='ficha',c=iniciarLectura(clave);
        try{
            const f=datos(await API.get(MODULO,FICHA[k]+'/'+n,{}, {signal:c.signal}));
            if(!vigente(clave,c)||s.dialogo!==k)return false;
            const principal=f[k==='Pedido'?'pedido':k==='Cotizacion'?'cotizacion':'pago'];
            exige(igual(registro(principal).id,n),'La ficha recibida no corresponde al registro solicitado.');
            version(f.version_control);
            s.ficha={tipo:k,id:n,datos:f};
            ({Pedido:mostrarPedido,Cotizacion:mostrarCotizacion,Pago:mostrarPago})[k](f);
            el(k+'Ficha').hidden=false;
            if(notificacion)mensaje(k+'Mensaje','exito',notificacion);else limpiar(k+'Mensaje');
            return true;
        }catch(e){
            if(vigente(clave,c)&&s.dialogo===k){
                limpiarFicha();mensaje(k+'Mensaje','error',avisoError(e));
                const reintentar=boton('Volver a consultar',()=>abrirFicha(k,n));
                el(k+'Mensaje').append(document.createTextNode(' '),reintentar);
            }
            return false;
        }finally{if(vigente(clave,c))el(k+'Ficha').setAttribute('aria-busy','false');terminarLectura(clave,c);}
    }

    // ============================================================
    // Formularios operativos y controles de versión.
    // ============================================================
    const ACCIONES = Object.freeze({
        CrearCotizacion:{tipo:'Pedido',metodo:'POST',ruta:n=>'pedidos/'+n+'/cotizaciones'},
        ConfirmarPedido:{tipo:'Pedido',metodo:'POST',ruta:n=>'pedidos/'+n+'/confirmar'},
        RechazarPedido:{tipo:'Pedido',metodo:'POST',ruta:n=>'pedidos/'+n+'/rechazar'},
        EstadoPedido:{tipo:'Pedido',metodo:'PATCH',ruta:n=>'pedidos/'+n+'/estado'},
        LiquidarCotizacion:{tipo:'Cotizacion',metodo:'PUT',ruta:n=>'cotizaciones/'+n+'/liquidacion'},
        EmitirCotizacion:{tipo:'Cotizacion',metodo:'POST',ruta:n=>'cotizaciones/'+n+'/emitir'},
        ResolverCotizacion:{tipo:'Cotizacion',metodo:'POST',ruta:n=>'cotizaciones/'+n+'/resolver'},
        VersionCotizacion:{tipo:'Cotizacion',metodo:'POST',ruta:n=>'cotizaciones/'+n+'/versiones'},
        RegistrarPago:{tipo:'Pedido',metodo:'POST',ruta:()=> 'pagos'},
        VerificarPago:{tipo:'Pago',metodo:'POST',ruta:n=>'pagos/'+n+'/verificar'},
        ResolverPago:{tipo:'Pago',metodo:'POST',ruta:n=>'pagos/'+n+'/resolver'}
    });
    function permitido(nombre,f){
        return ({Pedido:reglasPedido,Cotizacion:reglasCotizacion,Pago:reglasPago})[ACCIONES[nombre].tipo](f)[nombre]===true;
    }
    function controlarFormulario(a,habilitar){
        if(!vigilarAccion(a))return;
        habilitar=habilitar&&!a.requiereConsulta&&!s.ocupado;
        el(a.nombre+'Campos').disabled=!habilitar;
        activar(a.nombre+'Guardar',habilitar);a.lista=habilitar;
    }
    function actualizarTransporte(){
        const a=s.accion;if(a?.nombre!=='EstadoPedido')return;
        const antes=a.datos.pedido, nuevo=el('EstadoPedidoNuevo').value;
        const visible=nuevo==='DESPACHADO'&&antes.modalidad_entrega==='DOMICILIO';
        el('EstadoPedidoTransporte').hidden=!visible;
        el('EstadoPedidoTransportadora').disabled=!visible;el('EstadoPedidoGuia').disabled=!visible;
        if(!visible){el('EstadoPedidoTransportadora').value='';el('EstadoPedidoGuia').value='';}
        const salida=nuevo==='DESPACHADO'||(nuevo==='ENTREGADO'&&antes.modalidad_entrega==='RECOGIDA');
        mensaje('EstadoPedidoEfecto','info',salida?'Esta transición genera la salida física de inventario reservado.':'Esta transición actualiza el seguimiento comercial.');
    }
    async function abrirAccion(nombre){
        if(s.bloqueado||s.ocupado||!s.ficha||s.dialogo!==s.ficha.tipo||!Object.hasOwn(ACCIONES,nombre))return;
        const f=s.ficha,def=ACCIONES[nombre];
        try{
            exige(f.tipo===def.tipo&&permitido(nombre,f.datos),'La operación no está disponible. Actualiza la ficha.');
            abortar('descarga');cerrarEditor();
            const a={nombre,tipo:f.tipo,id:f.id,version:version(f.datos.version_control),datos:f.datos,c:new AbortController(),lista:false,dirty:false,requiereConsulta:false};
            s.accion=a;const form=el(nombre+'Formulario');form.reset();
            el(nombre+'Campos').disabled=true;el(nombre+'Guardar').disabled=true;limpiar(nombre+'Error');
            rellenar(form,{id:a.id,version_control:a.version,pedido_id:nombre==='RegistrarPago'?a.id:null});
            mostrarDialogo(nombre);limpiar(nombre+'Mensaje');
            if(nombre==='LiquidarCotizacion'){await iniciarLiquidacion(a);return;}
            const p=a.datos.pedido,q=a.datos.cotizacion,g=a.datos.pago;
            switch(nombre){
                case 'CrearCotizacion':poner('CrearCotizacionPedido','Pedido: '+p.numero);break;
                case 'ConfirmarPedido':{
                    poner('ConfirmarPedidoContexto','Pedido: '+p.numero);poner('ConfirmarPedidoNeto',moneda(a.datos.liquidacion.neto_recibir));
                    seleccionar('ConfirmarPedidoSede',sedes(true),'Selecciona una sede activa');
                    const mods=p.modalidad_entrega==='POR_DEFINIR'?['RECOGIDA','DOMICILIO']:[p.modalidad_entrega].filter(x=>['RECOGIDA','DOMICILIO'].includes(x));
                    seleccionar('ConfirmarPedidoModalidad',mods,'Selecciona la modalidad');
                    rellenar(form,{sede_id:p.sede_id,modalidad_entrega:mods.length===1?mods[0]:null});break;
                }
                case 'RechazarPedido':poner('RechazarPedidoContexto','Pedido: '+p.numero);break;
                case 'EstadoPedido':
                    poner('EstadoPedidoContexto','Pedido: '+p.numero);poner('EstadoPedidoActual',etiqueta(p.estado));
                    seleccionar('EstadoPedidoNuevo',[siguiente(p)],'Selecciona una transición');rellenar(form,{estado:siguiente(p)});actualizarTransporte();break;
                case 'EmitirCotizacion':
                    poner('EmitirCotizacionContexto',q.numero+' · Versión '+q.version);
                    varios('EmitirCotizacion',{Correo:q.correo_cliente,Total:moneda(q.total),Neto:moneda(a.datos.liquidacion.neto_recibir)});
                    mensaje('EmitirCotizacionCorreoEstado','info',s.opciones.notificaciones_habilitadas===true?'La notificación será procesada por el servicio de correo.':'El envío automático está deshabilitado. La notificación quedará pendiente.');break;
                case 'ResolverCotizacion':
                    poner('ResolverCotizacionContexto',q.numero+' · Versión '+q.version);
                    varios('ResolverCotizacion',{EstadoActual:etiqueta(q.estado_efectivo||q.estado),Vence:fecha(q.vence_at)});
                    seleccionar('ResolverCotizacionEstado',reglasCotizacion(a.datos).decisiones,'Selecciona una decisión permitida');break;
                case 'VersionCotizacion':poner('VersionCotizacionContexto',q.numero+' · Versión '+q.version);break;
                case 'RegistrarPago':{
                    poner('RegistrarPagoContexto','Pedido: '+p.numero);
                    varios('RegistrarPago',{Disponible:moneda(a.datos.saldo.saldo_para_registrar),Saldo:moneda(a.datos.saldo.saldo_pendiente)});
                    const fc=el('RegistrarPagoFecha');fc.max=ahoraColombia();fc.min=fechaSQL(p.created_at).replace(' ','T');
                    const previo=s.intentosPago.get(a.id);
                    if(previo?.incierto){
                        rellenar(form,{...previo.datos,fecha_pago:previo.datos.fecha_pago.replace(' ','T'),idempotencia:previo.clave});
                        mensaje(nombre+'Mensaje','advertencia','Resultado previo incierto. Revisa la ficha; si decides reenviar, conserva exactamente los datos y la clave del intento anterior.');
                    }else rellenar(form,{idempotencia:previo?.clave||U.uuid()});
                    break;
                }
                case 'VerificarPago':
                    poner('VerificarPagoContexto','Pago #'+g.id+' · '+p.numero);varios('VerificarPago',{Monto:moneda(g.monto,g.moneda),Metodo:g.metodo,Referencia:g.referencia,Fecha:fecha(g.fecha_pago)});break;
                case 'ResolverPago':poner('ResolverPagoContexto','Pago #'+g.id+' · '+moneda(g.monto,g.moneda));break;
            }
            controlarFormulario(a,true);
        }catch(e){
            if(!s.bloqueado){
                if(s.dialogo===nombre)mensaje(nombre+'Error','error',avisoError(e));
                else mensaje(f.tipo+'Mensaje','error',avisoError(e));
            }
        }
    }
    function prepararPago(a,f){
        const p=a.datos.pedido;
        const metodo=palabra(valor(f,'metodo'),'Método de pago',50,1,false,false).toUpperCase();
        exige(metodo.length<=50,'Método de pago demasiado largo.');
        const b={pedido_id:id(a.id),metodo,referencia:palabra(valor(f,'referencia'),'Referencia',150,1,false,false),
            monto:monto(valor(f,'monto'),true),fecha_pago:fechaSQL(valor(f,'fecha_pago')),observacion:palabra(valor(f,'observacion'),'Observación',500,1,true)};
        exige(b.fecha_pago>=fechaSQL(p.created_at)&&b.fecha_pago<=fechaSQL(ahoraColombia()),'La fecha de pago debe estar entre el registro del pedido y la hora actual de Colombia.');
        exige(cents(b.monto)<=cents(a.datos.saldo.saldo_para_registrar),'El monto supera el saldo disponible para registrar.');
        const huella=JSON.stringify(b),prev=s.intentosPago.get(a.id);
        if(prev?.incierto)exige(prev.huella===huella,'El intento de pago anterior tiene resultado incierto. Revisa la conciliación y conserva los datos originales; no generes otro pago.');
        const clave=prev?.huella===huella?prev.clave:(prev?U.uuid():valor(f,'idempotencia')||U.uuid());
        exige(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(clave),'Clave de idempotencia inválida.');
        s.intentosPago.set(a.id,{clave,huella,datos:b,incierto:prev?.incierto===true});
        rellenar(f,{idempotencia:clave});return {...b,idempotencia:clave};
    }
    function preparar(a,f){
        exige(vigilarAccion(a)&&a.lista&&!a.requiereConsulta&&!s.ocupado,'El formulario no está listo. Actualiza la información.');
        exige(valor(f,'version_control')===a.version,'La versión del formulario cambió.');
        const p=a.datos.pedido,q=a.datos.cotizacion;
        let b;
        switch(a.nombre){
            case 'CrearCotizacion':
                b={observaciones:palabra(valor(f,'observaciones'),'Observaciones',1000,1,true)};
                exige(!b.observaciones?.includes('--- RESOLUCION ADMINISTRATIVA ---'),'La observación contiene un separador reservado.');break;
            case 'ConfirmarPedido':{
                const sede=id(valor(f,'sede_id')),modalidad=valor(f,'modalidad_entrega');
                exige(sedes(true).some(x=>igual(x.valor,sede)),'Selecciona una sede activa.');
                exige(['RECOGIDA','DOMICILIO'].includes(modalidad)&&(p.modalidad_entrega==='POR_DEFINIR'||p.modalidad_entrega===modalidad),'Modalidad de entrega incompatible.');
                exige(modalidad!=='DOMICILIO'||!!p.ciudad?.trim()&&!!p.direccion?.trim(),'Falta la dirección del domicilio.');
                exige(modalidad!=='RECOGIDA'||cero(p.costo_envio),'La recogida no puede conservar un costo de envío.');
                b={sede_id:sede,modalidad_entrega:modalidad,motivo:motivo(f),confirmar_reserva:confirmar(f,'confirmar_reserva')};break;
            }
            case 'RechazarPedido':b={motivo:motivo(f),confirmar_rechazo:confirmar(f,'confirmar_rechazo')};break;
            case 'EstadoPedido':{
                const e=valor(f,'estado'),transporte=e==='DESPACHADO'&&p.modalidad_entrega==='DOMICILIO';
                exige(e===siguiente(p),'Transición no permitida.');
                b={estado:e,motivo:motivo(f),confirmar_movimiento:confirmar(f,'confirmar_movimiento'),
                    transportadora:transporte?palabra(valor(f,'transportadora'),'Transportadora',150,1,true,false):null,
                    guia:transporte?palabra(valor(f,'guia'),'Guía',150,1,true,false):null};break;
            }
            case 'LiquidarCotizacion':b=prepararLiquidacion(a,true).carga;break;
            case 'EmitirCotizacion':b={vigencia_dias:entero(valor(f,'vigencia_dias'),1,90,'Vigencia'),confirmar_emision:confirmar(f,'confirmar_emision')};break;
            case 'ResolverCotizacion':{
                const e=valor(f,'estado');exige(reglasCotizacion(a.datos).decisiones.includes(e),'Decisión incompatible con la cotización.');
                b={estado:e,motivo:motivo(f),confirmar_resolucion:confirmar(f,'confirmar_resolucion')};break;
            }
            case 'VersionCotizacion':b={motivo:motivo(f)};break;
            case 'RegistrarPago':b=prepararPago(a,f);break;
            case 'VerificarPago':b={motivo:motivo(f),confirmar_recepcion:confirmar(f,'confirmar_recepcion'),confirmar_no_contabilizado:confirmar(f,'confirmar_no_contabilizado')};break;
            case 'ResolverPago':{
                const e=valor(f,'estado');exige(['RECHAZADO','ANULADO'].includes(e),'Decisión inválida.');
                b={estado:e,motivo:motivo(f),confirmar_resolucion:confirmar(f,'confirmar_resolucion')};break;
            }
            default:fallo('Operación no reconocida.');
        }
        return {...b,version_control:a.version};
    }

    // ============================================================
    // Editor de liquidación: condiciones leídas, precios por línea,
    // BigInt y redondeo equivalente al motor. Ninguna tasa supuesta.
    // ============================================================
    const campoLinea=(l,k)=>l.nodo.querySelector('[data-campo="'+k+'"]');
    function tasaIVA(x){
        if(x.decision==='NO_APLICA')return '0.00';
        const t=decimal(x.tarifa,6,9);exige(!/[1-9]/.test(t.split('.')[1].slice(2)),'La tarifa IVA no cabe en la precisión de la línea.');
        const v=t.split('.')[0]+'.'+t.split('.')[1].slice(0,2);
        exige(cents(v)<=10000n,'Tarifa IVA fuera de rango.');return v;
    }
    function calcularLinea(l,precio,descuento,iva,incluye){
        const q=cant(l.cantidad),base=cant(l.cantidad_base),t=cents(iva),p=cents(precio);
        exige(q>0n&&base>0n&&['UNITARIO','LOTE'].includes(l.modalidad),'Cantidad base o modalidad inválida.');
        exige(l.modalidad==='UNITARIO'?base===1000n:q%base===0n,'Los lotes y remanentes deben estar separados.');
        exige(String(l.unidad).toUpperCase()!=='UND'||q%1000n===0n,'Una unidad física no puede fraccionarse.');
        const bruto=redondear(p*q,base),sub=incluye?bruto-redondear(bruto*t,10000n+t):bruto,d=cents(descuento);
        exige(d<=sub,'El descuento supera la base de la línea.');
        if(incluye)exige(sub+redondear(sub*t,10000n)===bruto,'IVA incluido incompatible por redondeo. Usa un precio manual sin IVA.');
        const imp=redondear((sub-d)*t,10000n);
        [sub,d,imp,sub-d+imp].forEach(n=>formato(n));
        return {sub,des:d,imp,total:sub-d+imp,base:sub-d};
    }
    function valorRetencion(x,base,max){
        if(x.decision==='NO_APLICA'){exige(base===null||cents(base)===0n,etiqueta(x.codigo)+' no aplica.');return 0n;}
        exige(base!==null,'Define la base de '+etiqueta(x.codigo)+'.');
        const b=cents(base);exige(b>0n&&b<=max,'La base de '+etiqueta(x.codigo)+' excede el importe de la operación.');
        exige(x.base_minima==null||b>=cents(x.base_minima),'La base de '+etiqueta(x.codigo)+' es inferior a la mínima registrada.');
        const t=BigInt(decimal(x.tarifa,6,9).replace('.','')),div=x.escala==='POR_MIL'?1000000000n:100000000n;
        exige(x.escala===(x.codigo==='RETEICA'?'POR_MIL':'PORCENTAJE')&&t<=div,'Tarifa o escala incompatible.');
        return redondear(b*t,div);
    }
    function fiscalValido(d){
        const r=lista(d.condiciones,'condiciones fiscales'),m={};
        exige(d.requiere_revision===false,'Faltan condiciones tributarias validadas.');
        for(const k of IMPUESTOS){
            const a=r.filter(x=>x.codigo===k);exige(a.length===1,'Debe existir una sola condición vigente de '+etiqueta(k)+'.');
            const x=a[0];exige(['APLICA','NO_APLICA'].includes(x.decision)&&x.alcance?.trim()&&x.justificacion?.trim(),'Condición tributaria incompleta.');
            if(x.decision==='APLICA'){
                id(x.tarifa_id);const t=BigInt(decimal(x.tarifa,6,9).replace('.',''));
                const escala=k==='RETEICA'?'POR_MIL':'PORCENTAJE';
                exige(x.escala===escala&&t<=(escala==='POR_MIL'?1000000000n:100000000n),'Tarifa tributaria inválida.');
                if(x.base_minima!=null)cents(x.base_minima);
            }
            m[k]=x;
        }
        if(m.IVA.decision==='APLICA')exige(m.IVA.base_minima==null||cents(m.IVA.base_minima)===0n,'La base mínima del IVA requiere revisión de su alcance.');
        tasaIVA(m.IVA);return m;
    }
    function tarifaCompatible(p,f){
        if(!f)return false;
        try{
            if(p.moneda!=='COP'||(p.porcentaje_iva!=null&&decimal(p.porcentaje_iva)!==tasaIVA(f.IVA)))return false;
            if(f.IVA.decision==='NO_APLICA'&&si(p.incluye_iva))return false;
            monto(p.precio);return true;
        }catch{return false;}
    }
    function avisoLinea(l,textoAviso=''){
        const n=campoLinea(l,'mensaje');n.hidden=!textoAviso;if(textoAviso)n.textContent=textoAviso;
    }
    function actualizarPrecioLinea(a,l,alCambiar=false){
        const select=campoLinea(l,'precio_id'),precio=campoLinea(l,'precio_unitario'),iva=campoLinea(l,'incluye_iva'),obs=campoLinea(l,'observacion');
        const p=l.precios.find(x=>igual(x.id,select.value));
        precio.readOnly=!!p;precio.required=!p;
        if(p){precio.value=decimal(p.precio);obs.required=false;}
        else{
            if(alCambiar){precio.value='';obs.value='';}
            obs.required=true;
        }
        const fijo=a.fiscal?.IVA.decision==='NO_APLICA'?'false':p&&p.incluye_iva!=null?String(si(p.incluye_iva)):null;
        iva.disabled=fijo!==null;if(fijo!==null)iva.value=fijo;
        else if(alCambiar)iva.value='';
        campoLinea(l,'porcentaje_iva').textContent=a.fiscal?tasa(tasaIVA(a.fiscal.IVA),'PORCENTAJE'):'—';
    }
    function actualizarOpcionesLinea(a,l,inicial=false){
        const select=campoLinea(l,'precio_id'), previo=select.value;
        const compatible=l.precios.filter(x=>tarifaCompatible(x,a.fiscal)&&x.modalidad===l.datos.modalidad&&x.unidad===l.datos.unidad&&cant(x.cantidad_base)===cant(l.datos.cantidad_base));
        opciones(select,compatible.map(p=>({valor:id(p.id),nombre:'#'+p.id+' · '+moneda(p.precio)+' por '+cantidad(p.cantidad_base)+' '+p.unidad+(p.incluye_iva==null?' · IVA por definir':si(p.incluye_iva)?' · IVA incluido':' · IVA adicional o no aplica')})),'Precio manual justificado');
        const deseado=inicial?l.datos.precio_id:previo;
        if(deseado!=null&&deseado!==''&&compatible.some(p=>igual(p.id,deseado)))select.value=String(deseado);
        else if(deseado!=null&&deseado!==''){
            select.value='';campoLinea(l,'precio_unitario').value='';campoLinea(l,'observacion').value='';
            avisoLinea(l,'El precio seleccionado ya no es compatible o vigente. Elige otro o justifica un precio manual.');
        }
        actualizarPrecioLinea(a,l,false);
    }
    async function cargarFiscal(a){
        if(!vigilarAccion(a))return;
        a.fiscal=null;a.lista=false;el('LiquidarCotizacionFiscal').hidden=false;activar('LiquidarCotizacionRecargarFiscal',false);activar('LiquidarCotizacionGuardar',false);
        mensaje('LiquidarCotizacionFiscalEstado','info','Consultando condiciones vigentes…');tablaVacia('LiquidarCotizacionFiscal','Consultando condiciones…');el('LiquidarCotizacionFiscalMotivos').hidden=true;
        try{
            const d=datos(await API.get(MODULO,'cotizaciones/'+a.id+'/condiciones',{}, {signal:a.c.signal}));
            if(!vigilarAccion(a))return;
            exige(igual(d.cliente_id,a.datos.cotizacion.cliente_id),'La condición fiscal no corresponde al cliente.');
            tabla('LiquidarCotizacionFiscal',lista(d.condiciones),[x=>etiqueta(x.codigo),x=>etiqueta(x.decision),x=>x.decision==='NO_APLICA'?'—':tasa(x.tarifa,x.escala),x=>moneda(x.base_minima),'jurisdiccion','alcance','justificacion']);
            const motivos=lista(d.motivos,'motivos de revisión'),frag=document.createDocumentFragment();
            motivos.forEach(x=>{const li=document.createElement('li');li.textContent=String(x);frag.append(li);});
            el('LiquidarCotizacionFiscalMotivos').replaceChildren(frag);el('LiquidarCotizacionFiscalMotivos').hidden=!motivos.length;
            a.fiscal=fiscalValido(d);
            mensaje('LiquidarCotizacionFiscalEstado','exito','Condiciones vigentes consultadas. El servidor volverá a validarlas al guardar.');
        }catch(e){if(vigilarAccion(a))mensaje('LiquidarCotizacionFiscalEstado','error',avisoError(e));}
        finally{if(vigilarAccion(a))activar('LiquidarCotizacionRecargarFiscal',!a.cargando);}
    }
    async function cargarPrecios(a,l){
        l.cargada=false;
        try{
            const d=datos(await API.get(MODULO,'cotizaciones/'+a.id+'/lineas/'+l.id+'/precios',{}, {signal:a.c.signal}));
            if(!vigilarAccion(a))return;
            exige(igual(d.linea_id,l.id),'La respuesta de precios pertenece a otra línea.');
            l.precios=lista(d.precios,'precios de catálogo');l.cargada=true;avisoLinea(l);
            actualizarOpcionesLinea(a,l,!l.inicializada);l.inicializada=true;
        }catch(e){if(vigilarAccion(a)){l.cargada=false;avisoLinea(l,'No fue posible consultar los precios. Actualiza las condiciones para reintentar.');}}
    }
    async function recargarEditor(a){
        if(!vigilarAccion(a)||a.cargando||a.requiereConsulta||s.ocupado)return;
        clearTimeout(s.estimacionReloj);a.cargando=true;controlarFormulario(a,false);activar('LiquidarCotizacionRecargarFiscal',false);
        await cargarFiscal(a);
        if(!vigilarAccion(a))return;
        if(!a.fiscal){a.cargando=false;activar('LiquidarCotizacionRecargarFiscal',true);actualizarEditor(a);return;}
        // Pequeño grupo de consultas simultáneas; nunca 450 peticiones en paralelo.
        const cola=[...a.lineas.values()];let i=0;
        const worker=async()=>{while(vigilarAccion(a)&&i<cola.length){const l=cola[i++];await cargarPrecios(a,l);}};
        await Promise.all(Array.from({length:Math.min(6,cola.length)},()=>worker()));
        if(!vigilarAccion(a))return;
        a.cargando=false;activar('LiquidarCotizacionRecargarFiscal',true);
        actualizarEditor(a);
    }
    async function iniciarLiquidacion(a){
        const f=a.datos,q=f.cotizacion,form=el('LiquidarCotizacionFormulario');
        el('LiquidarCotizacionContexto').hidden=false;el('LiquidarCotizacionFiscal').hidden=false;
        varios('LiquidarCotizacion',{Numero:q.numero,Cliente:q.nombre_cliente});
        a.lineas=new Map();a.fiscal=null;
        const ls=lista(f.detalle);exige(ls.length>0&&ls.length<=MAX_LINEAS,'El detalle no se puede valorar en esta pantalla.');
        const frag=document.createDocumentFragment(),temp=el('PlantillaLineaCotizacion');
        for(const d of ls){
            const n=id(d.id);exige(!a.lineas.has(n),'Línea duplicada.');
            const nodo=temp.content.firstElementChild.cloneNode(true);nodo.dataset.lineaId=String(n);
            const l={id:n,datos:d,nodo,precios:[],cargada:false,inicializada:false};a.lineas.set(n,l);
            for(const k of ['nombre','codigo','unidad','cantidad','modalidad','cantidad_base','porcentaje_iva']){
                const c=campoLinea(l,k);c.textContent=k==='cantidad'||k==='cantidad_base'?cantidad(d[k]):k==='modalidad'?etiqueta(d[k]):k==='porcentaje_iva'?'—':texto(d[k]);
            }
            campoLinea(l,'precio_unitario').value=d.precio_unitario==null?'':decimal(d.precio_unitario);
            campoLinea(l,'incluye_iva').value=d.incluye_iva==null?'':String(si(d.incluye_iva));
            campoLinea(l,'descuento').value=d.descuento==null?'0.00':decimal(d.descuento);
            campoLinea(l,'observacion').value=d.observacion??'';
            campoLinea(l,'precio_id').addEventListener('change',()=>{if(vigilarAccion(a)){actualizarPrecioLinea(a,l,true);programarEstimacion(a);}});
            frag.append(nodo);
        }
        el('LiquidarCotizacionLineas').replaceChildren(frag);
        // No asumir costo de envío cero si la cabecera todavía no lo define.
        const hist=lista(f.liquidacion.conceptos),env=hist.find(x=>x.codigo==='IVA'&&String(x.alcance).startsWith('ENVIO | '));
        const rf=hist.find(x=>x.codigo==='RETEFUENTE'),ri=hist.find(x=>x.codigo==='RETEICA');
        rellenar(form,{costo_envio:q.costo_envio==null?'':decimal(q.costo_envio),condiciones:q.condiciones,observaciones:q.observaciones,
            iva_envio:env?.decision,justificacion_envio:env?.justificacion,base_retefuente:rf?.base_calculo,base_reteica:ri?.base_calculo});
        el('LiquidarCotizacionEstimacion').hidden=true;
        await recargarEditor(a);
    }
    function actualizarEnvio(a){
        const f=el('LiquidarCotizacionFormulario'),c=el('LiquidarCotizacionIVAEnvio'),j=el('LiquidarCotizacionJustificacionEnvio');
        let aplica=false;try{aplica=cents(valor(f,'costo_envio'))>0n;}catch{}
        el('LiquidarCotizacionEnvioFiscal').hidden=!aplica;
        c.disabled=!aplica;j.disabled=!aplica;c.required=aplica;j.required=aplica;
        if(aplica&&a.fiscal?.IVA.decision==='NO_APLICA')c.value='NO_APLICA';
        for(const k of ['base_retefuente','base_reteica']){
            const x=a.fiscal?.[k==='base_retefuente'?'RETEFUENTE':'RETEICA'],input=campo(f,k);
            input.required=x?.decision==='APLICA';
            input.disabled=x?.decision==='NO_APLICA';if(input.disabled)input.value='0.00';
        }
    }
    function actualizarEditor(a){
        if(!vigilarAccion(a)||a.requiereConsulta||s.ocupado)return;
        const ok=!!a.fiscal&&[...a.lineas.values()].every(l=>l.cargada);
        el('LiquidarCotizacionCampos').disabled=!ok;
        for(const l of a.lineas.values()){
            for(const n of l.nodo.querySelectorAll('select,input,textarea'))n.disabled=!ok;
            if(ok)actualizarPrecioLinea(a,l,false);
        }
        if(ok)actualizarEnvio(a);
        controlarFormulario(a,ok);if(ok){limpiar('LiquidarCotizacionError');estimar(a);}
        else {
            el('LiquidarCotizacionEstimacion').hidden=true;
            mensaje('LiquidarCotizacionError','advertencia','Resuelve las condiciones tributarias o actualiza los precios pendientes antes de guardar.');
        }
    }
    function prepararLiquidacion(a,estricto){
        exige(a.fiscal&&a.lineas.size>0,'Condiciones tributarias pendientes.');
        const f=el('LiquidarCotizacionFormulario'),iva=tasaIVA(a.fiscal.IVA);
        let subtotal=0n,descuento=0n,impuesto=0n;
        const lineas=[],estimaciones=[];
        for(const l of a.lineas.values()){
            const v=k=>campoLinea(l,k).value.trim();
            exige(l.cargada,'Precio de catálogo pendiente de consulta.');
            const precioId=v('precio_id')?id(v('precio_id')):null,p=precioId?l.precios.find(x=>igual(x.id,precioId)):null;
            exige(!precioId||p&&tarifaCompatible(p,a.fiscal),'Precio no vigente o incompatible.');
            const imp=monto(v('precio_unitario')),des=monto(v('descuento')),incl=v('incluye_iva');
            exige(['true','false'].includes(incl),'Define si el precio incluye IVA.');
            const incluye=incl==='true';
            exige(a.fiscal.IVA.decision!=='NO_APLICA'||!incluye,'No se puede incluir un IVA que no aplica.');
            if(p){exige(cents(p.precio)===cents(imp),'El precio de catálogo no se puede modificar.');if(p.incluye_iva!=null)exige(si(p.incluye_iva)===incluye,'IVA incluido incompatible con catálogo.');}
            const obs=palabra(v('observacion'),'Observación de línea',500,estricto&&!precioId?5:1,!(estricto&&!precioId));
            const c=calcularLinea(l.datos,imp,des,iva,incluye);
            subtotal+=c.sub;descuento+=c.des;impuesto+=c.imp;
            lineas.push({id:l.id,precio_id:precioId,precio_unitario:imp,incluye_iva:incluye,descuento:des,observacion:obs});
            estimaciones.push({l,c});
        }
        const costo=monto(valor(f,'costo_envio')),envio=cents(costo);
        let decision=null,justificacion=null;
        if(envio>0n){
            decision=valor(f,'iva_envio');exige(['APLICA','NO_APLICA'].includes(decision),'Define el IVA del envío.');
            exige(decision!=='APLICA'||a.fiscal.IVA.decision==='APLICA','No existe tarifa de IVA aplicable al envío.');
            justificacion=palabra(valor(f,'justificacion_envio'),'Justificación del IVA del envío',1000,estricto?5:1,!estricto);
            if(decision==='APLICA')impuesto+=redondear(envio*cents(iva),10000n);
        }
        const max=subtotal-descuento+envio,bf=opcMonto(valor(f,'base_retefuente')),bi=opcMonto(valor(f,'base_reteica'));
        const rf=valorRetencion(a.fiscal.RETEFUENTE,bf,max),ri=valorRetencion(a.fiscal.RETEICA,bi,max),ret=rf+ri,total=max+impuesto;
        const estimado={subtotal,descuento,envio,impuesto,total,ret,neto:total-ret};
        Object.values(estimado).forEach(n=>formato(n));
        const condiciones=palabra(valor(f,'condiciones'),'Condiciones comerciales',16000,1,true),observaciones=palabra(valor(f,'observaciones'),'Observaciones',16000,1,true);
        exige(!observaciones?.includes('--- RESOLUCION ADMINISTRATIVA ---'),'La observación contiene un separador reservado.');
        return {carga:{lineas,costo_envio:costo,iva_envio:decision,justificacion_envio:justificacion,base_retefuente:bf,base_reteica:bi,condiciones,observaciones},estimado,estimaciones};
    }
    function estimar(a){
        if(!vigilarAccion(a)||!a.lista||a.requiereConsulta||s.ocupado||a.cargando)return;
        actualizarEnvio(a);
        const root=el('LiquidarCotizacionEstimacion');root.hidden=false;
        try{
            const {estimado:t,estimaciones}=prepararLiquidacion(a,false);
            const m=n=>moneda(formato(n));varios('LiquidarCotizacionEstimado',{Subtotal:m(t.subtotal),Descuento:m(t.descuento),Envio:m(t.envio),IVA:m(t.impuesto),Total:m(t.total),Retenciones:m(t.ret),Neto:m(t.neto)});
            for(const {l,c} of estimaciones){
                campoLinea(l,'estimacion').hidden=false;
                campoLinea(l,'subtotal').textContent=m(c.sub);campoLinea(l,'impuesto').textContent=m(c.imp);campoLinea(l,'total').textContent=m(c.total);
            }
            limpiar('LiquidarCotizacionEstimacionAviso');
            // La estimación no reemplaza la validación de justificaciones ni el cálculo del servidor.
            activar('LiquidarCotizacionGuardar',true);
        }catch(e){
            varios('LiquidarCotizacionEstimado',{Subtotal:null,Descuento:null,Envio:null,IVA:null,Total:null,Retenciones:null,Neto:null});
            for(const l of a.lineas.values())campoLinea(l,'estimacion').hidden=true;
            mensaje('LiquidarCotizacionEstimacionAviso','advertencia',avisoError(e));activar('LiquidarCotizacionGuardar',false);
        }
    }
    function programarEstimacion(a){
        clearTimeout(s.estimacionReloj);
        s.estimacionReloj=setTimeout(()=>estimar(a),100);
    }

    // ============================================================
    // Escrituras: una a la vez; no reintentar automáticamente.
    // ============================================================
    async function ejecutarAccion(a,carga){
        const d=ACCIONES[a.nombre],form=el(a.nombre+'Formulario'),dialog=el(a.nombre+'Dialogo');
        if(!vigilarAccion(a)||s.ocupado||!a.lista||a.requiereConsulta)return;
        clearTimeout(s.estimacionReloj);s.ocupado=true;
        const controles=[...dialog.querySelectorAll('button,input,select,textarea')],estados=controles.map(x=>[x,x.disabled]);
        controles.forEach(x=>{x.disabled=true;});form.setAttribute('aria-busy','true');limpiar(a.nombre+'Error');
        mensaje(a.nombre+'Mensaje','info','Guardando operación. No cierres la página…');
        let respuesta,confirmada=false,incertidumbre=false;
        try{
            respuesta=await API.solicitar(MODULO,d.ruta(a.id),{metodo:d.metodo,datos:carga,timeout:120000});
            exige(respuesta?.ok===true&&respuesta?.success===true,'El servidor no confirmó la operación de forma verificable.');
            confirmada=true;
            if(a.nombre==='RegistrarPago')s.intentosPago.delete(a.id);
        }catch(e){
            incertidumbre=esIncierto(e);
            if(a.nombre==='RegistrarPago'&&incertidumbre){const i=s.intentosPago.get(a.id);if(i)i.incierto=true;}
            if(vigilarAccion(a)){
                const requiereConsulta=incertidumbre||e?.status===409;
                mensaje(a.nombre+'Error','error',avisoError(e)+(requiereConsulta?' Cierra el formulario y consulta el estado actual antes de repetir.':''));
                limpiar(a.nombre+'Mensaje');
                if(requiereConsulta){a.lista=false;a.requiereConsulta=true;}
            }
        }finally{
            s.ocupado=false;form.setAttribute('aria-busy','false');
            if(vigilarAccion(a)){
                estados.forEach(([x,v])=>{x.disabled=v;});
                if(!a.lista){
                    el(a.nombre+'Campos').disabled=true;el(a.nombre+'Guardar').disabled=true;
                    if(a.nombre==='LiquidarCotizacion'&&a.requiereConsulta)activar('LiquidarCotizacionRecargarFiscal',false);
                }
            }
        }
        if(!confirmada||s.bloqueado||!vigilarAccion(a))return;
        const ms=typeof respuesta?.mensaje==='string'?respuesta.mensaje:'Operación confirmada por el servidor.';
        let tipo=a.tipo,n=a.id;
        if(['CrearCotizacion','VersionCotizacion','RegistrarPago'].includes(a.nombre)){
            try{n=id(respuesta?.datos?.id);tipo=a.nombre==='RegistrarPago'?'Pago':'Cotizacion';}
            catch{ /* Confirmada aunque el identificador de respuesta no esté disponible. */ }
        }
        cerrarEditor();cerrarDialogo();limpiarFicha();
        mensaje('Mensaje','exito',ms);
        for(const l of Object.values(s.listas))l.cargada=false;
        // El éxito de la escritura no depende de que la lectura posterior funcione.
        let refrescada=false,actualizada=false;
        try{refrescada=await abrirFicha(tipo,n,ms);if(!s.bloqueado)actualizada=await actualizar(false);}catch{/* La escritura ya se confirmó. */}
        if(s.bloqueado)return;
        if(!refrescada||!actualizada)mensaje('Mensaje','advertencia',ms+' No se pudieron actualizar todos los datos. Consulta el estado; no repitas la operación.');
    }

    // ============================================================
    // Descargas privadas por API. No exponer rutas del servidor.
    // ============================================================
    // ComercialAPI admite documentos PDF/Excel/CSV, pero el endpoint de pagos
    // también puede usar un MIME de imagen al aplicar Content-Disposition.
    // Este GET fijo conserva la sesión, no permite redirecciones ni rutas externas,
    // y admite únicamente los formatos privados autorizados por el backend.
    async function comprobantePrivado(n,signal){
        const c=new AbortController(),cancelar=()=>c.abort();
        if(signal.aborted)cancelar();
        signal.addEventListener('abort',cancelar,{once:true});
        const timer=setTimeout(cancelar,120000);
        try{
            const res=await fetch('/api/tienda/admin/ventas/pagos/'+id(n)+'/comprobante',{
                method:'GET',credentials:'same-origin',cache:'no-store',redirect:'manual',signal:c.signal,
                headers:{Accept:'application/octet-stream, application/pdf, image/jpeg, image/png, image/webp, application/json'}
            });
            if(res.type==='opaqueredirect'||res.status===401||res.status===403||(res.status>=300&&res.status<400)){
                perderAcceso();throw new API.ErrorAPI('Acceso al comprobante no disponible.',403,'ACCESO_REQUERIDO');
            }
            if(!res.ok)throw new API.ErrorAPI(res.status===404?'No existe un comprobante privado disponible.':'No se pudo descargar el comprobante privado.',res.status,'COMPROBANTE');
            const mime=(res.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
            const permitidos=['application/octet-stream','application/pdf','image/png','image/jpeg','image/webp'];
            exige(permitidos.includes(mime),'Formato de comprobante no admitido.');
            const disposicion=res.headers.get('content-disposition')||'';
            const nombre=/filename\s*=\s*"?pago-([1-9]\d*)\.(pdf|png|jpg|webp)"?(?:;|$)/i.exec(disposicion);
            exige(nombre&&igual(nombre[1],n)&&/^attachment(?:;|$)/i.test(disposicion),'El archivo privado no tiene una disposición de descarga válida.');
            const tipos={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',webp:'image/webp'};
            exige(mime==='application/octet-stream'||mime===tipos[nombre[2].toLowerCase()],'El formato no coincide con el archivo.');
            const longitud=res.headers.get('content-length'),max=10*1024*1024;
            if(longitud!==null)exige(/^\d+$/.test(longitud)&&Number(longitud)>0&&Number(longitud)<=max,'Tamaño de comprobante no permitido.');
            // Limitar incluso si el servidor omite Content-Length.
            const reader=res.body?.getReader();exige(reader,'No se recibió el contenido del comprobante.');
            const partes=[];let total=0;
            try{
                while(true){
                    const {done,value}=await reader.read();if(done)break;
                    total+=value.byteLength;
                    if(total>max){await reader.cancel();fallo('El comprobante supera el tamaño permitido.');}
                    partes.push(value);
                }
            }finally{reader.releaseLock();}
            exige(total>0,'Comprobante vacío.');
            return {blob:new Blob(partes,{type:mime}),disposicion};
        }catch(e){
            if(e instanceof Validacion||e instanceof API.ErrorAPI)throw e;
            throw new API.ErrorAPI(c.signal.aborted?'Descarga interrumpida o vencida.':'No se pudo conectar para descargar el comprobante.',0,'DESCARGA');
        }finally{clearTimeout(timer);signal.removeEventListener('abort',cancelar);}
    }
    async function descargar(k,ruta,privado=false){
        if(s.bloqueado||s.ocupado||!s.ficha||s.ficha.tipo!==k)return;
        const a=s.ficha,n=a.id,clave='descarga',c=iniciarLectura(clave);
        const control=privado?'PagoDescargarComprobante':k==='Pedido'?'PedidoComprobante':'CotizacionPDF';
        activar(control,false);mensaje(k+'Mensaje','info','Preparando descarga…');
        try{
            const r=privado?await comprobantePrivado(n,c.signal):await API.solicitar(MODULO,ruta,{metodo:'GET',descarga:true,signal:c.signal,timeout:120000});
            if(!vigente(clave,c)||s.ficha!==a||s.dialogo!==k)return;
            exige(r?.blob instanceof Blob&&r.blob.size>0,'El servidor no devolvió un documento válido.');
            let nombre=k==='Pedido'?'pedido-'+n+'.pdf':'cotizacion-'+n+'.pdf';
            if(privado){
                const cab=String(r.disposicion||''),m=/filename\s*=\s*"?pago-([1-9]\d*)\.(pdf|png|jpg|webp)"?(?:;|$)/i.exec(cab);
                exige(m&&igual(m[1],n),'No se pudo identificar el formato del comprobante privado.');
                nombre='pago-'+n+'.'+m[2].toLowerCase();
            }
            const url=URL.createObjectURL(r.blob),aLink=document.createElement('a');aLink.href=url;aLink.download=nombre;
            try{document.body.append(aLink);aLink.click();}finally{aLink.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
            limpiar(k+'Mensaje');
        }catch(e){if(vigente(clave,c)&&s.ficha===a)mensaje(k+'Mensaje','error',avisoError(e));}
        finally{if(vigente(clave,c)&&s.ficha===a)activar(control,true);terminarLectura(clave,c);}
    }

    // ============================================================
    // Ciclo de vida, eventos y protección de información.
    // ============================================================
    function perderAcceso(){
        if(s.bloqueado)return;
        s.bloqueado=true;abortarTodo();cerrarEditor();cerrarDialogo();limpiarFicha();s.opciones=null;s.intentosPago.clear();
        for(const k of Object.values(PREF))tablaVacia(k,'Acceso no disponible.');
        el('Contenido').hidden=true;el('Actualizar').disabled=true;
        // El mensaje permanece visible fuera del contenedor oculto.
        const m=el('Mensaje');el('Contenido').before(m);mensaje('Mensaje','error','Acceso no disponible. Comprueba la sesión, los permisos y el origen administrativo antes de continuar.');
    }
    function alCerrar(k){
        if(s.dialogo!==k||el(k+'Dialogo').open)return;
        s.dialogo=null;
        if(s.accion?.nombre===k){
            const a=s.accion;cerrarEditor();limpiarFicha();if(!s.bloqueado&&!s.ocupado)abrirFicha(a.tipo,a.id);
        }else{abortar('ficha');abortar('descarga');limpiarFicha();}
    }
    function vincular(){
        for(const v of VISTAS){
            const k=PREF[v],f=el(k+'Filtros'),tab=el('Tab'+k);
            f.addEventListener('submit',e=>{
                e.preventDefault();if(s.bloqueado||s.ocupado||!f.reportValidity())return;
                try{s.listas[v].filtros=leerFiltros(v);consultarLista(v,1);}catch(err){mensaje(k+'Mensaje','error',avisoError(err));}
            });
            f.addEventListener('reset',()=>{if(s.reinicioFiltro)return;queueMicrotask(()=>{if(!s.bloqueado&&!s.ocupado){s.listas[v].filtros={limite:25};consultarLista(v,1);}});});
            el(k+'Anterior').addEventListener('click',()=>{const l=s.listas[v];if(l.cargada&&l.pagina>1)consultarLista(v,l.pagina-1);});
            el(k+'Siguiente').addEventListener('click',()=>{const l=s.listas[v];if(l.cargada&&l.pagina<l.paginas)consultarLista(v,l.pagina+1);});
            tab.addEventListener('click',()=>cambiarVista(v));
            tab.addEventListener('keydown',e=>{
                const idx=VISTAS.indexOf(v);
                const n=({ArrowRight:(idx+1)%VISTAS.length,ArrowLeft:(idx+VISTAS.length-1)%VISTAS.length,Home:0,End:VISTAS.length-1})[e.key];
                if(n!=null){e.preventDefault();cambiarVista(VISTAS[n]);el('Tab'+PREF[VISTAS[n]]).focus();}
            });
        }
        el('Actualizar').addEventListener('click',()=>actualizar());
        el('IrPedidosPendientes').addEventListener('click',()=>filtroRapido('PEDIDOS','PENDIENTE'));
        el('IrCotizacionesVigentes').addEventListener('click',()=>filtroRapido('COTIZACIONES','ENVIADA'));
        el('IrPagosPendientes').addEventListener('click',()=>filtroRapido('PAGOS','PENDIENTE'));
        el('IrEntregas').addEventListener('click',()=>filtroRapido('PEDIDOS','LISTO_PARA_ENTREGA'));
        for(const k of Object.keys(FICHA))el(k+'Actualizar').addEventListener('click',()=>{if(s.ficha?.tipo===k)abrirFicha(k,s.ficha.id);});
        el('CotizacionAbrirPedido').addEventListener('click',()=>{if(s.ficha?.tipo==='Cotizacion'&&s.ficha.datos.cotizacion.pedido_id!=null)abrirFicha('Pedido',s.ficha.datos.cotizacion.pedido_id);});
        el('PagoAbrirPedido').addEventListener('click',()=>{if(s.ficha?.tipo==='Pago')abrirFicha('Pedido',s.ficha.datos.pago.pedido_id);});
        el('PedidoComprobante').addEventListener('click',()=>{if(s.ficha?.tipo==='Pedido')descargar('Pedido','pedidos/'+s.ficha.id+'/comprobante');});
        el('CotizacionPDF').addEventListener('click',()=>{if(s.ficha?.tipo==='Cotizacion')descargar('Cotizacion','cotizaciones/'+s.ficha.id+'/pdf');});
        el('PagoDescargarComprobante').addEventListener('click',()=>{if(s.ficha?.tipo==='Pago')descargar('Pago','pagos/'+s.ficha.id+'/comprobante',true);});
        const botones={PedidoNuevaCotizacion:'CrearCotizacion',PedidoConfirmar:'ConfirmarPedido',PedidoRechazar:'RechazarPedido',PedidoEstadoCambiar:'EstadoPedido',
            CotizacionValorar:'LiquidarCotizacion',CotizacionEmitir:'EmitirCotizacion',CotizacionResolver:'ResolverCotizacion',CotizacionNuevaVersion:'VersionCotizacion',
            PedidoRegistrarPago:'RegistrarPago',PagoVerificar:'VerificarPago',PagoResolver:'ResolverPago'};
        for(const [b,n] of Object.entries(botones))el(b).addEventListener('click',()=>abrirAccion(n));
        for(const k of [...Object.keys(FICHA),...Object.keys(ACCIONES)]){
            const dlg=el(k+'Dialogo');
            dlg.addEventListener('close',()=>alCerrar(k));
            dlg.addEventListener('cancel',e=>{if(s.ocupado)e.preventDefault();else if(s.accion?.dirty&&s.accion.lista&&s.accion.nombre===k&&!UI.confirmar('¿Cerrar sin guardar los cambios?'))e.preventDefault();});
            const cerrar=dlg.querySelector('form[method="dialog"]');
            cerrar.addEventListener('submit',e=>{if(s.ocupado||(s.accion?.dirty&&s.accion.lista&&s.accion.nombre===k&&!UI.confirmar('¿Cerrar sin guardar los cambios?')))e.preventDefault();});
        }
        for(const k of Object.keys(ACCIONES)){
            const f=el(k+'Formulario');
            f.addEventListener('input',()=>{if(s.accion?.nombre===k){s.accion.dirty=true;if(k==='LiquidarCotizacion')programarEstimacion(s.accion);}});
            f.addEventListener('change',()=>{if(s.accion?.nombre===k&&k==='LiquidarCotizacion')programarEstimacion(s.accion);});
            f.querySelector('[data-cerrar-dialogo]').addEventListener('click',()=>{
                if(!s.ocupado&&s.accion?.nombre===k&&(!s.accion.dirty||!s.accion.lista||UI.confirmar('¿Cerrar sin guardar los cambios?')))UI.cerrarModal(el(k+'Dialogo'));
            });
            f.addEventListener('submit',e=>{
                e.preventDefault();const a=s.accion;if(!a||a.nombre!==k||s.ocupado||s.bloqueado||!a.lista||!f.reportValidity())return;
                try{const b=preparar(a,f);ejecutarAccion(a,b);}catch(err){mensaje(k+'Error','error',avisoError(err));}
            });
        }
        el('EstadoPedidoNuevo').addEventListener('change',actualizarTransporte);
        el('LiquidarCotizacionRecargarFiscal').addEventListener('click',()=>{const a=s.accion;if(a?.nombre==='LiquidarCotizacion'&&!s.ocupado)recargarEditor(a);});
        window.addEventListener('comercial:acceso',perderAcceso);
        window.addEventListener('beforeunload',e=>{if(s.ocupado){e.preventDefault();e.returnValue='';}});
        window.addEventListener('pagehide',()=>{abortarTodo();cerrarEditor();cerrarDialogo();limpiarFicha();});
        window.addEventListener('pageshow',e=>{if(e.persisted)window.location.reload();});
    }
    function iniciar(){
        try{
            exige(API&&UI&&U&&typeof API.solicitar==='function'&&typeof API.get==='function'&&typeof UI.tabla==='function','No se cargaron los componentes compartidos de Gestión Comercial.');
            vincular();
            for(const v of VISTAS){
                const k=PREF[v];el(k+'FiltrosCampos').disabled=false;activar(k+'BuscarBoton',true);activar('Tab'+k,true);
            }
            cambiarVista('PEDIDOS',false);actualizar();
        }catch(e){
            // Si la estructura HTML no coincide, dejar todas las operaciones deshabilitadas.
            s.bloqueado=true;abortarTodo();
            for(const f of document.querySelectorAll('#ventasContenido fieldset, dialog[id^="ventas"] fieldset'))f.disabled=true;
            const m=el('Mensaje');if(m){m.hidden=false;m.textContent='No se pudo inicializar Ventas. Comprueba las dependencias y la versión del archivo HTML.';m.setAttribute('role','alert');}
            console.error('[Ventas] Inicialización no completada.',e?.name);
        }
    }
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',iniciar,{once:true});else iniciar();
})();