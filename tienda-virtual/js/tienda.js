"use strict";

/* =====================================================
   PROCESADOS MARGARITA S.A.S.
   Lógica de Tienda — Dinámica y Optimizada
===================================================== */

/* =====================================================
   0. CATÁLOGO (Fuente de verdad)
===================================================== */
const CATALOGO = [];
let catalogoListo = false;
let errorCatalogo = false;
let observadorTarjetas;

function imagenCatalogo(url) {
    if (typeof url !== "string") return "";
    // Fotografias del VPS: aceptar exclusivamente la ruta publica generada por el servidor.
    if (/^\/?tienda-recursos\/img\/almacen(?:\/|$)/i.test(url)) {
        return /^\/tienda-recursos\/img\/almacen\/(productos|materiales|variantes)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/.test(url) ? url : "";
    }
    if (/^\/?(?:img|tienda-recursos\/img)\/[\w./% -]+$/i.test(url) && !url.includes("..") && !/%(?:2e|2f|5c)/i.test(url)) return "/" + url.replace(/^\//, "");
    try { const u = new URL(url); if (u.protocol === "https:" && u.hostname === "res.cloudinary.com" && !u.username && !u.password && !u.port) return u.href; } catch {}
    return "";
}
function adaptarArticulo(a, variante = null) {
    if (!a || !["PRODUCTO","MATERIAL"].includes(a.tipo)) throw new Error("Tipo de artículo inválido");
    const r = variante || a;
    const tipo = a.tipo === "MATERIAL" ? "material" : "producto";
    const tipoApi = variante ? "VARIANTE" : a.tipo;
    const id = idCatalogo(r.id);
    if (!id) throw new Error("Identificador inválido");
    const unidad = typeof r.unidad === "string" && r.unidad.trim() ? r.unidad : typeof a.unidad === "string" ? a.unidad : "";
    const preciosOrigen = Array.isArray(r.precios) ? r.precios : [];
    const precios = preciosOrigen.filter(p => p && idCatalogo(p.id) && p.disponible_solicitud === true &&
        unidad && p.unidad === unidad && decimalExacto(p.precio,2,13) !== null &&
        decimalExacto(p.cantidad_base,3,12) !== null);
    const unidades = precios.filter(p => p.modalidad === "UNITARIO" && decimalExacto(p.cantidad_base,3,12) === 1000n);
    const unit = unidades.length === 1 ? unidades[0] : null;
    const lotes = precios.filter(p => {
        if (p.modalidad !== "LOTE") return false;
        const base = decimalExacto(p.cantidad_base,3,12);
        return base > 0n && base <= MAX_MIL && (permiteDecimal(unidad) || base % 1000n === 0n) &&
            (!unit || decimalExacto(p.precio,2,13)*1000n <= decimalExacto(unit.precio,2,13)*base);
    });
    const lote = lotes.length === 1 ? lotes[0] : null;
    const tarifa = unit || lote;
    return { id, clave: `${tipoApi}:${id}`, tipo, tipoApi, codigo: r.codigo || "", unidad,
        nombre: variante ? `${a.nombre} — ${r.nombre}` : a.nombre,
        descripcion: [a.descripcion, a.tipo_material, a.proceso, a.color, a.referencia,
            variante && r.color, variante && r.tamano, variante && r.presentacion].filter(Boolean).join(" · "),
        imagen: imagenCatalogo((Array.isArray(r.imagenes) ? r.imagenes : [])[0]?.url || (Array.isArray(a.imagenes) ? a.imagenes : [])[0]?.url),
        precio: unit ? String(unit.precio) : null, precio_id: unit ? idCatalogo(unit.id) : null,
        precioMayor: lote ? String(lote.precio) : null, precioMayorId: lote ? idCatalogo(lote.id) : null,
        cantidadMayor: lote ? Number(lote.cantidad_base) : null,
        incluye_iva: tarifa && ["0","1"].includes(String(tarifa.incluye_iva)) ? Number(tarifa.incluye_iva) === 1 : null,
        porcentaje_iva: tarifa?.porcentaje_iva != null ? Number(tarifa.porcentaje_iva) : null,
        requiereRevision: true, requiereCotizacion: preciosOrigen.length === 0,
        bloqueado: preciosOrigen.length > 0 && (!tarifa || unidades.length > 1),
        ivaPendiente: preciosOrigen.some(p => p && (p.iva_configurado === false || p.incluye_iva == null || p.porcentaje_iva == null)),
        precioInformativo: preciosOrigen.find(p => p && p.modalidad === "UNITARIO" && decimalExacto(p.precio,2,13) !== null)?.precio ?? null,
        notaMayor: lote ? `Lote de ${lote.cantidad_base} ${unidad}` : "" };
}

async function cargarCatalogo() {
    async function listar(tipo) {
        const articulos = [];
        for (let pagina = 1; pagina <= 10000; pagina++) {
            const control = new AbortController();
            const reloj = setTimeout(() => control.abort(), 15000);
            let d;
            try {
                const res = await fetch(`/api/tienda/${tipo}?pagina=${pagina}&limite=100`, {cache:"no-store", signal:control.signal});
                d = await res.json();
                if (!res.ok || d?.ok !== true || !Array.isArray(d.articulos) || d.articulos.length > 100 ||
                    !Number.isSafeInteger(d.paginas) || d.paginas < 0 || d.paginas > 10000 ||
                    d.pagina !== pagina || (d.paginas === 0 && d.articulos.length)) throw new Error("Catálogo no disponible");
            } finally { clearTimeout(reloj); }
            for (const a of d.articulos) articulos.push(a);
            if (pagina >= d.paginas) return articulos;
        }
        throw new Error("Límite de catálogo excedido");
    }
    try {
        const grupos = await Promise.all([listar("productos"), listar("materiales")]);
        const nuevos = [], claves = new Set();
        for (const a of grupos.flat()) {
            const variantes = Array.isArray(a?.variantes) ? a.variantes : [];
            for (const articulo of [adaptarArticulo(a), ...variantes.map(v => adaptarArticulo(a,v))]) {
                if (claves.has(articulo.clave)) throw new Error("Catálogo inconsistente");
                claves.add(articulo.clave);
                nuevos.push(articulo);
            }
        }
        CATALOGO.length = 0;
        for (const a of nuevos) CATALOGO.push(a);
        catalogoListo = true;
        errorCatalogo = false;
        // Siempre contrastar el carrito persistido con el catálogo vigente.
        ESTADO.carrito = ESTADO.carrito.map(actualizarItem);
        guardarCarrito();
    } catch (e) {
        catalogoListo = false;
        errorCatalogo = true;
        CATALOGO.length = 0;
        console.error("Catálogo no disponible");
    }
    aplicarFiltros(); renderCarrito();
}

/* =====================================================
   1. REFERENCIAS DEL DOM
===================================================== */
const $  = (sel, ctx = document) => ctx.querySelector(sel);
const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

const DOM = {
    listaProductos:    $("#lista-productos"),
    buscarProducto:    $("#buscar-producto"),
    textoResultados:   $("#texto-resultados"),
    botonesFiltro:     $$(".btn-filtro"),

    botonAbrirCarrito: $("#abrir-carrito"),
    contadorCarrito:   $("#contador-carrito"),
    ventanaCarrito:    $("#ventana-carrito"),
    cerrarCarrito:     $("#cerrar-carrito"),
    contenidoCarrito:  $("#contenido-carrito"),
    subtotalCarrito:   $("#subtotal-carrito"),
    ivaCarrito:        $("#iva-carrito"),
    totalCarrito:      $("#total-carrito"),
    ahorroCarrito:     $("#ahorro-carrito"),
    avisoMateriales:   $("#aviso-materiales-carrito"),
    seguirComprando:   $("#seguir-comprando"),
    confirmarCompra:   $("#confirmar-compra"),

    ventanaProducto:   $("#ventana-producto"),
    cerrarProducto:    $("#cerrar-producto"),
    modalImagen:       $("#modal-imagen"),
    tituloModal:       $("#titulo-producto-modal"),
    modalDescripcion:  $("#modal-descripcion"),
    modalPrecioUnit:   $("#modal-precio-unitario"),
    modalPrecioBox:    $("#modal-precio-contenedor"),
    modalTotalBox:     $("#modal-total-contenedor"),
    modalAvisoCotiza:  $("#modal-aviso-cotizacion"),
    modalCantidad:     $("#modal-cantidad"),
    modalMenos:        $("#modal-menos"),
    modalMas:          $("#modal-mas"),
    modalTotal:        $("#modal-total"),
    modalAgregar:      $("#modal-agregar"),
    modalAvisoMayoreo: $("#modal-aviso-mayoreo"),
    boxPrecioMayor:    $("#contenedor-precio-mayoreo"),
    modalPrecioMayor:  $("#modal-precio-mayor"),
    boxCantidadMayor:  $("#contenedor-cantidad-mayor"),
    modalCantidadMayorTxt: $("#modal-cantidad-mayor-texto"),

    notificacion:      $("#notificacion-tienda")
};

/* =====================================================
   2. ESTADO Y CONFIGURACIÓN
===================================================== */
const ESTADO = {
    carrito: [],
    productoActual: null,
    filtroActual: "todos",
    busqueda: "",
    notificacionTimer: null
};

const CONFIG = {
    
    STORAGE_KEY: "carrito_margarita_v1",
    MAX_CANTIDAD: 999999.999,
    MAX_ARTICULOS: 100
};

/* =====================================================
   3. UTILIDADES
===================================================== */
const MAX_MIL = 999999999n;
const MAX_CENTAVOS = 999999999999999n;
function idCatalogo(v) {
    const n = typeof v === "number" || (typeof v === "string" && /^[1-9]\d*$/.test(v)) ? Number(v) : 0;
    return Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}
function decimalExacto(v, escala, enteros) {
    if (typeof v !== "string" && (typeof v !== "number" || !Number.isFinite(v))) return null;
    const s = String(v);
    if (!new RegExp(`^\\d{1,${enteros}}(?:\\.\\d{1,${escala}})?$`).test(s)) return null;
    const [a,b=""] = s.split(".");
    return BigInt(a)*10n**BigInt(escala) + BigInt(b.padEnd(escala,"0"));
}
function permiteDecimal(unidad) { return typeof unidad === "string" && Boolean(unidad.trim()) && !["UND","UNIDAD","UNIDADES","PZA","PIEZA"].includes(unidad.trim().toUpperCase()); }
function cantidadMil(v) {
    const n = decimalExacto(v,3,6);
    return n !== null && n > 0n && n <= MAX_MIL ? n : null;
}
function cantidadNormal(v, unidad) {
    const n = cantidadMil(v);
    return n !== null && (permiteDecimal(unidad) || n % 1000n === 0n) ? Number(n)/1000 : null;
}
function pasoItem(p) {
    if (p?.precio == null && p?.precioMayor != null) return cantidadMil(p.cantidadMayor) || 1000n;
    return permiteDecimal(p?.unidad) ? 1n : 1000n;
}
function cantidadItem(v,p) {
    const cantidad = cantidadNormal(v,p?.unidad);
    if (cantidad === null) return null;
    const n = cantidadMil(cantidad);
    return n % pasoItem(p) === 0n ? cantidad : null;
}
function actualizarItem(i) {
    const actual = getProductoPorId(i.clave);
    if (i.cantidadInvalida || !actual || (i.unidad && i.unidad !== actual.unidad) || cantidadItem(i.cantidad,actual) === null) {
        return {...i,noDisponible:true};
    }
    return {...actual,cantidad:i.cantidad};
}

const formatoMoneda = new Intl.NumberFormat("es-CO", {
    style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2
}).format;

function escaparHTML(str = "") {
    return String(str)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;")
        .replaceAll("`", "&#096;");
}

function normalizarTexto(str = "") {
    return String(str).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function getProductoPorId(id) {
    return CATALOGO.find(p => p.clave === id) || null;
}

function getItemCarrito(id) {
    return ESTADO.carrito.find(i => i.clave === id) || null;
}

function mostrarNotificacion(mensaje, tipo = "info") {
    const el = DOM.notificacion;
    if (!el) return;
    clearTimeout(ESTADO.notificacionTimer);
    el.textContent = mensaje;
    el.className = "notificacion-tienda notificacion-visible";
    if (tipo === "error") el.classList.add("notificacion-error");
    if (tipo === "exito") el.classList.add("notificacion-exito");
    ESTADO.notificacionTimer = setTimeout(() => {
        el.classList.remove("notificacion-visible");
    }, 3000);
}

function animarContador() {
    const c = DOM.contadorCarrito;
    if (!c) return;
    c.classList.remove("animar");
    void c.offsetWidth;
    c.classList.add("animar");
}

/* =====================================================
   4. CÁLCULO DE MAYOREO
===================================================== */
function calcularPrecioItem(precioUnitario, precioMayor, cantidadMayor, cantidad) {
    const unit = decimalExacto(precioUnitario,2,13);
    const mayor = decimalExacto(precioMayor,2,13);
    const base = cantidadMil(cantidadMayor);
    const cant = cantidadMil(cantidad);
    const invalido = {valido:false,total:null,aplicaMayoreo:false,precioUnitarioEfectivo:null,ahorro:0,totalCentavos:0n,ahorroCentavos:0n,lineas:0};
    if (cant === null) return invalido;
    const redondear = (n,d) => (n+d/2n)/d;
    let bloques = 0n, resto = cant;
    if (mayor !== null && base !== null && (unit === null || mayor*1000n <= unit*base)) {
        bloques = cant/base; resto = cant%base;
    }
    if (unit === null && (resto > 0n || bloques === 0n)) return invalido;
    const total = bloques*(mayor ?? 0n) + redondear(resto*(unit ?? 0n),1000n);
    if (total > MAX_CENTAVOS) return invalido;
    const referencia = unit === null ? total : redondear(cant*unit,1000n);
    const ahorro = referencia > total ? referencia-total : 0n;
    return {valido:true,total:Number(total)/100,aplicaMayoreo:bloques>0n,
        precioUnitarioEfectivo:Number(total)*10/Number(cant), ahorro:Number(ahorro)/100,
        totalCentavos:total,ahorroCentavos:ahorro,lineas:Number(bloques>0n)+Number(resto>0n)};
}
function calculoItem(item) {
    return calcularPrecioItem(item.precio,item.precioMayor,item.cantidadMayor,item.cantidad);
}
function limitesCarrito() {
    let lineas = 0, total = 0n;
    for (const i of ESTADO.carrito) {
        if (i.noDisponible || i.bloqueado || !i.unidad || i.requiereCotizacion) { lineas++; continue; }
        if (cantidadItem(i.cantidad,i) === null) return false;
        const r = calculoItem(i);
        if (!r.valido) return false;
        lineas += r.lineas; total += r.totalCentavos;
    }
    return lineas <= CONFIG.MAX_ARTICULOS && total <= MAX_CENTAVOS;
}
function carritoValido() {
    return catalogoListo && ESTADO.carrito.length > 0 && limitesCarrito() &&
        !ESTADO.carrito.some(i => i.noDisponible || i.bloqueado || !i.unidad || cantidadItem(i.cantidad,i) === null);
}

/* =====================================================
   5. PERSISTENCIA
===================================================== */
function guardarCarrito() {
    try {
        localStorage.setItem(CONFIG.STORAGE_KEY, JSON.stringify(ESTADO.carrito));
        return true;
    } catch {
        mostrarNotificacion("No se pudo guardar el carrito en este navegador.", "error");
        return false;
    }
}

function cargarCarrito() {
    try {
        const raw = localStorage.getItem(CONFIG.STORAGE_KEY);
        if (!raw) { ESTADO.carrito = []; return; }
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) { ESTADO.carrito = []; return; }
        const items = new Map();
        for (const it of parsed) {
            const id = idCatalogo(it?.id);
            const mil = cantidadMil(it?.cantidad);
            if (!id || mil === null) continue;
            const canonica = typeof it.clave === "string" && /^(PRODUCTO|MATERIAL|VARIANTE):[1-9]\d*$/.test(it.clave) && it.clave.split(":")[1] === String(id);
            const clave = canonica ? it.clave : `LEGADO:${it.tipo === "material" ? "material" : "producto"}:${id}`;
            const anterior = items.get(clave);
            const acumulado = (anterior ? cantidadMil(anterior.cantidad) : 0n) + mil;
            if (acumulado > MAX_MIL) {
                if (anterior) { anterior.noDisponible = true; anterior.cantidadInvalida = true; }
                continue;
            }
            const item = {id,clave,tipo:it.tipo === "material" ? "material" : "producto",
                nombre:String(it.nombre || "Artículo"),imagen:imagenCatalogo(it.imagen),
                unidad:typeof it.unidad === "string" ? it.unidad : "",
                noDisponible:true,requiereCotizacion:true,cantidad:Number(acumulado)/1000,
                cantidadInvalida: Boolean(anterior?.cantidadInvalida || it.cantidadInvalida)};
            items.set(clave,item);
        }
        ESTADO.carrito = [...items.values()].map(i => i.cantidadInvalida ? i : actualizarItem(i));
    } catch {
        ESTADO.carrito = [];
        mostrarNotificacion("No se pudo recuperar el carrito guardado.", "error");
    }
}

/* =====================================================
   6. RENDER DEL CATÁLOGO
===================================================== */
function crearTarjetaHTML(p) {
    const esMaterial = p.requiereCotizacion;

    const precioHTML = p.bloqueado ? `<strong class="producto-precio">${p.precioInformativo == null ? "Precio pendiente" : formatoMoneda(p.precioInformativo)}</strong><small>${p.ivaPendiente ? "IVA pendiente de configuración" : "Compra no disponible"}</small>` : esMaterial
        ? `<strong class="producto-precio producto-precio--cotizacion">Requiere cotización</strong>
           <small class="producto-cotizacion-nota">Un asesor se contactará contigo.</small>`
        : `<strong class="producto-precio">${formatoMoneda(p.precio ?? p.precioMayor)}${p.precio == null ? " / lote" : ""}</strong>
           <small class="producto-mayoreo">${escaparHTML([p.notaMayor, "Importe sujeto a revisión"].filter(Boolean).join(" · "))}</small>`;

    const botonHTML = p.bloqueado || !p.unidad ? `<button type="button" class="boton-agregar" disabled>Compra no disponible</button>` : esMaterial
        ? `<button type="button" class="boton-agregar" data-id="${p.clave}" data-tipo="${p.tipo}" aria-label="Solicitar cotización de ${escaparHTML(p.nombre)}">
             <i class="fa-solid fa-file-invoice-dollar" aria-hidden="true"></i> Cotizar
           </button>`
        : `<button type="button" class="boton-agregar" data-id="${p.clave}" data-tipo="${p.tipo}" aria-label="Agregar ${escaparHTML(p.nombre)} al carrito">
             <i class="fa-solid fa-cart-plus" aria-hidden="true"></i> Solicitar
           </button>`;

    return `
        <article class="tarjeta-producto" data-id="${p.clave}" data-tipo="${p.tipo}">
            <div class="producto-imagen">
                <img src="${escaparHTML(p.imagen || "/img/Log.png")}" alt="${escaparHTML(p.nombre)}" loading="lazy">
            </div>
            <div class="producto-info">
                <h3 class="producto-nombre">${escaparHTML(p.nombre)}</h3>
                <p class="producto-descripcion">${escaparHTML(p.descripcion)}</p>
                <small>${escaparHTML([p.codigo,p.unidad].filter(Boolean).join(" · "))}</small>
                <div class="producto-pie">
                    <div class="producto-precio-contenedor">
                        <span class="producto-precio-etiqueta">Precio</span>
                        ${precioHTML}
                    </div>
                    ${botonHTML}
                </div>
            </div>
        </article>`;
}

function renderCatalogo(lista) {
    const grid = DOM.listaProductos;
    if (!grid) return;

    if (observadorTarjetas) observadorTarjetas.disconnect();
    if (!lista.length) {
        grid.textContent = "";
        const estado = document.createElement("div"); estado.className = "estado-catalogo";
        estado.textContent = errorCatalogo ? "No fue posible cargar el catálogo. Recarga la página para reintentar." : !catalogoListo ? "Cargando catálogo…" : "No hay artículos disponibles para esta búsqueda.";
        grid.append(estado); grid.setAttribute("aria-busy", String(!catalogoListo && !errorCatalogo));
        if (DOM.textoResultados) DOM.textoResultados.textContent = estado.textContent;
        return;
    }
    const frag = document.createDocumentFragment();
    const wrapper = document.createElement("div");
    wrapper.innerHTML = lista.map(crearTarjetaHTML).join("");
    while (wrapper.firstChild) frag.appendChild(wrapper.firstChild);
    grid.replaceChildren(frag);
    grid.setAttribute("aria-busy", "false");

    if (DOM.textoResultados) {
        DOM.textoResultados.textContent = lista.length === 0
            ? "No se encontraron elementos para tu búsqueda."
            : `Mostrando ${lista.length} elemento${lista.length !== 1 ? "s" : ""}.`;
    }

    animarTarjetasVisibles(grid);
}

function animarTarjetasVisibles(grid) {
    if (!("IntersectionObserver" in window)) {
        grid.querySelectorAll(".tarjeta-producto").forEach(t => { t.dataset.animada = "true"; });
        return;
    }

    const obs = observadorTarjetas = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.dataset.animada = "true";
                obs.unobserve(entry.target);
            }
        });
    }, { threshold: 0.1, rootMargin: "0px 0px -40px 0px" });

    grid.querySelectorAll(".tarjeta-producto").forEach(t => obs.observe(t));
}

/* =====================================================
   7. FILTROS Y BÚSQUEDA
===================================================== */
function aplicarFiltros() {
    const q = normalizarTexto(ESTADO.busqueda);
    const filtrados = CATALOGO.filter(p => {
        const coincideTipo = ESTADO.filtroActual === "todos" || p.tipo === ESTADO.filtroActual;
        const coincideTexto = !q
            || normalizarTexto(p.nombre).includes(q)
            || normalizarTexto(p.descripcion).includes(q)
            || normalizarTexto(p.codigo).includes(q) || normalizarTexto(p.unidad).includes(q);
        return coincideTipo && coincideTexto;
    });
    renderCatalogo(filtrados);
}

function registrarFiltros() {
    DOM.botonesFiltro.forEach(btn => {
        btn.addEventListener("click", () => {
            DOM.botonesFiltro.forEach(b => {
                b.classList.remove("activo");
                b.setAttribute("aria-pressed", "false");
            });
            btn.classList.add("activo");
            btn.setAttribute("aria-pressed", "true");
            ESTADO.filtroActual = btn.dataset.filtro || "todos";
            aplicarFiltros();
        });
    });
}

/* =====================================================
   8. MODAL DE PRODUCTO
===================================================== */
function abrirModalProducto(producto) {
    const v = DOM.ventanaProducto;
    if (!v) return;
    ESTADO.productoActual = producto;

    DOM.tituloModal.textContent = producto.nombre;
    DOM.modalDescripcion.textContent = [producto.codigo, producto.unidad, producto.descripcion].filter(Boolean).join(" · ");
    DOM.modalImagen.src = producto.imagen || "/img/Log.png";
    DOM.modalImagen.alt = producto.nombre;
    DOM.modalImagen.hidden = false;
    const paso = pasoItem(producto);
    DOM.modalCantidad.step = String(Number(paso)/1000);
    DOM.modalCantidad.min = DOM.modalCantidad.step;
    DOM.modalCantidad.max = String(Number(MAX_MIL/paso*paso)/1000);
    DOM.modalCantidad.value = producto.precio == null && producto.precioMayor != null ? DOM.modalCantidad.step : "1";
    DOM.modalCantidad.setCustomValidity("");
    DOM.modalAgregar.disabled = Boolean(producto.bloqueado || !producto.unidad);

    if (producto.requiereCotizacion) {
        DOM.modalPrecioBox.hidden = true;
        DOM.modalTotalBox.hidden = true;
        DOM.modalAvisoCotiza.hidden = false;
        DOM.boxPrecioMayor.hidden = true;
        DOM.boxCantidadMayor.hidden = true;
        DOM.modalAvisoMayoreo.hidden = true;
        DOM.modalAgregar.innerHTML = `<i class="fa-solid fa-file-invoice-dollar" aria-hidden="true"></i> Solicitar cotización`;
    } else {
        DOM.modalPrecioBox.hidden = false;
        DOM.modalTotalBox.hidden = false;
        DOM.modalAvisoCotiza.hidden = true;
        DOM.modalAgregar.innerHTML = `<i class="fa-solid fa-cart-plus" aria-hidden="true"></i> Agregar al carrito`;
        DOM.modalPrecioUnit.textContent = producto.bloqueado ? (producto.precioInformativo == null ? "Precio pendiente" : formatoMoneda(producto.precioInformativo)) : producto.precio == null ? "No disponible" : formatoMoneda(producto.precio);
        if (producto.bloqueado) DOM.modalAgregar.textContent = producto.ivaPendiente ? "IVA pendiente de configuración" : "Compra no disponible";

        const tieneMayoreo = producto.precioMayor != null && producto.precioMayor >= 0 && producto.cantidadMayor > 0;
        DOM.boxPrecioMayor.hidden = !tieneMayoreo;
        DOM.boxCantidadMayor.hidden = !tieneMayoreo;
        if (tieneMayoreo) {
            DOM.modalPrecioMayor.textContent = `${formatoMoneda(producto.precioMayor)} (lote de ${producto.cantidadMayor} ${producto.unidad})`;
            DOM.modalCantidadMayorTxt.textContent = `${producto.cantidadMayor} ${producto.unidad}`;
        }
    }

    const avisoRevision = $("#modal-aviso-revision");
    if (avisoRevision) avisoRevision.hidden = Boolean(producto.bloqueado || !producto.unidad || producto.requiereCotizacion);
    actualizarTotalModal();

    if (!v.open) v.showModal();
}

function actualizarTotalModal() {
    const p = ESTADO.productoActual;
    if (!p || !DOM.modalTotal) return;
    const cant = obtenerCantidadValida(DOM.modalCantidad);
    const r = cant === null || p.requiereCotizacion || p.bloqueado ? null : calcularPrecioItem(p.precio,p.precioMayor,p.cantidadMayor,cant);
    DOM.modalAgregar.disabled = !p.unidad || p.bloqueado || cant === null || (!p.requiereCotizacion && !r?.valido);
    DOM.modalAvisoMayoreo.hidden = !r?.aplicaMayoreo;
    DOM.modalTotal.textContent = r?.valido ? formatoMoneda(r.total) : "Por confirmar";
}

function obtenerCantidadValida(input) {
    if (!input || !ESTADO.productoActual) return null;
    const n = cantidadItem(input.value,ESTADO.productoActual);
    input.setCustomValidity(n === null ? "Introduce una cantidad válida según la unidad comercial y el lote." : "");
    return n;
}

function cerrarModalProducto() {
    if (DOM.ventanaProducto?.open) DOM.ventanaProducto.close();
    ESTADO.productoActual = null;
}

/* =====================================================
   9. CARRITO — MUTACIONES
===================================================== */
function agregarAlCarrito(cantidad = 1) {
    const p = ESTADO.productoActual;
    if (!p || p.bloqueado || !p.unidad || cantidadItem(cantidad,p) === null) return false;
    const existente = getItemCarrito(p.clave);
    if (existente?.noDisponible) {
        mostrarNotificacion("Retira primero el artículo no disponible del carrito.","error");
        return false;
    }
    const anterior = existente?.cantidad;
    const nueva = (existente ? cantidadMil(anterior) : 0n) + cantidadMil(cantidad);
    if (nueva > MAX_MIL) { mostrarNotificacion("Cantidad máxima superada.","error"); return false; }
    if (existente) existente.cantidad = Number(nueva)/1000;
    else ESTADO.carrito.push({...p,cantidad:Number(nueva)/1000});
    if (!limitesCarrito()) {
        if (existente) existente.cantidad = anterior;
        else ESTADO.carrito.pop();
        mostrarNotificacion("La selección supera los límites permitidos o el precio disponible.","error");
        return false;
    }
    const guardado = guardarCarrito();
    renderCarrito();
    animarContador();
    if (guardado) mostrarNotificacion(p.requiereCotizacion ? `✅ ${p.nombre} agregado a cotización` : `✅ ${p.nombre} agregado (${cantidad})`, "exito");
    return true;
}

function cambiarCantidad(id, delta) {
    const item = getItemCarrito(id);
    if (!item || item.noDisponible || item.bloqueado || ![-1,1].includes(delta)) return;
    const anterior = item.cantidad, mil = cantidadMil(anterior);
    if (mil === null) return;
    const nueva = mil + BigInt(delta)*pasoItem(item);
    if (nueva <= 0n) { quitarDelCarrito(id); return; }
    if (nueva > MAX_MIL) { mostrarNotificacion("Cantidad máxima superada.","error"); return; }
    item.cantidad = Number(nueva)/1000;
    if (cantidadItem(item.cantidad,item) === null || (!item.requiereCotizacion && !calculoItem(item).valido) ||
        !limitesCarrito()) {
        item.cantidad = anterior; mostrarNotificacion("Cantidad o importe fuera del rango permitido.","error"); return;
    }
    guardarCarrito(); renderCarrito();
}

function quitarDelCarrito(id) {
    ESTADO.carrito = ESTADO.carrito.filter(i => i.clave !== id);
    const guardado = guardarCarrito();
    renderCarrito();
    if (guardado) mostrarNotificacion("🗑️ Producto eliminado del carrito");
}

/* =====================================================
   10. CARRITO — TOTALES (1 sola pasada)
===================================================== */
function calcularTotales() {
    let subtotal = 0n, ahorro = 0n;
    for (const item of ESTADO.carrito) {
        if (item.requiereCotizacion || item.noDisponible || item.bloqueado || !item.unidad) continue;
        const r = calculoItem(item);
        if (!r.valido) continue;
        subtotal += r.totalCentavos; ahorro += r.ahorroCentavos;
    }
    // Importes brutos publicados, no liquidación tributaria del cliente.
    return {subtotal:subtotal <= MAX_CENTAVOS ? Number(subtotal)/100 : null, iva:null,total:null,
        ahorro:ahorro <= MAX_CENTAVOS ? Number(ahorro)/100 : 0};
}

/* =====================================================
   11. CARRITO — RENDER
===================================================== */
function itemCarritoHTML(item) {
    if (item.requiereCotizacion || item.noDisponible || item.bloqueado || !item.unidad || !calculoItem(item).valido) {
        return `
        <div class="item-carrito" data-id="${escaparHTML(item.clave)}">
            <div class="item-carrito-imagen">
                <img src="${escaparHTML(item.imagen || "/img/Log.png")}" alt="${escaparHTML(item.nombre)}" loading="lazy">
            </div>
            <div class="item-carrito-info">
                <h3>${escaparHTML(item.nombre)}</h3>
                <p class="item-carrito-cotizacion"><i class="fa-solid fa-file-invoice-dollar" aria-hidden="true"></i> ${item.noDisponible ? "Artículo no disponible: retíralo y selecciónalo nuevamente" : item.bloqueado || !item.unidad || (!item.requiereCotizacion && !calculoItem(item).valido) ? "Compra no disponible: revisar precio, cantidad o unidad" : "Requiere cotización"}</p>
                <div class="controles-cantidad">
                    <button type="button" class="boton-cantidad" ${item.noDisponible || item.bloqueado || !item.unidad ? "disabled" : ""} data-action="restar" data-id="${escaparHTML(item.clave)}" aria-label="Restar"><i class="fa-solid fa-minus" aria-hidden="true"></i></button>
                    <span class="cantidad-producto">${item.cantidad}</span>
                    <button type="button" class="boton-cantidad" ${item.noDisponible || item.bloqueado || !item.unidad ? "disabled" : ""} data-action="sumar" data-id="${escaparHTML(item.clave)}" aria-label="Sumar"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
                </div>
            </div>
            <div class="item-carrito-derecha">
                <strong class="item-carrito-subtotal item-carrito-subtotal--cotiza">Por cotizar</strong>
                <button type="button" class="boton-quitar" data-action="quitar" data-id="${escaparHTML(item.clave)}">
                    <i class="fa-solid fa-trash-can" aria-hidden="true"></i> Quitar
                </button>
            </div>
        </div>`;
    }

    const r = calcularPrecioItem(item.precio, item.precioMayor, item.cantidadMayor, item.cantidad);
    const precioMostrar = r.aplicaMayoreo ? r.precioUnitarioEfectivo : item.precio;
    const etiquetaMayoreo = r.aplicaMayoreo && item.precio != null
        ? `<span class="item-tachado">${formatoMoneda(item.precio)}</span> <span class="item-mayoreo-tag">MAYOREO</span>`
        : "";

    return `
    <div class="item-carrito" data-id="${escaparHTML(item.clave)}">
        <div class="item-carrito-imagen">
            <img src="${escaparHTML(item.imagen || "/img/Log.png")}" alt="${escaparHTML(item.nombre)}" loading="lazy">
        </div>
        <div class="item-carrito-info">
            <h3>${escaparHTML(item.nombre)}</h3>
            <p>${etiquetaMayoreo} ${formatoMoneda(precioMostrar)} / ${escaparHTML(item.unidad)}</p>
            <div class="controles-cantidad">
                <button type="button" class="boton-cantidad" data-action="restar" data-id="${escaparHTML(item.clave)}" aria-label="Restar"><i class="fa-solid fa-minus" aria-hidden="true"></i></button>
                <span class="cantidad-producto">${item.cantidad}</span>
                <button type="button" class="boton-cantidad" data-action="sumar" data-id="${escaparHTML(item.clave)}" aria-label="Sumar"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
            </div>
        </div>
        <div class="item-carrito-derecha">
            <strong class="item-carrito-subtotal">${formatoMoneda(r.total)}</strong>
            <button type="button" class="boton-quitar" data-action="quitar" data-id="${escaparHTML(item.clave)}">
                <i class="fa-solid fa-trash-can" aria-hidden="true"></i> Quitar
            </button>
        </div>
    </div>`;
}

function renderCarrito() {
    if (!DOM.contenidoCarrito) return;

    const totalItems = ESTADO.carrito.reduce((a,i) => a + (cantidadMil(i.cantidad) ?? 0n),0n);
    if (DOM.contadorCarrito) DOM.contadorCarrito.textContent = String(Number(totalItems)/1000);

    if (ESTADO.carrito.length === 0) {
        DOM.contenidoCarrito.innerHTML = `
            <div class="carrito-vacio">
                <i class="fa-solid fa-cart-shopping" aria-hidden="true"></i>
                <h3>Tu carrito está vacío</h3>
                <p>Agrega productos del catálogo para comenzar a organizar tu pedido.</p>
            </div>`;
    } else {
        DOM.contenidoCarrito.innerHTML = ESTADO.carrito.map(itemCarritoHTML).join("");
    }

    const { subtotal, iva, total, ahorro } = calcularTotales();
    if (DOM.subtotalCarrito) DOM.subtotalCarrito.textContent = subtotal === null ? "Por confirmar" : formatoMoneda(subtotal);
    if (DOM.ivaCarrito)      DOM.ivaCarrito.textContent      = ESTADO.carrito.length ? "Pendiente" : "—";
    if (DOM.totalCarrito)    DOM.totalCarrito.textContent    = ESTADO.carrito.length ? "Por confirmar" : "—";

    const avisoRevision = $("#aviso-revision-carrito");
    if (avisoRevision) avisoRevision.hidden = ESTADO.carrito.length === 0;
    if (DOM.ahorroCarrito) {
        DOM.ahorroCarrito.textContent = ahorro > 0 ? `Ahorro por mayoreo: ${formatoMoneda(ahorro)}` : "";
    }

    if (DOM.avisoMateriales) {
        const bloqueados = ESTADO.carrito.some(i => i.noDisponible || i.bloqueado || !i.unidad);
        DOM.avisoMateriales.hidden = !bloqueados && !ESTADO.carrito.some(i => i.requiereCotizacion);
        const aviso = DOM.avisoMateriales.querySelector("span");
        if (aviso) aviso.textContent = bloqueados ? "Revisa los artículos no disponibles o sin unidad comercial." : "Tienes artículos que requieren cotización. Un asesor te contactará.";
    }

    if (DOM.confirmarCompra) DOM.confirmarCompra.disabled = !carritoValido();
}

/* =====================================================
   12. CARRITO — ABRIR / CERRAR / REVISAR
===================================================== */
function abrirCarrito() {
    if (DOM.ventanaCarrito && !DOM.ventanaCarrito.open) DOM.ventanaCarrito.showModal();
}
function cerrarVentanaCarrito() {
    if (DOM.ventanaCarrito?.open) DOM.ventanaCarrito.close();
}
function revisarPedido() {
    if (!ESTADO.carrito.length) {
        mostrarNotificacion("Tu carrito está vacío.", "error");
        return;
    }
    if (!carritoValido()) { mostrarNotificacion("Revisa las cantidades, los precios o los artículos no disponibles del carrito.", "error"); return; }
    if (!guardarCarrito()) return;
    window.location.href = "/carrito";
}

/* =====================================================
   13. EVENTOS
===================================================== */
function registrarEventosCatalogo() {
    if (!DOM.listaProductos) return;
    DOM.listaProductos.addEventListener("click", (e) => {
        const boton = e.target.closest(".boton-agregar");
        if (!boton || boton.disabled) return;
        const id = boton.dataset.id;
        if (!id) return;
        const producto = getProductoPorId(id);
        if (producto) abrirModalProducto(producto);
    });
}

function registrarEventosCarrito() {
    if (!DOM.contenidoCarrito) return;
    DOM.contenidoCarrito.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-action]");
        if (!btn || btn.disabled) return;
        const id = btn.dataset.id;
        const action = btn.dataset.action;
        if (!id) return;
        if (action === "sumar")  cambiarCantidad(id, 1);
        if (action === "restar") cambiarCantidad(id, -1);
        if (action === "quitar") quitarDelCarrito(id);
    });
}

function registrarEventosGenerales() {
    if (DOM.buscarProducto) {
        DOM.buscarProducto.addEventListener("input", (e) => {
            ESTADO.busqueda = e.target.value;
            aplicarFiltros();
        });
    }

    DOM.botonAbrirCarrito?.addEventListener("click", abrirCarrito);
    DOM.cerrarCarrito?.addEventListener("click", cerrarVentanaCarrito);
    DOM.seguirComprando?.addEventListener("click", cerrarVentanaCarrito);
    DOM.confirmarCompra?.addEventListener("click", revisarPedido);

    DOM.cerrarProducto?.addEventListener("click", cerrarModalProducto);

    function cambiarCantidadModal(delta) {
        const p = ESTADO.productoActual;
        if (!p) return;
        const paso = pasoItem(p);
        const n = obtenerCantidadValida(DOM.modalCantidad);
        const actual = n === null ? paso : cantidadMil(n);
        const nuevo = actual + BigInt(delta)*paso;
        if (nuevo >= paso && nuevo <= MAX_MIL) DOM.modalCantidad.value = String(Number(nuevo)/1000);
        actualizarTotalModal();
    }
    DOM.modalMenos?.addEventListener("click", () => cambiarCantidadModal(-1));
    DOM.modalMas?.addEventListener("click", () => cambiarCantidadModal(1));
    DOM.modalCantidad?.addEventListener("input", actualizarTotalModal);
    DOM.modalCantidad?.addEventListener("change", actualizarTotalModal);
    DOM.modalCantidad?.addEventListener("blur", actualizarTotalModal);
    DOM.modalAgregar?.addEventListener("click", () => {
        const cant = obtenerCantidadValida(DOM.modalCantidad);
        if (cant === null) { DOM.modalCantidad.reportValidity(); return; }
        if (agregarAlCarrito(cant)) cerrarModalProducto();
    });
    DOM.ventanaProducto?.addEventListener("close", () => { if (!DOM.ventanaProducto.open) ESTADO.productoActual = null; });

    // Evitar manejadores inline y conservar una alternativa local al fallo de imagen.
    function reemplazarImagen(e) {
        const img = e.target;
        if (!(img instanceof HTMLImageElement)) return;
        const icono = document.createElement("i");
        icono.className = "fa-solid fa-box";
        icono.setAttribute("aria-hidden","true");
        img.replaceWith(icono);
    }
    DOM.listaProductos?.addEventListener("error",reemplazarImagen,true);
    DOM.contenidoCarrito?.addEventListener("error",reemplazarImagen,true);
    DOM.modalImagen?.addEventListener("error",() => { DOM.modalImagen.hidden = true; });

    DOM.ventanaProducto?.addEventListener("click", (e) => {
        if (e.target === DOM.ventanaProducto) cerrarModalProducto();
    });

    window.addEventListener("storage", (e) => {
        if (e.key !== CONFIG.STORAGE_KEY) return;
        cargarCarrito();
        renderCarrito();
    });
}

/* =====================================================
   14. INIT
===================================================== */
function init() {
    cargarCarrito();
    renderCatalogo(CATALOGO);
    renderCarrito();
    registrarFiltros();
    registrarEventosCatalogo();
    registrarEventosCarrito();
    registrarEventosGenerales();
    cargarCatalogo();
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}