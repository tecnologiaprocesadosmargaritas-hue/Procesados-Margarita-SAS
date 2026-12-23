'use strict';
// PROCESADOS MARGARITA S.A.S. | Gestión Comercial — Servicio al cliente.
// El servidor es autoridad sobre permisos, estados, saldos y conciliación.
(() => {
    const A=window.ComercialAPI, U=window.ComercialUtils, UI=window.ComercialUI;
    const MODULO='servicio-cliente';
    const $=s=>document.getElementById('sc'+s);
    const modal=$('DetalleModal');
    if(!modal||![A?.get,A?.post,A?.descargar,U?.moneda,U?.formatoCantidad,U?.formatoFechaHora,
        U?.texto,U?.fecha,U?.hoy,U?.uuid,UI?.mensaje,UI?.limpiarMensaje,UI?.tabla,UI?.boton,
        UI?.paginacion,UI?.confirmar,UI?.abrirModal,UI?.cerrarModal].every(fn=>typeof fn==='function')){
        const aviso=$('Mensaje');
        if(aviso){aviso.hidden=false;aviso.textContent='No se pudieron cargar los recursos de Servicio al cliente. Recarga la página.';}
        return;
    }
    const igual=(a,b)=>String(a)===String(b);
    const estado=v=>v==null?'—':String(v).replaceAll('_',' ');
    const error=e=>typeof A.ErrorAPI==='function'&&e instanceof A.ErrorAPI?e.message:'No fue posible completar la operación.';
    const msg=(s,t,k='info')=>UI.mensaje($(s),t,k);
    const clear=s=>UI.limpiarMensaje($(s));
    const formData=f=>Object.fromEntries([...new FormData(f)].map(([k,v])=>[k,typeof v==='string'?v.trim():v]).filter(([,v])=>v!==''));
    const rango=q=>!q.desde||!q.hasta||q.desde<=q.hasta;
    const token=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
    const idValido=v=>['number','string'].includes(typeof v)&&/^\d+$/.test(String(v))&&Number.isSafeInteger(Number(v))&&Number(v)>0&&Number(v)<=2147483647;
    const money=v=>{try{return v==null?'—':U.moneda(v);}catch{return 'Monto no disponible';}};
    const qty=v=>{try{return v==null?'—':U.formatoCantidad(v);}catch{return 'Cantidad no disponible';}};
    const num=v=>{
        const s=String(v);
        return /^\d+$/.test(s)?s.replace(/\B(?=(\d{3})+(?!\d))/g,'.'):'—';
    };
    function fecha(v){
        if(v==null||v==='')return '—';
        // Las rutas entregan DATETIME SQL de sesión colombiana, sin zona.
        const m=/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(String(v));
        if(m)return m[3]+'/'+m[2]+'/'+m[1]+(m[4]?' '+m[4]+':'+m[5]+':'+m[6]:'');
        try{return U.formatoFechaHora(v);}catch{return 'Fecha no disponible';}
    }
    // DECIMAL(15,2/3), sin convertir cantidades ni dinero a flotantes.
    function decimal(v,e){
        if(![2,3].includes(e)||typeof v!=='string'&&(!Number.isSafeInteger(v)||v<0))throw new Error('Decimal inválido.');
        const s=String(v);
        if(!/^\d+(?:\.\d+)?$/.test(s))throw new Error('Decimal inválido.');
        const [a,b='']=s.split('.'),entero=a.replace(/^0+(?=\d)/,'');
        if(entero.length>15-e||b.length>e)throw new Error('Decimal fuera de rango.');
        return entero+'.'+b.padEnd(e,'0');
    }
    function unidades(v,e){return BigInt(decimal(v,e).replace('.',''));}
    const positivo=(v,e)=>{try{return unidades(v,e)>0n;}catch{return false;}};
    function exacto(n,e){
        if(n<0n)throw new RangeError('Cantidad negativa.');
        const s=n.toString().padStart(e+1,'0');return s.slice(0,-e)+'.'+s.slice(-e);
    }
    function formatoMontoGrande(n){
        // Totales agregados pueden superar DECIMAL(15,2) por solicitud.
        const s=exacto(n,2).split('.');
        return '$ '+s[0].replace(/\B(?=(\d{3})+(?!\d))/g,'.')+','+s[1];
    }
    function badge(v){
        const el=document.createElement('span');
        const colores={SOLICITADA:'pendiente',PENDIENTE:'pendiente',APROBADA:'aprobada',VERIFICADO:'aprobada',COMPLETADA:'aprobada',ENTREGADO:'aprobada',RECHAZADA:'rechazada',RECHAZADO:'rechazada',CANCELADA:'cerrada',CANCELADO:'cerrada',RETIRADA:'cerrada',ANULADO:'cerrada'};
        el.className='sc-badge sc-badge--'+(Object.hasOwn(colores,v)?colores[v]:'neutral');
        el.textContent=estado(v);return el;
    }
    function opciones(sel,filas,etiqueta,inicial='Seleccione'){
        const anterior=sel.value;
        sel.replaceChildren(new Option(inicial,''),...filas.map(x=>new Option(etiqueta(x),String(x.id))));
        if([...sel.options].some(o=>o.value===anterior))sel.value=anterior;
    }
    function pares(el,filas){
        const frag=document.createDocumentFragment();
        for(const [nombre,valor] of filas){
            const dt=document.createElement('dt'),dd=document.createElement('dd');
            dt.textContent=nombre;dd.textContent=valor==null||valor===''?'—':String(valor);
            frag.append(dt,dd);
        }
        el.replaceChildren(frag);
    }
    function boton(texto,n,id){return UI.boton(texto,()=>abrir(n,id),{clase:'sc-detalle-boton'});}
    const listas={
        Cancelaciones:{ruta:'cancelaciones',columnas:['id','pedido_numero','nombre_cliente',r=>estado(r.actor),r=>badge(r.estado),r=>badge(r.pedido_estado),'motivo',r=>fecha(r.created_at),r=>fecha(r.fecha_resolucion),r=>boton('Ver caso','cancelaciones',r.id)]},
        Devoluciones:{ruta:'devoluciones',columnas:['id','pedido_numero','nombre_cliente',r=>estado(r.tipo),r=>badge(r.estado),r=>qty(r.cantidad),r=>money(r.monto_reembolso),'moneda',r=>fecha(r.created_at),r=>fecha(r.fecha_completada),r=>boton('Ver caso','devoluciones',r.id)]},
        Pedidos:{ruta:'pedidos',columnas:['id','numero','nombre_cliente','correo_cliente',r=>badge(r.estado),r=>money(r.total),'moneda',r=>fecha(r.created_at),r=>boton('Ver expediente','pedidos',r.id)]}
    };
    for(const l of Object.values(listas))Object.assign(l,{consulta:{limite:25},pagina:1,control:null,cargada:false,exportando:false});
    const nombres=Object.keys(listas);
    let pestaña='Cancelaciones',resumenQ={},resumenControl=null,ctx=null,operacion=null,ocupado=false,opcionesServidor=null,iniciado=false;
    // Idempotencia de nuevas solicitudes. Mantener la misma clave si una
    // operación falla de manera incierta durante esta sesión de la página.
    const claves=new Map(),inciertas=new Map();
    function resultadoIncierto(e){
        const codigos=['COMMIT_INCIERTO','COMERCIAL_COMMIT_INCIERTO','RESPUESTA_INVALIDA','ACCESO_REQUERIDO'];
        const status=Number(e?.status??e?.statusCode);
        return typeof A.ErrorAPI!=='function'||!(e instanceof A.ErrorAPI)||!status||status===408||status>=500||
            codigos.includes(e.code)||codigos.includes(e.codigo);
    }
    function idempotencia(ruta,payload){
        const key=JSON.stringify([ruta,payload]);
        if(!claves.has(key)){
            if(claves.size>=1000)throw new Error('Demasiadas solicitudes en esta sesión.');
            claves.set(key,U.uuid());
        }
        return {key,uuid:claves.get(key)};
    }
    const operaciones=['CrearCancelacion','CrearDevolucion','CrearReembolso','ResolverCancelacion','ResolverDevolucion','Recibir','Reembolsar'];
    const vigente=c=>c&&ctx===c&&!c.control.signal.aborted&&modal.open;
    const listo=()=>vigente(ctx)&&ctx.datos&&!ocupado;

    // ==================== DASHBOARD Y LISTADOS ====================
    async function resumen(){
        resumenControl?.abort();
        const control=resumenControl=new AbortController();
        $('Indicadores').hidden=true;$('FechaConsulta').textContent='Consultando indicadores…';
        try{
            const {datos}=await A.get(MODULO,'resumen',resumenQ,{signal:control.signal});
            if(control!==resumenControl||control.signal.aborted)return;
            if(!Array.isArray(datos.cancelaciones)||!Array.isArray(datos.devoluciones))throw new Error('Resumen incompleto.');
            const conteo=f=>f.reduce((n,r)=>{
                const s=String(r.cantidad);if(!/^\d+$/.test(s))throw new Error('Conteo inválido.');return n+BigInt(s);
            },0n);
            const cs=datos.cancelaciones,ds=datos.devoluciones;
            const abiertas=['SOLICITADA','APROBADA'];
            const vals={
                CancelacionesPendientes:conteo(cs.filter(x=>x.estado==='SOLICITADA')),
                CancelacionesAprobadas:conteo(cs.filter(x=>x.estado==='APROBADA')),
                DevolucionesPendientes:conteo(ds.filter(x=>x.tipo==='DEVOLUCION_ARTICULO'&&abiertas.includes(x.estado))),
                DevolucionesCompletadas:conteo(ds.filter(x=>x.tipo==='DEVOLUCION_ARTICULO'&&x.estado==='COMPLETADA')),
                ReembolsosPendientes:conteo(ds.filter(x=>x.tipo==='REEMBOLSO'&&abiertas.includes(x.estado))),
                ReembolsosCompletados:conteo(ds.filter(x=>x.tipo==='REEMBOLSO'&&x.estado==='COMPLETADA'))
            };
            for(const [k,v] of Object.entries(vals))$('Indicador'+k).textContent=num(v);
            const cop=ds.filter(x=>x.tipo==='REEMBOLSO'&&x.estado==='COMPLETADA'&&x.moneda==='COP');
            const monto=cop.reduce((n,r)=>{
                const s=String(r.monto);
                if(!/^\d+(?:\.\d{1,2})?$/.test(s))throw new Error('Monto agregado inválido.');
                const [a,b='']=s.split('.');return n+BigInt(a)*100n+BigInt(b.padEnd(2,'0'));
            },0n);
            $('IndicadorMontoReembolsos').textContent=formatoMontoGrande(monto);
            $('FechaConsulta').textContent='Última consulta: '+fecha(datos.fecha_consulta);
            $('Indicadores').hidden=false;clear('Mensaje');
        }catch(e){if(control===resumenControl&&!control.signal.aborted){
            $('FechaConsulta').textContent='Indicadores no disponibles.';msg('Mensaje',error(e),'error');
        }}
    }
    async function listar(n,pagina=1){
        const l=listas[n];if(!l)return;l.cargada=false;l.control?.abort();const control=l.control=new AbortController();
        const actual=()=>l.control===control&&!control.signal.aborted;
        clear(n+'Mensaje');$(n+'Total').textContent='';$(n+'Paginacion').replaceChildren();
        $(n+'Tabla').setAttribute('aria-busy','true');
        UI.tabla($(n+'Filas'),[],l.columnas,'Consultando…');
        try{
            const {datos}=await A.get(MODULO,l.ruta,{...l.consulta,pagina},{signal:control.signal});
            if(!actual())return;
            const pg=datos.paginacion;
            if(!Array.isArray(datos.registros)||![pg?.pagina,pg?.paginas,pg?.total].every(Number.isSafeInteger)||pg.pagina<1||pg.paginas<0||pg.total<0)throw new Error('Paginación inválida.');
            if(pagina>Math.max(1,pg.paginas))return listar(n,Math.max(1,pg.paginas));
            l.pagina=pg.pagina;l.cargada=true;
            UI.tabla($(n+'Filas'),datos.registros,l.columnas,'No hay registros para estos filtros.');
            $(n+'Total').textContent=num(pg.total)+' registros';
            UI.paginacion($(n+'Paginacion'),{pagina:pg.pagina,totalPaginas:pg.paginas},p=>listar(n,p));
        }catch(e){if(actual()){
            l.cargada=false;UI.tabla($(n+'Filas'),[],l.columnas,'Consulta no disponible.');msg(n+'Mensaje',error(e),'error');
        }}finally{if(actual())$(n+'Tabla').removeAttribute('aria-busy');}
    }
    function mostrarPestaña(n,focus=false){
        if(ocupado||!nombres.includes(n))return;
        pestaña=n;
        for(const k of nombres){
            const a=k===n;$(k+'Tab').setAttribute('aria-selected',String(a));$(k+'Tab').tabIndex=a?0:-1;
            $(k+'Panel').hidden=!a;
        }
        if(focus)$(n+'Tab').focus();
        if(!listas[n].cargada)listar(n,listas[n].pagina);
    }
    for(const n of nombres){
        const l=listas[n],f=$(n+'Filtros');
        $(n+'Tab').addEventListener('click',()=>mostrarPestaña(n));
        $(n+'Tab').addEventListener('keydown',e=>{
            const k=nombres.indexOf(n);
            const destino={ArrowRight:nombres[(k+1)%nombres.length],ArrowLeft:nombres[(k+nombres.length-1)%nombres.length],Home:nombres[0],End:nombres.at(-1)}[e.key];
            if(destino){e.preventDefault();mostrarPestaña(destino,true);}
        });
        f.addEventListener('submit',e=>{
            e.preventDefault();const q=formData(f);
            if(!rango(q)){msg(n+'Mensaje','El intervalo de fechas es inválido.','error');return;}
            l.consulta=q;listar(n);
        });
        f.addEventListener('reset',()=>{l.consulta={limite:25};listar(n);});
        if(n==='Pedidos')continue;
        const b=$(n+'Exportar');
        b.addEventListener('click',async()=>{
            if(l.exportando)return;
            l.exportando=true;b.disabled=true;clear(n+'Mensaje');
            const {limite,pagina,...q}=l.consulta;
            try{
                await A.descargar(MODULO,l.ruta+'/exportar',q,l.ruta+'.xlsx');
                msg(n+'Mensaje','Exportación preparada.','exito');
            }catch(e){msg(n+'Mensaje',error(e),'error');}
            finally{l.exportando=false;b.disabled=false;}
        });
    }
    $('ResumenFiltros').addEventListener('submit',e=>{
        e.preventDefault();const q=formData(e.currentTarget);
        if(!rango(q)){msg('Mensaje','El intervalo de fechas es inválido.','error');return;}
        resumenQ=q;resumen();
    });
    $('ResumenFiltros').addEventListener('reset',()=>{resumenQ={};resumen();});
    $('Actualizar').addEventListener('click',()=>Promise.allSettled([resumen(),listar(pestaña,listas[pestaña].pagina)]));

    // ==================== EXPEDIENTE ====================
    const tablas={
        Articulos:{prop:'detalle',columnas:['id','codigo','nombre','unidad',r=>qty(r.cantidad),r=>qty(r.cantidad_despachada),r=>qty(r.cantidad_devuelta_comprometida),r=>qty(r.disponible_devolucion),r=>money(r.total)]},
        Pagos:{prop:'pagos',columnas:['id','metodo','referencia',r=>badge(r.estado),'moneda',r=>money(r.monto),r=>money(r.reembolso_comprometido),r=>money(r.disponible_reembolso),'gasto_diario_id',r=>fecha(r.fecha_pago)]},
        Entregas:{prop:'entregas',columnas:['id','sede_id',r=>badge(r.estado),r=>fecha(r.fecha_despacho),r=>fecha(r.fecha_entrega)]},
        Cotizaciones:{prop:'cotizaciones',columnas:['id','numero','version',r=>badge(r.estado),r=>money(r.total)]},
        Movimientos:{prop:'movimientos',columnas:['id','inventario_id','pedido_detalle_id',r=>estado(r.tipo),r=>qty(r.cantidad)]},
        CancelacionesRelacionadas:{prop:'cancelaciones',columnas:['id',r=>estado(r.actor),r=>badge(r.estado),'motivo',r=>fecha(r.created_at),r=>boton('Ver caso','cancelaciones',r.id)]},
        DevolucionesRelacionadas:{prop:'devoluciones',columnas:['id',r=>estado(r.tipo),r=>badge(r.estado),r=>qty(r.cantidad),r=>money(r.monto_reembolso),'movimiento_inventario_id','gasto_diario_id',r=>fecha(r.created_at),r=>boton('Ver caso','devoluciones',r.id)]},
        Historial:{prop:'historial',columnas:['id',r=>estado(r.estado_anterior),r=>estado(r.estado_nuevo),r=>estado(r.actor),'usuario_id','observacion',r=>fecha(r.created_at)]}
    };
    function limpiarOperaciones(){
        operacion=null;$('OperacionSeccion').hidden=true;
        for(const n of operaciones){
            $(n+'Formulario').reset();$(n+'Formulario').hidden=true;$(n+'Controles').disabled=true;$(n+'Guardar').disabled=true;
            clear(n+'Mensaje');
        }
        $('ResolverDevolucionNoEjecutadaGrupo').hidden=true;
        $('ResolverDevolucionNoEjecutada').disabled=true;$('ResolverDevolucionNoEjecutada').required=false;
        $('RecibirInventario').disabled=true;$('RecibirInventario').required=false;
        for(const n of ['CrearDevolucionDisponible','CrearReembolsoDisponible','RecibirCantidad','ReembolsarMonto'])$(n).textContent='';
    }
    function limpiarDetalle(){
        limpiarOperaciones();$('DetalleContenido').hidden=true;$('CasoSeccion').hidden=true;
        $('ImpedimentosSeccion').hidden=true;$('Impedimentos').replaceChildren();
        $('DetalleSubtitulo').textContent='';$('DetalleTitulo').textContent='Expediente comercial';
        pares($('FichaPedido'),[]);pares($('CasoDatos'),[]);clear('CasoMensaje');
        for(const id of ['CrearDevolucionArticulo','CrearReembolsoPago','CrearReembolsoCancelacion','RecibirInventario'])opciones($(id),[],()=> '');
        for(const [k,t] of Object.entries(tablas))UI.tabla($(k+'Filas'),[],t.columnas,'Pendiente de consulta.');
    }
    function mostrarImpedimentos(motivos){
        const frag=document.createDocumentFragment();
        for(const texto of motivos??[]){
            const li=document.createElement('li');li.textContent=String(texto);frag.append(li);
        }
        $('Impedimentos').replaceChildren(frag);$('ImpedimentosSeccion').hidden=!$('Impedimentos').childElementCount;
    }
    function mostrarCaso(c){
        const d=c.datos,x=d.item;
        $('CasoSeccion').hidden=!x;
        mostrarImpedimentos(x?d.impedimentos:[]);
        if(!x){pares($('CasoDatos'),[]);return;}
        const base=[['ID de solicitud',x.id],['Estado',estado(x.estado)],['Motivo',x.motivo],['Creación',fecha(x.created_at)],['Resolución',fecha(x.fecha_resolucion)]];
        if(c.ruta==='cancelaciones'){
            $('CasoTitulo').textContent='Cancelación #'+x.id;
            pares($('CasoDatos'),[...base,['Solicitado por',estado(x.actor)],['Tipo de resolución',estado(x.resuelto_por_tipo)],['Usuario responsable',x.resuelto_por],['Respuesta',x.respuesta]]);
        }else{
            $('CasoTitulo').textContent=estado(x.tipo)+' #'+x.id;
            pares($('CasoDatos'),[...base,['Tipo',estado(x.tipo)],['Detalle de pedido',x.pedido_detalle_id],['Pago asociado',x.pago_id],
                ['Cancelación vinculada',x.cancelacion_id],['Cantidad',qty(x.cantidad)],['Monto',money(x.monto_reembolso)],['Moneda',x.moneda],
                ['Movimiento de inventario',x.movimiento_inventario_id],['Egreso vinculado',x.gasto_diario_id],['Referencia del reembolso',x.referencia_reembolso],
                ['Responsable de resolución',x.resuelto_por],['Completada',fecha(x.fecha_completada)],['Observación',x.observacion]]);
        }
    }
    function validarDetalle(c,d){
        if(!d?.pedido||!idValido(d.pedido.id)||!token(d.version_control))throw new Error('Expediente incompleto.');
        if(c.ruta==='pedidos'&&!igual(d.pedido.id,c.id))throw new Error('El expediente no corresponde al pedido solicitado.');
        if(!d.capacidades||!['puede_solicitar_cancelacion','permite_devolucion','permite_reembolso'].every(k=>typeof d.capacidades[k]==='boolean')||
            !Array.isArray(d.impedimentos))throw new Error('Capacidades no confirmadas.');
        for(const t of Object.values(tablas))if(!Array.isArray(d[t.prop]))throw new Error('Historial incompleto.');
        if(c.ruta!=='pedidos'&&(!d.item||!idValido(d.item.id)||!igual(d.item.id,c.id)||!igual(d.item.pedido_id,d.pedido.id)||!token(d.item.version_control)||
            !['puede_aprobar','puede_rechazar','puede_completar'].every(k=>typeof d[k]==='boolean')))throw new Error('Solicitud incompleta o no coincidente.');
    }
    function mostrarDetalle(c,d){
        validarDetalle(c,d);
        c.datos=d;const p=d.pedido;
        $('DetalleTitulo').textContent='Pedido '+p.numero;
        $('DetalleSubtitulo').textContent='ID interno: '+p.id+' · '+estado(p.estado);
        pares($('FichaPedido'),[['ID',p.id],['Número',p.numero],['Cliente',p.nombre_cliente],['Correo registrado',p.correo_cliente],['ID del cliente',p.cliente_id],
            ['Estado del pedido',estado(p.estado)],['Sede',p.sede_id],['Total',money(p.total)],['Moneda',p.moneda],
            ['Registro',fecha(p.created_at)],['Actualización',fecha(p.updated_at)]]);
        mostrarCaso(c);
        for(const [k,t] of Object.entries(tablas))UI.tabla($(k+'Filas'),d[t.prop],t.columnas,'Sin registros.');
        $('DetalleContenido').hidden=false;sincronizar();
    }
    async function leerDetalle(c){
        if(!vigente(c))return false;
        $('DetalleContenido').setAttribute('aria-busy','true');c.datos=null;sincronizar();
        try{
            const {datos}=await A.get(MODULO,c.ruta+'/'+c.id,{},{signal:c.control.signal});
            if(!vigente(c))return false;
            mostrarDetalle(c,datos);return true;
        }catch(e){
            if(vigente(c)){c.datos=null;$('DetalleContenido').hidden=true;sincronizar();msg('DetalleMensaje',error(e),'error');}
            return false;
        }finally{if(vigente(c))$('DetalleContenido').removeAttribute('aria-busy');}
    }
    async function abrir(ruta,id){
        if(ocupado||!idValido(id)||!['pedidos','cancelaciones','devoluciones'].includes(ruta))return;
        ctx?.control.abort();limpiarDetalle();
        const c=ctx={ruta,id:String(id),control:new AbortController(),datos:null};
        if(!modal.open)UI.abrirModal(modal);msg('DetalleMensaje','Consultando expediente…');
        if(await leerDetalle(c)&&vigente(c)){
            if(inciertas.has(String(c.datos.pedido.id)))msg('DetalleMensaje','Hay una operación sin resultado confirmado en este pedido. Revisa el expediente antes de continuar.','advertencia');
            else clear('DetalleMensaje');
            $('DetalleTitulo').focus();
        }
    }
    $('CerrarDetalle').addEventListener('click',()=>{if(!ocupado)UI.cerrarModal(modal);});
    modal.addEventListener('cancel',e=>{if(ocupado)e.preventDefault();});
    modal.addEventListener('close',()=>{if(!modal.open){ctx?.control.abort();ctx=null;limpiarDetalle();clear('DetalleMensaje');}});

    // ==================== PERMISOS DE ACCIONES Y FORMULARIOS ====================
    const pagosElegibles=()=>ctx?.datos?.pagos.filter(p=>p.estado==='VERIFICADO'&&p.gasto_diario_id!=null&&p.moneda==='COP'&&positivo(p.disponible_reembolso,2))??[];
    const lineasElegibles=()=>ctx?.datos?.detalle.filter(l=>positivo(l.disponible_devolucion,3))??[];
    const cancelacionesElegibles=()=>ctx?.datos?.cancelaciones.filter(x=>['SOLICITADA','APROBADA'].includes(x.estado))??[];
    const buscarLinea=()=>lineasElegibles().find(x=>igual(x.id,$('CrearDevolucionArticulo').value));
    const buscarPago=()=>pagosElegibles().find(x=>igual(x.id,$('CrearReembolsoPago').value));
    function necesitaCancelacion(){
        return !['DESPACHADO','ENTREGADO','CANCELADO'].includes(ctx?.datos?.pedido.estado);
    }
    function inventariosRetorno(){
        const d=ctx?.datos,x=d?.item;
        if(!x||x.tipo!=='DEVOLUCION_ARTICULO')return [];
        const mapa=new Map();
        for(const m of d.movimientos){
            if(!igual(m.pedido_detalle_id,x.pedido_detalle_id))continue;
            const k=String(m.inventario_id),a=mapa.get(k)??{id:m.inventario_id,despachado:0n,retorno:0n,reserva:0n};
            const q=unidades(m.cantidad,3);
            if(q<=0n||!idValido(m.inventario_id))throw new Error('Movimiento no conciliado.');
            if(m.tipo==='RESERVA')a.reserva+=q;
            else if(m.tipo==='LIBERACION')a.reserva-=q;
            else if(m.tipo==='DESPACHO'){a.reserva-=q;a.despachado+=q;}
            else if(m.tipo==='DEVOLUCION')a.retorno+=q;
            else throw new Error('Movimiento no conciliado.');
            if(a.reserva<0n||a.retorno>a.despachado)throw new Error('Movimiento no conciliado.');
            mapa.set(k,a);
        }
        return [...mapa.values()].filter(a=>a.reserva===0n&&a.despachado-a.retorno>=unidades(x.cantidad,3));
    }
    function accionVisible(id,visible){
        const b=$(id);b.hidden=!visible;b.disabled=!visible||ocupado||!ctx?.datos;
    }
    function sincronizar(){
        const d=ctx?.datos,x=d?.item,cap=d?.capacidades,ok=listo();
        $('CerrarDetalle').disabled=ocupado;
        $('NuevaCancelacion').disabled=!ok||!cap?.puede_solicitar_cancelacion;
        $('NuevaDevolucion').disabled=!ok||!cap?.permite_devolucion||!lineasElegibles().length;
        $('NuevoReembolso').disabled=!ok||!cap?.permite_reembolso||!pagosElegibles().length;
        accionVisible('CasoAprobar',!!x&&d.puede_aprobar===true);
        accionVisible('CasoRechazar',!!x&&d.puede_rechazar===true);
        accionVisible('CasoRetirar',!!x&&ctx.ruta==='cancelaciones'&&x.estado==='SOLICITADA'&&x.actor==='ADMINISTRADOR'&&d.puede_rechazar===true);
        accionVisible('CasoCancelar',!!x&&ctx.ruta==='devoluciones'&&['SOLICITADA','APROBADA'].includes(x.estado)&&x.fecha_completada==null&&x.gasto_diario_id==null&&x.movimiento_inventario_id==null&&x.referencia_reembolso==null);
        accionVisible('CasoRecibir',!!x&&ctx.ruta==='devoluciones'&&d.puede_completar===true&&x.tipo==='DEVOLUCION_ARTICULO');
        accionVisible('CasoReembolsar',!!x&&ctx.ruta==='devoluciones'&&d.puede_completar===true&&x.tipo==='REEMBOLSO');
        for(const n of operaciones){
            $(n+'Controles').disabled=!ok||operacion!==n;
            $(n+'Guardar').disabled=!ok||operacion!==n;
        }
        if(!ok||!operacion)return;
        if(operacion==='CrearDevolucion'){
            const l=buscarLinea();
            $('CrearDevolucionCantidad').max=l?.disponible_devolucion??'0';
            $('CrearDevolucionDisponible').textContent=l?'Disponible para solicitar: '+qty(l.disponible_devolucion)+' '+l.unidad:'Seleccione un artículo despachado.';
            $('CrearDevolucionGuardar').disabled=!l;
        }
        if(operacion==='CrearReembolso'){
            const g=buscarPago();
            $('CrearReembolsoMonto').max=g?.disponible_reembolso??'0';
            $('CrearReembolsoCancelacion').required=necesitaCancelacion();
            $('CrearReembolsoDisponible').textContent=g?'Disponible para solicitar: '+money(g.disponible_reembolso)+' COP':'Seleccione un pago verificado.';
            $('CrearReembolsoGuardar').disabled=!g;
        }
        if(operacion==='ResolverDevolucion'){
            const requerido=x?.estado==='APROBADA'&&$('ResolverDevolucionAccion').value==='CANCELAR';
            $('ResolverDevolucionNoEjecutadaGrupo').hidden=!requerido;
            $('ResolverDevolucionNoEjecutada').disabled=!requerido;$('ResolverDevolucionNoEjecutada').required=requerido;
            if(!requerido)$('ResolverDevolucionNoEjecutada').checked=false;
        }
        if(operacion==='Recibir'){
            const reinc=$('RecibirReincorporar').value==='1';
            $('RecibirInventario').disabled=!reinc;$('RecibirInventario').required=reinc;
            if(!reinc)$('RecibirInventario').value='';
            $('RecibirGuardar').disabled=reinc&&$('RecibirInventario').options.length<2;
        }
    }
    function empezar(n,accion=null){
        if(!listo()||!operaciones.includes(n))return;
        const d=ctx.datos,x=d.item;
        if(n==='CrearCancelacion'&&$('NuevaCancelacion').disabled||n==='CrearDevolucion'&&$('NuevaDevolucion').disabled||
           n==='CrearReembolso'&&$('NuevoReembolso').disabled||n==='Recibir'&&$('CasoRecibir').disabled||
           n==='Reembolsar'&&$('CasoReembolsar').disabled)return;
        if(n==='ResolverCancelacion'||n==='ResolverDevolucion'){
            const id={APROBAR:'CasoAprobar',RECHAZAR:'CasoRechazar',RETIRAR:'CasoRetirar',CANCELAR:'CasoCancelar'}[accion];
            if(!id||$(id).disabled||$(id).hidden)return;
        }
        limpiarOperaciones();operacion=n;$('OperacionSeccion').hidden=false;$(n+'Formulario').hidden=false;
        if(n==='CrearDevolucion')opciones($('CrearDevolucionArticulo'),lineasElegibles(),l=>'#'+l.id+' — '+l.nombre+' · '+qty(l.disponible_devolucion)+' '+l.unidad);
        if(n==='CrearReembolso'){
            opciones($('CrearReembolsoPago'),pagosElegibles(),p=>'#'+p.id+' — '+p.metodo+' · '+money(p.disponible_reembolso)+' COP');
            const cs=cancelacionesElegibles().filter(a=>!necesitaCancelacion()||a.estado==='SOLICITADA');
            opciones($('CrearReembolsoCancelacion'),cs,a=>'#'+a.id+' — '+estado(a.estado),'Sin cancelación relacionada');
        }
        if(n==='ResolverCancelacion'||n==='ResolverDevolucion'){
            const sel=$(n+'Accion'),labels={APROBAR:'Aprobar',RECHAZAR:'Rechazar',RETIRAR:'Retirar',CANCELAR:'Cancelar solicitud'};
            // Una operación abierta desde una acción específica no cambia de decisión.
            sel.replaceChildren(new Option(labels[accion],accion));sel.value=accion;
        }
        if(n==='Recibir'){
            try{
                opciones($('RecibirInventario'),inventariosRetorno(),a=>'Inventario #'+a.id+' — '+qty(exacto(a.despachado-a.retorno,3))+' disponible del despacho');
            }catch{opciones($('RecibirInventario'),[],()=> '');}
            $('RecibirCantidad').textContent='Cantidad aprobada a recibir: '+qty(x.cantidad)+'.';
        }
        if(n==='Reembolsar'){
            $('ReembolsarMonto').textContent='Monto aprobado: '+money(x.monto_reembolso)+' '+x.moneda;
            const g=d.pagos.find(p=>igual(p.id,x.pago_id));
            const hoy=U.hoy();
            $('ReembolsarFecha').min=g?.fecha_pago?.slice(0,10)||'1000-01-01';
            $('ReembolsarFecha').max=hoy;$('ReembolsarFecha').value=hoy;
        }
        sincronizar();$('OperacionSeccion').scrollIntoView({block:'nearest'});
        $(n+'Formulario').querySelector('input:not([type="hidden"]):not(:disabled),select:not(:disabled),textarea:not(:disabled)')?.focus();
    }
    $('NuevaCancelacion').addEventListener('click',()=>empezar('CrearCancelacion'));
    $('NuevaDevolucion').addEventListener('click',()=>empezar('CrearDevolucion'));
    $('NuevoReembolso').addEventListener('click',()=>empezar('CrearReembolso'));
    for(const [id,accion] of [['CasoAprobar','APROBAR'],['CasoRechazar','RECHAZAR'],['CasoRetirar','RETIRAR'],['CasoCancelar','CANCELAR']]){
        $(id).addEventListener('click',()=>empezar(ctx?.ruta==='cancelaciones'?'ResolverCancelacion':'ResolverDevolucion',accion));
    }
    $('CasoRecibir').addEventListener('click',()=>empezar('Recibir'));
    $('CasoReembolsar').addEventListener('click',()=>empezar('Reembolsar'));
    for(const n of operaciones)$(n+'Cancelar').addEventListener('click',()=>{if(!ocupado){limpiarOperaciones();sincronizar();}});
    for(const id of ['CrearDevolucionArticulo','CrearReembolsoPago','CrearReembolsoCancelacion','ResolverDevolucionAccion','RecibirReincorporar','RecibirInventario'])$(id).addEventListener('change',sincronizar);

    // ==================== ENVÍO DE OPERACIONES ====================
    function texto(id,max=1000){
        try{return U.texto($(id).value,{min:1,max,multilinea:true});}
        catch{throw new Error('Completa el motivo o la observación con texto válido.');}
    }
    function valorPositivo(id,escala,limite){
        try{
            const s=decimal($(id).value,escala),n=unidades(s,escala);
            if(n<=0n||n>unidades(limite,escala))throw new Error();
            return s;
        }catch{throw new Error('La cantidad o el monto debe ser positivo y no puede superar el disponible.');}
    }
    function construirSolicitud(n,c){
        const d=c.datos,p=d.pedido,x=d.item;
        let ruta,payload,nuevo=null,confirmacion;
        if(n==='CrearCancelacion'){
            ruta='cancelaciones';nuevo=ruta;
            payload={pedido_id:p.id,version_control:d.version_control,motivo:texto('CrearCancelacionMotivo'),confirmar:$('CrearCancelacionConfirmar').checked};
            confirmacion='¿Registrar una solicitud de cancelación?';
        }else if(n==='CrearDevolucion'){
            const l=buscarLinea();if(!l)throw new Error('Selecciona un artículo disponible.');
            ruta='devoluciones';nuevo=ruta;
            payload={pedido_id:p.id,version_control:d.version_control,tipo:'DEVOLUCION_ARTICULO',pedido_detalle_id:l.id,pago_id:null,cancelacion_id:null,
                cantidad:valorPositivo('CrearDevolucionCantidad',3,l.disponible_devolucion),monto_reembolso:null,motivo:texto('CrearDevolucionMotivo'),confirmar:$('CrearDevolucionConfirmar').checked};
            confirmacion='¿Registrar la solicitud de devolución?';
        }else if(n==='CrearReembolso'){
            const g=buscarPago(),can=$('CrearReembolsoCancelacion').value;
            if(!g)throw new Error('Selecciona un pago disponible.');
            if(necesitaCancelacion()&&!can)throw new Error('Selecciona la cancelación relacionada.');
            if(can&&!cancelacionesElegibles().some(a=>igual(a.id,can)&&(!necesitaCancelacion()||a.estado==='SOLICITADA')))throw new Error('Cancelación relacionada no válida.');
            ruta='devoluciones';nuevo=ruta;
            payload={pedido_id:p.id,version_control:d.version_control,tipo:'REEMBOLSO',pedido_detalle_id:null,pago_id:g.id,
                cancelacion_id:can||null,cantidad:null,monto_reembolso:valorPositivo('CrearReembolsoMonto',2,g.disponible_reembolso),
                motivo:texto('CrearReembolsoMotivo'),confirmar:$('CrearReembolsoConfirmar').checked};
            confirmacion='¿Registrar la solicitud de reembolso sin realizar egreso?';
        }else if(n==='ResolverCancelacion'){
            ruta='cancelaciones/'+x.id+'/resolver';
            payload={accion:$('ResolverCancelacionAccion').value,respuesta:texto('ResolverCancelacionRespuesta'),version_control:x.version_control,confirmar:$('ResolverCancelacionConfirmar').checked};
            confirmacion='¿Confirmar la decisión '+estado(payload.accion)+'?';
        }else if(n==='ResolverDevolucion'){
            ruta='devoluciones/'+x.id+'/resolver';
            payload={accion:$('ResolverDevolucionAccion').value,observacion:texto('ResolverDevolucionObservacion'),version_control:x.version_control,confirmar:$('ResolverDevolucionConfirmar').checked};
            if(x.estado==='APROBADA'&&payload.accion==='CANCELAR')payload.confirmar_no_ejecutada=$('ResolverDevolucionNoEjecutada').checked;
            confirmacion='¿Confirmar la decisión '+estado(payload.accion)+' sobre esta solicitud?';
        }else if(n==='Recibir'){
            const reinc=$('RecibirReincorporar').value;
            if(!['0','1'].includes(reinc))throw new Error('Indica el destino de la mercancía.');
            if(reinc==='1'&&!inventariosRetorno().some(a=>igual(a.id,$('RecibirInventario').value)))throw new Error('Selecciona un inventario original compatible.');
            ruta='devoluciones/'+x.id+'/recibir';
            payload={version_control:x.version_control,confirmar_recepcion:$('RecibirConfirmar').checked,reincorporar:reinc==='1',
                inventario_id:reinc==='1'?$('RecibirInventario').value:null,observacion:texto('RecibirObservacion',850)};
            confirmacion=payload.reincorporar?'¿Confirmar recepción física y reincorporación al inventario original?':'¿Confirmar recepción física sin reincorporar existencias?';
        }else if(n==='Reembolsar'){
            ruta='devoluciones/'+x.id+'/reembolsar';
            const ref=$('ReembolsarReferencia').value.trim();
            if(!ref||[...ref].length>150||/[\x00-\x1f\x7f]/.test(ref))throw new Error('Referencia de reembolso inválida.');
            const f=U.fecha($('ReembolsarFecha').value);
            if(f>U.hoy()||$('ReembolsarFecha').min&&f<$('ReembolsarFecha').min)throw new Error('Fecha de reembolso inválida.');
            payload={version_control:x.version_control,confirmar_reembolso_efectivo:$('ReembolsarConfirmarEfectivo').checked,
                confirmar_no_contabilizado:$('ReembolsarConfirmarContabilidad').checked,referencia_reembolso:ref,fecha_reembolso:f,observacion:texto('ReembolsarObservacion',850)};
            confirmacion='¿Confirmar que '+money(x.monto_reembolso)+' COP ya fueron devueltos y registrar el egreso?';
        }else throw new Error('Operación no disponible.');
        if(!token(payload.version_control))throw new Error('Actualiza el expediente antes de continuar.');
        for(const [k,v] of Object.entries(payload))if(k.startsWith('confirmar')&&v!==true)throw new Error('Debes confirmar expresamente la operación.');
        if(payload.accion){
            const id={APROBAR:'CasoAprobar',RECHAZAR:'CasoRechazar',RETIRAR:'CasoRetirar',CANCELAR:'CasoCancelar'}[payload.accion];
            if(!id||$(id).disabled||$(id).hidden)throw new Error('La decisión ya no está disponible.');
        }
        return {ruta,payload,nuevo,confirmacion};
    }
    async function recargar(c,target=null){
        if(!vigente(c))return false;
        // Invalidar todas las versiones antes de una nueva consulta.
        c.datos=null;limpiarOperaciones();
        if(target){c.ruta=target.ruta;c.id=String(target.id);}
        return leerDetalle(c);
    }
    function validarRespuesta(respuesta,solicitud,c){
        const datos=respuesta?.datos;
        if(!(respuesta?.ok===true||respuesta?.success===true)||!datos||!idValido(datos.id)||
           (!solicitud.nuevo&&!igual(datos.id,c.datos?.item?.id))||typeof datos.estado!=='string'||!datos.estado)
            throw new Error('Respuesta de operación no confirmada.');
        const esperados=solicitud.nuevo==='cancelaciones'?['SOLICITADA','APROBADA','RECHAZADA','RETIRADA']:
            solicitud.nuevo==='devoluciones'?['SOLICITADA','APROBADA','RECHAZADA','CANCELADA','COMPLETADA']:[
                ({APROBAR:'APROBADA',RECHAZAR:'RECHAZADA',RETIRAR:'RETIRADA',CANCELAR:'CANCELADA'})[solicitud.payload.accion]||'COMPLETADA'];
        if(!esperados.includes(datos.estado)||solicitud.nuevo&&datos.reutilizado!==true&&datos.estado!=='SOLICITADA')
            throw new Error('Estado de la operación no confirmado.');
        return datos;
    }
    async function ejecutar(n){
        const c=ctx;
        if(!listo()||operacion!==n||$(n+'Guardar').disabled||!$(n+'Formulario').reportValidity())return;
        let solicitud,clave=null;
        const pedidoId=String(c.datos.pedido.id),previa=inciertas.get(pedidoId);
        try{
            solicitud=construirSolicitud(n,c);
            if(solicitud.nuevo){
                const {version_control,...estable}=solicitud.payload;
                const id=idempotencia(solicitud.ruta,estable);
                clave=id.key;solicitud.payload.idempotencia=id.uuid;
            }
            if(previa&&(!clave||previa.clave!==clave)&&!UI.confirmar('Existe una operación anterior sin resultado confirmado. ¿Verificaste su estado y, si corresponde, su movimiento o egreso antes de iniciar una distinta?')){
                if(clave&&clave!==previa.clave)claves.delete(clave);
                return;
            }
            if(!UI.confirmar(solicitud.confirmacion)){
                if(clave&&(!previa||previa.clave!==clave))claves.delete(clave);
                return;
            }
        }catch(e){msg(n+'Mensaje',e.message||'Revisa los datos.','error');return;}
        ocupado=true;sincronizar();msg(n+'Mensaje','Registrando operación…');
        let realizada=false,respuesta=null;
        try{
            respuesta=await A.post(MODULO,solicitud.ruta,solicitud.payload);
            const datos=validarRespuesta(respuesta,solicitud,c);
            realizada=true;
            if(clave)claves.delete(clave);
            inciertas.delete(pedidoId);
            if(!vigente(c))return;
            const target=solicitud.nuevo&&datos?.id?{ruta:solicitud.nuevo,id:datos.id}:null;
            const actualizado=await recargar(c,target);
            if(vigente(c)){
                const nota=datos?.notificacion==='PENDIENTE_DESPACHADOR'?' Correo en cola; envío no confirmado.':'';
                msg('DetalleMensaje',(respuesta.mensaje||'Operación registrada.')+nota+(actualizado?'':' No fue posible actualizar la ficha; consulta nuevamente.'),actualizado?'exito':'advertencia');
            }
        }catch(e){
            const dudosa=!realizada&&resultadoIncierto(e);
            if(dudosa)inciertas.set(pedidoId,{clave});
            else if(!realizada&&clave&&(!previa||previa.clave!==clave))claves.delete(clave);
            if(!vigente(c))return;
            // No repetir automáticamente una escritura. El servidor puede
            // haber confirmado el movimiento aunque la respuesta no llegara.
            const motivo=realizada?'Operación registrada, pero la ficha no pudo actualizarse.':dudosa?'Resultado no confirmado. No repitas la operación sin verificar el estado actual.':error(e);
            const actualizado=await recargar(c);
            if(vigente(c))msg('DetalleMensaje',motivo+(actualizado?' Revisa el estado actualizado antes de efectuar otra operación.':' No se pudo consultar el estado. Cierra y vuelve a abrir la ficha antes de repetir.'),realizada?'advertencia':'error');
        }finally{
            ocupado=false;sincronizar();
            for(const l of Object.values(listas)){l.control?.abort();l.cargada=false;}
            for(const k of nombres)$(k+'Tabla').removeAttribute('aria-busy');
            Promise.allSettled([resumen(),listar(pestaña,listas[pestaña].pagina)]);
        }
    }
    for(const n of operaciones)$(n+'Formulario').addEventListener('submit',e=>{e.preventDefault();ejecutar(n);});

    // ==================== INICIALIZACIÓN ====================
    async function iniciar(){
        if(iniciado)return;
        iniciado=true;
        try{
            const {datos}=await A.get(MODULO,'opciones');opcionesServidor=datos;
            for(const [id,filas] of [['CancelacionesEstado',datos.estados_cancelaciones],['DevolucionesEstado',datos.estados_devoluciones],['DevolucionesTipo',datos.tipos_devolucion],['PedidosEstado',datos.estados_pedidos]]){
                if(Array.isArray(filas))$(id).replaceChildren(new Option('Todos',''),...filas.map(x=>new Option(estado(x),x)));
            }
        }catch(e){msg('Mensaje',error(e),'advertencia');}
        for(const n of nombres){
            $(n+'Controles').disabled=false;
            if(n!=='Pedidos')$(n+'Exportar').disabled=false;
        }
        $('ResumenControles').disabled=false;$('Actualizar').disabled=false;
        await Promise.allSettled([resumen(),listar(pestaña)]);
    }
    window.addEventListener('beforeunload',e=>{if(ocupado||inciertas.size){e.preventDefault();e.returnValue='';}});
    window.addEventListener('pagehide',()=>{
        resumenControl?.abort();for(const l of Object.values(listas))l.control?.abort();
        // Una escritura no se cancela voluntariamente ni se reintenta.
        if(!ocupado)ctx?.control.abort();
    });
    window.addEventListener('pageshow',e=>{
        if(e.persisted&&!ocupado){if(modal.open)UI.cerrarModal(modal);Promise.allSettled([resumen(),listar(pestaña,listas[pestaña].pagina)]);}
    });
    iniciar();
})();