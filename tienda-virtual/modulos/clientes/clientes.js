'use strict';
// PROCESADOS MARGARITA S.A.S. | Gestión Comercial — Clientes
(() => {
    const A=window.ComercialAPI, U=window.ComercialUtils, UI=window.ComercialUI;
    const $=s=>document.getElementById('clientes'+s);
    const modal=$('DetalleModal'), filtros=$('Filtros');
    // Si faltan dependencias, conservar los controles iniciales deshabilitados.
    if(!modal||!filtros||typeof A?.get!=='function'||typeof A?.post!=='function'||
        typeof A?.patch!=='function'||![U?.fecha,U?.moneda,U?.formatoFechaHora,
        UI?.mensaje,UI?.limpiarMensaje,UI?.tabla,UI?.boton,UI?.paginacion,
        UI?.confirmar,UI?.abrirModal,UI?.cerrarModal].every(f=>typeof f==='function')){
        const aviso=$('Mensaje');
        if(aviso)aviso.textContent='No se pudieron cargar los recursos de Clientes. Recarga la página.';
        return;
    }
    const estado=v=>v==null?'—':String(v).replaceAll('_',' ');
    const activo=v=>Number(v)===1?'Activo':'Inactivo';
    const tipo=v=>({NATURAL:'Natural',JURIDICA:'Jurídica'})[v]??v;
    const fecha=v=>{
        if(v==null||v==='')return '—';
        // El backend devuelve DATETIME de sesión MySQL (Colombia), no UTC.
        const s=String(v);
        const m=/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(s);
        if(m) return m[3]+'/'+m[2]+'/'+m[1]+(m[4]?' '+m[4]+':'+m[5]+':'+m[6]:'');
        try{return U.formatoFechaHora(s);}catch{return 'Fecha no disponible';}
    };
    const dinero=v=>{if(v==null)return '—';try{return U.moneda(v);}catch{return 'Monto no disponible';}};
    const err=e=>typeof A.ErrorAPI==='function'&&e instanceof A.ErrorAPI?e.message:'No fue posible completar la operación.';
    const misma=(a,b)=>String(a)===String(b);
    const listaForm=f=>Object.fromEntries([...new FormData(f)].map(([k,v])=>[k,typeof v==='string'?v.trim():v]).filter(([,v])=>v!==''));
    const rango=q=>!q.desde||!q.hasta||q.desde<=q.hasta;
    const msg=(s,t,k='info')=>UI.mensaje($(s),t,k);
    const clear=s=>UI.limpiarMensaje($(s));
    const numero=v=>{const s=String(v);return /^\d+$/.test(s)?s.replace(/\B(?=(\d{3})+(?!\d))/g,'.'):'—';};
    const opciones=(sel,filas,etiqueta,inicial='Seleccione')=>{
        const valor=sel.value;
        sel.replaceChildren(new Option(inicial,''),...filas.map(r=>new Option(etiqueta(r),String(r.id))));
        if([...sel.options].some(o=>o.value===valor))sel.value=valor;
    };
    function pares(el,registros){
        const frag=document.createDocumentFragment();
        for(const [k,v] of registros){
            const dt=document.createElement('dt'),dd=document.createElement('dd');
            dt.textContent=k;dd.textContent=v==null||v===''?'—':String(v);frag.append(dt,dd);
        }
        el.replaceChildren(frag);
    }
    function badge(v,clase){
        const el=document.createElement('span');el.className='clientes-badge '+clase;el.textContent=v;return el;
    }
    let consulta={limite:25}, paginaActual=1, listaControl=null, resumenControl=null, ctx=null, ocupado=false, inicializado=false;
    const controles=new Map();
    let fiscal=null, fiscalQuery={}, fiscalPagina=1, fiscalFilas=new Map(), fiscalControl=null, historialControl=null, filasPaginaFiscal=[];
    const formImp=$('ImpuestosFormulario'), formCierre=$('ImpuestosCerrarFormulario'), formResolver=$('ImpuestosResolverFormulario');
    const camposFiscal=['ImpuestosControles','ImpuestosCerrarControles','ImpuestosResolverControles','ImpuestosFiltrosControles'];
    const columnas=[
        'id',r=>tipo(r.tipo_persona),'nombre','razon_social','correo','telefono','ciudad',
        r=>badge(activo(r.activo),Number(r.activo)===1?'es-activo':'es-inactivo'),
        r=>badge(r.correo_verificado_at?'Verificado':'Pendiente',r.correo_verificado_at?'es-activo':'es-pendiente'),
        r=>fecha(r.created_at),r=>UI.boton('Ver detalle',()=>abrir(r.id),{clase:'clientes-detalle-boton'})
    ];
    const grupos={
        pedidos:{id:'Pedidos',columnas:['numero',r=>estado(r.estado),'moneda',r=>dinero(r.total),r=>fecha(r.created_at)]},
        cotizaciones:{id:'Cotizaciones',columnas:['numero','version',r=>estado(r.estado_efectivo??r.estado),'moneda',r=>dinero(r.total),r=>fecha(r.vence_at),r=>fecha(r.created_at)]},
        autorizaciones:{id:'Autorizaciones',columnas:['version_politica','finalidad',r=>estado(r.estado_efectivo),r=>fecha(r.fecha_aceptacion),r=>fecha(r.fecha_revocacion)]},
        verificaciones:{id:'Verificaciones',columnas:['id','finalidad',r=>estado(r.estado_efectivo??r.estado),r=>fecha(r.created_at),r=>fecha(r.expira_at),r=>fecha(r.verificada_at),r=>fecha(r.consumida_at)]}
    };
    const qHist=new Map();
    const vigente=c=>c&&ctx===c&&!c.control.signal.aborted&&modal.open;
    function paginar(nav,pg,fn){
        UI.paginacion(nav,{pagina:pg.pagina,totalPaginas:pg.paginas},fn);
    }
    async function resumenGeneral(){
        resumenControl?.abort();
        const control=resumenControl=new AbortController();
        $('Indicadores').hidden=true;
        $('FechaConsulta').textContent='Consultando indicadores…';
        try{
            const {limite,pagina,...q}=consulta;
            const {datos}=await A.get('clientes','resumen',q,{signal:control.signal});
            if(control!==resumenControl||control.signal.aborted)return;
            const m={Registros:'registros',Activos:'activos',Inactivos:'inactivos',Naturales:'naturales',Juridicos:'juridicos',Verificados:'correos_verificados',NoVerificados:'correos_no_verificados'};
            for(const [id,k] of Object.entries(m))$('Indicador'+id).textContent=numero(datos.indicadores[k]);
            $('FechaConsulta').textContent='Última consulta: '+fecha(datos.fecha_consulta);
            $('Indicadores').hidden=false;
        }catch(e){if(control===resumenControl&&!control.signal.aborted)$('FechaConsulta').textContent='Indicadores no disponibles.';}
    }
    async function listar(pagina=1){
        listaControl?.abort();
        const control=listaControl=new AbortController();
        const actual=()=>control===listaControl&&!control.signal.aborted;
        clear('Mensaje');$('Total').textContent='';$('Paginacion').replaceChildren();
        $('Tabla').setAttribute('aria-busy','true');
        UI.tabla($('Filas'),[],columnas,'Consultando clientes…');
        try{
            const {datos}=await A.get('clientes','',{...consulta,pagina},{signal:control.signal});
            if(!actual())return;
            const pg=datos.paginacion;
            if(pagina>Math.max(1,pg.paginas))return listar(Math.max(1,pg.paginas));
            paginaActual=pg.pagina;
            UI.tabla($('Filas'),datos.registros,columnas,'No hay clientes para estos filtros.');
            $('Total').textContent=numero(pg.total)+' registros';
            paginar($('Paginacion'),pg,listar);
        }catch(e){if(actual()){UI.tabla($('Filas'),[],columnas,'Consulta no disponible.');msg('Mensaje',err(e),'error');}}
        finally{if(actual())$('Tabla').removeAttribute('aria-busy');}
    }
    function actualizarLista(p=1){return Promise.allSettled([listar(p),resumenGeneral()]);}
    function aplicarFiltros(){
        const q=listaForm(filtros);
        if(!rango(q)){msg('Mensaje','La fecha inicial no puede superar la final.','error');return;}
        consulta=q;actualizarLista();
    }
    filtros.addEventListener('submit',e=>{e.preventDefault();aplicarFiltros();});
    filtros.addEventListener('reset',()=>{consulta={limite:25};actualizarLista();});
    $('Actualizar').addEventListener('click',()=>actualizarLista(paginaActual));

    function mostrarFicha(c,d){
        const r=d?.cliente;
        if(!r||!misma(r.id,c.id)||!esValida(d)||![0,1,'0','1',false,true].includes(r.activo))
            throw new Error('Ficha de cliente no confirmada.');
        c.ficha=d;
        $('DetalleTitulo').textContent='Cliente: '+(r.nombre||r.razon_social||r.id);
        pares($('Identidad'),[['ID interno',r.id],['Tipo de persona',tipo(r.tipo_persona)],['Nombre',r.nombre],
            ['Razón social',r.razon_social],['Tipo de documento',r.tipo_documento],['Número de documento',r.numero_documento],
            ['Correo',r.correo],['Teléfono',r.telefono],['Departamento',r.departamento],['Ciudad',r.ciudad],
            ['Dirección',r.direccion],['Estado',activo(r.activo)],['Correo verificado',r.correo_verificado_at?fecha(r.correo_verificado_at):'Sin verificación registrada'],
            ['Registro',fecha(r.created_at)],['Última actualización',fecha(r.updated_at)]]);
        $('EstadoFormulario').reset();$('EstadoNuevo').value=String(Number(r.activo));sincronizar();
    }
    async function resumenFicha(c){
        clear('ResumenMensaje');pares($('Resumen'),[]);
        try{
            const {datos}=await A.get('clientes',c.id+'/resumen',{},{signal:c.control.signal});
            if(!vigente(c))return;
            const i=datos.indicadores,a=datos.autorizaciones;
            pares($('Resumen'),[['Pedidos',numero(i.pedidos)],['Cotizaciones',numero(i.cotizaciones)],
                ['Autorizaciones',numero(i.autorizaciones)],['Verificaciones vinculadas',numero(i.verificaciones)],
                ['Aceptaciones sin revocación',numero(a.aceptaciones_sin_revocacion)],['Revocadas',numero(a.revocadas)],
                ['No aceptadas',numero(a.no_aceptadas)]]);
        }catch(e){if(vigente(c))msg('ResumenMensaje',err(e),'error');}
    }
    function reiniciarHistoriales(){
        for(const [n,g] of Object.entries(grupos)){
            $(g.id+'Filtros').reset();qHist.set(n,{});
            $(g.id+'Controles').disabled=true;
            $(g.id+'Total').textContent='';$(g.id+'Paginacion').replaceChildren();clear(g.id+'Mensaje');
            UI.tabla($(g.id),[],g.columnas,'Pendiente de consulta.');
        }
    }
    async function historial(c,n,pagina=1){
        if(!vigente(c))return;
        controles.get(n)?.abort();
        const control=new AbortController();controles.set(n,control);
        const actual=()=>vigente(c)&&controles.get(n)===control&&!control.signal.aborted;
        const g=grupos[n],id=g.id;
        clear(id+'Mensaje');$(id+'Total').textContent='';$(id+'Paginacion').replaceChildren();
        UI.tabla($(id),[],g.columnas,'Consultando…');
        try{
            const {datos}=await A.get('clientes',c.id+'/'+n,{...qHist.get(n),pagina,limite:10},{signal:control.signal});
            if(!actual())return;
            const pg=datos.paginacion;
            if(pagina>Math.max(1,pg.paginas))return historial(c,n,Math.max(1,pg.paginas));
            UI.tabla($(id),datos.registros,g.columnas,'Sin registros.');
            $(id+'Total').textContent=numero(pg.total)+' registros';
            paginar($(id+'Paginacion'),pg,p=>historial(c,n,p));
        }catch(e){if(actual()){UI.tabla($(id),[],g.columnas,'Historial no disponible.');msg(id+'Mensaje',err(e),'error');}}
    }
    for(const [n,g] of Object.entries(grupos)){
        const f=$(g.id+'Filtros');
        f.addEventListener('submit',e=>{
            e.preventDefault();const q=listaForm(f);
            if(!rango(q)){msg(g.id+'Mensaje','Intervalo de fechas inválido.','error');return;}
            qHist.set(n,q);historial(ctx,n);
        });
        f.addEventListener('reset',()=>{qHist.set(n,{});if(vigente(ctx))historial(ctx,n);});
    }

    const concepto=$('ImpuestoConcepto'), decision=$('ImpuestoDecision'), desde=$('ImpuestoDesde'), hasta=$('ImpuestoHasta');
    const tarifa=$('ImpuestoTarifa'), reemplaza=$('ImpuestoReemplaza'), cierreId=$('ImpuestoCerrarId');
    const cierreHasta=$('ImpuestoCerrarHasta'), rDecision=$('ImpuestoResolverDecision'), rTarifa=$('ImpuestoResolverTarifa');
    let resolver=null, tarifaControl=null, resolverTarifaControl=null, tarifaClave='', rTarifaClave='';
    const etiquetaCond=x=>'#'+x.id+' — '+(x.nombre_impuesto??fiscal?.conceptos.find(i=>misma(i.id,x.impuesto_id))?.nombre??x.impuesto_id)+' — '+estado(x.decision)+' — '+x.vigente_desde+' / '+(x.vigente_hasta||'Sin fin');
    const etiquetaTarifa=x=>x.nombre+' — '+x.tarifa+(x.escala==='POR_MIL'?' ‰':' %')+(x.jurisdiccion?' — '+x.jurisdiccion:'');
    const esValida=x=>typeof x?.version_control==='string'&&/^[a-f0-9]{64}$/.test(x.version_control);
    const puedeEscribir=()=>vigente(ctx)&&!!ctx.ficha&&!!fiscal&&Number(ctx.ficha.cliente.activo)===1&&Number(fiscal.cliente.activo)===1&&!ocupado;
    const puedeCerrar=x=>!!fiscal&&esValida(x)&&(!x.vigente_hasta||x.vigente_hasta>fiscal.fecha&&x.vigente_hasta>x.vigente_desde);
    const puedeResolver=x=>!!fiscal&&esValida(x)&&x.decision==='PENDIENTE'&&x.validado_por==null&&x.validado_at==null&&x.vigente_desde>=fiscal.fecha;
    const condicionActual=x=>esValida(x)&&fiscalFilas.get(String(x.id))?.version_control===x.version_control;
    const todasCondiciones=()=>[...fiscalFilas.values()].sort((a,b)=>b.vigente_desde.localeCompare(a.vigente_desde)||Number(b.id)-Number(a.id));
    function accionesFiscal(x){
        const div=document.createElement('div');div.className='clientes-acciones';
        if(puedeEscribir()&&puedeResolver(x))div.append(UI.boton('Resolver',()=>abrirResolver(x),{clase:'clientes-resolver-boton'}));
        if(puedeEscribir()&&puedeCerrar(x))div.append(UI.boton('Reemplazar',()=>{
            if(!puedeEscribir()||!condicionActual(x)||x.vigente_desde==='9999-12-31'||fiscal.fecha==='9999-12-31')return;
            concepto.value=String(x.impuesto_id);
            desde.value=x.vigente_desde>fiscal.fecha?diaSiguiente(x.vigente_desde):diaSiguiente(fiscal.fecha);
            hasta.value='';$('ImpuestoConfirmar').checked=false;sincronizar();reemplaza.value=String(x.id);sincronizar();
            cargarTarifas();formImp.scrollIntoView({block:'nearest'});
        },{deshabilitado:!!x.vigente_hasta&&x.vigente_hasta<=(x.vigente_desde>fiscal.fecha?x.vigente_desde:fiscal.fecha)}));
        if(!ocupado&&ctx?.ficha&&puedeCerrar(x))div.append(UI.boton('Cerrar',()=>{
            if(ocupado||!fiscal||!vigente(ctx)||!ctx.ficha||!condicionActual(x))return;
            cierreId.value=String(x.id);$('ImpuestoCerrarConfirmar').checked=false;sincronizar();formCierre.scrollIntoView({block:'nearest'});
        }));
        if(!div.childElementCount)div.textContent='—';
        return div;
    }
    const columnasFiscal=[x=>x.nombre_impuesto??x.codigo_impuesto??x.impuesto_id,x=>estado(x.decision),x=>x.tarifa_id==null?'—':(x.nombre_tarifa??'Tarifa #'+x.tarifa_id)+(x.valor_tarifa!=null?' · '+x.valor_tarifa+(x.escala==='POR_MIL'?' ‰':' %'):''),
        'alcance','justificacion',x=>fecha(x.vigente_desde),x=>fecha(x.vigente_hasta),x=>estado(x.estado_vigencia),accionesFiscal];
    function diaSiguiente(v){
        const d=new Date(v+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);
    }
    function reiniciarFiscal(){
        fiscalControl?.abort();historialControl?.abort();tarifaControl?.abort();resolverTarifaControl?.abort();
        fiscal=null;fiscalFilas.clear();filasPaginaFiscal=[];fiscalQuery={};fiscalPagina=1;resolver=null;tarifaClave='';rTarifaClave='';
        for(const f of [formImp,formCierre,formResolver,$('ImpuestosFiltros')])f.reset();
        formResolver.hidden=true;
        for(const key of ['ImpuestosMensaje','ImpuestoCerrarMensaje','ImpuestoResolverMensaje','ImpuestoTarifaInfo','ImpuestoResolverTarifaInfo'])clear(key);
        $('ImpuestosRevision').hidden=true;$('ImpuestosMotivos').replaceChildren();
        $('ImpuestosTotal').textContent='';$('ImpuestosPaginacion').replaceChildren();
        for(const s of [concepto,tarifa,rTarifa,reemplaza,cierreId,$('ImpuestosFiltroConcepto')])opciones(s,[],()=> '');
        UI.tabla($('ImpuestosFilas'),[],columnasFiscal,'Pendiente de consulta.');
        sincronizar();
    }
    function sincronizar(){
        const listo=vigente(ctx)&&!!ctx.ficha, editable=puedeEscribir(), disponible=listo&&!!fiscal;
        $('CerrarDetalle').disabled=ocupado;
        $('EstadoControles').disabled=!listo||ocupado;
        $('EstadoGuardar').disabled=!listo||ocupado||!$('EstadoConfirmar').checked||misma($('EstadoNuevo').value,Number(ctx?.ficha?.cliente?.activo));
        $('ImpuestosActualizar').disabled=!listo||ocupado;
        $('ImpuestosControles').disabled=!editable;
        $('ImpuestosCerrarControles').disabled=!disponible||ocupado;
        $('ImpuestosFiltrosControles').disabled=!disponible||ocupado;
        $('ImpuestosResolverControles').disabled=!editable||!resolver;
        if(!disponible)return;
        const hoy=fiscal.fecha, filas=todasCondiciones();
        desde.min=hoy;hasta.min=desde.value||hoy;
        const reemplazables=filas.filter(x=>esValida(x)&&misma(x.impuesto_id,concepto.value)&&desde.value>hoy&&desde.value>x.vigente_desde&&(!x.vigente_hasta||desde.value<=x.vigente_hasta));
        opciones(reemplaza,reemplazables,etiquetaCond,'Registrar sin reemplazo');reemplaza.disabled=!editable;
        opciones(cierreId,filas.filter(puedeCerrar),etiquetaCond);
        const seleccion=fiscalFilas.get(cierreId.value);
        cierreHasta.min=seleccion?.vigente_desde>hoy?seleccion.vigente_desde:hoy;
        cierreHasta.max=seleccion?.vigente_hasta?diaAnterior(seleccion.vigente_hasta):'9999-12-31';
        $('ImpuestoCerrarGuardar').disabled=!disponible||ocupado||!seleccion||!cierreHasta.value||cierreHasta.value<cierreHasta.min||!!(cierreHasta.max&&cierreHasta.value>cierreHasta.max)||!$('ImpuestoCerrarConfirmar').checked;
        const aplica=decision.value==='APLICA';
        tarifa.disabled=!editable||!aplica||tarifa.options.length<2;tarifa.required=aplica;
        $('ImpuestoJustificacion').required=decision.value!=='PENDIENTE';
        $('ImpuestoGuardar').disabled=!editable||!$('ImpuestoConfirmar').checked||(aplica&&!tarifa.value);
        const ra=rDecision.value==='APLICA';
        rTarifa.disabled=!editable||!resolver||!ra||rTarifa.options.length<2;rTarifa.required=ra;
        $('ImpuestoResolverGuardar').disabled=!editable||!resolver||!$('ImpuestoResolverConfirmar').checked||(ra&&!rTarifa.value);
    }
    function diaAnterior(v){const d=new Date(v+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-1);return d.toISOString().slice(0,10);}
    async function historialFiscal(c,pagina=1){
        if(!vigente(c)||!fiscal)return;
        historialControl?.abort();const control=historialControl=new AbortController();
        const actual=()=>vigente(c)&&control===historialControl&&!control.signal.aborted;
        $('ImpuestosPaginacion').replaceChildren();$('ImpuestosTotal').textContent='';
        filasPaginaFiscal=[];UI.tabla($('ImpuestosFilas'),[],columnasFiscal,'Consultando historial…');
        try{
            const {datos}=await A.get('clientes',c.id+'/impuestos/historial',{...fiscalQuery,pagina,limite:25},{signal:control.signal});
            if(!actual())return;
            const pg=datos.paginacion;
            if(pagina>Math.max(1,pg.paginas))return historialFiscal(c,Math.max(1,pg.paginas));
            fiscalPagina=pg.pagina;
            for(const x of datos.registros)fiscalFilas.set(String(x.id),x);
            filasPaginaFiscal=datos.registros;UI.tabla($('ImpuestosFilas'),filasPaginaFiscal,columnasFiscal,'Sin condiciones para estos filtros.');
            $('ImpuestosTotal').textContent=numero(pg.total)+' condiciones'+(fiscal.historial_truncado?' · Historial ampliable mediante la paginación.':'');
            paginar($('ImpuestosPaginacion'),pg,p=>historialFiscal(c,p));
            sincronizar();return true;
        }catch(e){if(actual()){UI.tabla($('ImpuestosFilas'),[],columnasFiscal,'Historial no disponible.');msg('ImpuestosMensaje',err(e),'error');}return false;}
    }
    async function cargarFiscal(c){
        if(!vigente(c)||!c.ficha)return false;
        fiscalControl?.abort();historialControl?.abort();tarifaControl?.abort();resolverTarifaControl?.abort();
        const control=fiscalControl=new AbortController();
        const actual=()=>vigente(c)&&control===fiscalControl&&!control.signal.aborted;
        fiscal=null;fiscalFilas.clear();filasPaginaFiscal=[];resolver=null;formResolver.hidden=true;tarifaClave='';rTarifaClave='';
        for(const k of ['ImpuestoConfirmar','ImpuestoCerrarConfirmar','ImpuestoResolverConfirmar'])$(k).checked=false;
        // No conservar selecciones de versiones antiguas tras una actualización.
        reemplaza.value='';cierreId.value='';
        clear('ImpuestoTarifaInfo');clear('ImpuestoResolverTarifaInfo');
        opciones(tarifa,[],etiquetaTarifa);opciones(rTarifa,[],etiquetaTarifa);
        $('ImpuestosRevision').hidden=true;$('ImpuestosTotal').textContent='';$('ImpuestosPaginacion').replaceChildren();
        UI.tabla($('ImpuestosFilas'),[],columnasFiscal,'Consultando condiciones…');
        sincronizar();$('ImpuestosActualizar').disabled=true;msg('ImpuestosMensaje','Consultando condiciones tributarias…');
        try{
            const {datos}=await A.get('clientes',c.id+'/impuestos',{},{signal:control.signal});
            if(!actual())return false;
            if(!datos?.cliente||!misma(datos.cliente.id,c.id)||!Array.isArray(datos.historial)||!Array.isArray(datos.conceptos)||
                ![0,1,'0','1',false,true].includes(datos.cliente.activo)||typeof datos.fecha!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(datos.fecha))
                throw new Error('Condiciones tributarias no confirmadas.');
            U.fecha(datos.fecha);
            fiscal=datos;
            for(const x of datos.historial)fiscalFilas.set(String(x.id),x);
            opciones(concepto,datos.conceptos,x=>x.nombre);opciones($('ImpuestosFiltroConcepto'),datos.conceptos,x=>x.nombre,'Todos');
            if(!desde.value||desde.value<datos.fecha)desde.value=datos.fecha;
            $('ImpuestosRevisionEstado').textContent=datos.requiere_revision?'Requiere revisión':'Condiciones registradas; la compra directa requiere validaciones adicionales.';
            const motivos=document.createDocumentFragment();
            for(const texto of (datos.motivos??[])){const li=document.createElement('li');li.textContent=String(texto);motivos.append(li);}
            $('ImpuestosMotivos').replaceChildren(motivos);$('ImpuestosRevision').hidden=false;
            clear('ImpuestosMensaje');
            const historialActualizado=await historialFiscal(c,fiscalPagina);
            if(actual()&&!ocupado)await cargarTarifas();
            return actual()&&historialActualizado===true;
        }catch(e){if(actual()){fiscal=null;fiscalFilas.clear();filasPaginaFiscal=[];UI.tabla($('ImpuestosFilas'),[],columnasFiscal,'Condiciones no disponibles.');msg('ImpuestosMensaje',err(e),'error');}return false;}
        finally{if(actual())sincronizar();}
    }
    async function cargarTarifas(esResolver=false){
        const c=ctx,sel=esResolver?rTarifa:tarifa,ms=esResolver?'ImpuestoResolverTarifaInfo':'ImpuestoTarifaInfo';
        const x=esResolver?resolver:null;
        const conceptoId=esResolver?x?.impuesto_id:concepto.value;
        const inicial=esResolver?x?.vigente_desde:desde.value;
        const fin=esResolver?x?.vigente_hasta:hasta.value;
        const aplica=(esResolver?rDecision:decision).value==='APLICA';
        const clave=JSON.stringify([c?.id,conceptoId,inicial,fin,aplica,x?.id]);
        if(clave===(esResolver?rTarifaClave:tarifaClave))return;
        if(esResolver){resolverTarifaControl?.abort();rTarifaClave=clave;}else{tarifaControl?.abort();tarifaClave=clave;}
        const control=new AbortController();
        if(esResolver)resolverTarifaControl=control;else tarifaControl=control;
        const actual=()=>vigente(c)&&control===(esResolver?resolverTarifaControl:tarifaControl)&&!control.signal.aborted;
        opciones(sel,[],etiquetaTarifa);clear(ms);sincronizar();
        if(!vigente(c)||!fiscal||!aplica||!conceptoId||!inicial||fin&&fin<inicial)return;
        msg(ms,'Consultando tarifas compatibles…');
        try{
            let filas=[],p=1,pg;
            do{
                const {datos}=await A.get('clientes',c.id+'/impuestos/tarifas',{impuesto_id:conceptoId,desde:inicial,hasta:fin||null,pagina:p,limite:100},{signal:control.signal});
                if(!actual())return;
                pg=datos.paginacion;filas.push(...datos.registros);p++;
            }while(p<=pg.paginas&&p<=20);
            if(!actual())return;
            opciones(sel,filas,etiquetaTarifa);
            msg(ms,filas.length?(p<=pg.paginas?'Primeras '+filas.length+' tarifas compatibles; consulta Administración para las restantes.':numero(filas.length)+' tarifas compatibles con la vigencia solicitada.'):'No hay tarifas activas compatibles. Regístralas en Administración o revisa la condición.','info');
        }catch(e){if(actual()){if(esResolver)rTarifaClave='';else tarifaClave='';msg(ms,err(e),'error');}}
        finally{if(actual())sincronizar();}
    }
    function abrirResolver(x){
        if(!puedeEscribir()||!puedeResolver(x)||!condicionActual(x))return;
        resolverTarifaControl?.abort();resolver=x;rTarifaClave='';
        formResolver.reset();formResolver.hidden=false;
        $('ImpuestoResolverId').value=String(x.id);
        $('ImpuestoResolverInfo').textContent=etiquetaCond(x);
        $('ImpuestoResolverAlcance').value=x.alcance??'';
        $('ImpuestoResolverJustificacion').value=x.justificacion??'';
        opciones(rTarifa,[],etiquetaTarifa);clear('ImpuestoResolverMensaje');clear('ImpuestoResolverTarifaInfo');
        sincronizar();formResolver.scrollIntoView({block:'nearest'});rDecision.focus();
    }
    $('ImpuestoResolverCancelar').addEventListener('click',()=>{
        if(ocupado)return;resolverTarifaControl?.abort();rTarifaClave='';resolver=null;formResolver.reset();formResolver.hidden=true;sincronizar();
    });
    $('ImpuestosActualizar').addEventListener('click',()=>{if(!ocupado)cargarFiscal(ctx);});
    $('ImpuestosFiltros').addEventListener('submit',e=>{e.preventDefault();fiscalQuery=listaForm(e.currentTarget);historialFiscal(ctx);});
    $('ImpuestosFiltros').addEventListener('reset',()=>{fiscalQuery={};if(fiscal)historialFiscal(ctx);});
    for(const el of [concepto,decision,desde,hasta])el.addEventListener('change',()=>{$('ImpuestoConfirmar').checked=false;sincronizar();cargarTarifas();});
    for(const el of [tarifa,reemplaza,cierreId,cierreHasta,$('ImpuestoCerrarConfirmar'),$('ImpuestoConfirmar'),$('EstadoNuevo'),$('EstadoConfirmar'),rTarifa,$('ImpuestoResolverConfirmar')])el.addEventListener('change',sincronizar);
    rDecision.addEventListener('change',()=>{$('ImpuestoResolverConfirmar').checked=false;sincronizar();cargarTarifas(true);});

    // Escrituras sin reintentos automáticos; si el resultado es incierto,
    // invalidar las versiones y recargar la ficha antes de volver a operar.
    async function escribir(c,ms,operacion,despues){
        if(ocupado||!vigente(c))return;
        ocupado=true;sincronizar();
        if(fiscal&&filasPaginaFiscal.length)UI.tabla($('ImpuestosFilas'),filasPaginaFiscal,columnasFiscal,'Sin condiciones para estos filtros.');
        msg(ms,'Guardando…');
        let realizado=false;
        try{
            const respuesta=await operacion();
            if(!respuesta||!(respuesta.ok===true||respuesta.success===true)||!respuesta.datos||typeof respuesta.datos!=='object')
                throw new Error('Resultado de la operación no confirmado.');
            realizado=true;
            if(vigente(c)&&await despues()===false)throw new Error('No fue posible actualizar la información.');
            if(vigente(c))msg(ms,'Operación realizada correctamente.','exito');
        }catch(e){
            if(!vigente(c))return;
            const mensaje=realizado?'Operación registrada. No fue posible actualizar toda la información.':err(e);
            c.ficha=null;fiscal=null;fiscalFilas.clear();filasPaginaFiscal=[];
            UI.tabla($('ImpuestosFilas'),[],columnasFiscal,'Actualizando condiciones…');sincronizar();
            try{
                const {datos}=await A.get('clientes',c.id,{},{signal:c.control.signal});
                if(vigente(c)){mostrarFicha(c,datos);await cargarFiscal(c);}
            }catch{if(vigente(c)){c.ficha=null;fiscal=null;UI.tabla($('ImpuestosFilas'),[],columnasFiscal,'Recarga el detalle para consultar las condiciones.');}}
            if(vigente(c))msg(ms,mensaje+' Consulta el estado actualizado antes de repetir.','error');
        }finally{
            ocupado=false;
            // Una operación nueva siempre requiere una confirmación expresa nueva.
            for(const k of ['EstadoConfirmar','ImpuestoConfirmar','ImpuestoCerrarConfirmar','ImpuestoResolverConfirmar'])$(k).checked=false;
            sincronizar();
            if(vigente(c)&&fiscal){
                if(filasPaginaFiscal.length)UI.tabla($('ImpuestosFilas'),filasPaginaFiscal,columnasFiscal,'Sin condiciones para estos filtros.');
                tarifaClave='';cargarTarifas();
            }
            if(vigente(c))actualizarLista(paginaActual);
        }
    }
    $('EstadoFormulario').addEventListener('submit',e=>{
        e.preventDefault();const c=ctx;
        if(!vigente(c)||!c.ficha||$('EstadoGuardar').disabled||!e.currentTarget.reportValidity())return;
        const ver=c.ficha.version_control,val=$('EstadoNuevo').value==='1';
        if(!UI.confirmar('¿Cambiar el estado de este registro de cliente?'))return;
        escribir(c,'EstadoMensaje',()=>A.patch('clientes',c.id+'/estado',{activo:val,version_control:ver,confirmar:true}),async()=>{
            const {datos}=await A.get('clientes',c.id,{},{signal:c.control.signal});
            if(!vigente(c))return false;
            mostrarFicha(c,datos);
            const [,fiscalActualizado]=await Promise.allSettled([resumenFicha(c),cargarFiscal(c)]);
            return fiscalActualizado.status==='fulfilled'&&fiscalActualizado.value===true;
        });
    });
    formImp.addEventListener('submit',e=>{
        e.preventDefault();const c=ctx;
        if(!puedeEscribir()||$('ImpuestoGuardar').disabled||!formImp.reportValidity())return;
        const anterior=fiscalFilas.get(reemplaza.value);
        const payload={impuesto_id:concepto.value,decision:decision.value,tarifa_id:decision.value==='APLICA'?tarifa.value:null,
            alcance:$('ImpuestoAlcance').value.trim(),justificacion:$('ImpuestoJustificacion').value.trim()||null,
            vigente_desde:desde.value,vigente_hasta:hasta.value||null,reemplaza_id:anterior?.id??null,confirmar:true};
        if(hasta.value&&hasta.value<desde.value){msg('ImpuestosMensaje','Intervalo inválido.','error');return;}
        if(anterior)payload.version_control=anterior.version_control;
        if(!UI.confirmar(anterior?'¿Cerrar la versión anterior y registrar la nueva condición?':'¿Registrar esta condición tributaria?'))return;
        escribir(c,'ImpuestosMensaje',()=>A.post('clientes',c.id+'/impuestos',payload),async()=>{formImp.reset();return cargarFiscal(c);});
    });
    formCierre.addEventListener('submit',e=>{
        e.preventDefault();const c=ctx,x=fiscalFilas.get(cierreId.value);
        if(!vigente(c)||!c.ficha||!fiscal||ocupado||$('ImpuestoCerrarGuardar').disabled||!puedeCerrar(x)||!formCierre.reportValidity())return;
        const payload={vigente_hasta:cierreHasta.value,version_control:x.version_control,confirmar:true};
        if(!UI.confirmar('¿Cerrar la vigencia de esta condición?'))return;
        escribir(c,'ImpuestoCerrarMensaje',()=>A.post('clientes',c.id+'/impuestos/'+x.id+'/cerrar',payload),async()=>{formCierre.reset();return cargarFiscal(c);});
    });
    formResolver.addEventListener('submit',e=>{
        e.preventDefault();const c=ctx,x=resolver;
        if(!puedeEscribir()||!x||!puedeResolver(x)||!condicionActual(x)||$('ImpuestoResolverGuardar').disabled||!formResolver.reportValidity())return;
        const payload={decision:rDecision.value,tarifa_id:rDecision.value==='APLICA'?rTarifa.value:null,
            alcance:$('ImpuestoResolverAlcance').value.trim(),justificacion:$('ImpuestoResolverJustificacion').value.trim(),
            version_control:x.version_control,confirmar:true};
        if(!UI.confirmar('¿Registrar la decisión definitiva de esta condición pendiente?'))return;
        escribir(c,'ImpuestoResolverMensaje',()=>A.post('clientes',c.id+'/impuestos/'+x.id+'/resolver',payload),async()=>{formResolver.reset();const actualizado=await cargarFiscal(c);if(actualizado&&vigente(c))msg('ImpuestosMensaje','Condición pendiente resuelta.','exito');return actualizado;});
    });
    function cancelarDetalle(){
        ctx?.control.abort();ctx=null;
        for(const c of controles.values())c.abort();controles.clear();
        fiscalControl?.abort();historialControl?.abort();tarifaControl?.abort();resolverTarifaControl?.abort();
    }
    async function abrir(id){
        if(ocupado||!/^\d+$/.test(String(id))||!Number.isSafeInteger(Number(id))||Number(id)<1||Number(id)>2147483647)return;
        cancelarDetalle();reiniciarFiscal();reiniciarHistoriales();
        $('EstadoFormulario').reset();pares($('Identidad'),[]);pares($('Resumen'),[]);
        clear('EstadoMensaje');clear('ResumenMensaje');
        $('DetalleTitulo').textContent='Detalle del cliente';
        const c=ctx={id:String(id),control:new AbortController(),ficha:null};
        if(!modal.open)UI.abrirModal(modal);sincronizar();msg('DetalleMensaje','Consultando cliente…');
        try{
            const {datos}=await A.get('clientes',c.id,{},{signal:c.control.signal});
            if(!vigente(c))return;
            mostrarFicha(c,datos);clear('DetalleMensaje');
            for(const g of Object.values(grupos))$(g.id+'Controles').disabled=false;
            await Promise.allSettled([resumenFicha(c),cargarFiscal(c),...Object.keys(grupos).map(n=>historial(c,n))]);
        }catch(e){if(vigente(c))msg('DetalleMensaje',err(e),'error');}
    }
    $('CerrarDetalle').addEventListener('click',()=>{if(!ocupado)UI.cerrarModal(modal);});
    modal.addEventListener('cancel',e=>{if(ocupado)e.preventDefault();});
    modal.addEventListener('close',()=>{
        if(modal.open)return;
        cancelarDetalle();reiniciarFiscal();reiniciarHistoriales();pares($('Identidad'),[]);pares($('Resumen'),[]);
        clear('DetalleMensaje');clear('EstadoMensaje');clear('ResumenMensaje');$('DetalleTitulo').textContent='Detalle del cliente';
    });
    async function iniciar(){
        if(inicializado)return;inicializado=true;
        try{
            const {datos}=await A.get('clientes','opciones');
            const asignaciones=[['PedidosEstado',datos.estados_pedido],['CotizacionesEstado',datos.estados_cotizacion],['VerificacionesEstado',datos.estados_verificacion],['VerificacionesFinalidad',datos.finalidades_verificacion]];
            for(const [id,filas] of asignaciones)if(Array.isArray(filas))$(id).replaceChildren(new Option('Todos',''),...filas.map(x=>new Option(estado(x),x)));
        }catch(e){msg('Mensaje',err(e),'advertencia');}
        $('Controles').disabled=false;$('Actualizar').disabled=false;
        await actualizarLista();
    }
    window.addEventListener('beforeunload',e=>{if(ocupado){e.preventDefault();e.returnValue='';}});
    iniciar();
})();