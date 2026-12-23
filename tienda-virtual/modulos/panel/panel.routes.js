'use strict';

const express = require('express');
const V = require('../../compartidos/backend/validaciones');
const R = require('../../compartidos/backend/respuestas');
const {
    conTransaccion
} = require('../../compartidos/backend/transacciones');
const { RUTAS } = require('../../tienda-auth');

const router = express.Router();

const MODULOS = Object.freeze({
    PANEL: '/comercial',
    CATALOGO: '/comercial-catalogo',
    VENTAS: '/comercial-ventas',
    INVENTARIOS: '/comercial-inventario',
    CLIENTES: '/comercial-clientes',
    SERVICIO: '/comercial-servicio-cliente',
    ADMINISTRACION: '/comercial-administracion'
});

const NOTAS = Object.freeze([
    'Los estados corresponden al momento de la consulta.',
    'Los filtros de fechas se aplican según la fecha de referencia de cada reporte.',
    'El catálogo y el inventario representan su estado actual.',
    'Las monedas y unidades diferentes no se acumulan entre sí.',
    'Los pagos verificados y los reembolsos no equivalen a una conciliación contable.',
    'Las retenciones se presentan separadas del total de venta.'
]);

// =====================================================
// AUTORIZACIÓN
// =====================================================

async function consultarAccesos(c, usuario) {
    const [filas] = await c.execute(`
        SELECT DISTINCT m.id, m.ruta
        FROM modulos m
        INNER JOIN permisos_roles p
            ON p.modulo_id = m.id
            AND p.activo = 1
        INNER JOIN usuarios u
            ON u.ID = ?
            AND u.rol_id = p.rol_id
        INNER JOIN rol r
            ON r.ID = u.rol_id
        INNER JOIN empleados e
            ON e.id = u.empleado_id
        INNER JOIN modulos raiz
            ON raiz.ruta = '/comercial'
            AND raiz.padre_id IS NULL
            AND raiz.activo = 1
            AND raiz.tipo = 'ERP'
        INNER JOIN permisos_roles pr
            ON pr.modulo_id = raiz.id
            AND pr.rol_id = p.rol_id
            AND pr.activo = 1
        WHERE m.activo = 1
          AND m.tipo = 'ERP'
          AND (
              (m.ruta = '/comercial' AND m.id = raiz.id)
              OR (m.ruta <> '/comercial' AND m.padre_id = raiz.id)
          )
          AND (
              SELECT COUNT(*)
              FROM modulos raiz_unica
              WHERE raiz_unica.ruta = '/comercial'
                AND raiz_unica.padre_id IS NULL
                AND raiz_unica.activo = 1
                AND raiz_unica.tipo = 'ERP'
          ) = 1
          AND (
              SELECT COUNT(*)
              FROM modulos modulo_unico
              WHERE modulo_unico.ruta = m.ruta
                AND modulo_unico.activo = 1
                AND modulo_unico.tipo = 'ERP'
          ) = 1
          AND u.rol_id = ?
          AND u.empleado_id = ?
          AND u.bloqueado = 0
          AND u.cambio_password = 0
          AND u.primera_vez = 0
          AND r.activo = 1
          AND r.CodigoRol = ?
          AND e.activo = 'SI'
    `, [
        usuario.usuarioId,
        usuario.rolId,
        usuario.empleadoId,
        usuario.codigoRol
    ]);

    return Object.values(MODULOS).filter(ruta => {
        if (!RUTAS.includes(ruta)) return false;
        const coincidencias = filas.filter(f => f.ruta === ruta);
        if (coincidencias.length !== 1) return false;
        // La raíz debe seguir siendo la autorizada por tienda-auth.
        return ruta !== MODULOS.PANEL ||
            String(coincidencias[0].id) === String(usuario.moduloId);
    });
}

function validarSesion(req, usuario) {
    const id = req.session?.usuarioID;
    if (!usuario || !Number.isSafeInteger(usuario.usuarioId) || usuario.usuarioId < 1 ||
        !((typeof id === 'number' && id === usuario.usuarioId) ||
          (typeof id === 'string' && id === String(usuario.usuarioId)))) {
        throw new R.ErrorComercial(401, 'Inicia sesión para continuar.', 'ACCESO_REQUERIDO');
    }
}

async function validarAcceso(c, req) {
    const usuario = req.comercial;

    if (!usuario ||
        usuario.ruta !== MODULOS.PANEL ||
        !['ADM', 'SADM'].includes(usuario.codigoRol)) {
        throw new R.ErrorComercial(
            403,
            'Acceso al panel comercial requerido.'
        );
    }

    validarSesion(req, usuario);
    const accesos = await consultarAccesos(c, usuario);
    validarSesion(req, usuario);

    if (!accesos.includes(MODULOS.PANEL)) {
        throw new R.ErrorComercial(
            403,
            'No tienes permiso para consultar el panel.'
        );
    }

    return accesos;
}

// =====================================================
// INDICADORES DEL ESTADO ACTUAL
// =====================================================

const INDICADORES = Object.freeze([
    [
        'productos', MODULOS.CATALOGO,
        `SELECT activo, visible, COUNT(*) AS cantidad
         FROM tienda_productos
         GROUP BY activo, visible`
    ],
    [
        'materiales', MODULOS.CATALOGO,
        `SELECT activo, visible, COUNT(*) AS cantidad
         FROM tienda_materiales
         GROUP BY activo, visible`
    ],
    [
        'pedidos', MODULOS.VENTAS,
        `SELECT estado, COUNT(*) AS cantidad
         FROM tienda_pedidos
         GROUP BY estado`
    ],
    [
        'cotizaciones', MODULOS.VENTAS,
        `SELECT estado, COUNT(*) AS cantidad
         FROM tienda_cotizaciones
         GROUP BY estado`
    ],
    [
        'cotizaciones_por_vencer', MODULOS.VENTAS,
        `SELECT id, numero,
                DATE_FORMAT(vence_at,'%Y-%m-%d %H:%i:%s') AS vence_at
         FROM tienda_cotizaciones
         WHERE estado = 'ENVIADA'
           AND vence_at > NOW()
           AND vence_at <= DATE_ADD(NOW(), INTERVAL 7 DAY)
         ORDER BY vence_at, id
         LIMIT 20`
    ],
    [
        'cotizaciones_vencidas_pendientes', MODULOS.VENTAS,
        `SELECT COUNT(*) AS cantidad
         FROM tienda_cotizaciones
         WHERE estado = 'ENVIADA'
           AND vence_at <= NOW()`
    ],
    [
        'clientes', MODULOS.CLIENTES,
        `SELECT activo, COUNT(*) AS cantidad
         FROM tienda_clientes
         GROUP BY activo`
    ],
    [
        'pagos', MODULOS.VENTAS,
        `SELECT estado, moneda,
                COUNT(*) AS cantidad,
                SUM(monto) AS monto
         FROM tienda_pagos
         GROUP BY estado, moneda`
    ],
    [
        'inventario', MODULOS.INVENTARIOS,
        `SELECT sede_id, unidad,
                COUNT(*) AS cantidad,
                SUM(existencia) AS existencia,
                SUM(reservado) AS reservado,
                SUM(existencia - reservado) AS disponible,
                SUM(existencia - reservado <= stock_minimo) AS stock_bajo
         FROM tienda_inventario
         WHERE activo = 1
         GROUP BY sede_id, unidad`
    ],
    [
        'stock_bajo', MODULOS.INVENTARIOS,
        `SELECT i.id, i.sede_id,
                i.producto_id, i.material_id, i.variante_id,
                COALESCE(v.nombre, p.nombre, m.nombre) AS nombre,
                i.unidad, i.existencia, i.reservado,
                i.existencia - i.reservado AS disponible,
                i.stock_minimo
         FROM tienda_inventario i
         LEFT JOIN tienda_productos p ON p.id = i.producto_id
         LEFT JOIN tienda_materiales m ON m.id = i.material_id
         LEFT JOIN tienda_variantes v ON v.id = i.variante_id
         WHERE i.activo = 1
           AND i.existencia - i.reservado <= i.stock_minimo
         ORDER BY i.sede_id, i.id
         LIMIT 20`
    ],
    [
        'entregas', MODULOS.VENTAS,
        `SELECT estado, COUNT(*) AS cantidad
         FROM tienda_entregas
         GROUP BY estado`
    ],
    [
        'cancelaciones', MODULOS.SERVICIO,
        `SELECT estado, COUNT(*) AS cantidad
         FROM tienda_cancelaciones
         GROUP BY estado`
    ],
    [
        'devoluciones', MODULOS.SERVICIO,
        `SELECT tipo, estado, COUNT(*) AS cantidad
         FROM tienda_devoluciones
         GROUP BY tipo, estado`
    ],
    [
        'actividad', MODULOS.ADMINISTRACION,
        `SELECT id, accion,
                DATE_FORMAT(fecha,'%Y-%m-%d %H:%i:%s') AS fecha
         FROM centro_actividad
         WHERE modulo = 'Gestion Comercial'
         ORDER BY fecha DESC, id DESC
         LIMIT 10`
    ]
]);

function construirResumen(indicadores) {
    const resumen = {};

    const sumar = (filas, condicion = () => true) =>
        filas.filter(condicion).reduce(
            (total, fila) => total + Number(fila.cantidad || 0), 0
        );

    for (const clave of ['productos', 'materiales']) {
        if (indicadores[clave]) {
            resumen[clave] = {
                total: sumar(indicadores[clave]),
                visibles: sumar(indicadores[clave], f =>
                    Number(f.activo) === 1 &&
                    Number(f.visible) === 1
                )
            };
        }
    }

    const estados = {
        pedidos: ['PENDIENTE', 'EN_COTIZACION', 'COTIZADO'],
        cotizaciones: ['SOLICITADA', 'BORRADOR'],
        pagos: ['PENDIENTE'],
        entregas: ['PENDIENTE', 'PROGRAMADA', 'LISTA', 'DESPACHADA', 'FALLIDA'],
        cancelaciones: ['SOLICITADA'],
        devoluciones: ['SOLICITADA', 'APROBADA']
    };

    for (const [clave, permitidos] of Object.entries(estados)) {
        if (indicadores[clave]) {
            resumen[clave] = {
                cantidad: sumar(
                    indicadores[clave],
                    fila => permitidos.includes(fila.estado)
                )
            };
        }
    }

    if (indicadores.inventario) {
        resumen.inventario = {
            cantidad: indicadores.inventario.reduce(
                (n, f) => n + Number(f.stock_bajo || 0), 0
            )
        };
    }

    return resumen;
}

// =====================================================
// REPORTES COMERCIALES
// =====================================================

const SEDE_PEDIDO = `EXISTS (
    SELECT 1
    FROM tienda_pedidos p
    WHERE p.id = t.pedido_id
      AND p.sede_id = ?
)`;

const REPORTES = Object.freeze({
    pedidos: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_pedidos t',
        fecha: 't.created_at',
        sede: 't.sede_id = ?',
        campos: `t.estado, t.moneda,
                 COUNT(*) AS cantidad,
                 COUNT(t.total) AS con_total,
                 SUM(t.total) AS monto`,
        grupo: 't.estado, t.moneda'
    },

    cotizaciones: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_cotizaciones t',
        fecha: 't.created_at',
        sede: SEDE_PEDIDO,
        campos: `t.estado, t.moneda,
                 COUNT(*) AS cantidad,
                 COUNT(t.total) AS con_total,
                 SUM(t.total) AS monto`,
        grupo: 't.estado, t.moneda'
    },

    ventas_confirmadas: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_pedidos t',
        fecha: 't.created_at',
        sede: 't.sede_id = ?',
        fijo: `t.estado IN (
            'CONFIRMADO', 'EN_PREPARACION', 'LISTO_PARA_ENTREGA', 'DESPACHADO', 'ENTREGADO'
        )`,
        campos: `t.moneda,
                 COUNT(*) AS cantidad,
                 COUNT(t.total) AS con_total,
                 SUM(t.subtotal) AS subtotal,
                 SUM(t.descuento) AS descuento,
                 SUM(t.impuesto) AS impuesto,
                 SUM(t.total) AS total_venta`,
        grupo: 't.moneda'
    },

    pagos: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_pagos t',
        fecha: 't.created_at',
        sede: SEDE_PEDIDO,
        campos: `t.estado, t.moneda,
                 COUNT(*) AS cantidad,
                 SUM(t.monto) AS monto`,
        grupo: 't.estado, t.moneda'
    },

    pagos_verificados: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_pagos t',
        fecha: 't.fecha_verificacion',
        sede: SEDE_PEDIDO,
        fijo: "t.estado = 'VERIFICADO'",
        campos: `t.moneda,
                 COUNT(*) AS cantidad,
                 SUM(t.monto) AS monto,
                 SUM(CASE WHEN t.gasto_diario_id IS NOT NULL
                          THEN t.monto ELSE 0 END) AS monto_vinculado`,
        grupo: 't.moneda'
    },

    reembolsos_completados: {
        permiso: MODULOS.SERVICIO,
        tabla: 'tienda_devoluciones t',
        fecha: 't.fecha_completada',
        sede: SEDE_PEDIDO,
        fijo: `t.tipo = 'REEMBOLSO'
               AND t.estado = 'COMPLETADA'`,
        campos: `t.moneda,
                 COUNT(*) AS cantidad,
                 SUM(t.monto_reembolso) AS monto,
                 SUM(CASE WHEN t.gasto_diario_id IS NOT NULL
                          THEN t.monto_reembolso
                          ELSE 0 END) AS monto_vinculado`,
        grupo: 't.moneda'
    },

    impuestos_pedidos: {
        permiso: MODULOS.VENTAS,
        tabla: `tienda_pedidos_impuestos t
                INNER JOIN tienda_pedidos p
                ON p.id = t.pedido_id`,
        fecha: 'p.created_at',
        sede: 'p.sede_id = ?',
        campos: `p.estado, p.moneda,
                 t.codigo, t.efecto, t.decision,
                 COUNT(*) AS cantidad,
                 SUM(t.base_calculo) AS base_calculo,
                 SUM(t.monto) AS monto`,
        grupo: `p.estado, p.moneda,
                t.codigo, t.efecto, t.decision`
    },

    impuestos_cotizaciones: {
        permiso: MODULOS.VENTAS,
        tabla: `tienda_cotizaciones_impuestos t
                INNER JOIN tienda_cotizaciones q
                ON q.id = t.cotizacion_id`,
        fecha: 'q.created_at',
        sede: `EXISTS (
            SELECT 1 FROM tienda_pedidos p
            WHERE p.id = q.pedido_id
              AND p.sede_id = ?
        )`,
        campos: `q.estado, q.moneda,
                 t.codigo, t.efecto, t.decision,
                 COUNT(*) AS cantidad,
                 SUM(t.base_calculo) AS base_calculo,
                 SUM(t.monto) AS monto`,
        grupo: `q.estado, q.moneda,
                t.codigo, t.efecto, t.decision`
    },

    entregas: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_entregas t',
        fecha: 't.fecha_programada',
        sede: 't.sede_id = ?',
        campos: `t.estado, t.modalidad,
                 COUNT(*) AS cantidad`,
        grupo: 't.estado, t.modalidad'
    },

    cancelaciones: {
        permiso: MODULOS.SERVICIO,
        tabla: 'tienda_cancelaciones t',
        fecha: 't.created_at',
        sede: SEDE_PEDIDO,
        campos: `t.estado, t.resuelto_por_tipo,
                 COUNT(*) AS cantidad`,
        grupo: 't.estado, t.resuelto_por_tipo'
    },

    devoluciones: {
        permiso: MODULOS.SERVICIO,
        tabla: 'tienda_devoluciones t',
        fecha: 't.created_at',
        sede: SEDE_PEDIDO,
        campos: `t.tipo, t.estado, COUNT(*) AS cantidad`,
        grupo: 't.tipo, t.estado'
    },

    clientes: {
        permiso: MODULOS.CLIENTES,
        tabla: 'tienda_clientes t',
        fecha: 't.created_at',
        campos: `t.tipo_persona, t.activo,
                 COUNT(*) AS cantidad`,
        grupo: 't.tipo_persona, t.activo'
    },

    productos: {
        permiso: MODULOS.CATALOGO,
        tabla: 'tienda_productos t',
        campos: 't.activo, t.visible, COUNT(*) AS cantidad',
        grupo: 't.activo, t.visible'
    },

    materiales: {
        permiso: MODULOS.CATALOGO,
        tabla: 'tienda_materiales t',
        campos: 't.activo, t.visible, COUNT(*) AS cantidad',
        grupo: 't.activo, t.visible'
    },

    inventarios: {
        permiso: MODULOS.INVENTARIOS,
        tabla: 'tienda_inventario t',
        sede: 't.sede_id = ?',
        campos: `t.sede_id, t.unidad, t.activo,
                 COUNT(*) AS cantidad,
                 SUM(t.existencia) AS existencia,
                 SUM(t.reservado) AS reservado,
                 SUM(t.existencia - t.reservado) AS disponible,
                 SUM(t.existencia - t.reservado <= t.stock_minimo)
                    AS stock_bajo`,
        grupo: 't.sede_id, t.unidad, t.activo'
    },

    pedidos_mensuales: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_pedidos t',
        fecha: 't.created_at',
        sede: 't.sede_id = ?',
        campos: `DATE_FORMAT(t.created_at,'%Y-%m') AS periodo,
                 t.moneda,
                 COUNT(*) AS cantidad`,
        grupo: "DATE_FORMAT(t.created_at,'%Y-%m'), t.moneda"
    },

    pagos_mensuales: {
        permiso: MODULOS.VENTAS,
        tabla: 'tienda_pagos t',
        fecha: 't.fecha_verificacion',
        sede: SEDE_PEDIDO,
        fijo: "t.estado = 'VERIFICADO'",
        campos: `DATE_FORMAT(t.fecha_verificacion,'%Y-%m') AS periodo,
                 t.moneda,
                 COUNT(*) AS cantidad,
                 SUM(t.monto) AS monto`,
        grupo: "DATE_FORMAT(t.fecha_verificacion,'%Y-%m'), t.moneda"
    }
});

// =====================================================
// FILTROS
// =====================================================

function validarFiltros(query, exportacion = false) {
    V.camposPermitidos(
        query,
        exportacion
            ? ['desde', 'hasta', 'sede_id', 'formato']
            : ['desde', 'hasta', 'sede_id']
    );

    const periodo = V.rangoFechas(query.desde, query.hasta);

    return {
        ...periodo,
        sede_id: V.id(query.sede_id, 'sede_id', true),
        formato: exportacion
            ? V.opcion(
                query.formato ?? 'xlsx',
                'formato',
                ['xlsx', 'pdf']
            )
            : null
    };
}

async function consultarReportes(req, filtros) {
    return conTransaccion(req.app, async c => {
        const accesos = await validarAcceso(c, req);
        const reportes = {};

        for (const [nombre, r] of Object.entries(REPORTES)) {
            if (!accesos.includes(r.permiso)) continue;

            const condiciones = [];
            const parametros = [];

            if (r.fijo) condiciones.push(r.fijo);

            if (r.fecha && filtros.desde) {
                condiciones.push(`${r.fecha} >= ?`);
                parametros.push(filtros.desde);
            }

            if (r.fecha && filtros.hasta) {
                condiciones.push(`${r.fecha} <= ?`);
                parametros.push(`${filtros.hasta} 23:59:59.999999`);
            }

            if (r.sede && filtros.sede_id !== null) {
                condiciones.push(r.sede);
                parametros.push(filtros.sede_id);
            }

            const where = condiciones.length
                ? ' WHERE ' + condiciones.join(' AND ')
                : '';

            const [filas] = await c.execute(`
                SELECT ${r.campos}
                FROM ${r.tabla}
                ${where}
                GROUP BY ${r.grupo}
                ORDER BY ${r.grupo}
                LIMIT 2001
            `, parametros);

            if (filas.length > 2000) {
                throw new R.ErrorComercial(
                    422,
                    'El reporte es demasiado amplio. Reduce el período.'
                );
            }

            reportes[nombre] = {
                fecha_referencia: r.fecha || null,
                alcance: r.fecha ? 'PERIODO' : 'ACTUAL',
                sede_aplicada: Boolean(
                    r.sede && filtros.sede_id !== null
                ),
                registros: filas
            };
        }

        validarSesion(req, req.comercial);
        return {
            periodo: {
                desde: filtros.desde,
                hasta: filtros.hasta,
                sede_id: filtros.sede_id
            },
            accesos,
            notas: NOTAS,
            reportes
        };
    });
}

// =====================================================
// EXPORTACIÓN EXCEL
// =====================================================

async function generarExcel(datos) {
    const ExcelJS = require('exceljs');
    const libro = new ExcelJS.Workbook();

    libro.creator = 'Procesados Margarita S.A.S.';

    const info = libro.addWorksheet('Alcance');

    info.addRows([
        ['REPORTE DE GESTIÓN COMERCIAL'],
        ['Desde', datos.periodo.desde || 'Sin límite'],
        ['Hasta', datos.periodo.hasta || 'Sin límite'],
        ['Sede', datos.periodo.sede_id || 'Todas las sedes'],
        ...datos.notas.map(nota => ['Nota', nota])
    ]);

    info.getColumn(1).width = 30;
    info.getColumn(2).width = 90;
    info.getColumn(2).alignment = { wrapText: true };

    for (const [nombre, reporte] of Object.entries(datos.reportes)) {
        const hoja = libro.addWorksheet(nombre);

        hoja.addRow([
            'Fecha de referencia',
            reporte.fecha_referencia || 'Estado actual'
        ]);

        hoja.addRow([
            'Filtro de sede aplicado',
            reporte.sede_aplicada ? 'Sí' : 'No'
        ]);

        const columnas = Object.keys(reporte.registros[0] || {});

        if (!columnas.length) {
            hoja.addRow(['Sin registros']);
            continue;
        }

        hoja.addRow(columnas);

        for (const fila of reporte.registros) {
            hoja.addRow(
                columnas.map(k =>
                    fila[k] == null ? null : String(fila[k])
                )
            );
        }

        hoja.columns.forEach(col => {
            col.width = 24;
        });

        hoja.getRow(3).font = {
            bold: true,
            color: { argb: 'FFFFFFFF' }
        };

        hoja.getRow(3).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF032B1D' }
        };

        hoja.views = [{
            state: 'frozen',
            ySplit: 3
        }];

        hoja.autoFilter = {
            from: { row: 3, column: 1 },
            to: { row: 3, column: columnas.length }
        };
    }

    return Buffer.from(await libro.xlsx.writeBuffer());
}

// =====================================================
// EXPORTACIÓN PDF
// =====================================================

function generarPDF(datos) {
    const PDFDocument = require('pdfkit');

    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({
            size: 'A4',
            margin: 45,
            info: {
                Title: 'Reporte de Gestión Comercial',
                Author: 'Procesados Margarita S.A.S.'
            }
        });

        const partes = [];

        doc.on('data', parte => partes.push(parte));
        doc.on('end', () => resolve(Buffer.concat(partes)));
        doc.on('error', reject);

        try {
            doc.fillColor('#032B1D')
                .font('Helvetica-Bold')
                .fontSize(20)
                .text('PROCESADOS MARGARITA S.A.S.');

            doc.fontSize(15)
                .text('Reporte de Gestión Comercial');

            doc.moveDown()
                .fillColor('#333333')
                .font('Helvetica')
                .fontSize(10);

            doc.text(`Desde: ${datos.periodo.desde || 'Sin límite'}`);
            doc.text(`Hasta: ${datos.periodo.hasta || 'Sin límite'}`);
            doc.text(`Sede: ${datos.periodo.sede_id || 'Todas'}`);

            doc.moveDown();

            for (const nota of datos.notas) {
                doc.text(`• ${nota}`);
            }

            for (const [nombre, reporte] of Object.entries(datos.reportes)) {
                if (doc.y > doc.page.height - 150) {
                    doc.addPage();
                }

                doc.moveDown()
                    .fillColor('#07533E')
                    .font('Helvetica-Bold')
                    .fontSize(14)
                    .text(
                        nombre.replace(/_/g, ' ').toUpperCase()
                    );

                doc.fillColor('#333333')
                    .font('Helvetica')
                    .fontSize(10);

                doc.text(
                    `Fecha de referencia: ${
                        reporte.fecha_referencia || 'Estado actual'
                    }`
                );

                doc.text(
                    `Filtro de sede aplicado: ${
                        reporte.sede_aplicada ? 'Sí' : 'No'
                    }`
                );

                doc.moveDown(0.5);

                if (!reporte.registros.length) {
                    doc.text('Sin registros.');
                    continue;
                }

                for (const fila of reporte.registros) {
                    const contenido = Object.entries(fila)
                        .map(([campo, valor]) =>
                            `${campo.replace(/_/g, ' ')}: ${valor ?? '-'}`
                        )
                        .join(' | ');

                    doc.text(contenido);
                    doc.moveDown(0.4);
                }
            }

            doc.end();
        } catch (error) {
            doc.destroy();
            reject(error);
        }
    });
}

// =====================================================
// RUTAS HTTP
// =====================================================

router.get('/', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, []);

    const datos = await conTransaccion(req.app, async c => {
        const accesos = await validarAcceso(c, req);
        const indicadores = {};

        for (const [clave, permiso, sql] of INDICADORES) {
            if (!accesos.includes(permiso)) continue;

            const [filas] = await c.execute(sql);
            indicadores[clave] = filas;
        }

        const [[reloj]] = await c.execute(`
            SELECT DATE_FORMAT(
                UTC_TIMESTAMP(),
                '%Y-%m-%dT%H:%i:%sZ'
            ) AS fecha_consulta
        `);

        validarSesion(req, req.comercial);
        return {
            usuario: {
                id: req.comercial.usuarioId,
                empleado_id: req.comercial.empleadoId,
                rol: req.comercial.codigoRol
            },
            fecha_consulta: reloj.fecha_consulta,
            accesos,
            indicadores,
            resumen: construirResumen(indicadores),
            alcance: 'ESTADO_ACTUAL',
            tienda_publica: '/tienda',
            panel: '/comercial',
            dias_alerta_cotizaciones: 7,
            limite_detalles: 20,
            nota_financiera:
                'Los pagos no equivalen a ventas ni ingresos conciliados.',
            notas: NOTAS
        };
    });

    return R.exito(res, datos);
}));

router.get('/reportes', R.asincrono(async (req, res) => {
    const filtros = validarFiltros(req.query);
    const datos = await consultarReportes(req, filtros);
    return R.exito(res, datos);
}));

router.get(
    ['/reportes/exportar', '/exportar'],
    R.asincrono(async (req, res) => {
        const filtros = validarFiltros(req.query, true);
        const datos = await consultarReportes(req, filtros);

        res.set('Cache-Control', 'no-store');

        if (filtros.formato === 'pdf') {
            const archivo = await generarPDF(datos);

            return res
                .attachment('reportes-comerciales.pdf')
                .type('application/pdf')
                .send(archivo);
        }

        const archivo = await generarExcel(datos);

        return res
            .attachment('reportes-comerciales.xlsx')
            .type(
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            )
            .send(archivo);
    })
);

router.use(R.manejarError);

module.exports = router;