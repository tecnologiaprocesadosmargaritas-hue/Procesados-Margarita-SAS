'use strict';
// Interfaz compartida. Sin estilos propios ni dependencias externas.
(() => {
    const ocupados = new WeakSet();
    let generacionAcceso = 0;
    window.addEventListener('comercial:acceso', () => { generacionAcceso++; });

    function elemento(v) {
        if (!(v instanceof HTMLElement)) throw new TypeError('Elemento HTML requerido.');
        return v;
    }
    function mensaje(destino, texto, tipo = 'info') {
        const el = elemento(destino);
        if (!['info','exito','error','advertencia'].includes(tipo)) throw new TypeError('Tipo inválido.');
        el.setAttribute('role', tipo === 'error' ? 'alert' : 'status');
        el.setAttribute('aria-live', tipo === 'error' ? 'assertive' : 'polite');
        el.setAttribute('aria-atomic', 'true');
        el.dataset.tipo = tipo;
        el.textContent = String(texto ?? '');
        el.hidden = false;
    }
    function limpiarMensaje(destino) {
        const el = elemento(destino);
        el.textContent = '';
        el.hidden = true;
        delete el.dataset.tipo;
    }
    // Usar dialog nativo: foco, Escape y modalidad gestionados por el navegador.
    function abrirModal(dialogo) {
        if (!(dialogo instanceof HTMLDialogElement)) throw new TypeError('Se requiere un dialog.');
        if (!dialogo.open) dialogo.showModal();
    }
    function cerrarModal(dialogo, valor = '') {
        if (!(dialogo instanceof HTMLDialogElement)) throw new TypeError('Se requiere un dialog.');
        if (dialogo.open) dialogo.close(String(valor));
    }
    function confirmar(texto) { return window.confirm(String(texto)); }

    async function ejecutarUnaVez(contenedor, tarea) {
        const el = elemento(contenedor);
        if (typeof tarea !== 'function') throw new TypeError('Tarea requerida.');
        if (ocupados.has(el)) return { ejecutado: false };
        const anterior = el.getAttribute('aria-busy');
        const botones = [...el.querySelectorAll('button,input[type="submit"],input[type="button"]')];
        if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) botones.push(el);
        const estados = botones.map(b => [b,b.disabled]);
        const generacion = generacionAcceso;
        ocupados.add(el);
        try {
            el.setAttribute('aria-busy','true');
            botones.forEach(b => { b.disabled = true; });
            return { ejecutado: true, resultado: await tarea() };
        } finally {
            // No restablecer controles que pudieron quedar bloqueados por pérdida de acceso.
            if (generacion === generacionAcceso) {
                estados.forEach(([b,estado]) => { b.disabled = estado; });
            }
            if (anterior === null) el.removeAttribute('aria-busy');
            else el.setAttribute('aria-busy',anterior);
            ocupados.delete(el);
        }
    }
    function vincularFormulario(formulario, tarea, destinoError) {
        if (!(formulario instanceof HTMLFormElement)) throw new TypeError('Formulario requerido.');
        if (typeof tarea !== 'function') throw new TypeError('Tarea requerida.');
        if (destinoError != null) elemento(destinoError);
        const listener = async evento => {
            evento.preventDefault();
            if (ocupados.has(formulario) || !formulario.reportValidity()) return;
            const generacion = generacionAcceso;
            try {
                if (destinoError) limpiarMensaje(destinoError);
                const datos = new FormData(formulario);
                await ejecutarUnaVez(formulario, () => tarea(datos, formulario));
            } catch (error) {
                if (generacion !== generacionAcceso) return;
                const ErrorAPI = window.ComercialAPI?.ErrorAPI;
                if (destinoError) mensaje(destinoError, typeof ErrorAPI === 'function' && error instanceof ErrorAPI ? error.message : 'No fue posible completar la operación.', 'error');
                else console.error('[Comercial] Error de formulario', error?.name);
            }
        };
        formulario.addEventListener('submit',listener);
        return () => formulario.removeEventListener('submit',listener);
    }

    function claveValida(clave) {
        return typeof clave === 'string' && clave.length > 0 && !['__proto__','constructor','prototype'].includes(clave);
    }
    function opciones(select, registros, {valor='id', etiqueta='nombre', inicial='Seleccione', seleccionado}={}) {
        if (!(select instanceof HTMLSelectElement)) throw new TypeError('Select requerido.');
        if (!Array.isArray(registros) || !claveValida(valor) || !claveValida(etiqueta)) throw new TypeError('Opciones inválidas.');
        const actual = seleccionado === undefined ? select.value : seleccionado;
        const frag = document.createDocumentFragment();
        if (inicial !== null) frag.append(new Option(String(inicial),''));
        for (const r of registros) {
            if (!r || typeof r !== 'object' || !Object.hasOwn(r,valor) ||
                !['string','number','boolean'].includes(typeof r[valor]) ||
                (typeof r[valor] === 'number' && !Number.isFinite(r[valor]))) {
                throw new TypeError('Registro de opción inválido.');
            }
            const nombre = Object.hasOwn(r,etiqueta) ? r[etiqueta] : '';
            frag.append(new Option(String(nombre ?? ''),String(r[valor])));
        }
        select.replaceChildren(frag);
        if ([...select.options].some(o => o.value === String(actual))) {
            select.value = String(actual);
        } else {
            select.selectedIndex = inicial !== null ? 0 : -1;
        }
    }
    function tabla(cuerpo, registros, columnas, vacio='No hay registros.') {
        if (!(cuerpo instanceof HTMLTableSectionElement) || !Array.isArray(registros) ||
            !Array.isArray(columnas) || !columnas.length ||
            !columnas.every(c => typeof c === 'function' || claveValida(c))) {
            throw new TypeError('Tabla inválida.');
        }
        const frag = document.createDocumentFragment();
        for (const registro of registros) {
            if (!registro || typeof registro !== 'object') throw new TypeError('Registro de tabla inválido.');
            const fila = document.createElement('tr');
            for (const columna of columnas) {
                const celda = document.createElement('td');
                const valor = typeof columna === 'function' ? columna(registro) :
                    (Object.hasOwn(registro,columna) ? registro[columna] : undefined);
                if (valor instanceof Node) celda.append(valor);
                else celda.textContent = valor == null ? '—' : String(valor);
                fila.append(celda);
            }
            frag.append(fila);
        }
        if (!registros.length) {
            const fila = document.createElement('tr'), celda = document.createElement('td');
            celda.colSpan = columnas.length; celda.textContent = String(vacio); fila.append(celda); frag.append(fila);
        }
        cuerpo.replaceChildren(frag);
    }
    function boton(texto, accion, {deshabilitado=false, clase=''}={}) {
        if (typeof accion !== 'function') throw new TypeError('Acción requerida.');
        const b = document.createElement('button');
        b.type='button'; b.textContent=String(texto); b.disabled=deshabilitado;
        if (clase) b.className=clase;
        b.addEventListener('click',function(evento) {
            if (!b.disabled) return accion.call(b,evento);
        });
        return b;
    }
    function paginacion(destino, {pagina,totalPaginas}, cambiar) {
        const el = elemento(destino);
        if (typeof cambiar !== 'function') throw new TypeError('Acción de paginación requerida.');
        if (!Number.isSafeInteger(pagina) || pagina<1 || !Number.isSafeInteger(totalPaginas) || totalPaginas<0 || pagina>Math.max(1,totalPaginas)) throw new RangeError('Paginación inválida.');
        const foco = document.activeElement;
        const direccion = el.contains(foco) ? foco?.dataset?.paginaAccion : null;
        const info = document.createElement('span');
        info.textContent = totalPaginas ? `Página ${pagina} de ${totalPaginas}` : 'Sin resultados';
        info.setAttribute('role','status');
        const anterior = boton('Anterior',()=>cambiar(pagina-1),{deshabilitado:pagina<=1});
        const siguiente = boton('Siguiente',()=>cambiar(pagina+1),{deshabilitado:pagina>=totalPaginas});
        anterior.dataset.paginaAccion = 'anterior';
        siguiente.dataset.paginaAccion = 'siguiente';
        el.replaceChildren(anterior,info,siguiente);
        // Conservar el foco al actualizar las páginas con teclado.
        if (direccion === 'anterior' || direccion === 'siguiente') {
            const preferido = direccion === 'anterior' ? anterior : siguiente;
            const alternativo = direccion === 'anterior' ? siguiente : anterior;
            if (!preferido.disabled) preferido.focus();
            else if (!alternativo.disabled) alternativo.focus();
            else { info.tabIndex = -1; info.focus(); }
        }
    }
    // Navegación común: enlaces internos; el servidor conserva el control de acceso.
    function instalarNavegacion() {
        if (!document.body?.classList.contains('comercial-body')) return;
        const cabecera = document.querySelector('.comercial-main .comercial-top');
        if (!cabecera || cabecera.querySelector('.comercial-nav-acciones')) return;
        const ruta = window.location.pathname.replace(/\/+$/, '') || '/';
        const acciones = document.createElement('div');
        acciones.className = 'comercial-nav-acciones';
        acciones.setAttribute('role','navigation');
        acciones.setAttribute('aria-label','Navegación comercial');
        function enlace(destino, texto, icono, tipo) {
            const a = document.createElement('a'), i = document.createElement('i');
            a.href = destino; a.dataset.destino = tipo;
            i.className = icono; i.setAttribute('aria-hidden','true');
            a.append(i,document.createTextNode(texto));
            acciones.append(a);
        }
        if (ruta !== '/comercial') enlace('/comercial','Inicio comercial','fas fa-house','comercial');
        enlace('/panel','Volver al ERP','fas fa-arrow-left','erp');
        cabecera.append(acciones);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',instalarNavegacion,{once:true});
    else instalarNavegacion();
    window.ComercialUI = Object.freeze({mensaje,limpiarMensaje,abrirModal,cerrarModal,confirmar,ejecutarUnaVez,vincularFormulario,opciones,tabla,boton,paginacion});
})();