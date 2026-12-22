(function() {
    "use strict";

    // ✅ Verificamos si ya se inicializó para evitar errores de duplicación
    if (window.__carritoJS_loaded) return;
    window.__carritoJS_loaded = true;

    /* =========================================================
       1. CONFIGURACIÓN
    ========================================================= */
    const CONFIG = {
        storageKey: "carrito_margarita_v1",
        clavesAlternativas: ["carrito", "carritoCompras", "cart"],
        idioma: "es-CO",
        moneda: "COP",
        maxCantidad: 999999.999,
        maxLineas: 100,
        imagenDefecto: "/img/Log.png"
    };

    const formatoMoneda = (() => {
        try {
            return new Intl.NumberFormat(CONFIG.idioma, {
                style: "currency",
                currency: CONFIG.moneda,
                maximumFractionDigits: 2
            });
        } catch {
            return { format: (v) => `$ ${Number(v) || 0}` };
        }
    })();

    const formatoFecha = (() => {
        try {
            return new Intl.DateTimeFormat(CONFIG.idioma, {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: "America/Bogota"
            });
        } catch {
            return { format: (d) => new Date(d).toLocaleString() };
        }
    })();

    /* =========================================================
       2. REFERENCIAS DEL DOM
    ========================================================= */
    const $ = (id) => document.getElementById(id);

    const DOM = {
        lista: $("lista-carrito"),
        vacio: $("carrito-vacio"),
        cantidadProductos: $("cantidad-productos"),
        subtotal: $("subtotal-productos"),
        totalArticulos: $("total-articulos"),
        envio: $("costo-envio"),
        total: $("total-carrito"),
        filaAhorro: $("fila-ahorro"),
        ahorroProductos: $("ahorro-productos"),
        avisoMateriales: $("aviso-materiales-carrito"),
        limpiar: $("btn-limpiar"),
        confirmar: $("btn-confirmar"),
        modal: $("modal-pedido"),
        cerrarModal: $("btn-cerrar-modal"),
        formulario: $("formulario-pedido"),
        formConfirmar: $("form-confirmar"),
        nombre: $("nombre-cliente"),
        correo: $("correo-cliente"),
        telefono: $("telefono-cliente"),
        observaciones: $("observaciones"),
        comprobante: $("comprobante"),
        numeroRecibo: $("recibo-numero"),
        fechaRecibo: $("recibo-fecha"),
        clienteRecibo: $("recibo-cliente"),
        correoRecibo: $("recibo-correo"),
        telefonoRecibo: $("recibo-telefono"),
        listaRecibo: $("recibo-lista-productos"),
        subtotalRecibo: $("recibo-subtotal"),
        envioRecibo: $("recibo-envio"),
        totalRecibo: $("recibo-total"),
        reciboFilaAhorro: $("recibo-fila-ahorro"),
        reciboAhorro: $("recibo-ahorro"),
        reciboAvisoMateriales: $("recibo-aviso-materiales"),
        observacionesContenedor: $("recibo-observaciones-contenedor"),
        observacionesRecibo: $("recibo-observaciones"),
        reciboAcciones: $("recibo-acciones"),
        descargarPDF: $("btn-descargar-pdf"),
        enviarCorreo: $("btn-enviar-correo"),
        imprimir: $("btn-imprimir-recibo"),
        volverTienda: $("btn-volver-tienda"),
        cancelarPedido: $("btn-cancelar-pedido"),
        notificacion: $("notificacion-carrito")
    };

    /* =========================================================
       3. ESTADO
    ========================================================= */
    let productos = [];
    let ultimoRecibo = null;
    let procesandoPedido = false;
    let eventosConfigurados = false;
    let catalogoValidado = false, revisionCatalogo = 0, almacenamientoPendiente = false;

    /* =========================================================
       4. UTILIDADES
    ========================================================= */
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

    function escaparHTML(valor) {
        return String(valor ?? "").replace(/[&<>"']/g, (caracter) => {
            const entidades = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
            return entidades[caracter];
        });
    }

    function dinero(valor) {
        if (valor == null || !Number.isFinite(Number(valor))) return "Por confirmar";
        return formatoMoneda.format(Number(valor));
    }
    const red = (n,d) => (n+d/2n)/d;
    function partes(p) {
        if (p.noDisponible || p.bloqueado || !p.unidad || cantidadItem(p.cantidad,p) === null) throw new Error("Artículo o cantidad no disponible.");
        const q = cantidadMil(p.cantidad);
        if (p.requiereCotizacion) return [{cantidad:q,precio_id:null,bruto:null}];
        const unit = decimalExacto(p.precio,2,13);
        const lote = decimalExacto(p.precioMayor,2,13);
        const base = cantidadMil(p.cantidadMayor);
        const unitId = idCatalogo(p.precio_id), loteId = idCatalogo(p.precioMayorId);
        if ((unit !== null && !unitId) || (lote !== null && (!loteId || base === null))) throw new Error("Tarifa inválida.");
        const bloques = lote !== null && base !== null && (unit === null || lote*1000n <= unit*base) ? q/base : 0n;
        const resto = q-bloques*(base ?? 0n);
        const lineas=[];
        if (bloques) lineas.push({cantidad:bloques*base,precio_id:loteId,bruto:bloques*lote});
        if (resto) {
            if (unit === null || !unitId) throw new Error("La cantidad debe corresponder a lotes completos.");
            lineas.push({cantidad:resto,precio_id:unitId,bruto:red(resto*unit,1000n)});
        }
        if (!lineas.length || lineas.some(l=>l.bruto > MAX_CENTAVOS) || lineas.reduce((a,l)=>a+l.bruto,0n)>MAX_CENTAVOS) throw new Error("Importe fuera de rango.");
        return lineas;
    }
    function calcularPrecioItem(p) {
        try {
            if (p.requiereCotizacion) return {valido:true,neto:null,iva:null,total:null,aplicaMayoreo:false,precioUnitarioEfectivo:null,ahorro:0,brutoCentavos:0n,ahorroCentavos:0n};
            const lineas=partes(p), bruto=lineas.reduce((sum,l)=>sum+l.bruto,0n);
            const unit=decimalExacto(p.precio,2,13), q=cantidadMil(p.cantidad);
            const referencia=unit === null ? bruto : red(q*unit,1000n);
            const ahorro=referencia>bruto?referencia-bruto:0n;
            return {valido:true,neto:Number(bruto)/100,iva:null,total:Number(bruto)/100,
                aplicaMayoreo:lineas.some(l=>l.precio_id===p.precioMayorId && p.precioMayorId!=null),
                precioUnitarioEfectivo:Number(bruto)*10/Number(q),ahorro:Number(ahorro)/100,brutoCentavos:bruto,ahorroCentavos:ahorro};
        } catch { return {valido:false,total:null,aplicaMayoreo:false,ahorro:0,brutoCentavos:0n,ahorroCentavos:0n}; }
    }
    function limitesCarrito() {
        let lineas=0, bruto=0n;
        for (const p of productos) {
            if (p.noDisponible || p.bloqueado || !p.unidad) {lineas++;continue;}
            try {
                const ls=partes(p);
                lineas+=ls.length;
                for (const l of ls) bruto+=l.bruto??0n;
            } catch {return false;}
        }
        return lineas<=CONFIG.maxLineas && bruto<=MAX_CENTAVOS;
    }
    function carritoValido() {
        return catalogoValidado && productos.length>0 && limitesCarrito() &&
            !productos.some(p=>p.noDisponible || p.bloqueado || !p.unidad || cantidadItem(p.cantidad,p)===null);
    }

    /* =========================================================
       5. ALMACENAMIENTO
    ========================================================= */
    function leerAlmacenamiento() {
        try {
            const raw=localStorage.getItem(CONFIG.storageKey);
            if (!raw) return [];
            const datos=JSON.parse(raw);
            return Array.isArray(datos)?datos:[];
        } catch { notificar("No se pudo recuperar el carrito guardado.","error"); return []; }
    }
    function guardarAlmacenamiento() {
        try { localStorage.setItem(CONFIG.storageKey,JSON.stringify(productos)); return true; }
        catch { notificar("El navegador no pudo guardar el carrito.","error"); return false; }
    }
    function almacenamientoActual() {
        try {return localStorage.getItem(CONFIG.storageKey);} catch {return undefined;}
    }
    function normalizarProductos(lista) {
        const items=new Map();
        for (const it of lista) {
            const id=idCatalogo(it?.id), cantidad=cantidadMil(it?.cantidad);
            if (!id || cantidad===null) continue;
            const canonica=typeof it.clave==="string" && /^(PRODUCTO|MATERIAL|VARIANTE):[1-9]\d*$/.test(it.clave) && it.clave.split(":")[1]===String(id);
            const clave=canonica?it.clave:`LEGADO:${it.tipo==="material"?"material":"producto"}:${id}`;
            const anterior=items.get(clave), suma=(anterior?cantidadMil(anterior.cantidad):0n)+cantidad;
            if (suma>MAX_MIL) { if(anterior) anterior.cantidadInvalida=true; continue; }
            const unidad=typeof it.unidad==="string"?it.unidad:"";
            items.set(clave,{id,clave,tipo:it.tipo==="material"?"material":"producto",
                nombre:String(it.nombre??"Artículo"),descripcion:String(it.descripcion??""),imagen:imagenCatalogo(it.imagen),unidad,
                noDisponible:true,requiereCotizacion:true,cantidad:Number(suma)/1000,
                cantidadInvalida:Boolean(anterior?.cantidadInvalida || it.cantidadInvalida || (anterior?.unidad && unidad && anterior.unidad!==unidad))});
        }
        return [...items.values()];
    }

    /* =========================================================
       6. CÁLCULOS Y RENDER
    ========================================================= */
    function calcularTotales() {
        let bruto=0n, ahorro=0n, tieneMateriales=false, valorados=0;
        for (const p of productos) {
            if (p.requiereCotizacion || p.noDisponible || p.bloqueado) {tieneMateriales=true;continue;}
            const r=calcularPrecioItem(p);
            if (!r.valido) {tieneMateriales=true;continue;}
            bruto+=r.brutoCentavos; ahorro+=r.ahorroCentavos; valorados++;
        }
        return {subtotal:bruto<=MAX_CENTAVOS?Number(bruto)/100:null,
            ahorroTotal:ahorro<=MAX_CENTAVOS?Number(ahorro)/100:0,tieneMateriales,valorados,impuesto:null};
    }

    function calcularCantidadArticulos() {
        return productos.length;
    }

    function actualizarResumen() {
        const { subtotal, ahorroTotal, valorados } = calcularTotales();
        const cantidad = calcularCantidadArticulos();

        if (DOM.subtotal) DOM.subtotal.textContent = valorados > 0 ? dinero(subtotal) : "Por confirmar";
        if (DOM.totalArticulos) DOM.totalArticulos.textContent = cantidad;
        if ($("iva-carrito")) $("iva-carrito").textContent = "Por confirmar";
        if (DOM.envio) DOM.envio.textContent = "Por confirmar";
        if (DOM.total) DOM.total.textContent = "Por confirmar";

        if (DOM.filaAhorro && DOM.ahorroProductos) {
            if (ahorroTotal > 0) {
                DOM.filaAhorro.hidden = false;
                DOM.filaAhorro.style.display = "flex";
                DOM.ahorroProductos.textContent = `-${dinero(ahorroTotal)}`;
            } else {
                DOM.filaAhorro.hidden = true;
                DOM.filaAhorro.style.display = "none";
            }
        }

        if (DOM.avisoMateriales) {
            DOM.avisoMateriales.style.display = productos.length ? "flex" : "none";
            const aviso=DOM.avisoMateriales.querySelector("span");
            if (aviso) aviso.textContent=!catalogoValidado?"Validando artículos y precios vigentes.":!carritoValido()?"Revisa los artículos no disponibles, cantidades o límites del pedido.":"La empresa confirmará las condiciones comerciales y tributarias antes del pago.";
        }

        if (DOM.cantidadProductos) {
            DOM.cantidadProductos.textContent = `${cantidad} ${cantidad === 1 ? "artículo" : "artículos"} en tu carrito`;
        }

        if (DOM.confirmar) DOM.confirmar.disabled = procesandoPedido || !carritoValido();
        if (DOM.limpiar) DOM.limpiar.disabled = procesandoPedido || productos.length === 0;

        if (DOM.vacio) DOM.vacio.hidden = productos.length > 0;
        if (DOM.lista) DOM.lista.hidden = productos.length === 0;
    }

    function renderizarProductos() {
        if (!DOM.lista) return;

        if (productos.length === 0) {
            DOM.lista.replaceChildren();
            actualizarResumen();
            return;
        }

        DOM.lista.innerHTML = productos.map((p) => {
            const id = escaparHTML(p.clave);
            const nombre = escaparHTML(p.nombre);
            const imagen = escaparHTML(imagenCatalogo(p.imagen) || CONFIG.imagenDefecto);
            const descripcion = escaparHTML(p.descripcion);
            const paso=pasoItem(p), min=Number(paso)/1000, max=Number(MAX_MIL/paso*paso)/1000;
            const noEditable=p.noDisponible || p.bloqueado || !p.unidad || procesandoPedido;
            const cantidad=p.cantidad;
            const r=calcularPrecioItem(p);
            const atributos=noEditable?"disabled":"";
            const quitar=procesandoPedido?"disabled":"";
            const controles=`<div class="control-cantidad">
                <button type="button" aria-label="Disminuir cantidad" data-accion="restar" data-id="${id}" ${noEditable||cantidad<=min?"disabled":""}><i class="fa-solid fa-minus" aria-hidden="true"></i></button>
                <input type="number" inputmode="${permiteDecimal(p.unidad)?"decimal":"numeric"}" min="${min}" step="${min}" aria-label="Cantidad según unidad comercial" max="${max}" value="${cantidad}" data-accion="cantidad" data-id="${id}" ${atributos}>
                <button type="button" aria-label="Aumentar cantidad" data-accion="sumar" data-id="${id}" ${noEditable||cantidad>=max?"disabled":""}><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
            </div>`;
            
            if (p.requiereCotizacion || p.noDisponible || p.bloqueado || !r.valido) {
                return `
                    <article class="producto-carrito" data-id="${id}">
                        <img class="producto-imagen" src="${imagen}" alt="${nombre}" loading="lazy">
                        <div class="producto-datos">
                            <h3>${nombre}</h3>
                            <p class="producto-descripcion">${descripcion} ${escaparHTML(p.unidad||"")}</p>
                            <p class="producto-precio" style="color: var(--azul-medio); font-weight: 700;">
                                <i class="fa-solid fa-file-invoice-dollar" aria-hidden="true"></i> ${p.noDisponible ? "Artículo pendiente de validar" : !r.valido ? "Cantidad o importe inválido" : p.bloqueado ? (p.ivaPendiente ? "IVA pendiente de configuración" : "Compra no disponible") : "Requiere cotización"}
                            </p>
                        </div>
                        <div class="producto-controles">
                            <span class="producto-total" style="color: var(--azul-medio); font-size: 16px;">${p.noDisponible || p.bloqueado || !r.valido ? "No disponible" : "Por cotizar"}</span>
                            ${controles}
                            <button type="button" class="producto-eliminar" data-accion="eliminar" data-id="${id}" ${quitar}><i class="fa-solid fa-trash-can" aria-hidden="true"></i> Eliminar</button>
                        </div>
                    </article>
                `;
            }

            const htmlPrecio = p.precio==null && p.precioMayor!=null
                ? `${dinero(p.precioMayor)} <span>/ lote de ${p.cantidadMayor} ${escaparHTML(p.unidad)}</span>`
                : r.aplicaMayoreo && p.precio != null 
                ? `<span style="text-decoration: line-through; color: #94a3b8; font-size: 11px; margin-right: 6px;">${dinero(p.precio)}</span> 
                   <strong style="color: var(--verde-oscuro);">${dinero(r.precioUnitarioEfectivo)}</strong> <span>/ ${escaparHTML(p.unidad || "unidad")}</span>
                   <br><small style="color: var(--verde-oscuro); font-weight: bold;">¡Descuento por mayoreo aplicado!</small>`
                : `${dinero(r.precioUnitarioEfectivo)} <span>/ ${escaparHTML(p.unidad || "unidad")}</span>`;

            return `
                <article class="producto-carrito" data-id="${id}">
                    <img class="producto-imagen" src="${imagen}" alt="${nombre}" loading="lazy">
                    <div class="producto-datos">
                        <h3>${nombre}</h3>
                        <p class="producto-descripcion">${descripcion} ${escaparHTML(p.unidad||"")}</p>
                        <p class="producto-precio">${htmlPrecio}</p>
                    </div>
                    <div class="producto-controles">
                        <span class="producto-total">${dinero(r.total)} <small>(orientativo)</small></span>
                        ${controles}
                        <button type="button" class="producto-eliminar" data-accion="eliminar" data-id="${id}" ${quitar}><i class="fa-solid fa-trash-can" aria-hidden="true"></i> Eliminar</button>
                    </div>
                </article>
            `;
        }).join("");

        actualizarResumen();
    }

    /* =========================================================
       7. CONTROL DE CANTIDADES Y EVENTOS
    ========================================================= */
    function buscarProducto(id) {
        return productos.find((p) => String(p.clave) === String(id));
    }

    function modificarCantidad(id,cambio) {
        if (procesandoPedido || !DOM.modal.hidden || ![-1,1].includes(cambio)) return;
        const p=buscarProducto(id);
        if (!p || p.noDisponible || p.bloqueado) return;
        const mil=cantidadMil(p.cantidad);
        if(mil===null) return;
        const nueva=mil+BigInt(cambio)*pasoItem(p);
        if(nueva<=0n || nueva>MAX_MIL) return;
        establecerCantidad(id,Number(nueva)/1000);
    }
    function establecerCantidad(id,valor) {
        if (procesandoPedido) return;
        const p=buscarProducto(id);
        if(!p || p.noDisponible || p.bloqueado) return;
        const cantidad=cantidadItem(valor,p), anterior=p.cantidad;
        if(cantidad===null) {notificar("Introduce una cantidad válida según la unidad y el lote.","error");renderizarProductos();return;}
        p.cantidad=cantidad;
        if(!limitesCarrito()) {p.cantidad=anterior;notificar("Cantidad o importe fuera del límite permitido.","error");}
        limpiarCodigoPedido(); guardarAlmacenamiento(); renderizarProductos();
    }

    function eliminarProducto(id) {
        if (procesandoPedido) return;
        productos = productos.filter((p) => String(p.clave) !== String(id));
        limpiarCodigoPedido(); guardarAlmacenamiento();
        renderizarProductos();
    }

    function vaciarCarrito() {
        if (procesandoPedido) return;
        if (productos.length === 0) return;
        if (!confirm("¿Eliminar todos los productos?")) return;
        productos = [];
        limpiarCodigoPedido(); guardarAlmacenamiento();
        renderizarProductos();
    }

    function configurarEventosProductos() {
        if (!DOM.lista) return;
        DOM.lista.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-accion]");
            if (!btn || btn.disabled) return;
            const accion = btn.dataset.accion;
            const id = btn.dataset.id;
            if (accion === "sumar") modificarCantidad(id, 1);
            if (accion === "restar") modificarCantidad(id, -1);
            if (accion === "eliminar") eliminarProducto(id);
        });
        DOM.lista.addEventListener("change", (e) => {
            const input = e.target.closest('input[data-accion="cantidad"]');
            if (input) establecerCantidad(input.dataset.id, input.value);
        });
    }

    /* =========================================================
       8. MODAL Y RECIBO
    ========================================================= */
    function resetearModal() {
        if (DOM.formulario) DOM.formulario.hidden = false;
        if (DOM.comprobante) DOM.comprobante.hidden = true;
        if (DOM.reciboAcciones) DOM.reciboAcciones.hidden = true;
        if (DOM.volverTienda) DOM.volverTienda.hidden = true;
        if (DOM.cancelarPedido) { DOM.cancelarPedido.hidden = true; DOM.cancelarPedido.disabled = false; }
        if (DOM.observacionesContenedor) DOM.observacionesContenedor.hidden = true;
        if (DOM.reciboAvisoMateriales) DOM.reciboAvisoMateriales.style.display = "none";
        DOM.formConfirmar?.reset();
        actualizarDomicilio();
        DOM.listaRecibo?.replaceChildren();
        for(const el of [DOM.numeroRecibo,DOM.fechaRecibo,DOM.clienteRecibo,DOM.correoRecibo,DOM.telefonoRecibo,DOM.observacionesRecibo]) if(el) el.textContent="";
        ultimoRecibo=null;
        limpiarCodigoPedido(); politicaActual=null; generacionPolitica++;
        $("estado-verificacion").textContent="";
        $("enlace-politica").hidden=true; $("enlace-politica").removeAttribute("href");
        $("estado-politica").textContent="Política de tratamiento de datos pendiente de cargar.";
        $("aceptar-politica").disabled=true;
        $("codigo-verificacion").disabled=true;
        $("campo-codigo").hidden=true;
        $("btn-registrar-pedido").disabled = true;
        $("btn-enviar-codigo").disabled = true;
    }

    function abrirModal() {
        if (procesandoPedido || !carritoValido()) return;
        resetearModal();
        origenPedido=document.activeElement;
        DOM.modal.hidden = false;
        document.body.classList.add("modal-carrito-abierto");
        DOM.nombre?.focus();
        cargarPolitica();
    }

    function cerrarModal() {
        if (procesandoPedido) return;
        DOM.modal.hidden = true;
        document.body.classList.remove("modal-carrito-abierto");
        resetearModal();
        origenPedido?.focus();
    }

    function configurarModal() {
        DOM.confirmar?.addEventListener("click", abrirModal);
        DOM.cerrarModal?.addEventListener("click", cerrarModal);
        DOM.limpiar?.addEventListener("click", vaciarCarrito);
        DOM.modal?.addEventListener("click", (e) => { if (e.target === DOM.modal) cerrarModal(); });
        DOM.formConfirmar?.addEventListener("submit", generarReciboDigital);
        $("btn-enviar-codigo").addEventListener("click", enviarCodigoPedido);
        DOM.formConfirmar?.addEventListener("input",e=>{if(e.target.id!=="codigo-verificacion"){limpiarCodigoPedido(); actualizarDomicilio();}});
        DOM.formConfirmar?.addEventListener("change",e=>{if(e.target.id!=="codigo-verificacion"){limpiarCodigoPedido(); actualizarDomicilio();}});
        actualizarDomicilio();
        if (DOM.enviarCorreo) DOM.enviarCorreo.hidden = true;
        DOM.enviarCorreo?.addEventListener("click",()=>notificar("Envío de comprobantes por correo pendiente de integración.","aviso"));
        DOM.descargarPDF?.addEventListener("click", descargarPDF);
        DOM.imprimir?.addEventListener("click", imprimirRecibo);
        DOM.volverTienda?.addEventListener("click", regresarTienda);
        DOM.cancelarPedido?.addEventListener("click", cancelarPedido);
    }

    let politicaActual=null, solicitud=null, intento=null, generacionPolitica=0, temporizadorPedido=null, origenPedido=null;
    let controlesPedido=null;
    const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const NUMERO=/^PM-[A-F0-9]{24}$/;
    function crearUUID() {
        if (!globalThis.crypto?.randomUUID) throw new Error("Se requiere una conexión segura.");
        return crypto.randomUUID();
    }
    function verificarRespuestaOTP(r) {
        if(!UUID.test(r?.solicitudId||"") || !Number.isInteger(r.expiraEnSegundos) || r.expiraEnSegundos<1 || r.expiraEnSegundos>300) throw new Error("No se pudo confirmar la emisión del código.");
        return Date.now()+r.expiraEnSegundos*1000;
    }
    async function api(ruta,datos) {
        const mutacion=["/pedidos","/pedidos/cancelacion"].includes(ruta);
        const error=(mensaje,incierto=false)=>Object.assign(new Error(mensaje),{incierto:mutacion&&incierto});
        const control=new AbortController(), reloj=setTimeout(()=>control.abort(),ruta==="/pedidos/comprobante"?60000:25000);
        try {
            const res=await fetch("/api/tienda"+ruta,{method:datos===undefined?"GET":"POST",
                ...(datos===undefined?{}:{headers:{"Content-Type":"application/json"},body:JSON.stringify(datos)}),
                cache:"no-store",signal:control.signal});
            if(res.ok && ruta==="/pedidos/comprobante" && res.headers.get("content-type")?.includes("application/pdf")) return await res.blob();
            let r;
            try {r=await res.json();} catch {throw error("No se pudo confirmar la respuesta del servidor.",true);}
            if(!res.ok || r?.ok!==true) {
                const msg=typeof r?.mensaje==="string"?r.mensaje:"Operación no disponible.";
                throw error(msg,res.ok || res.status>=500 || /no se pudo confirmar el resultado/i.test(msg));
            }
            return r;
        } catch(e) {
            if(typeof e?.incierto==="boolean") throw e;
            throw error("No fue posible confirmar la respuesta. Comprueba la conexión.",true);
        } finally {clearTimeout(reloj);}
    }
    function actualizarDomicilio() {
        const requerido=$("modalidad-entrega").value==="DOMICILIO";
        $("ciudad-cliente").required=requerido; $("direccion-cliente").required=requerido;
    }
    function limpiarCodigoPedido(mensaje="") {
        solicitud=null; clearTimeout(temporizadorPedido);
        $("codigo-verificacion").value=""; $("codigo-verificacion").disabled=true;
        $("campo-codigo").hidden=true; $("btn-registrar-pedido").disabled=true;
        $("estado-verificacion").textContent=mensaje;
    }
    function bloquearPedido(bloquear) {
        procesandoPedido=bloquear;
        if(bloquear) {
            controlesPedido=[...DOM.formConfirmar.elements,DOM.cerrarModal].filter(Boolean).map(el=>[el,el.disabled]);
            for(const [el] of controlesPedido) el.disabled=true;
        } else {
            for(const [el,estado] of controlesPedido||[]) el.disabled=estado;
            controlesPedido=null;
            $("btn-enviar-codigo").disabled=!politicaActual;
            const vigente=solicitud && solicitud.vence>Date.now();
            if(!vigente && solicitud) limpiarCodigoPedido("Código vencido. Solicita uno nuevo.");
            $("codigo-verificacion").disabled=!vigente;
            $("btn-registrar-pedido").disabled=!vigente;
        }
        actualizarResumen();
    }
    function pedidoActual() {
        if (!politicaActual || !$("aceptar-politica").checked || !carritoValido()) throw new Error("Revisa el catálogo y acepta la política.");
        const d=Object.fromEntries(new FormData(DOM.formConfirmar));
        delete d.codigo;
        for(const k of Object.keys(d)) if(typeof d[k]==="string") d[k]=d[k].trim();
        d.correo=d.correo.toLowerCase();
        if(d.modalidad_entrega==="DOMICILIO" && (!d.ciudad || !d.direccion)) throw new Error("Indica ciudad y dirección.");
        const articulos=[];
        for(const p of productos) for(const l of partes(p)) {
            articulos.push({tipo:p.tipoApi,id:p.id,cantidad:`${l.cantidad/1000n}.${String(l.cantidad%1000n).padStart(3,"0")}`,precio_id:l.precio_id});
        }
        if(!articulos.length || articulos.length>CONFIG.maxLineas) throw new Error("Máximo 100 líneas por pedido.");
        const pedido={...d,articulos,aceptado:true,version_politica:politicaActual.version};
        const clave=JSON.stringify(pedido);
        if(intento?.incierto && intento.clave!==clave) throw new Error("Hay un registro sin confirmar. Mantén los mismos datos y consulta con la empresa antes de crear otro pedido.");
        if(!intento || intento.clave!==clave) intento={clave,id:crearUUID(),incierto:false};
        return {...pedido,idempotencia:intento.id};
    }
    async function cargarPolitica() {
        const generacion=++generacionPolitica;
        try {
            const r=await api("/politica");
            const url=new URL(r.url);
            if(url.protocol!=="https:" || url.username || url.password || typeof r.version!=="string" || !r.version.trim() || r.version.length>50) throw new Error("Política no disponible.");
            if(generacion!==generacionPolitica || DOM.modal.hidden) return;
            politicaActual={version:r.version,url:url.href};
            $("enlace-politica").href=url.href; $("enlace-politica").hidden=false;
            $("aceptar-politica").disabled=false; $("estado-politica").textContent="Política vigente: "+r.version;
            $("btn-enviar-codigo").disabled=false;
        } catch(e) {
            if(generacion===generacionPolitica && !DOM.modal.hidden) $("estado-politica").textContent=e.message;
        }
    }
    async function enviarCodigoPedido() {
        if(procesandoPedido || DOM.modal.hidden) return;
        limpiarCodigoPedido();
        if(!DOM.formConfirmar.reportValidity()) return;
        let pedido;
        try {pedido=pedidoActual();} catch(e) {$("estado-verificacion").textContent=e.message;notificar(e.message,"error");return;}
        bloquearPedido(true);
        try {
            const r=await api("/verificaciones/emitir",{finalidad:"PEDIDO",pedido});
            solicitud={pedido,solicitudId:r.solicitudId,vence:verificarRespuestaOTP(r)};
            $("campo-codigo").hidden=false;
            $("estado-verificacion").textContent="Código enviado. Vigencia: "+r.expiraEnSegundos+" segundos.";
            temporizadorPedido=setTimeout(()=>{if(!procesandoPedido)limpiarCodigoPedido("Código vencido. Solicita uno nuevo.");},r.expiraEnSegundos*1000);
        } catch(e) {limpiarCodigoPedido(e.message);notificar(e.message,"error");}
        finally {bloquearPedido(false);if(solicitud)$("codigo-verificacion").focus(); aplicarAlmacenamientoPendiente();}
    }
    async function generarReciboDigital(e) {
        e.preventDefault();
        if(procesandoPedido || DOM.modal.hidden || !DOM.formConfirmar.reportValidity()) return;
        let pedido,cred;
        try {
            pedido=pedidoActual();
            const codigo=$("codigo-verificacion").value.trim();
            if(!/^\d{6}$/.test(codigo)) throw new Error("Ingresa el código de seis dígitos.");
            if(!solicitud || solicitud.vence<=Date.now() || JSON.stringify(pedido)!==JSON.stringify(solicitud.pedido)) {
                limpiarCodigoPedido("Los datos cambiaron o el código venció. Solicita uno nuevo.");
                throw new Error("Solicita un nuevo código.");
            }
            cred={solicitudId:solicitud.solicitudId,codigo};
        } catch(error) {notificar(error.message,"error");return;}
        const almacenAnterior=almacenamientoActual();
        let confirmado=null;
        bloquearPedido(true);
        try {
            const verificacion=await api("/verificaciones/validar",{finalidad:"PEDIDO",pedido,...cred});
            if(verificacion.verificado!==true) throw new Error("Código no verificado.");
            // Una respuesta incierta conserva la misma clave de idempotencia en memoria.
            const r=await api("/pedidos",{pedido,...cred});
            if(!NUMERO.test(r?.pedido?.numero||"") || typeof r.pedido.estado!=="string") throw Object.assign(new Error("No se pudo confirmar el resultado del registro."),{incierto:true});
            confirmado=r.pedido.numero;
            intento=null;
            ultimoRecibo={...r.pedido,fecha:new Date(),cliente:pedido.nombre,correo:pedido.correo,telefono:pedido.telefono,observaciones:pedido.observaciones,ahorro:0,tieneMateriales:r.pedido.total==null||r.pedido.requiere_revision===true,productos:[],materiales:[]};
            limpiarCodigoPedido();
            DOM.formConfirmar.reset();
            let guardado=true;
            if(almacenAnterior!==undefined && almacenamientoActual()===almacenAnterior) {productos=[];guardado=guardarAlmacenamiento();}
            else {almacenamientoPendiente=true;}
            mostrarDatosRecibo(ultimoRecibo);
            const fila=DOM.listaRecibo.insertRow(), celda=fila.insertCell();
            celda.colSpan=4; celda.textContent="Consulta los artículos registrados en el comprobante PDF. Los importes pendientes requieren revisión.";
            $("recibo-estado").textContent=r.pedido.estado.replace(/_/g," ");
            DOM.formulario.hidden=true; DOM.comprobante.hidden=false; DOM.reciboAcciones.hidden=false;
            DOM.volverTienda.hidden=false; DOM.cancelarPedido.hidden=false;
            renderizarProductos();
            $("recibo-titulo")?.focus();
            notificar(guardado?"Solicitud registrada correctamente.":"Solicitud registrada; no se pudo vaciar el carrito guardado.","exito");
        } catch(error) {
            if(confirmado) {
                politicaActual=null;
                limpiarCodigoPedido("Pedido registrado: "+confirmado+". Consulta el estado desde Gestión de pedidos.");
                notificar("Pedido registrado: "+confirmado+". No debes repetir la solicitud.","aviso");
                return;
            }
            if(error.incierto && intento) intento.incierto=true;
            limpiarCodigoPedido(error.incierto?"Resultado sin confirmar. Conserva esta página y solicita otro código con los mismos datos. No crees una solicitud diferente.":error.message+" Solicita un nuevo código.");
            notificar(error.incierto?"No se confirmó el resultado. No repitas con otros datos.":error.message,"error");
        } finally {bloquearPedido(false);aplicarAlmacenamientoPendiente();}
    }

    function mostrarDatosRecibo(r) {
        DOM.numeroRecibo.textContent = r.numero;
        DOM.fechaRecibo.textContent = formatoFecha.format(new Date(r.fecha));
        DOM.clienteRecibo.textContent = r.cliente;
        DOM.correoRecibo.textContent = r.correo;
        if (DOM.telefonoRecibo) DOM.telefonoRecibo.textContent = r.telefono;
        
        if (DOM.reciboFilaAhorro && DOM.reciboAhorro) {
            if (r.ahorro > 0) { DOM.reciboFilaAhorro.style.display = "flex"; DOM.reciboAhorro.textContent = `-${dinero(r.ahorro)}`; }
            else { DOM.reciboFilaAhorro.style.display = "none"; }
        }

        if (DOM.reciboAvisoMateriales) DOM.reciboAvisoMateriales.style.display = r.tieneMateriales ? "flex" : "none";

        const pendiente = r.total == null || r.requiere_revision === true;
        DOM.subtotalRecibo.textContent = pendiente || r.subtotal == null ? "Por confirmar" : dinero(r.subtotal);
        if ($("recibo-iva")) $("recibo-iva").textContent = pendiente || r.impuesto == null ? "Por confirmar" : dinero(r.impuesto);
        DOM.totalRecibo.textContent = pendiente ? "Por confirmar" : dinero(r.total);
        DOM.envioRecibo.textContent = "Por confirmar";

        let htmlFilas = "";
        r.productos.forEach((p) => {
            htmlFilas += `
                <tr>
                    <td>${escaparHTML(p.nombre)} ${p.tieneDescuento ? '<br><small style="color: var(--verde-oscuro);">(Precio mayoreo)</small>' : ''}</td>
                    <td>${p.cantidad}</td><td>${dinero(p.precio)}</td><td>${dinero(p.total)}</td>
                </tr>`;
        });

        r.materiales.forEach((m) => {
            htmlFilas += `
                <tr>
                    <td>${escaparHTML(m.nombre)} <br><small style="color: var(--azul-medio); font-weight: 700;"><i class="fa-solid fa-file-invoice-dollar" aria-hidden="true"></i> Requiere cotización</small></td>
                    <td>${m.cantidad}</td><td style="color: var(--azul-medio); font-weight: 600;">Por cotizar</td><td style="color: var(--azul-medio); font-weight: 600;">Por cotizar</td>
                </tr>`;
        });

        DOM.listaRecibo.innerHTML = htmlFilas;

        DOM.observacionesContenedor.hidden=true; DOM.observacionesRecibo.textContent="";
        if (r.observaciones) {
            DOM.observacionesContenedor.hidden = false;
            DOM.observacionesRecibo.textContent = r.observaciones;
        }
    }

    /* =========================================================
       9. PDF, IMPRIMIR, CANCELAR
    ========================================================= */
    async function verificarOperacion(datos) {
        const r=await api('/verificaciones/emitir',datos);
        const vence=verificarRespuestaOTP(r);
        const codigo=prompt('Ingresa el código de seis dígitos enviado a tu correo:');
        if (codigo===null) return null;
        if (!/^\d{6}$/.test(codigo.trim()) || vence<=Date.now()) throw new Error('Código inválido o vencido.');
        const cred={solicitudId:r.solicitudId,codigo:codigo.trim()};
        const verificacion=await api('/verificaciones/validar',{...datos,...cred});
        if(verificacion.verificado!==true) throw new Error('Código no verificado.');
        return {...datos,...cred};
    }
    async function descargarPDF() {
        if (!ultimoRecibo || procesandoPedido) return;
        procesandoPedido=true;
        try {
            const d=await verificarOperacion({finalidad:'CONSULTA_PEDIDO',numero:ultimoRecibo.numero,correo:ultimoRecibo.correo});
            if (!d) return;
            const blob=await api('/pedidos/comprobante',d);
            if(!(blob instanceof Blob)||blob.type!=='application/pdf'||!blob.size) throw new Error('No se recibió un comprobante válido.');
            const url=URL.createObjectURL(blob), a=document.createElement('a');
            a.href=url; a.download='Pedido_'+ultimoRecibo.numero+'.pdf'; document.body.append(a); a.click(); a.remove();
            setTimeout(()=>URL.revokeObjectURL(url),30000);
        } catch(e) { notificar(e.message,'error'); } finally { procesandoPedido=false; aplicarAlmacenamientoPendiente(); }
    }

    function imprimirRecibo() {
        if (!ultimoRecibo || !DOM.comprobante || DOM.comprobante.hidden || procesandoPedido) return;
        const ventana=window.open("","_blank");
        if(!ventana) return notificar("Permite las ventanas emergentes para imprimir.","aviso");
        try {
            ventana.opener=null;
            const doc=ventana.document;
            doc.title="Comprobante de pedido";
            const estilo=doc.createElement("style");
            estilo.textContent="body{font-family:sans-serif;padding:20px;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;margin-top:20px}th,td{border:1px solid #ccc;padding:8px;text-align:left}[hidden]{display:none!important}";
            doc.head.append(estilo);
            doc.body.replaceChildren(doc.importNode(DOM.comprobante,true));
            ventana.focus(); ventana.print();
        } catch {ventana.close();notificar("No fue posible imprimir el comprobante.","error");}
    }

    // Gestión independiente de pedidos: las credenciales solo viven en memoria.
    let gestionSolicitud=null, gestionIntento=null, gestionOcupada=false, gestionOrigen=null, gestionTemporizador=null, gestionDesdeRecibo=false;
    function limpiarCodigoGestion(mensaje='') {
        gestionSolicitud=null; clearTimeout(gestionTemporizador);
        $('gestion-codigo').value=''; $('gestion-codigo').disabled=true;
        $('gestion-campo-codigo').hidden=true; $('btn-gestion-ejecutar').disabled=true;
        $('gestion-estado-verificacion').textContent=mensaje;
    }
    function actualizarOperacionGestion() {
        const cancelar=$('gestion-operacion').value==='CANCELACION';
        $('gestion-datos-cancelacion').hidden=!cancelar;
        $('gestion-datos-cancelacion').disabled=!cancelar;
        $('gestion-observaciones').required=cancelar && $('gestion-motivo').value==='Otro';
        $('btn-gestion-ejecutar').textContent=cancelar?'Confirmar cancelación':'Consultar pedido';
    }
    function abrirGestion(desdeRecibo=false) {
        if(procesandoPedido || gestionOcupada) return;
        gestionOrigen=document.activeElement; gestionDesdeRecibo=Boolean(desdeRecibo&&ultimoRecibo);
        $('form-gestionar-pedido').reset(); limpiarCodigoGestion();
        $('form-gestionar-pedido').hidden=false; $('gestion-resultado').hidden=true;
        if(desdeRecibo && ultimoRecibo){
            $('gestion-numero').value=ultimoRecibo.numero;
            $('gestion-correo').value=ultimoRecibo.correo;
            $('gestion-operacion').value='CONSULTA_PEDIDO';
        }
        actualizarOperacionGestion();
        $('btn-gestion-enviar-codigo').disabled=false;
        DOM.modal.hidden=true;
        $('modal-gestionar-pedido').hidden=false;
        document.body.classList.add('modal-carrito-abierto'); $('gestion-numero').focus();
    }
    function cerrarGestion(){
        if(gestionOcupada) return;
        limpiarCodigoGestion(); $('form-gestionar-pedido').reset();
        $('modal-gestionar-pedido').hidden=true;
        if(gestionDesdeRecibo && ultimoRecibo){DOM.modal.hidden=false;}
        else document.body.classList.remove('modal-carrito-abierto');
        gestionOrigen?.focus();
    }
    function datosGestion(){
        const numero=$('gestion-numero').value.trim().toUpperCase(), correo=$('gestion-correo').value.trim().toLowerCase();
        const finalidad=$('gestion-operacion').value;
        if(!NUMERO.test(numero) || !['CONSULTA_PEDIDO','CANCELACION'].includes(finalidad)) throw new Error('Número u operación inválidos.');
        const datos={numero,correo,finalidad};
        if(finalidad==='CANCELACION'){
            const motivo=$('gestion-motivo').value, obs=$('gestion-observaciones').value.trim();
            if(!motivo || (motivo==='Otro'&&!obs) || !$('gestion-confirmar-cancelacion').checked) throw new Error('Completa y confirma el motivo.');
            datos.motivo=motivo+(obs?': '+obs:'');
            if(datos.motivo.length>1000) throw new Error('Motivo demasiado extenso.');
            const clave=JSON.stringify(datos);
            if(gestionIntento?.incierto && gestionIntento.clave!==clave) throw new Error('Hay una cancelación sin confirmar. Consulta su estado antes de generar otra.');
            if(!gestionIntento || gestionIntento.clave!==clave) gestionIntento={clave,id:crearUUID()};
            datos.idempotencia=gestionIntento.id;
        }
        return datos;
    }
    function bloquearGestion(bloquear){
        gestionOcupada=bloquear;
        for(const id of ['gestion-numero','gestion-correo','gestion-operacion','gestion-motivo','gestion-observaciones','gestion-confirmar-cancelacion','btn-cerrar-gestion','btn-gestion-enviar-codigo']) $(id).disabled=bloquear;
        $('gestion-codigo').disabled=bloquear||!gestionSolicitud;
        $('btn-gestion-ejecutar').disabled=bloquear||!gestionSolicitud;
    }
    async function enviarCodigoGestion(){
        if(gestionOcupada) return;
        $('gestion-numero').value=$('gestion-numero').value.trim().toUpperCase();
        limpiarCodigoGestion();
        if(!$('form-gestionar-pedido').reportValidity()) return;
        bloquearGestion(true);
        try{
            const datos=datosGestion(), r=await api('/verificaciones/emitir',datos);
            gestionSolicitud={datos,solicitudId:r.solicitudId,vence:verificarRespuestaOTP(r)};
            $('gestion-campo-codigo').hidden=false;
            $('gestion-estado-verificacion').textContent='Si los datos coinciden, recibirás un código en tu correo. Vigencia: '+r.expiraEnSegundos+' segundos.';
            gestionTemporizador=setTimeout(()=>{if(!gestionOcupada) limpiarCodigoGestion('Código vencido. Solicita uno nuevo.');},Math.max(0,Number(r.expiraEnSegundos))*1000);
        }catch(e){$('gestion-estado-verificacion').textContent=e.message;}
        finally{bloquearGestion(false); if(gestionSolicitud) $('gestion-codigo').focus();}
    }
    async function ejecutarGestion(e){
        e.preventDefault(); if(gestionOcupada||!gestionSolicitud) return;
        if(gestionSolicitud.vence<=Date.now()){limpiarCodigoGestion('Código vencido. Solicita uno nuevo.');return;}
        if(!$('form-gestionar-pedido').reportValidity()) return;
        const codigo=$('gestion-codigo').value.trim();
        if(!/^\d{6}$/.test(codigo)) return;
        bloquearGestion(true);
        try{
            const datos=datosGestion();
            if(JSON.stringify(datos)!==JSON.stringify(gestionSolicitud.datos)) throw new Error('Los datos cambiaron. Solicita otro código.');
            const cred={...datos,solicitudId:gestionSolicitud.solicitudId,codigo};
            const verificacion=await api('/verificaciones/validar',cred);
            if(verificacion.verificado!==true) throw new Error('Código no verificado.');
            const cancelar=datos.finalidad==='CANCELACION';
            const r=await api(cancelar?'/pedidos/cancelacion':'/pedidos/consultar',cred);
            const estado=cancelar?r.cancelacion?.estadoPedido:r.pedido?.estado;
            if(typeof estado!=='string'||(!cancelar&&r.pedido.numero!==datos.numero)) throw Object.assign(new Error('No se confirmó el resultado.'),{incierto:cancelar});
            const cancelacion=r.cancelacion?.estado;
            $('gestion-resultado-numero').textContent=datos.numero;
            $('gestion-resultado-estado').textContent=String(estado).replace(/_/g,' ');
            $('gestion-resultado-cancelacion-fila').hidden=!cancelacion;
            $('gestion-resultado-cancelacion').textContent=cancelacion||'';
            let mensaje=cancelacion==='APROBADA'&&estado==='CANCELADO'?'Pedido cancelado. No implica un reembolso automático.':cancelacion==='SOLICITADA'?'Solicitud pendiente de revisión administrativa.':cancelacion==='RECHAZADA'?'La solicitud de cancelación fue rechazada.': 'Estado actual del pedido consultado.';
            if(cancelar&&r.notificacion==='NO_CONFIRMADA') mensaje+=' No se pudo confirmar el envío del correo; el resultado registrado sigue vigente.';
            $('gestion-resultado-mensaje').textContent=mensaje;
            if(ultimoRecibo?.numero===datos.numero && ultimoRecibo.correo.trim().toLowerCase()===datos.correo){
                ultimoRecibo.estado=estado; $('recibo-estado').textContent=String(estado).replace(/_/g,' ');
                DOM.cancelarPedido.disabled=false;
            }
            limpiarCodigoGestion(); if(cancelar)gestionIntento=null;
            $('form-gestionar-pedido').hidden=true; $('gestion-resultado').hidden=false;
            $('btn-gestion-nueva').disabled=false; $('gestion-resultado-titulo').focus();
        }catch(e){if(e.incierto&&gestionIntento)gestionIntento.incierto=true; limpiarCodigoGestion(e.message+' Solicita un nuevo código con los mismos datos si deseas continuar.');}
        finally{bloquearGestion(false);if(gestionSolicitud&&gestionSolicitud.vence<=Date.now())limpiarCodigoGestion('Código vencido. Solicita uno nuevo.');}
    }
    function configurarGestion(){
        if(!$('modal-gestionar-pedido')) return;
        $('btn-gestionar-pedido').disabled=false;
        $('btn-gestionar-pedido').addEventListener('click',()=>abrirGestion());
        $('btn-cerrar-gestion').addEventListener('click',cerrarGestion);
        $('btn-gestion-enviar-codigo').addEventListener('click',enviarCodigoGestion);
        $('form-gestionar-pedido').addEventListener('submit',ejecutarGestion);
        $('btn-gestion-nueva').addEventListener('click',()=>{ $('form-gestionar-pedido').hidden=false; $('gestion-resultado').hidden=true; limpiarCodigoGestion(); $('gestion-numero').focus(); });
        $('form-gestionar-pedido').addEventListener('input',e=>{if(e.target.id!=='gestion-codigo'){limpiarCodigoGestion(); actualizarOperacionGestion();}});
        $('form-gestionar-pedido').addEventListener('change',e=>{if(e.target.id!=='gestion-codigo'){limpiarCodigoGestion(); actualizarOperacionGestion();}});
        $('modal-gestionar-pedido').addEventListener('click',e=>{if(e.target===$('modal-gestionar-pedido')) cerrarGestion();});

        if(new URLSearchParams(location.search).get('gestionar')==='1') abrirGestion();
    }
    function cancelarPedido(){abrirGestion(true);}
    function gestionarFoco(e) {
        const abierto=!$("modal-gestionar-pedido").hidden?$("modal-gestionar-pedido"):!DOM.modal.hidden?DOM.modal:null;
        if(!abierto) return;
        if(e.key==="Escape") {e.preventDefault();if(abierto===DOM.modal)cerrarModal();else cerrarGestion();return;}
        if(e.key!=="Tab") return;
        const focos=[...abierto.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(el=>!el.disabled&&!el.closest("[hidden]")&&el.getClientRects().length);
        if(!focos.length){e.preventDefault();abierto.focus();return;}
        if(!abierto.contains(document.activeElement)||document.activeElement===abierto||(e.shiftKey&&document.activeElement===focos[0])||(!e.shiftKey&&document.activeElement===focos.at(-1))){
            e.preventDefault();(e.shiftKey?focos.at(-1):focos[0]).focus();
        }
    }

    function regresarTienda() {
        window.location.href = "/tienda";
    }

    function notificar(mensaje, tipo = "exito") {
        if (!DOM.notificacion) return;
        DOM.notificacion.textContent = mensaje;
        DOM.notificacion.style.background = tipo === "error" ? "#c62828" : "#0f9d63";
        DOM.notificacion.style.display = "block";
        if (DOM.notificacion._t) clearTimeout(DOM.notificacion._t);
        DOM.notificacion._t = setTimeout(() => { DOM.notificacion.style.display = "none"; }, 4000);
    }

    /* =========================================================
       10. INICIALIZACIÓN
    ========================================================= */
    async function validarCatalogo() {
        const revision=++revisionCatalogo;
        catalogoValidado=false;
        if(!productos.length){catalogoValidado=true;actualizarResumen();return;}
        try {
            const catalogo=new Map();
            for(const tipo of ["productos","materiales"]) {
                for(let pagina=1;pagina<=10000;pagina++) {
                    const d=await api(`/${tipo}?pagina=${pagina}&limite=100`);
                    if(!Array.isArray(d.articulos)||d.articulos.length>100||!Number.isSafeInteger(d.paginas)||d.paginas<0||d.paginas>10000||d.pagina!==pagina||(d.paginas===0&&d.articulos.length)) throw new Error("Catálogo no disponible.");
                    if(revision!==revisionCatalogo) return;
                    for(const a of d.articulos) for(const p of [adaptarArticulo(a),...(Array.isArray(a?.variantes)?a.variantes.map(v=>adaptarArticulo(a,v)):[])]) {
                        if(catalogo.has(p.clave)) throw new Error("Catálogo inconsistente.");
                        catalogo.set(p.clave,p);
                    }
                    if(pagina>=d.paginas)break;
                    if(pagina===10000)throw new Error("Límite de catálogo.");
                }
            }
            if(revision!==revisionCatalogo) return;
            productos=productos.map(p=>{
                const actual=catalogo.get(p.clave);
                return actual&&!p.cantidadInvalida&&(!p.unidad||p.unidad===actual.unidad)&&cantidadItem(p.cantidad,actual)!==null
                    ? {...actual,cantidad:p.cantidad,noDisponible:false}:{...p,noDisponible:true};
            });
            catalogoValidado=true;
        } catch {
            if(revision!==revisionCatalogo)return;
            catalogoValidado=false;
            notificar("No se pudo validar el catálogo. Recarga la página.","error");
        }
        renderizarProductos();
    }
    function aplicarAlmacenamientoPendiente() {
        if(procesandoPedido || !almacenamientoPendiente)return;
        almacenamientoPendiente=false; limpiarCodigoPedido("El carrito cambió. Solicita un nuevo código.");
        productos=normalizarProductos(leerAlmacenamiento());catalogoValidado=false;renderizarProductos();validarCatalogo();
    }

    function iniciarCarrito() {
        if (eventosConfigurados) return;
        eventosConfigurados = true;

        productos = normalizarProductos(leerAlmacenamiento());
        renderizarProductos();
        configurarEventosProductos();
        configurarModal();
        configurarGestion();
        validarCatalogo();
        document.addEventListener("keydown",gestionarFoco);
        window.addEventListener("storage",e=>{
            if(e.key!==CONFIG.storageKey && e.key!==null)return;
            almacenamientoPendiente=true;
            aplicarAlmacenamientoPendiente();
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", iniciarCarrito, { once: true });
    } else {
        iniciarCarrito();
    }
})();