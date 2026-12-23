'use strict';

(() => {
    const API = window.ComercialAPI;
    const UI = window.ComercialUI;
    const U = window.ComercialUtils;

    const $ = id => document.getElementById(id);

    const MODULOS = Object.freeze({
        PANEL: '/comercial',
        CATALOGO: '/comercial-catalogo',
        VENTAS: '/comercial-ventas',
        INVENTARIOS: '/comercial-inventario',
        CLIENTES: '/comercial-clientes',
        SERVICIO: '/comercial-servicio-cliente',
        ADMINISTRACION: '/comercial-administracion'
    });

    const AREAS = Object.freeze([
        [MODULOS.CATALOGO, 'Catálogo', 'catalogo', 'fa-boxes-stacked',
            'Productos, materiales, categorías y precios'],
        [MODULOS.VENTAS, 'Ventas', 'ventas', 'fa-cart-shopping',
            'Pedidos, cotizaciones, pagos y entregas'],
        [MODULOS.INVENTARIOS, 'Inventarios', 'inventarios', 'fa-warehouse',
            'Existencias, reservas y movimientos'],
        [MODULOS.CLIENTES, 'Clientes', 'clientes', 'fa-users',
            'Información comercial y condiciones tributarias'],
        [MODULOS.SERVICIO, 'Servicio al cliente', 'servicio', 'fa-headset',
            'Cancelaciones, devoluciones y reembolsos'],
        [MODULOS.ADMINISTRACION, 'Administración', 'administracion', 'fa-gear',
            'Configuración, auditoría e historial']
    ]);

    const elementos = {
        mensaje: $('panelMensaje'),
        actualizar: $('panelActualizar'),
        fecha: $('panelFecha'),
        indicadores: $('panelIndicadores'),
        indicadoresLista: $('panelIndicadoresLista'),
        accesos: $('panelAccesos'),
        accesosLista: $('panelAccesosLista'),
        alertas: $('panelAlertas'),
        alertasLista: $('panelAlertasLista'),
        seguimiento: $('panelSeguimiento'),
        resultados: $('panelResultados'),
        reportes: $('panelReportes'),
        formulario: $('panelReporteFormulario'),
        desde: $('panelReporteDesde'),
        hasta: $('panelReporteHasta'),
        sede: $('panelReporteSede'),
        sedes: $('panelSedes'),
        consultar: $('panelReporteConsultar'),
        limpiar: $('panelReporteLimpiar'),
        excel: $('panelReporteExcel'),
        pdf: $('panelReportePDF'),
        reporteMensaje: $('panelReporteMensaje'),
        reportePeriodo: $('panelReportePeriodo'),
        reporteResultados: $('panelReporteResultados'),
        reporteNotas: $('panelReporteNotas'),
        graficas: $('panelGraficas')
    };

    const E = elementos;

    function informarComponentesIncompletos() {
        console.error('[Comercial] Componentes del panel incompletos.');
        if (E.mensaje) {
            E.mensaje.textContent = 'No fue posible cargar el panel. Recarga la página.';
            E.mensaje.hidden = false;
            E.mensaje.setAttribute('role', 'alert');
        }
    }

    if (!API || !UI || !U ||
        ![API.get, API.descargar, UI.mensaje, UI.limpiarMensaje, UI.tabla,
            U.fecha, U.hoy, U.formatoFecha, U.formatoFechaHora].every(fn => typeof fn === 'function') ||
        Object.values(E).some(el => !el)) {
        informarComponentesIncompletos();
        return;
    }

    // =====================================================
    // ESTADO Y CONTROL DE SOLICITUDES
    // =====================================================

    let permitidas = new Set();

    let controlPanel = null;
    let controlReporte = null;
    let controlExportacion = null;

    let secuenciaPanel = 0;
    let secuenciaReporte = 0;
    let secuenciaExportacion = 0;

    let ocupadoPanel = false;
    let ocupadoReporte = false;
    let ocupadoExportacion = false;

    let filtrosConfirmados = null;

    // =====================================================
    // UTILIDADES DE PRESENTACIÓN
    // =====================================================

    function crearElemento(etiqueta, clase, texto) {
        const el = document.createElement(etiqueta);

        if (clase) el.className = clase;
        if (texto !== undefined) el.textContent = String(texto);

        return el;
    }

    function icono(clase) {
        const i = crearElemento('i', `fa-solid ${clase}`);
        i.setAttribute('aria-hidden', 'true');
        return i;
    }

    function decimal(valor, escala = 0) {
        if (valor == null) return '—';

        if (!['string', 'number', 'bigint'].includes(typeof valor)) {
            throw new Error('Valor numérico inválido.');
        }

        if (
            typeof valor === 'number' &&
            !Number.isSafeInteger(valor)
        ) {
            throw new Error('Decimal sin precisión garantizada.');
        }

        const texto = String(valor);

        if (!/^-?\d+(\.\d+)?$/.test(texto)) {
            throw new Error('Valor numérico inválido.');
        }

        const [entero, fraccion = ''] = texto.split('.');

        if (
            fraccion.length > escala &&
            /[1-9]/.test(fraccion.slice(escala))
        ) {
            throw new Error('Escala decimal inesperada.');
        }

        const base = entero.replace(
            /\B(?=(\d{3})+(?!\d))/g,
            '.'
        );

        return base + (
            escala
                ? ',' + fraccion.slice(0, escala).padEnd(escala, '0')
                : ''
        );
    }

    function unidadesExactas(valor, escala = 0) {
        if (!['string', 'number', 'bigint'].includes(typeof valor)) {
            throw new Error('Cantidad inválida.');
        }
        if (
            typeof valor === 'number' &&
            !Number.isSafeInteger(valor)
        ) {
            throw new Error('Precisión numérica inválida.');
        }

        const texto = String(valor);

        if (!/^\d+(?:\.\d+)?$/.test(texto)) {
            throw new Error('Cantidad inválida.');
        }

        const [entero, fraccion = ''] = texto.split('.');

        if (
            fraccion.length > escala &&
            /[1-9]/.test(fraccion.slice(escala))
        ) {
            throw new Error('Escala decimal inválida.');
        }

        return BigInt(
            entero + fraccion.slice(0, escala).padEnd(escala, '0')
        );
    }

    function sumar(filas, campo = 'cantidad', condicion = () => true) {
        return filas
            .filter(condicion)
            .reduce(
                (total, fila) =>
                    total + unidadesExactas(fila[campo]),
                0n
            );
    }

    const n = campo => fila => decimal(fila[campo], 0);
    const q = campo => fila => decimal(fila[campo], 3);
    const m = campo => fila => decimal(fila[campo], 2);

    const si = campo => fila => {
        if ([1, '1', true].includes(fila[campo])) return 'Sí';
        if ([0, '0', false].includes(fila[campo])) return 'No';
        return '—';
    };

    function humanizar(valor) {
        if (valor == null) return '—';

        const texto = String(valor)
            .toLowerCase()
            .replace(/_/g, ' ');

        return texto.charAt(0).toUpperCase() + texto.slice(1);
    }

    function fechaHora(valor) {
        if (valor == null) return '—';

        const texto = String(valor);

        // Las fechas ISO con zona se convierten a hora de Colombia.
        try {
            return U.formatoFechaHora(texto);
        } catch {
            // Las fechas SQL sin zona se muestran sin reinterpretarlas.
            const sql = texto.match(
                /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}:\d{2})$/
            );

            if (sql) {
                return `${sql[3]}/${sql[2]}/${sql[1]} ${sql[4]} (hora BD)`;
            }

            return texto;
        }
    }

    function fechaCorta(valor) {
        if (!valor) return 'Sin límite';

        try {
            return U.formatoFecha(valor);
        } catch {
            return String(valor);
        }
    }

    function errorVisible(error, alternativo) {
        if (
            API.ErrorAPI &&
            error instanceof API.ErrorAPI
        ) {
            return error.message;
        }

        return alternativo;
    }

    function accesoDenegado(error) {
        return error?.status === 401 || error?.status === 403;
    }

    function leerFilas(datos, clave) {
        const filas = datos[clave];

        if (!Array.isArray(filas)) {
            throw new Error(`Indicador incompleto: ${clave}`);
        }

        return filas;
    }

    // =====================================================
    // ACCESOS A LOS MÓDULOS
    // =====================================================

    function construirAreas() {
        const fragmento = document.createDocumentFragment();

        for (const [ruta, nombre, clave, clase, descripcion] of AREAS) {
            if (!permitidas.has(ruta)) continue;

            const tarjeta = crearElemento(
                'a',
                `panel-area panel-area-${clave}`
            );

            tarjeta.href = ruta;

            const cabecera = crearElemento(
                'h3',
                'panel-area-cabecera'
            );

            cabecera.append(
                icono(clase),
                document.createTextNode(nombre),
                icono('fa-chevron-right')
            );

            tarjeta.append(
                cabecera,
                crearElemento(
                    'p',
                    'panel-area-descripcion',
                    descripcion
                )
            );

            fragmento.append(tarjeta);
        }

        E.accesosLista.replaceChildren(fragmento);
        E.accesos.hidden = !E.accesosLista.childElementCount;
    }

    // =====================================================
    // TARJETAS DE INDICADORES
    // =====================================================

    function tarjetaIndicador(
        clave, ruta, nombre, valor, clase, descripcion = ''
    ) {
        const tarjeta = crearElemento(
            'a',
            `panel-indicador panel-indicador-${clave}`
        );

        tarjeta.href = ruta;

        tarjeta.append(
            icono(clase),
            crearElemento(
                'span',
                'panel-indicador-etiqueta',
                nombre
            ),
            crearElemento(
                'strong',
                'panel-indicador-valor',
                decimal(valor)
            )
        );

        if (descripcion) {
            tarjeta.append(
                crearElemento(
                    'small',
                    'panel-indicador-descripcion',
                    descripcion
                )
            );
        }

        return tarjeta;
    }

    function construirIndicadores(datos) {
        const fragmento = document.createDocumentFragment();

        const configuracion = [
            ['productos', MODULOS.CATALOGO,
                'Productos', 'fa-box'],
            ['materiales', MODULOS.CATALOGO,
                'Materiales', 'fa-recycle'],
            ['pedidos', MODULOS.VENTAS,
                'Pedidos registrados', 'fa-cart-shopping'],
            ['cotizaciones', MODULOS.VENTAS,
                'Cotizaciones', 'fa-file-invoice'],
            ['clientes', MODULOS.CLIENTES,
                'Clientes registrados', 'fa-users'],
            ['pagos', MODULOS.VENTAS,
                'Pagos registrados', 'fa-wallet'],
            ['inventario', MODULOS.INVENTARIOS,
                'Registros de inventario', 'fa-warehouse'],
            ['cancelaciones', MODULOS.SERVICIO,
                'Cancelaciones', 'fa-ban'],
            ['devoluciones', MODULOS.SERVICIO,
                'Devoluciones y reembolsos', 'fa-rotate-left']
        ];

        for (const [clave, ruta, nombre, clase] of configuracion) {
            if (!permitidas.has(ruta)) continue;

            const filas = leerFilas(datos, clave);
            let descripcion = '';

            if (['productos', 'materiales'].includes(clave)) {
                const visibles = sumar(
                    filas,
                    'cantidad',
                    fila =>
                        Number(fila.activo) === 1 &&
                        Number(fila.visible) === 1
                );

                descripcion = `${decimal(visibles)} activos y visibles`;
            }

            if (clave === 'clientes') {
                const activos = sumar(
                    filas,
                    'cantidad',
                    fila => Number(fila.activo) === 1
                );

                descripcion = `${decimal(activos)} activos`;
            }

            if (clave === 'pagos') {
                const verificados = sumar(
                    filas,
                    'cantidad',
                    fila => fila.estado === 'VERIFICADO'
                );

                descripcion = `${decimal(verificados)} verificados`;
            }

            fragmento.append(
                tarjetaIndicador(
                    clave,
                    ruta,
                    nombre,
                    sumar(filas),
                    clase,
                    descripcion
                )
            );
        }

        E.indicadoresLista.replaceChildren(fragmento);
        E.indicadores.hidden = !E.indicadoresLista.childElementCount;
    }

    // =====================================================
    // ALERTAS OPERATIVAS
    // =====================================================

    function tarjetaAlerta(ruta, nombre, cantidad, clase, iconoClase) {
        const a = crearElemento(
            'a',
            `panel-alerta panel-alerta-${clase}`
        );

        a.href = ruta;

        a.append(
            icono(iconoClase),
            crearElemento('span', 'panel-alerta-texto', nombre),
            crearElemento(
                'strong',
                'panel-alerta-cantidad',
                decimal(cantidad)
            )
        );

        return a;
    }

    function construirAlertas(datos) {
        const fragmento = document.createDocumentFragment();

        if (permitidas.has(MODULOS.VENTAS)) {
            const pedidos = sumar(
                leerFilas(datos, 'pedidos'),
                'cantidad',
                fila => [
                    'PENDIENTE',
                    'EN_COTIZACION',
                    'COTIZADO'
                ].includes(fila.estado)
            );

            const pagos = sumar(
                leerFilas(datos, 'pagos'),
                'cantidad',
                fila => fila.estado === 'PENDIENTE'
            );

            const vencidas = sumar(
                leerFilas(datos, 'cotizaciones_vencidas_pendientes')
            );

            const proximas = leerFilas(
                datos,
                'cotizaciones_por_vencer'
            ).length;

            fragmento.append(
                tarjetaAlerta(
                    MODULOS.VENTAS,
                    'Pedidos pendientes de gestión',
                    pedidos,
                    'advertencia',
                    'fa-cart-shopping'
                ),
                tarjetaAlerta(
                    MODULOS.VENTAS,
                    'Pagos pendientes de verificación',
                    pagos,
                    'advertencia',
                    'fa-wallet'
                ),
                tarjetaAlerta(
                    MODULOS.VENTAS,
                    'Cotizaciones vencidas pendientes',
                    vencidas,
                    'error',
                    'fa-clock'
                ),
                tarjetaAlerta(
                    MODULOS.VENTAS,
                    'Cotizaciones próximas a vencer (listado limitado)',
                    proximas,
                    'advertencia',
                    'fa-calendar-days'
                )
            );
        }

        if (permitidas.has(MODULOS.INVENTARIOS)) {
            const bajo = sumar(
                leerFilas(datos, 'inventario'),
                'stock_bajo'
            );

            fragmento.append(
                tarjetaAlerta(
                    MODULOS.INVENTARIOS,
                    'Registros con stock bajo',
                    bajo,
                    'advertencia',
                    'fa-box-open'
                )
            );
        }

        if (permitidas.has(MODULOS.SERVICIO)) {
            const cancelaciones = sumar(
                leerFilas(datos, 'cancelaciones'),
                'cantidad',
                fila => fila.estado === 'SOLICITADA'
            );

            const devoluciones = sumar(
                leerFilas(datos, 'devoluciones'),
                'cantidad',
                fila => [
                    'SOLICITADA',
                    'APROBADA'
                ].includes(fila.estado)
            );

            fragmento.append(
                tarjetaAlerta(
                    MODULOS.SERVICIO,
                    'Solicitudes de cancelación',
                    cancelaciones,
                    'advertencia',
                    'fa-ban'
                ),
                tarjetaAlerta(
                    MODULOS.SERVICIO,
                    'Devoluciones pendientes',
                    devoluciones,
                    'advertencia',
                    'fa-rotate-left'
                )
            );
        }

        E.alertasLista.replaceChildren(fragmento);
        E.alertas.hidden = !E.alertasLista.childElementCount;
    }

    // =====================================================
    // TABLAS DE SEGUIMIENTO
    // =====================================================

    const estado = [
        fila => humanizar(fila.estado),
        n('cantidad')
    ];

    const TABLAS = Object.freeze({
        productos: [
            MODULOS.CATALOGO,
            [si('activo'), si('visible'), n('cantidad')]
        ],
        materiales: [
            MODULOS.CATALOGO,
            [si('activo'), si('visible'), n('cantidad')]
        ],
        pedidos: [
            MODULOS.VENTAS,
            estado
        ],
        cotizaciones: [
            MODULOS.VENTAS,
            estado
        ],
        cotizaciones_por_vencer: [
            MODULOS.VENTAS,
            ['id', 'numero', fila => fechaHora(fila.vence_at)]
        ],
        cotizaciones_vencidas_pendientes: [
            MODULOS.VENTAS,
            [n('cantidad')]
        ],
        clientes: [
            MODULOS.CLIENTES,
            [si('activo'), n('cantidad')]
        ],
        pagos: [
            MODULOS.VENTAS,
            [
                fila => humanizar(fila.estado),
                'moneda',
                n('cantidad'),
                m('monto')
            ]
        ],
        inventario: [
            MODULOS.INVENTARIOS,
            [
                'sede_id', 'unidad',
                n('cantidad'), q('existencia'),
                q('reservado'), q('disponible'),
                n('stock_bajo')
            ]
        ],
        stock_bajo: [
            MODULOS.INVENTARIOS,
            [
                'id', 'sede_id', 'nombre',
                'producto_id', 'material_id', 'variante_id',
                'unidad', q('existencia'), q('reservado'),
                q('disponible'), q('stock_minimo')
            ]
        ],
        entregas: [
            MODULOS.VENTAS,
            estado
        ],
        cancelaciones: [
            MODULOS.SERVICIO,
            estado
        ],
        devoluciones: [
            MODULOS.SERVICIO,
            [
                fila => humanizar(fila.tipo),
                fila => humanizar(fila.estado),
                n('cantidad')
            ]
        ],
        actividad: [
            MODULOS.ADMINISTRACION,
            [
                'id',
                fila => humanizar(fila.accion),
                fila => fechaHora(fila.fecha)
            ]
        ]
    });

    function construirSeguimiento(datos, dias) {
        let visibles = 0;

        for (const [clave, [ruta, columnas]] of Object.entries(TABLAS)) {
            const seccion = $(`panel-${clave}`);
            const cuerpo = $(`panel-${clave}-filas`);

            seccion.hidden = true;
            cuerpo.replaceChildren();

            if (!permitidas.has(ruta)) continue;

            UI.tabla(
                cuerpo,
                leerFilas(datos, clave),
                columnas,
                'Sin registros.'
            );

            seccion.hidden = false;
            visibles++;
        }

        if (permitidas.has(MODULOS.VENTAS)) {
            $('panelDiasAlerta').textContent =
                `Próximos ${decimal(dias)} días.`;
        }

        E.seguimiento.hidden = visibles === 0;
    }

    function construirSedes(datos) {
        E.sedes.replaceChildren();

        if (!permitidas.has(MODULOS.INVENTARIOS)) return;

        const ids = new Set();

        for (const fila of leerFilas(datos, 'inventario')) {
            if (['number', 'string'].includes(typeof fila.sede_id) &&
                /^[1-9]\d*$/.test(String(fila.sede_id)) &&
                Number(fila.sede_id) <= 2147483647) {
                ids.add(String(fila.sede_id));
            }
        }

        for (const id of ids) {
            E.sedes.append(
                new Option(`Sede #${id}`, id)
            );
        }
    }

    // =====================================================
    // CONFIGURACIÓN DE REPORTES
    // =====================================================

    const REPORTES = Object.freeze({
        pedidos: [
            MODULOS.VENTAS,
            'Pedidos por estado',
            ['estado', 'moneda', 'cantidad', 'con_total', 'monto']
        ],
        cotizaciones: [
            MODULOS.VENTAS,
            'Cotizaciones por estado',
            ['estado', 'moneda', 'cantidad', 'con_total', 'monto']
        ],
        ventas_confirmadas: [
            MODULOS.VENTAS,
            'Pedidos en estados comerciales confirmados',
            [
                'moneda', 'cantidad', 'con_total',
                'subtotal', 'descuento', 'impuesto', 'total_venta'
            ]
        ],
        pagos: [
            MODULOS.VENTAS,
            'Pagos registrados',
            ['estado', 'moneda', 'cantidad', 'monto']
        ],
        pagos_verificados: [
            MODULOS.VENTAS,
            'Pagos verificados',
            ['moneda', 'cantidad', 'monto', 'monto_vinculado']
        ],
        reembolsos_completados: [
            MODULOS.SERVICIO,
            'Reembolsos completados',
            ['moneda', 'cantidad', 'monto', 'monto_vinculado']
        ],
        impuestos_pedidos: [
            MODULOS.VENTAS,
            'Impuestos y retenciones de pedidos',
            [
                'estado', 'moneda', 'codigo', 'efecto',
                'decision', 'cantidad', 'base_calculo', 'monto'
            ]
        ],
        impuestos_cotizaciones: [
            MODULOS.VENTAS,
            'Impuestos y retenciones de cotizaciones',
            [
                'estado', 'moneda', 'codigo', 'efecto',
                'decision', 'cantidad', 'base_calculo', 'monto'
            ]
        ],
        entregas: [
            MODULOS.VENTAS,
            'Seguimiento de entregas',
            ['estado', 'modalidad', 'cantidad']
        ],
        cancelaciones: [
            MODULOS.SERVICIO,
            'Solicitudes de cancelación',
            ['estado', 'resuelto_por_tipo', 'cantidad']
        ],
        devoluciones: [
            MODULOS.SERVICIO,
            'Devoluciones por estado',
            ['tipo', 'estado', 'cantidad']
        ],
        clientes: [
            MODULOS.CLIENTES,
            'Clientes por tipo de persona',
            ['tipo_persona', 'activo', 'cantidad']
        ],
        productos: [
            MODULOS.CATALOGO,
            'Estado actual de productos',
            ['activo', 'visible', 'cantidad']
        ],
        materiales: [
            MODULOS.CATALOGO,
            'Estado actual de materiales',
            ['activo', 'visible', 'cantidad']
        ],
        inventarios: [
            MODULOS.INVENTARIOS,
            'Inventario actual',
            [
                'sede_id', 'unidad', 'activo', 'cantidad',
                'existencia', 'reservado', 'disponible', 'stock_bajo'
            ]
        ],
        pedidos_mensuales: [
            MODULOS.VENTAS,
            'Pedidos mensuales',
            ['periodo', 'moneda', 'cantidad']
        ],
        pagos_mensuales: [
            MODULOS.VENTAS,
            'Pagos verificados mensuales',
            ['periodo', 'moneda', 'cantidad', 'monto']
        ]
    });

    const ETIQUETAS = Object.freeze({
        estado: 'Estado',
        moneda: 'Moneda',
        cantidad: 'Registros',
        con_total: 'Con total definido',
        monto: 'Monto',
        monto_vinculado: 'Monto vinculado a gastos diarios',
        subtotal: 'Subtotal',
        descuento: 'Descuento',
        impuesto: 'Impuesto',
        total_venta: 'Total comercial',
        codigo: 'Concepto',
        efecto: 'Efecto',
        decision: 'Decisión tributaria',
        base_calculo: 'Base de cálculo',
        modalidad: 'Modalidad',
        resuelto_por_tipo: 'Tipo de responsable',
        tipo: 'Tipo',
        tipo_persona: 'Tipo de persona',
        activo: 'Activo',
        visible: 'Visible',
        sede_id: 'Sede ID',
        unidad: 'Unidad',
        existencia: 'Existencia',
        reservado: 'Reservado',
        disponible: 'Disponible',
        stock_bajo: 'Stock bajo',
        periodo: 'Período'
    });

    const CAMPOS_MONETARIOS = new Set([
        'monto', 'monto_vinculado', 'subtotal',
        'descuento', 'impuesto', 'total_venta', 'base_calculo'
    ]);

    const CAMPOS_CANTIDAD = new Set([
        'existencia', 'reservado', 'disponible'
    ]);

    function formatearCampo(fila, campo) {
        const valor = fila[campo];

        if (valor == null) return '—';

        if (CAMPOS_MONETARIOS.has(campo)) {
            return decimal(valor, 2);
        }

        if (CAMPOS_CANTIDAD.has(campo)) {
            return decimal(valor, 3);
        }

        if (['cantidad', 'con_total', 'stock_bajo'].includes(campo)) {
            return decimal(valor);
        }

        if (['activo', 'visible'].includes(campo)) {
            return si(campo)(fila);
        }

        if ([
            'estado', 'tipo', 'modalidad', 'decision',
            'efecto', 'tipo_persona', 'resuelto_por_tipo'
        ].includes(campo)) {
            return humanizar(valor);
        }

        return String(valor);
    }

    function puedeConsultarReportes() {
        return Object.values(REPORTES)
            .some(([ruta]) => permitidas.has(ruta));
    }

    // =====================================================
    // FILTROS Y CONTROLES
    // =====================================================

    function obtenerFiltros() {
        const desde = E.desde.value || null;
        const hasta = E.hasta.value || null;
        const sedeTexto = E.sede.value.trim();

        if (desde) U.fecha(desde);
        if (hasta) U.fecha(hasta);

        if (desde && hasta && desde > hasta) {
            throw new Error('La fecha final no puede ser anterior a la inicial.');
        }

        let sede_id = null;

        if (sedeTexto) {
            if (!/^[1-9]\d*$/.test(sedeTexto)) {
                throw new Error('El identificador de sede no es válido.');
            }

            sede_id = Number(sedeTexto);

            if (
                !Number.isSafeInteger(sede_id) ||
                sede_id > 2147483647
            ) {
                throw new Error('El identificador de sede está fuera del rango.');
            }
        }

        return Object.freeze({ desde, hasta, sede_id });
    }

    function mismosFiltros(a, b) {
        return Boolean(
            a && b &&
            (a.desde || null) === (b.desde || null) &&
            (a.hasta || null) === (b.hasta || null) &&
            String(a.sede_id ?? '') === String(b.sede_id ?? '')
        );
    }

    function establecerPeriodoInicial() {
        const hoy = U.hoy();

        const [anio, mes] = hoy.split('-').map(Number);

        const inicio = new Date(Date.UTC(anio, mes - 12, 1));

        E.desde.value = inicio.toISOString().slice(0, 10);
        E.hasta.value = hoy;
        E.hasta.max = '9999-12-31';
    }

    function actualizarControles() {
        const bloqueado =
            ocupadoPanel ||
            ocupadoReporte ||
            ocupadoExportacion ||
            !puedeConsultarReportes();

        E.actualizar.disabled = ocupadoPanel;

        for (const el of [
            E.desde, E.hasta, E.sede,
            E.consultar, E.limpiar
        ]) {
            el.disabled = bloqueado;
        }

        let exportable = false;

        try {
            exportable = mismosFiltros(
                obtenerFiltros(),
                filtrosConfirmados
            );
        } catch {
            exportable = false;
        }

        E.excel.disabled = bloqueado || !exportable;
        E.pdf.disabled = bloqueado || !exportable;

        E.resultados.setAttribute(
            'aria-busy',
            String(ocupadoPanel)
        );

        E.reporteResultados.setAttribute(
            'aria-busy',
            String(ocupadoReporte)
        );
    }

    // =====================================================
    // RENDERIZADO DE TABLAS DE REPORTES
    // =====================================================

    function construirTablaReporte(nombre, reporte, campos) {
        const seccion = crearElemento(
            'article',
            'panel-reporte-bloque'
        );

        seccion.append(
            crearElemento('h3', '', nombre)
        );

        const referencias = {
            created_at: 'Fecha de creación',
            fecha_verificacion: 'Fecha de verificación',
            fecha_completada: 'Fecha de finalización',
            fecha_programada: 'Fecha programada'
        };

        const claveFecha = reporte.fecha_referencia
            ? reporte.fecha_referencia.split('.').pop()
            : null;

        const referencia = claveFecha
            ? referencias[claveFecha] || claveFecha
            : 'Estado actual';

        seccion.append(
            crearElemento(
                'p',
                'panel-nota',
                `${referencia}. Filtro de sede aplicado: ${
                    reporte.sede_aplicada ? 'Sí' : 'No'
                }.`
            )
        );

        const contenedor = crearElemento(
            'div',
            'comercial-tabla-contenedor'
        );

        const tabla = crearElemento('table');
        tabla.setAttribute('aria-label', nombre);

        const thead = tabla.createTHead();
        const encabezado = thead.insertRow();

        for (const campo of campos) {
            const th = crearElemento(
                'th',
                '',
                ETIQUETAS[campo] || humanizar(campo)
            );

            th.scope = 'col';
            encabezado.append(th);
        }

        const tbody = tabla.createTBody();

        UI.tabla(
            tbody,
            reporte.registros,
            campos.map(campo =>
                fila => formatearCampo(fila, campo)
            ),
            'Sin registros para el período seleccionado.'
        );

        contenedor.append(tabla);
        seccion.append(contenedor);

        return seccion;
    }

    // =====================================================
    // GRÁFICAS SIN DEPENDENCIAS EXTERNAS
    // =====================================================

    function construirGrafica(
        idGrafica,
        idContenido,
        filas,
        campo,
        escala
    ) {
        const grafica = $(idGrafica);
        const contenido = $(idContenido);

        grafica.hidden = false;
        contenido.replaceChildren();

        if (!filas.length) {
            contenido.append(
                crearElemento(
                    'p',
                    'panel-grafica-vacia',
                    'Sin registros para el período seleccionado.'
                )
            );

            return;
        }

        // Cada moneda utiliza una escala gráfica independiente.
        const grupos = new Map();
        const periodos = new Set();

        for (const fila of filas) {
            if (typeof fila.periodo !== 'string' ||
                !/^\d{4}-(0[1-9]|1[0-2])$/.test(fila.periodo) ||
                Number(fila.periodo.slice(0, 4)) < 1000) {
                throw new Error('Período mensual inválido.');
            }

            const moneda = String(fila.moneda || 'Sin moneda');
            const valor = unidadesExactas(fila[campo], escala);
            const clavePeriodo = JSON.stringify([moneda, fila.periodo]);
            if (periodos.has(clavePeriodo)) {
                throw new Error('Período mensual duplicado.');
            }
            periodos.add(clavePeriodo);

            if (!grupos.has(moneda)) grupos.set(moneda, []);

            grupos.get(moneda).push({
                periodo: fila.periodo,
                valor,
                original: fila[campo]
            });
        }

        for (const [moneda, registros] of grupos) {
            registros.sort(
                (a, b) => a.periodo.localeCompare(b.periodo)
            );

            const grupo = crearElemento(
                'div',
                'panel-grafica-moneda'
            );

            grupo.append(
                crearElemento('h4', '', moneda)
            );

            const maximo = registros.reduce(
                (max, fila) => fila.valor > max ? fila.valor : max,
                0n
            );

            for (const fila of registros) {
                const item = crearElemento(
                    'div',
                    'panel-barra-fila'
                );

                const valorTexto = decimal(fila.original, escala);

                const barra = document.createElement('meter');
                barra.className = 'panel-barra-medidor';
                barra.min = 0;
                barra.max = 10000;

                barra.value = maximo > 0n
                    ? Number(fila.valor * 10000n / maximo)
                    : 0;

                barra.setAttribute(
                    'aria-label',
                    `${fila.periodo}: ${valorTexto} (${moneda})`
                );

                item.append(
                    crearElemento(
                        'span',
                        'panel-barra-periodo',
                        fila.periodo
                    ),
                    barra,
                    crearElemento(
                        'strong',
                        'panel-barra-valor',
                        valorTexto
                    )
                );

                grupo.append(item);
            }

            contenido.append(grupo);
        }
    }

    function limpiarGraficas() {
        E.graficas.hidden = true;

        for (const clave of ['Pedidos', 'Pagos']) {
            $(`panelGrafica${clave}`).hidden = true;
            $(`panelGrafica${clave}Contenido`).replaceChildren();
        }
    }

    // =====================================================
    // PRESENTAR REPORTES
    // =====================================================

    function mostrarReportes(datos, filtros) {
        if (
            !datos ||
            !Array.isArray(datos.accesos) ||
            !datos.accesos.includes(MODULOS.PANEL) ||
            !datos.reportes ||
            !mismosFiltros(datos.periodo, filtros)
        ) {
            throw new Error('Respuesta de reportes incompleta.');
        }

        const nuevasRutas = validarRutas(datos.accesos);

        if (
            nuevasRutas.size !== permitidas.size ||
            [...nuevasRutas].some(r => !permitidas.has(r))
        ) {
            const error = new Error(
                'Los permisos comerciales cambiaron. Actualiza el panel.'
            );

            error.status = 403;
            throw error;
        }

        const fragmento = document.createDocumentFragment();

        limpiarGraficas();

        for (const [clave, [ruta, nombre, campos]] of Object.entries(REPORTES)) {
            if (!permitidas.has(ruta)) continue;

            const reporte = datos.reportes[clave];

            if (!reporte || !Array.isArray(reporte.registros)) {
                throw new Error(`Reporte incompleto: ${clave}`);
            }

            fragmento.append(
                construirTablaReporte(nombre, reporte, campos)
            );

            if (clave === 'pedidos_mensuales') {
                construirGrafica(
                    'panelGraficaPedidos',
                    'panelGraficaPedidosContenido',
                    reporte.registros,
                    'cantidad',
                    0
                );

                E.graficas.hidden = false;
            }

            if (clave === 'pagos_mensuales') {
                construirGrafica(
                    'panelGraficaPagos',
                    'panelGraficaPagosContenido',
                    reporte.registros,
                    'monto',
                    2
                );

                E.graficas.hidden = false;
            }
        }

        E.reporteResultados.replaceChildren(fragmento);

        E.reportePeriodo.textContent =
            `Desde: ${fechaCorta(filtros.desde)} | ` +
            `Hasta: ${fechaCorta(filtros.hasta)} | ` +
            `Sede: ${filtros.sede_id ?? 'Todas'}`;

        E.reportePeriodo.hidden = false;

        E.reporteNotas.replaceChildren();

        if (Array.isArray(datos.notas)) {
            for (const nota of datos.notas) {
                E.reporteNotas.append(
                    crearElemento('li', '', nota)
                );
            }
        }

        E.reporteNotas.hidden = !E.reporteNotas.childElementCount;
    }

    function limpiarReportes() {
        filtrosConfirmados = null;

        E.reporteResultados.replaceChildren();
        E.reportePeriodo.textContent = '';
        E.reportePeriodo.hidden = true;

        E.reporteNotas.replaceChildren();
        E.reporteNotas.hidden = true;

        limpiarGraficas();

        actualizarControles();
    }

    function cancelarReportes() {
        secuenciaReporte++;
        secuenciaExportacion++;

        controlReporte?.abort();
        controlExportacion?.abort();

        ocupadoReporte = false;
        ocupadoExportacion = false;

        limpiarReportes();
    }

    async function consultarReportes() {
        if (
            ocupadoPanel ||
            ocupadoReporte ||
            ocupadoExportacion ||
            !puedeConsultarReportes()
        ) {
            return;
        }

        let filtros;

        try {
            filtros = obtenerFiltros();
        } catch (error) {
            limpiarReportes();

            UI.mensaje(
                E.reporteMensaje,
                error.message,
                'error'
            );

            return;
        }

        const turno = ++secuenciaReporte;

        controlReporte?.abort();
        controlReporte = new AbortController();

        ocupadoReporte = true;

        limpiarReportes();
        actualizarControles();

        UI.mensaje(
            E.reporteMensaje,
            'Consultando reportes comerciales...'
        );

        try {
            const { datos } = await API.get(
                'panel',
                'reportes',
                filtros,
                {
                    signal: controlReporte.signal,
                    timeout: 120000
                }
            );

            if (turno !== secuenciaReporte) return;

            mostrarReportes(datos, filtros);

            filtrosConfirmados = filtros;

            UI.mensaje(
                E.reporteMensaje,
                'Reportes actualizados.',
                'exito'
            );

        } catch (error) {
            if (turno !== secuenciaReporte) return;

            if (accesoDenegado(error)) {
                limpiarPanel();

                UI.mensaje(
                    E.mensaje,
                    'Acceso comercial no disponible. Actualiza el panel.',
                    'error'
                );

                return;
            }

            limpiarReportes();

            UI.mensaje(
                E.reporteMensaje,
                errorVisible(
                    error,
                    'No fue posible consultar los reportes.'
                ),
                'error'
            );

        } finally {
            if (turno === secuenciaReporte) {
                ocupadoReporte = false;
                actualizarControles();
            }
        }
    }

    // =====================================================
    // EXPORTACIÓN DE REPORTES
    // =====================================================

    async function exportar(formato) {
        if (
            ocupadoPanel ||
            ocupadoReporte ||
            ocupadoExportacion ||
            !filtrosConfirmados ||
            !puedeConsultarReportes() ||
            !['xlsx', 'pdf'].includes(formato)
        ) {
            return;
        }

        try {
            if (!mismosFiltros(obtenerFiltros(), filtrosConfirmados)) {
                throw new Error('Consulta los filtros antes de exportar.');
            }
        } catch {
            UI.mensaje(
                E.reporteMensaje,
                'Debes consultar los filtros antes de exportar.',
                'advertencia'
            );

            return;
        }

        const turno = ++secuenciaExportacion;

        const filtros = {
            ...filtrosConfirmados,
            formato
        };

        controlExportacion?.abort();
        controlExportacion = new AbortController();

        ocupadoExportacion = true;
        actualizarControles();

        UI.mensaje(
            E.reporteMensaje,
            `Generando archivo ${formato.toUpperCase()}...`
        );

        try {
            await API.descargar(
                'panel',
                'reportes/exportar',
                filtros,
                `reportes-comerciales.${formato}`,
                {
                    timeout: 120000,
                    signal: controlExportacion.signal
                }
            );

            if (turno !== secuenciaExportacion) return;

            UI.mensaje(
                E.reporteMensaje,
                'Archivo generado. Descarga iniciada.',
                'exito'
            );

        } catch (error) {
            if (turno !== secuenciaExportacion) return;

            if (accesoDenegado(error)) {
                limpiarPanel();

                UI.mensaje(
                    E.mensaje,
                    'No tienes acceso comercial vigente.',
                    'error'
                );

                return;
            }

            UI.mensaje(
                E.reporteMensaje,
                errorVisible(
                    error,
                    'No fue posible exportar el reporte.'
                ),
                'error'
            );

        } finally {
            if (turno === secuenciaExportacion) {
                ocupadoExportacion = false;
                actualizarControles();
            }
        }
    }

    // =====================================================
    // CONSULTA PRINCIPAL DEL PANEL
    // =====================================================

    function validarRutas(rutas) {
        if (
            !Array.isArray(rutas) ||
            !rutas.includes(MODULOS.PANEL) ||
            new Set(rutas).size !== rutas.length ||
            rutas.some(ruta => !Object.values(MODULOS).includes(ruta))
        ) {
            throw new Error('Permisos comerciales inválidos.');
        }

        return new Set(rutas);
    }

    function limpiarPanel() {
        permitidas = new Set();

        for (const el of [
            E.accesos, E.indicadores,
            E.alertas, E.seguimiento, E.reportes
        ]) {
            el.hidden = true;
        }

        E.accesosLista.replaceChildren();
        E.indicadoresLista.replaceChildren();
        E.alertasLista.replaceChildren();
        E.sedes.replaceChildren();

        for (const clave of Object.keys(TABLAS)) {
            $(`panel-${clave}`).hidden = true;
            $(`panel-${clave}-filas`).replaceChildren();
        }

        E.fecha.textContent = 'Sin consulta realizada.';
        $('panelDiasAlerta').textContent = '';

        cancelarReportes();
        UI.limpiarMensaje(E.reporteMensaje);

        actualizarControles();
    }

    function mostrarPanel(datos) {
        if (!datos?.indicadores ||
            datos.alcance !== 'ESTADO_ACTUAL') {
            throw new Error('Respuesta del panel incompleta.');
        }

        permitidas = validarRutas(datos.accesos);

        construirAreas();
        construirIndicadores(datos.indicadores);
        construirAlertas(datos.indicadores);

        construirSeguimiento(
            datos.indicadores,
            datos.dias_alerta_cotizaciones
        );

        construirSedes(datos.indicadores);

        E.reportes.hidden = !puedeConsultarReportes();

        E.fecha.textContent =
            `Última consulta: ${fechaHora(datos.fecha_consulta)}`;

        actualizarControles();
    }

    async function consultarPanel() {
        const turno = ++secuenciaPanel;

        controlPanel?.abort();
        controlPanel = new AbortController();

        ocupadoPanel = true;

        limpiarPanel();
        actualizarControles();

        UI.mensaje(
            E.mensaje,
            'Consultando información comercial...'
        );

        let cargado = false;

        try {
            const { datos } = await API.get(
                'panel',
                '',
                {},
                {
                    signal: controlPanel.signal,
                    timeout: 60000
                }
            );

            if (turno !== secuenciaPanel) return;

            mostrarPanel(datos);

            cargado = true;

            UI.mensaje(
                E.mensaje,
                'Información comercial actualizada.',
                'exito'
            );

        } catch (error) {
            if (turno !== secuenciaPanel) return;

            limpiarPanel();

            UI.mensaje(
                E.mensaje,
                errorVisible(
                    error,
                    'No fue posible consultar el panel comercial.'
                ),
                'error'
            );

        } finally {
            if (turno === secuenciaPanel) {
                ocupadoPanel = false;

                actualizarControles();

                if (cargado && puedeConsultarReportes()) {
                    void consultarReportes();
                }
            }
        }
    }

    // =====================================================
    // EVENTOS DE LA INTERFAZ
    // =====================================================

    const idsDinamicos = [
        'panelDiasAlerta',
        'panelGraficaPedidos', 'panelGraficaPedidosContenido',
        'panelGraficaPagos', 'panelGraficaPagosContenido',
        ...Object.keys(TABLAS).flatMap(clave => [
            `panel-${clave}`, `panel-${clave}-filas`
        ])
    ];
    if (idsDinamicos.some(id => !$(id))) {
        informarComponentesIncompletos();
        return;
    }

    E.actualizar.addEventListener('click', consultarPanel);

    E.formulario.addEventListener('submit', evento => {
        evento.preventDefault();

        if (E.formulario.reportValidity()) {
            void consultarReportes();
        }
    });

    E.formulario.addEventListener('input', () => {
        cancelarReportes();

        UI.mensaje(
            E.reporteMensaje,
            'Filtros modificados. Consulta para actualizar los resultados.',
            'info'
        );
    });

    E.limpiar.addEventListener('click', () => {
        E.desde.value = '';
        E.hasta.value = '';
        E.sede.value = '';

        cancelarReportes();

        UI.mensaje(
            E.reporteMensaje,
            'Filtros limpiados. Consulta para mostrar todos los registros.',
            'info'
        );
    });

    E.excel.addEventListener('click', () => {
        void exportar('xlsx');
    });

    E.pdf.addEventListener('click', () => {
        void exportar('pdf');
    });

    window.addEventListener('pagehide', () => {
        secuenciaPanel++;

        controlPanel?.abort();
        ocupadoPanel = false;

        limpiarPanel();
    });

    window.addEventListener('pageshow', evento => {
        if (evento.persisted) {
            void consultarPanel();
        }
    });

    // =====================================================
    // INICIALIZACIÓN
    // =====================================================

    establecerPeriodoInicial();
    actualizarControles();

    void consultarPanel();

})();