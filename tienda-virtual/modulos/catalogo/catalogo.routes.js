'use strict';

const express = require('express');
const multer = require('multer');
const { createHash } = require('node:crypto');

const V = require('../../compartidos/backend/validaciones');
const R = require('../../compartidos/backend/respuestas');
const {
    conTransaccion
} = require('../../compartidos/backend/transacciones');

const {
    registrarAuditoria
} = require('../../servicios/auditoria.service');

const router = express.Router();

const RUTA = '/comercial-catalogo';

const ARTICULOS = Object.freeze({
    PRODUCTO: {
        tabla: 'tienda_productos',
        columna: 'producto_id',
        ruta: 'productos',
        campos: [
            'categoria_id', 'codigo', 'nombre', 'descripcion',
            'unidad', 'activo', 'visible'
        ]
    },
    MATERIAL: {
        tabla: 'tienda_materiales',
        columna: 'material_id',
        ruta: 'materiales',
        campos: [
            'categoria_id', 'codigo', 'nombre', 'descripcion',
            'tipo_material', 'proceso', 'color', 'referencia',
            'unidad', 'activo', 'visible'
        ]
    }
});

const CATEGORIA = {
    tabla: 'tienda_categorias',
    campos: [
        'nombre', 'descripcion', 'tipo', 'activo', 'orden'
    ]
};

const VARIANTE = {
    tabla: 'tienda_variantes',
    campos: [
        'producto_id', 'material_id', 'codigo', 'nombre',
        'color', 'tamano', 'presentacion', 'unidad',
        'cantidad_presentacion', 'activo'
    ]
};

const CAMPOS_PRECIO = [
    'producto_id', 'material_id', 'variante_id',
    'tipo_precio', 'modalidad', 'cantidad_base', 'unidad',
    'precio', 'moneda', 'incluye_iva', 'porcentaje_iva',
    'fecha_inicio', 'fecha_fin', 'activo', 'observacion'
];

// Paginación uniforme con Clientes e Inventarios. Solo enteros validados
// forman LIMIT/OFFSET; los filtros siguen utilizando parámetros SQL.
function paginacionSQL(limite, offset) {
    if (!Number.isSafeInteger(limite) || limite < 1 || limite > 100 ||
        !Number.isSafeInteger(offset) || offset < 0) {
        throw new R.ErrorComercial(400, 'Paginación inválida.', 'PAGINACION_INVALIDA');
    }
    return `LIMIT ${limite} OFFSET ${offset}`;
}

function conflicto(mensaje) {
    throw new R.ErrorComercial(409, mensaje);
}

function noEncontrado(mensaje) {
    throw new R.ErrorComercial(404, mensaje);
}

function condicion(mensaje) {
    throw new R.ErrorComercial(422, mensaje);
}

function json(req) {
    if (!req.is('application/json')) {
        throw new R.ErrorComercial(415);
    }
}

function db(req) {
    return req.app.get('db');
}

// =====================================================
// SEGURIDAD
// =====================================================

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');

    if (
        !req.comercial ||
        req.comercial.ruta !== RUTA ||
        !['ADM', 'SADM'].includes(req.comercial.codigoRol)
    ) {
        return next(
            new R.ErrorComercial(
                403,
                'Acceso al catálogo no autorizado.'
            )
        );
    }

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        const origen = process.env.TIENDA_ORIGEN_ADMIN;

        if (!origen || req.get('origin') !== origen) {
            return next(
                new R.ErrorComercial(403, 'Origen no autorizado.')
            );
        }
    }

    // Las operaciones de escritura no admiten parámetros de consulta.
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        try { V.camposPermitidos(req.query, []); }
        catch (error) { return next(error); }
    }

    next();
});

// Limitar el JSON también en el módulo cuando no haya sido procesado por app.js.
router.use(express.json({ limit: '128kb', strict: true }));

// =====================================================
// AUDITORÍA Y CONTROL DE VERSIONES
// =====================================================

function presentar(fila, campos) {
    const datos = { id: fila.id };

    for (const campo of campos) {
        const valor = fila[campo];

        datos[campo] = [
            'activo', 'visible', 'incluye_iva'
        ].includes(campo) && valor !== null
            ? Number(valor) === 1
            : valor;
    }

    const version = createHash('sha256')
        .update(JSON.stringify(datos))
        .digest('hex');

    return { ...datos, version };
}

function verificarVersion(version, fila, campos) {
    if (
        typeof version !== 'string' ||
        !/^[a-f0-9]{64}$/.test(version)
    ) {
        V.fallar('version', 'Consulta el registro antes de modificarlo.');
    }

    if (presentar(fila, campos).version !== version) {
        conflicto('El registro fue modificado. Actualiza la consulta.');
    }
}

async function auditar(
    c, req, entidad, accion, id, anterior, nuevo
) {
    return registrarAuditoria(c, {
        usuarioId: req.comercial.usuarioId,
        empleadoId: req.comercial.empleadoId,
        entidad,
        accion,
        registroId: id,
        anterior,
        nuevo
    });
}

async function leer(c, config, id, bloqueo = false) {
    const [filas] = await c.execute(`
        SELECT id, ${config.campos.join(',')}
        FROM ${config.tabla}
        WHERE id = ?
        ${bloqueo ? 'FOR UPDATE' : ''}
    `, [id]);

    if (!filas.length) {
        noEncontrado('Registro no encontrado.');
    }

    return filas[0];
}

async function existeRelacion(c, tabla, campo, id) {
    const [filas] = await c.execute(`
        SELECT id FROM ${tabla}
        WHERE ${campo} = ?
        LIMIT 1 FOR UPDATE
    `, [id]);

    return filas.length > 0;
}

// =====================================================
// UNIDADES DE MEDIDA
// =====================================================

async function consultarUnidades(c, bloqueo = false) {
    const [[fila]] = await c.execute(`
        SELECT valor, activo
        FROM tienda_configuracion
        WHERE clave = 'unidades_medida'
        ${bloqueo ? 'FOR UPDATE' : ''}
    `);

    if (!fila || Number(fila.activo) !== 1) {
        return [];
    }

    const lista = typeof fila.valor === 'string'
        ? JSON.parse(fila.valor)
        : fila.valor;

    if (!Array.isArray(lista)) {
        throw new Error('Configuración de unidades inválida.');
    }

    return [...new Set(
        lista
            .filter(x =>
                x &&
                [true, 1].includes(x.activo) &&
                typeof x.valor === 'string' &&
                x.valor.trim() &&
                x.valor.length <= 30
            )
            .map(x => x.valor.trim())
    )];
}

async function validarUnidad(c, unidad, anterior, publicar = false) {
    if (
        anterior &&
        anterior.unidad === unidad &&
        !publicar
    ) {
        return;
    }

    const unidades = await consultarUnidades(c, true);

    if (!unidades.includes(unidad)) {
        condicion(
            'Selecciona una unidad de medida activa en Administración.'
        );
    }
}

// =====================================================
// OPCIONES GENERALES
// =====================================================

router.get('/opciones', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, []);

    const resultado = await conTransaccion(req.app, async c => {
        const [categorias] = await c.execute(`
            SELECT id, nombre, tipo
            FROM tienda_categorias
            WHERE activo = 1
            ORDER BY orden, nombre, id
        `);

        return {
            categorias,
            unidades: await consultarUnidades(c),
            tipos_articulo: ['PRODUCTO', 'MATERIAL', 'VARIANTE'],
            tipos_categoria: ['PRODUCTO', 'MATERIAL', 'AMBOS'],
            tipos_precio: ['VENTA', 'COMPRA', 'SERVICIO'],
            modalidades: ['UNITARIO', 'LOTE'],
            moneda_predeterminada: 'COP'
        };
    });

    return R.exito(res, resultado);
}));

// =====================================================
// CATEGORÍAS
// =====================================================

function validarCategoriaDatos(body) {
    return {
        nombre: V.nombre(body.nombre),
        descripcion: V.texto(
            body.descripcion,
            'descripcion',
            { max: 16000, opcional: true, multilinea: true }
        ),
        tipo: V.opcion(
            body.tipo,
            'tipo',
            ['PRODUCTO', 'MATERIAL', 'AMBOS']
        ),
        activo: Number(V.booleano(body.activo ?? true, 'activo')),
        orden: V.entero(
            body.orden ?? 0,
            'orden',
            { max: 2147483647 }
        )
    };
}

router.get('/categorias', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, [
        'pagina', 'limite', 'buscar', 'tipo', 'activo'
    ]);

    const { pagina, limite, offset } = V.paginacion(req.query);

    const buscar = V.texto(
        req.query.buscar, 'buscar',
        { max: 150, opcional: true }
    );

    const tipo = V.opcion(
        req.query.tipo, 'tipo',
        ['PRODUCTO', 'MATERIAL', 'AMBOS'],
        { opcional: true }
    );

    const activo = V.booleano(
        req.query.activo, 'activo',
        { opcional: true }
    );

    const condiciones = [];
    const parametros = [];

    if (buscar) {
        condiciones.push('LOCATE(?, nombre) > 0');
        parametros.push(buscar);
    }

    if (tipo !== null) {
        condiciones.push('tipo = ?');
        parametros.push(tipo);
    }

    if (activo !== null) {
        condiciones.push('activo = ?');
        parametros.push(Number(activo));
    }

    const where = condiciones.length
        ? ' WHERE ' + condiciones.join(' AND ')
        : '';

    const datos = await conTransaccion(req.app, async c => {
        const [[conteo]] = await c.execute(`
            SELECT COUNT(*) AS total
            FROM tienda_categorias
            ${where}
        `, parametros);

        const [filas] = await c.execute(`
            SELECT id, ${CATEGORIA.campos.join(',')}
            FROM tienda_categorias
            ${where}
            ORDER BY orden, nombre, id
            ${paginacionSQL(limite, offset)}
        `, parametros);

        return {
            total: Number(conteo.total),
            registros: filas.map(
                fila => presentar(fila, CATEGORIA.campos)
            )
        };
    });

    return R.paginado(
        res, datos.registros, datos.total, pagina, limite
    );
}));

router.get('/categorias/:id', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, []);
    const fila = await leer(db(req), CATEGORIA, V.id(req.params.id));
    return R.exito(res, presentar(fila, CATEGORIA.campos));
}));

router.post('/categorias', R.asincrono(async (req, res) => {
    json(req);
    V.camposPermitidos(req.body, CATEGORIA.campos);

    const datos = validarCategoriaDatos(req.body);

    const resultado = await conTransaccion(req.app, async c => {
        const [r] = await c.execute(`
            INSERT INTO tienda_categorias
            (${CATEGORIA.campos.join(',')})
            VALUES (?, ?, ?, ?, ?)
        `, CATEGORIA.campos.map(k => datos[k]));

        const nuevo = await leer(c, CATEGORIA, r.insertId);

        await auditar(
            c, req, 'CATEGORIA', 'CREAR',
            r.insertId, null, nuevo
        );

        return presentar(nuevo, CATEGORIA.campos);
    });

    return R.creado(res, resultado);
}));

router.put('/categorias/:id', R.asincrono(async (req, res) => {
    json(req);

    V.camposPermitidos(req.body, [
        ...CATEGORIA.campos, 'version'
    ]);

    const id = V.id(req.params.id);
    const datos = validarCategoriaDatos(req.body);

    const resultado = await conTransaccion(req.app, async c => {
        const anterior = await leer(c, CATEGORIA, id, true);

        verificarVersion(
            req.body.version,
            anterior,
            CATEGORIA.campos
        );

        for (const [tipo, config] of Object.entries(ARTICULOS)) {
            if (![tipo, 'AMBOS'].includes(datos.tipo)) {
                if (
                    await existeRelacion(
                        c, config.tabla, 'categoria_id', id
                    )
                ) {
                    conflicto(
                        'La categoría contiene artículos incompatibles con el nuevo tipo.'
                    );
                }
            }

            if (!datos.activo) {
                const [visibles] = await c.execute(`
                    SELECT id FROM ${config.tabla}
                    WHERE categoria_id = ?
                      AND activo = 1
                      AND visible = 1
                    LIMIT 1 FOR UPDATE
                `, [id]);

                if (visibles.length) {
                    conflicto(
                        'Retira primero de publicación los artículos de esta categoría.'
                    );
                }
            }
        }

        await c.execute(`
            UPDATE tienda_categorias
            SET ${CATEGORIA.campos.map(k => `${k} = ?`).join(',')}
            WHERE id = ?
        `, [...CATEGORIA.campos.map(k => datos[k]), id]);

        const nuevo = await leer(c, CATEGORIA, id);

        const accion = Number(anterior.activo) === datos.activo
            ? 'ACTUALIZAR'
            : datos.activo ? 'ACTIVAR' : 'DESACTIVAR';

        await auditar(
            c, req, 'CATEGORIA', accion,
            id, anterior, nuevo
        );

        return presentar(nuevo, CATEGORIA.campos);
    });

    return R.exito(res, resultado, 'Categoría actualizada.');
}));

// =====================================================
// PRODUCTOS Y MATERIALES
// =====================================================

function validarArticulo(tipo, body) {
    const datos = {
        categoria_id: V.id(body.categoria_id, 'categoria_id', true),

        codigo: V.codigo(
            body.codigo, 'codigo', { opcional: true }
        ),

        nombre: V.nombre(body.nombre),

        descripcion: V.texto(
            body.descripcion, 'descripcion',
            { max: 16000, opcional: true, multilinea: true }
        ),

        unidad: V.texto(body.unidad, 'unidad', { max: 30 }),

        activo: Number(
            V.booleano(body.activo ?? true, 'activo')
        ),

        visible: Number(
            V.booleano(body.visible ?? false, 'visible')
        )
    };

    if (!datos.activo && datos.visible) {
        V.fallar('visible', 'Un artículo inactivo no puede publicarse.');
    }

    if (tipo === 'MATERIAL') {
        for (const campo of [
            'tipo_material', 'proceso', 'color', 'referencia'
        ]) {
            datos[campo] = V.texto(
                body[campo], campo,
                {
                    max: campo === 'referencia' ? 255 : 100,
                    opcional: true
                }
            );
        }
    }

    return datos;
}

async function validarCategoriaArticulo(c, tipo, datos, anterior) {
    if (datos.categoria_id === null) return;

    const fila = await leer(
        c, CATEGORIA, datos.categoria_id, true
    );

    if (![tipo, 'AMBOS'].includes(fila.tipo)) {
        condicion('La categoría no es compatible con el artículo.');
    }

    if (
        Number(fila.activo) !== 1 &&
        (
            !anterior ||
            String(anterior.categoria_id) !== String(datos.categoria_id) ||
            datos.visible
        )
    ) {
        condicion('Selecciona una categoría activa.');
    }
}

async function validarCambioUnidad(c, config, anterior, datos) {
    if (anterior.unidad === datos.unidad) return;

    for (const tabla of [
        'tienda_inventario',
        'tienda_precios_historial',
        'tienda_pedidos_detalle',
        'tienda_cotizaciones_detalle',
        'tienda_variantes'
    ]) {
        if (
            await existeRelacion(
                c, tabla, config.columna, anterior.id
            )
        ) {
            conflicto(
                'El artículo tiene registros relacionados. No es posible cambiar su unidad sin una migración controlada.'
            );
        }
    }
}

async function crearArticulo(c, req, tipo, datos) {
    const config = ARTICULOS[tipo];

    if (datos.visible) {
        condicion('Crea primero el artículo sin publicar.');
    }

    await validarCategoriaArticulo(c, tipo, datos);
    await validarUnidad(c, datos.unidad);

    const usuario = req.comercial.usuarioId;

    const columnas = [
        ...config.campos, 'creado_por', 'actualizado_por'
    ];

    const [r] = await c.execute(`
        INSERT INTO ${config.tabla}
        (${columnas.join(',')})
        VALUES (${columnas.map(() => '?').join(',')})
    `, [
        ...config.campos.map(k => datos[k]),
        usuario, usuario
    ]);

    const nuevo = await leer(c, config, r.insertId);

    await auditar(
        c, req, tipo, 'CREAR',
        r.insertId, null, nuevo
    );

    return presentar(nuevo, config.campos);
}

async function actualizarArticulo(
    c, req, tipo, id, datos, version
) {
    const config = ARTICULOS[tipo];

    const anterior = await leer(c, config, id, true);

    verificarVersion(version, anterior, config.campos);

    await validarCategoriaArticulo(c, tipo, datos, anterior);

    const publicando =
        datos.visible === 1 &&
        Number(anterior.visible) !== 1;

    const reactivando =
        datos.activo === 1 && Number(anterior.activo) !== 1;
    await validarUnidad(
        c, datos.unidad, anterior, publicando || reactivando
    );

    await validarCambioUnidad(c, config, anterior, datos);

    await c.execute(`
        UPDATE ${config.tabla}
        SET ${config.campos.map(k => `${k} = ?`).join(',')},
            actualizado_por = ?
        WHERE id = ?
    `, [
        ...config.campos.map(k => datos[k]),
        req.comercial.usuarioId,
        id
    ]);

    const nuevo = await leer(c, config, id);

    const accion = Number(anterior.activo) === datos.activo
        ? 'ACTUALIZAR'
        : datos.activo ? 'ACTIVAR' : 'DESACTIVAR';

    await auditar(
        c, req, tipo, accion,
        id, anterior, nuevo
    );

    return presentar(nuevo, config.campos);
}

for (const [tipo, config] of Object.entries(ARTICULOS)) {
    const ruta = `/${config.ruta}`;

    router.get(ruta, R.asincrono(async (req, res) => {
        V.camposPermitidos(req.query, [
            'pagina', 'limite', 'buscar',
            'categoria_id', 'activo', 'visible'
        ]);

        const { pagina, limite, offset } = V.paginacion(req.query);

        const buscar = V.texto(
            req.query.buscar, 'buscar',
            { max: 150, opcional: true }
        );

        const categoria = V.id(
            req.query.categoria_id, 'categoria_id', true
        );

        const condiciones = [];
        const parametros = [];

        if (buscar) {
            condiciones.push(`
                (
                    LOCATE(?, a.nombre) > 0
                    OR LOCATE(?, a.codigo) > 0
                )
            `);

            parametros.push(buscar, buscar);
        }

        if (categoria !== null) {
            condiciones.push('a.categoria_id = ?');
            parametros.push(categoria);
        }

        for (const campo of ['activo', 'visible']) {
            const valor = V.booleano(
                req.query[campo], campo,
                { opcional: true }
            );

            if (valor !== null) {
                condiciones.push(`a.${campo} = ?`);
                parametros.push(Number(valor));
            }
        }

        const where = condiciones.length
            ? ' WHERE ' + condiciones.join(' AND ')
            : '';

        const datos = await conTransaccion(req.app, async c => {
            const [[conteo]] = await c.execute(`
                SELECT COUNT(*) AS total
                FROM ${config.tabla} a
                ${where}
            `, parametros);

            const [filas] = await c.execute(`
                SELECT
                    a.id,
                    ${config.campos.map(k => `a.${k}`).join(',')},
                    cat.nombre AS categoria,
                    (
                        SELECT i.url
                        FROM tienda_imagenes i
                        WHERE i.${config.columna} = a.id
                          AND i.activo = 1
                        ORDER BY i.principal DESC, i.orden, i.id
                        LIMIT 1
                    ) AS imagen
                FROM ${config.tabla} a
                LEFT JOIN tienda_categorias cat
                    ON cat.id = a.categoria_id
                ${where}
                ORDER BY a.nombre, a.id
                ${paginacionSQL(limite, offset)}
            `, parametros);

            return {
                total: Number(conteo.total),
                registros: filas.map(fila => ({
                    ...presentar(fila, config.campos),
                    tipo,
                    categoria: fila.categoria,
                    imagen: fila.imagen
                }))
            };
        });

        return R.paginado(
            res, datos.registros, datos.total, pagina, limite
        );
    }));

    router.get(`${ruta}/:id`, R.asincrono(async (req, res) => {
        V.camposPermitidos(req.query, []);
        const id = V.id(req.params.id);
        const fila = await leer(db(req), config, id);

        return R.exito(res, {
            ...presentar(fila, config.campos),
            tipo
        });
    }));

    router.post(ruta, R.asincrono(async (req, res) => {
        json(req);
        V.camposPermitidos(req.body, config.campos);

        const datos = validarArticulo(tipo, req.body);

        const resultado = await conTransaccion(
            req.app,
            c => crearArticulo(c, req, tipo, datos)
        );

        return R.creado(res, resultado);
    }));

    router.put(`${ruta}/:id`, R.asincrono(async (req, res) => {
        json(req);

        V.camposPermitidos(req.body, [
            ...config.campos, 'version'
        ]);

        const id = V.id(req.params.id);
        const datos = validarArticulo(tipo, req.body);

        const resultado = await conTransaccion(
            req.app,
            c => actualizarArticulo(
                c, req, tipo, id, datos, req.body.version
            )
        );

        return R.exito(res, resultado, 'Artículo actualizado.');
    }));
}

// =====================================================
// VARIANTES
// =====================================================

const CAMPOS_VARIANTE_EDITABLES = [
    'codigo', 'nombre', 'color', 'tamano',
    'presentacion', 'unidad', 'cantidad_presentacion', 'activo'
];

function validarVariante(body) {
    return {
        codigo: V.codigo(
            body.codigo, 'codigo', { opcional: true }
        ),

        nombre: V.nombre(body.nombre),

        color: V.texto(
            body.color, 'color', { max: 100, opcional: true }
        ),

        tamano: V.texto(
            body.tamano, 'tamano', { max: 80, opcional: true }
        ),

        presentacion: V.texto(
            body.presentacion, 'presentacion',
            { max: 100, opcional: true }
        ),

        unidad: V.texto(
            body.unidad, 'unidad', { max: 30, opcional: true }
        ),

        cantidad_presentacion: V.cantidad(
            body.cantidad_presentacion ?? '1',
            'cantidad_presentacion'
        ),

        activo: Number(
            V.booleano(body.activo ?? true, 'activo')
        )
    };
}

function padreVariante(fila) {
    const producto = fila.producto_id != null;
    const material = fila.material_id != null;
    if (producto === material) {
        conflicto('La variante no tiene un único artículo principal. Requiere conciliación.');
    }
    return producto
        ? { tipo: 'PRODUCTO', id: V.id(fila.producto_id, 'producto_id') }
        : { tipo: 'MATERIAL', id: V.id(fila.material_id, 'material_id') };
}

router.get('/variantes', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, [
        'tipo', 'articulo_id', 'pagina', 'limite'
    ]);

    const tipo = V.opcion(
        req.query.tipo,
        'tipo',
        ['PRODUCTO', 'MATERIAL']
    );

    const id = V.id(req.query.articulo_id, 'articulo_id');
    const config = ARTICULOS[tipo];

    const { pagina, limite, offset } = V.paginacion(req.query);

    const datos = await conTransaccion(req.app, async c => {
        await leer(c, config, id);

        const [[conteo]] = await c.execute(`
            SELECT COUNT(*) AS total
            FROM tienda_variantes
            WHERE ${config.columna} = ?
        `, [id]);

        const [filas] = await c.execute(`
            SELECT id, ${VARIANTE.campos.join(',')}
            FROM tienda_variantes
            WHERE ${config.columna} = ?
            ORDER BY nombre, id
            ${paginacionSQL(limite, offset)}
        `, [id]);

        return {
            total: Number(conteo.total),
            registros: filas.map(
                fila => presentar(fila, VARIANTE.campos)
            )
        };
    });

    return R.paginado(
        res, datos.registros, datos.total, pagina, limite
    );
}));

router.post('/variantes', R.asincrono(async (req, res) => {
    json(req);

    V.camposPermitidos(req.body, [
        'tipo', 'articulo_id', ...CAMPOS_VARIANTE_EDITABLES
    ]);

    const tipo = V.opcion(
        req.body.tipo, 'tipo', ['PRODUCTO', 'MATERIAL']
    );

    const id = V.id(req.body.articulo_id, 'articulo_id');
    const datos = validarVariante(req.body);

    const resultado = await conTransaccion(req.app, async c => {
        const padre = await leer(c, ARTICULOS[tipo], id, true);

        if (Number(padre.activo) !== 1 && datos.activo) {
            condicion('El artículo principal está inactivo.');
        }

        await validarUnidad(
            c, datos.unidad || padre.unidad
        );

        const valores = {
            producto_id: tipo === 'PRODUCTO' ? id : null,
            material_id: tipo === 'MATERIAL' ? id : null,
            ...datos
        };

        const [r] = await c.execute(`
            INSERT INTO tienda_variantes
            (${VARIANTE.campos.join(',')}, creado_por, actualizado_por)
            VALUES (
                ${VARIANTE.campos.map(() => '?').join(',')},
                ?, ?
            )
        `, [
            ...VARIANTE.campos.map(k => valores[k]),
            req.comercial.usuarioId,
            req.comercial.usuarioId
        ]);

        const nuevo = await leer(c, VARIANTE, r.insertId);

        await auditar(
            c, req, 'VARIANTE', 'CREAR',
            r.insertId, null, nuevo
        );

        return presentar(nuevo, VARIANTE.campos);
    });

    return R.creado(res, resultado);
}));

router.put('/variantes/:id', R.asincrono(async (req, res) => {
    json(req);

    V.camposPermitidos(req.body, [
        ...CAMPOS_VARIANTE_EDITABLES, 'version'
    ]);

    const id = V.id(req.params.id);
    const datos = validarVariante(req.body);

    const resultado = await conTransaccion(req.app, async c => {
        const referencia = await leer(c, VARIANTE, id);
        const padre = padreVariante(referencia);

        const articulo = await leer(
            c, ARTICULOS[padre.tipo], padre.id, true
        );

        const anterior = await leer(c, VARIANTE, id, true);
        const padreActual = padreVariante(anterior);
        if (padreActual.tipo !== padre.tipo || padreActual.id !== padre.id) {
            conflicto('El artículo principal de la variante cambió. Actualiza la consulta.');
        }
        verificarVersion(
            req.body.version, anterior, VARIANTE.campos
        );

        if (Number(articulo.activo) !== 1 && datos.activo) {
            condicion('El artículo principal está inactivo.');
        }

        const unidadAnterior =
            anterior.unidad || articulo.unidad;

        const unidadNueva =
            datos.unidad || articulo.unidad;

        const reactivando =
            datos.activo === 1 && Number(anterior.activo) !== 1;

        if (unidadAnterior !== unidadNueva || reactivando) {
            await validarUnidad(c, unidadNueva);
        }

        if (
            unidadAnterior !== unidadNueva ||
            V.cantidad(anterior.cantidad_presentacion) !==
                datos.cantidad_presentacion
        ) {
            for (const tabla of [
                'tienda_inventario',
                'tienda_precios_historial',
                'tienda_pedidos_detalle',
                'tienda_cotizaciones_detalle'
            ]) {
                if (
                    await existeRelacion(
                        c, tabla, 'variante_id', id
                    )
                ) {
                    conflicto(
                        'La variante tiene operaciones relacionadas y no admite cambios de unidad o presentación cuantitativa.'
                    );
                }
            }
        }

        await c.execute(`
            UPDATE tienda_variantes
            SET ${
                CAMPOS_VARIANTE_EDITABLES
                    .map(k => `${k} = ?`).join(',')
            },
                actualizado_por = ?
            WHERE id = ?
        `, [
            ...CAMPOS_VARIANTE_EDITABLES.map(k => datos[k]),
            req.comercial.usuarioId,
            id
        ]);

        const nuevo = await leer(c, VARIANTE, id);

        await auditar(
            c, req, 'VARIANTE', 'ACTUALIZAR',
            id, anterior, nuevo
        );

        return presentar(nuevo, VARIANTE.campos);
    });

    return R.exito(res, resultado, 'Variante actualizada.');
}));

// =====================================================
// IDENTIFICAR OBJETIVO COMERCIAL
// =====================================================

const DESTINOS = Object.freeze({
    PRODUCTO: 'producto_id',
    MATERIAL: 'material_id',
    VARIANTE: 'variante_id'
});

function validarDestino(tipo, id) {
    return {
        tipo: V.opcion(tipo, 'tipo', Object.keys(DESTINOS)),
        id: V.id(id, 'articulo_id')
    };
}

async function consultarDestino(c, destino, bloqueo = false) {
    if (destino.tipo !== 'VARIANTE') {
        const fila = await leer(
            c, ARTICULOS[destino.tipo], destino.id, bloqueo
        );

        return {
            unidad: fila.unidad,
            activo: Number(fila.activo) === 1
        };
    }

    const referencia = await leer(c, VARIANTE, destino.id);
    const padre = padreVariante(referencia);

    const articulo = await leer(
        c, ARTICULOS[padre.tipo], padre.id, bloqueo
    );

    const variante = await leer(
        c, VARIANTE, destino.id, bloqueo
    );
    const padreActual = padreVariante(variante);
    if (padreActual.tipo !== padre.tipo || padreActual.id !== padre.id) {
        conflicto('El artículo principal de la variante cambió. Actualiza la consulta.');
    }

    return {
        unidad: variante.unidad || articulo.unidad,
        activo:
            Number(variante.activo) === 1 &&
            Number(articulo.activo) === 1
    };
}

// =====================================================
// HISTORIAL DE PRECIOS
// =====================================================

const SELECT_PRECIO = `
    id, producto_id, material_id, variante_id,
    tipo_precio, modalidad, cantidad_base,
    unidad, precio, moneda, incluye_iva, porcentaje_iva,
    DATE_FORMAT(fecha_inicio, '%Y-%m-%d %H:%i:%s') AS fecha_inicio,
    DATE_FORMAT(fecha_fin, '%Y-%m-%d %H:%i:%s') AS fecha_fin,
    activo, observacion
`;

function fechaHora(valor, campo, opcional = false) {
    if (opcional && (valor == null || valor === '')) {
        return null;
    }

    if (typeof valor !== 'string') {
        V.fallar(campo, 'Fecha y hora inválidas.');
    }

    const partes = valor.match(
        /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/
    );

    if (!partes) {
        V.fallar(campo, 'Utiliza el formato de fecha y hora local.');
    }

    V.fecha(partes[1], campo);

    if (
        Number(partes[2]) > 23 ||
        Number(partes[3]) > 59 ||
        Number(partes[4] ?? 0) > 59
    ) {
        V.fallar(campo, 'Hora inválida.');
    }

    return `${partes[1]} ${partes[2]}:${partes[3]}:${partes[4] || '00'}`;
}

async function ahoraBD(c) {
    const [[fila]] = await c.execute(`
        SELECT DATE_FORMAT(
            NOW(), '%Y-%m-%d %H:%i:%s'
        ) AS ahora
    `);

    return fila.ahora;
}

async function leerPrecio(c, id, bloqueo = false) {
    const [[fila]] = await c.execute(`
        SELECT ${SELECT_PRECIO}
        FROM tienda_precios_historial
        WHERE id = ?
        ${bloqueo ? 'FOR UPDATE' : ''}
    `, [id]);

    if (!fila) noEncontrado('Precio no encontrado.');
    return fila;
}

function destinoPrecio(fila) {
    const asociados = Object.entries(DESTINOS)
        .filter(([, campo]) => fila[campo] != null);
    if (asociados.length !== 1) {
        conflicto('El precio no tiene un único artículo relacionado. Requiere conciliación.');
    }
    const [tipo, campo] = asociados[0];
    return { tipo, id: V.id(fila[campo], campo) };
}

router.get('/precios', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, [
        'tipo', 'articulo_id', 'tipo_precio',
        'modalidad', 'activo', 'vigente', 'pagina', 'limite'
    ]);

    const { pagina, limite, offset } = V.paginacion(req.query);

    const tipo = V.opcion(
        req.query.tipo, 'tipo',
        Object.keys(DESTINOS),
        { opcional: true }
    );

    const id = V.id(
        req.query.articulo_id, 'articulo_id', true
    );

    if ((tipo === null) !== (id === null)) {
        V.fallar('articulo_id', 'Indica el tipo y el artículo.');
    }

    const condiciones = [];
    const parametros = [];

    if (tipo !== null) {
        condiciones.push(`${DESTINOS[tipo]} = ?`);
        parametros.push(id);
    }

    for (const [campo, opciones] of [
        ['tipo_precio', ['VENTA', 'COMPRA', 'SERVICIO']],
        ['modalidad', ['UNITARIO', 'LOTE']]
    ]) {
        const valor = V.opcion(
            req.query[campo], campo,
            opciones, { opcional: true }
        );

        if (valor !== null) {
            condiciones.push(`${campo} = ?`);
            parametros.push(valor);
        }
    }

    const activo = V.booleano(
        req.query.activo, 'activo', { opcional: true }
    );

    if (activo !== null) {
        condiciones.push('activo = ?');
        parametros.push(Number(activo));
    }

    const vigente = V.booleano(
        req.query.vigente, 'vigente', { opcional: true }
    );

    if (vigente !== null) {
        const criterio = `
            (activo = 1 AND fecha_inicio <= NOW()
             AND (fecha_fin IS NULL OR fecha_fin > NOW()))
        `;

        condiciones.push(
            vigente ? criterio : `NOT ${criterio}`
        );
    }

    const where = condiciones.length
        ? ' WHERE ' + condiciones.join(' AND ')
        : '';

    const datos = await conTransaccion(req.app, async c => {
        const [[conteo]] = await c.execute(`
            SELECT COUNT(*) AS total
            FROM tienda_precios_historial
            ${where}
        `, parametros);

        const [filas] = await c.execute(`
            SELECT ${SELECT_PRECIO},
                (
                    activo = 1 AND fecha_inicio <= NOW()
                    AND (fecha_fin IS NULL OR fecha_fin > NOW())
                ) AS vigente
            FROM tienda_precios_historial
            ${where}
            ORDER BY fecha_inicio DESC, id DESC
            ${paginacionSQL(limite, offset)}
        `, parametros);

        return {
            total: Number(conteo.total),
            registros: filas.map(fila => ({
                ...presentar(fila, CAMPOS_PRECIO),
                vigente: Number(fila.vigente) === 1
            }))
        };
    });

    return R.paginado(
        res, datos.registros, datos.total, pagina, limite
    );
}));

router.get('/precios/agrupados', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, [
        'tipo', 'articulo_id', 'tipo_precio',
        'modalidad', 'activo', 'vigente', 'pagina', 'limite'
    ]);

    const { pagina, limite, offset } = V.paginacion(req.query);

    const tipo = V.opcion(
        req.query.tipo, 'tipo',
        Object.keys(DESTINOS),
        { opcional: true }
    );

    const id = V.id(
        req.query.articulo_id, 'articulo_id', true
    );

    if ((tipo === null) !== (id === null)) {
        V.fallar('articulo_id', 'Indica el tipo y el artículo.');
    }

    const condiciones = [];
    const parametros = [];

    if (tipo !== null) {
        condiciones.push(`${DESTINOS[tipo]} = ?`);
        parametros.push(id);
    }

    for (const [campo, opciones] of [
        ['tipo_precio', ['VENTA', 'COMPRA', 'SERVICIO']],
        ['modalidad', ['UNITARIO', 'LOTE']]
    ]) {
        const valor = V.opcion(
            req.query[campo], campo,
            opciones, { opcional: true }
        );

        if (valor !== null) {
            condiciones.push(`${campo} = ?`);
            parametros.push(valor);
        }
    }

    const activo = V.booleano(
        req.query.activo, 'activo', { opcional: true }
    );

    if (activo !== null) {
        condiciones.push('activo = ?');
        parametros.push(Number(activo));
    }

    const vigente = V.booleano(
        req.query.vigente, 'vigente', { opcional: true }
    );

    if (vigente !== null) {
        const criterio = `
            (activo = 1 AND fecha_inicio <= NOW()
             AND (fecha_fin IS NULL OR fecha_fin > NOW()))
        `;

        condiciones.push(
            vigente ? criterio : `NOT ${criterio}`
        );
    }

    const where = condiciones.length
        ? ' WHERE ' + condiciones.join(' AND ')
        : '';

    // Paginar familias de precios, no filas: un artículo y tipo de precio
    // conservan sus dos modalidades en la misma página.
    const grupos = `
        SELECT producto_id, material_id, variante_id, tipo_precio,
            COUNT(*) AS registros,
            SUM(modalidad = 'UNITARIO') AS unitarios,
            SUM(modalidad = 'LOTE') AS lotes,
            MIN(CASE WHEN modalidad='UNITARIO' AND moneda='COP' AND activo=1
                AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW())
                THEN precio END) AS unitario_min,
            MAX(CASE WHEN modalidad='UNITARIO' AND moneda='COP' AND activo=1
                AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW())
                THEN precio END) AS unitario_max,
            MIN(CASE WHEN modalidad='LOTE' AND moneda='COP' AND activo=1
                AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW())
                THEN precio END) AS lote_min,
            MAX(CASE WHEN modalidad='LOTE' AND moneda='COP' AND activo=1
                AND fecha_inicio<=NOW() AND (fecha_fin IS NULL OR fecha_fin>NOW())
                THEN precio END) AS lote_max
        FROM tienda_precios_historial
        ${where}
        GROUP BY producto_id, material_id, variante_id, tipo_precio
    `;
    const d = await conTransaccion(req.app, async c => {
        const [[conteo]] = await c.execute(
            `SELECT COUNT(*) AS total FROM (${grupos}) g`, parametros);
        const [registros] = await c.execute(`
            SELECT g.*, COALESCE(p.nombre,m.nombre,v.nombre) AS nombre,
                   COALESCE(p.unidad,m.unidad,v.unidad) AS unidad
            FROM (${grupos}) g
            LEFT JOIN tienda_productos p ON p.id=g.producto_id
            LEFT JOIN tienda_materiales m ON m.id=g.material_id
            LEFT JOIN tienda_variantes v ON v.id=g.variante_id
            ORDER BY nombre,tipo_precio,g.producto_id,g.material_id,g.variante_id
            ${paginacionSQL(limite, offset)}
        `, parametros);
        return { total: Number(conteo.total), registros };
    });
    return R.paginado(res,d.registros,d.total,pagina,limite);
}));

router.get('/precios/:id', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, []);
    const fila = await leerPrecio(db(req), V.id(req.params.id));

    return R.exito(
        res,
        presentar(fila, CAMPOS_PRECIO)
    );
}));

function prepararRegistroPrecio(b) {
    V.camposPermitidos(b, [
        'tipo', 'articulo_id', 'tipo_precio', 'modalidad',
        'cantidad_base', 'precio', 'moneda',
        'incluye_iva', 'porcentaje_iva', 'fecha_inicio',
        'fecha_fin', 'observacion',
        'reemplazar_id', 'reemplazar_version'
    ]);

    const destino = validarDestino(b.tipo, b.articulo_id);

    const modalidad = V.opcion(
        b.modalidad, 'modalidad', ['UNITARIO', 'LOTE']
    );

    const cantidadBase = V.cantidad(
        b.cantidad_base ?? '1', 'cantidad_base'
    );

    if (
        modalidad === 'UNITARIO' &&
        cantidadBase !== '1.000'
    ) {
        V.fallar('cantidad_base', 'El precio unitario debe tener base 1.');
    }

    const moneda = V.texto(
        b.moneda ?? 'COP',
        'moneda',
        { min: 3, max: 3 }
    ).toUpperCase();

    // El flujo comercial actual y los pagos operan en pesos colombianos.
    if (moneda !== 'COP') {
        V.fallar('moneda', 'Solo se admiten nuevos precios en COP.');
    }

    const incluyeIva = V.booleano(
        b.incluye_iva, 'incluye_iva', { opcional: true }
    );

    const porcentajeIva = V.porcentaje(
        b.porcentaje_iva, 'porcentaje_iva',
        { opcional: true }
    );

    if ((incluyeIva === null) !== (porcentajeIva === null)) {
        V.fallar(
            'porcentaje_iva',
            'Configura ambos campos de IVA o deja ambos pendientes.'
        );
    }

    const datos = {
        producto_id: destino.tipo === 'PRODUCTO' ? destino.id : null,
        material_id: destino.tipo === 'MATERIAL' ? destino.id : null,
        variante_id: destino.tipo === 'VARIANTE' ? destino.id : null,

        tipo_precio: V.opcion(
            b.tipo_precio, 'tipo_precio',
            ['VENTA', 'COMPRA', 'SERVICIO']
        ),

        modalidad,
        cantidad_base: cantidadBase,
        precio: V.precio(b.precio),
        moneda,

        incluye_iva: incluyeIva === null
            ? null : Number(incluyeIva),

        porcentaje_iva: porcentajeIva,

        fecha_inicio: fechaHora(
            b.fecha_inicio, 'fecha_inicio', true
        ),

        fecha_fin: fechaHora(
            b.fecha_fin, 'fecha_fin', true
        ),

        activo: 1,

        observacion: V.texto(
            b.observacion, 'observacion',
            { max: 500, opcional: true }
        )
    };

    const reemplazar = V.id(
        b.reemplazar_id, 'reemplazar_id', true
    );

    if (reemplazar === null && b.reemplazar_version != null && b.reemplazar_version !== '') {
        V.fallar('reemplazar_version', 'La versión solo corresponde al precio que se reemplaza.');
    }

    return { destino, datos, reemplazar, reemplazarVersion: b.reemplazar_version };
}

async function registrarPrecio(c, req, preparado, ahoraCompartida = null) {
    const { destino, datos, reemplazar, reemplazarVersion } = preparado;
        const articulo = await consultarDestino(c, destino, true);

        if (!articulo.activo) {
            condicion('El artículo no está activo.');
        }

        datos.unidad = V.texto(
            articulo.unidad, 'unidad', { max: 30 }
        );

        await validarUnidad(c, datos.unidad);

        const ahora = ahoraCompartida ?? await ahoraBD(c);

        datos.fecha_inicio = datos.fecha_inicio || ahora;

        if (datos.fecha_inicio < ahora) {
            condicion('No se permite crear precios retroactivos.');
        }

        if (
            datos.fecha_fin &&
            datos.fecha_fin <= datos.fecha_inicio
        ) {
            condicion('La fecha final debe ser posterior a la inicial.');
        }

        const condiciones = [
            `${DESTINOS[destino.tipo]} = ?`,
            'tipo_precio = ?',
            'modalidad = ?',
            'cantidad_base = ?',
            'moneda = ?',
            'activo = 1',
            '(fecha_fin IS NULL OR fecha_fin > ?)'
        ];

        const parametros = [
            destino.id,
            datos.tipo_precio,
            datos.modalidad,
            datos.cantidad_base,
            datos.moneda,
            datos.fecha_inicio
        ];

        if (datos.fecha_fin) {
            condiciones.push('fecha_inicio < ?');
            parametros.push(datos.fecha_fin);
        }

        const [solapados] = await c.execute(`
            SELECT ${SELECT_PRECIO}
            FROM tienda_precios_historial
            WHERE ${condiciones.join(' AND ')}
            FOR UPDATE
        `, parametros);

        if (solapados.length) {
            if (
                solapados.length !== 1 ||
                Number(solapados[0].id) !== reemplazar
            ) {
                conflicto(
                    'Existe un precio con vigencia superpuesta. Selecciona explícitamente el precio que deseas reemplazar.'
                );
            }

            const anterior = solapados[0];

            verificarVersion(
                reemplazarVersion,
                anterior,
                CAMPOS_PRECIO
            );

            if (anterior.fecha_inicio >= datos.fecha_inicio) {
                conflicto('La nueva vigencia no puede comenzar antes del precio anterior.');
            }

            await c.execute(`
                UPDATE tienda_precios_historial
                SET fecha_fin = ?, actualizado_por = ?
                WHERE id = ?
            `, [
                datos.fecha_inicio,
                req.comercial.usuarioId,
                anterior.id
            ]);

            const cerrado = await leerPrecio(c, anterior.id);

            await auditar(
                c, req, 'PRECIO', 'ACTUALIZAR',
                anterior.id, anterior, cerrado
            );

        } else if (reemplazar !== null) {
            conflicto('El precio seleccionado no corresponde a una vigencia superpuesta.');
        }

        const [r] = await c.execute(`
            INSERT INTO tienda_precios_historial
            (${CAMPOS_PRECIO.join(',')}, creado_por, actualizado_por)
            VALUES (
                ${CAMPOS_PRECIO.map(() => '?').join(',')},
                ?, ?
            )
        `, [
            ...CAMPOS_PRECIO.map(k => datos[k]),
            req.comercial.usuarioId,
            req.comercial.usuarioId
        ]);

        const nuevo = await leerPrecio(c, r.insertId);

        await auditar(
            c, req, 'PRECIO', 'CREAR',
            r.insertId, null, nuevo
        );

        return presentar(nuevo, CAMPOS_PRECIO);
}

router.post('/precios', R.asincrono(async (req, res) => {
    json(req);
    const preparado = prepararRegistroPrecio(req.body);
    const resultado = await conTransaccion(req.app, c => registrarPrecio(c, req, preparado));
    return R.creado(res, resultado, 'Precio registrado sin eliminar el historial anterior.');
}));

// Alta atómica del unitario y del precio mayorista. Si cualquiera falla,
// se revierten ambos precios y sus auditorías.
router.post('/precios/conjunto', R.asincrono(async (req, res) => {
    json(req);
    V.camposPermitidos(req.body, ['precios']);
    const entradas = req.body.precios;
    if (!Array.isArray(entradas) || entradas.length !== 2) {
        V.fallar('precios', 'Se requieren exactamente dos modalidades.');
    }
    const [a,b] = entradas.map(prepararRegistroPrecio);
    if (a.destino.tipo !== b.destino.tipo || a.destino.id !== b.destino.id ||
        a.datos.tipo_precio !== b.datos.tipo_precio ||
        a.datos.modalidad === b.datos.modalidad ||
        a.datos.fecha_inicio !== b.datos.fecha_inicio ||
        a.datos.fecha_fin !== b.datos.fecha_fin ||
        a.reemplazar !== null || b.reemplazar !== null) {
        V.fallar('precios', 'Selecciona un artículo y dos modalidades nuevas con la misma vigencia.');
    }
    const resultado = await conTransaccion(req.app, async c => {
        await consultarDestino(c,a.destino,true);
        const ahora = await ahoraBD(c);
        return [
            await registrarPrecio(c,req,a,ahora),
            await registrarPrecio(c,req,b,ahora)
        ];
    });
    return R.creado(res, resultado, 'Precio unitario y mayorista registrados juntos.');
}));

// Cierre de vigencia sin modificar importes históricos.

router.patch('/precios/:id/cerrar', R.asincrono(async (req, res) => {
    json(req);

    V.camposPermitidos(req.body, ['version', 'fecha_fin']);

    const id = V.id(req.params.id);

    const resultado = await conTransaccion(req.app, async c => {
        const referencia = await leerPrecio(c, id);
        const destino = destinoPrecio(referencia);
        await consultarDestino(c, destino, true);

        const anterior = await leerPrecio(c, id, true);
        const actual = destinoPrecio(anterior);
        if (actual.tipo !== destino.tipo || actual.id !== destino.id) {
            conflicto('El artículo asociado al precio cambió. Actualiza la consulta.');
        }
        verificarVersion(
            req.body.version, anterior, CAMPOS_PRECIO
        );

        const ahora = await ahoraBD(c);

        const fin = fechaHora(
            req.body.fecha_fin, 'fecha_fin', true
        ) || ahora;

        if (
            Number(anterior.activo) !== 1 ||
            fin < ahora ||
            fin <= anterior.fecha_inicio ||
            (anterior.fecha_fin && fin >= anterior.fecha_fin)
        ) {
            condicion('No es posible aplicar la fecha de cierre indicada.');
        }

        await c.execute(`
            UPDATE tienda_precios_historial
            SET fecha_fin = ?, actualizado_por = ?
            WHERE id = ?
        `, [fin, req.comercial.usuarioId, id]);

        const nuevo = await leerPrecio(c, id);

        await auditar(
            c, req, 'PRECIO', 'ACTUALIZAR',
            id, anterior, nuevo
        );

        return presentar(nuevo, CAMPOS_PRECIO);
    });

    return R.exito(res, resultado, 'Vigencia finalizada o programada.');
}));

// Cancelar únicamente un precio futuro que todavía no fue utilizado.

router.patch('/precios/:id/cancelar', R.asincrono(async (req, res) => {
    json(req);
    V.camposPermitidos(req.body, ['version']);

    const id = V.id(req.params.id);

    const resultado = await conTransaccion(req.app, async c => {
        const referencia = await leerPrecio(c, id);
        const destino = destinoPrecio(referencia);
        await consultarDestino(c, destino, true);

        const anterior = await leerPrecio(c, id, true);
        const actual = destinoPrecio(anterior);
        if (actual.tipo !== destino.tipo || actual.id !== destino.id) {
            conflicto('El artículo asociado al precio cambió. Actualiza la consulta.');
        }
        verificarVersion(
            req.body.version, anterior, CAMPOS_PRECIO
        );

        if (
            Number(anterior.activo) !== 1 ||
            anterior.fecha_inicio <= await ahoraBD(c)
        ) {
            condicion('Solo pueden cancelarse precios futuros activos.');
        }

        for (const tabla of [
            'tienda_pedidos_detalle',
            'tienda_cotizaciones_detalle'
        ]) {
            if (await existeRelacion(c, tabla, 'precio_id', id)) {
                conflicto('El precio ya tiene operaciones relacionadas.');
            }
        }

        await c.execute(`
            UPDATE tienda_precios_historial
            SET activo = 0, actualizado_por = ?
            WHERE id = ?
        `, [req.comercial.usuarioId, id]);

        const nuevo = await leerPrecio(c, id);

        await auditar(
            c, req, 'PRECIO', 'DESACTIVAR',
            id, anterior, nuevo
        );

        return presentar(nuevo, CAMPOS_PRECIO);
    });

    return R.exito(res, resultado, 'Precio futuro cancelado.');
}));

// =====================================================
// ARCHIVOS MULTIPART
// =====================================================

function recibirArchivo(maxCampos, maxCampo) {
    const cargar = multer({
        storage: multer.memoryStorage(),
        limits: {
            fileSize: 5 * 1024 * 1024,
            files: 1,
            fields: maxCampos,
            fieldSize: maxCampo,
            parts: maxCampos + 1
        }
    }).single('archivo');

    return (req, res, next) => {
        if (!req.is('multipart/form-data')) {
            return next(new R.ErrorComercial(415));
        }

        cargar(req, res, error => {
            if (error) {
                return next(
                    error.code === 'LIMIT_FILE_SIZE'
                        ? new R.ErrorComercial(413)
                        : new R.ErrorComercial(400, 'Archivo inválido.')
                );
            }

            if (!req.file || !Buffer.isBuffer(req.file.buffer) || !req.file.buffer.length) {
                return next(
                    new R.ErrorComercial(400, 'Selecciona un archivo.')
                );
            }

            next();
        });
    };
}

const recibirImagen = recibirArchivo(6, 2048);
const recibirExcel = recibirArchivo(4, 2 * 1024 * 1024);

async function ejecutarServicio(servicio, metodo, datos) {
    try {
        return await servicio[metodo](datos);
    } catch (error) {
        // Conservar los errores propios y el código de COMMIT incierto.
        if (
            error instanceof R.ErrorComercial ||
            error?.code === 'COMERCIAL_COMMIT_INCIERTO'
        ) {
            throw error;
        }
        if (
            [400, 403, 404, 409, 413, 415, 422].includes(error?.status)
        ) {
            throw new R.ErrorComercial(error.status, error.message);
        }

        if ([502, 503].includes(error?.status)) {
            throw new R.ErrorComercial(503);
        }

        throw error;
    }
}

// =====================================================
// IMÁGENES DE PRODUCTOS, MATERIALES Y VARIANTES
// =====================================================

router.get('/imagenes', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, ['tipo', 'articulo_id']);

    const destino = validarDestino(
        req.query.tipo, req.query.articulo_id
    );

    const filas = await conTransaccion(req.app, async c => {
        await consultarDestino(c, destino);
        const [registros] = await c.execute(`
            SELECT id, proveedor, url, texto_alt,
                   orden, principal, activo
            FROM tienda_imagenes
            WHERE ${DESTINOS[destino.tipo]} = ?
            ORDER BY principal DESC, orden, id
            LIMIT 1001
        `, [destino.id]);
        if (registros.length > 1000) {
            condicion('El historial de imágenes supera el límite de consulta. Requiere revisión.');
        }
        return registros;
    });
    return R.exito(res, filas);
}));

router.post('/imagenes', recibirImagen, R.asincrono(async (req, res) => {
    V.camposPermitidos(req.body, [
        'tipo', 'articulo_id', 'texto_alt',
        'principal', 'orden', 'reemplazar_id'
    ]);

    const destino = validarDestino(
        req.body.tipo, req.body.articulo_id
    );

    const reemplazar = V.id(
        req.body.reemplazar_id, 'reemplazar_id', true
    );

    const datos = {
        tipo: destino.tipo,
        id: destino.id,
        buffer: req.file.buffer,
        usuario_id: req.comercial.usuarioId,

        texto_alt: V.texto(
            req.body.texto_alt, 'texto_alt',
            { max: 255, opcional: true }
        ) || '',

        principal: V.booleano(
            req.body.principal, 'principal',
            { opcional: true }
        ) ?? false,

        orden: V.entero(
            req.body.orden, 'orden',
            { max: 100000, opcional: true }
        ) ?? 0
    };

    if (reemplazar !== null) {
        datos.reemplazar_id = reemplazar;
    }

    const servicio = require('../../servicios/imagenes.service');

    const resultado = await ejecutarServicio(
        servicio, 'subirImagen', datos
    );

    return R.creado(res, {
        id: resultado.id,
        url: resultado.url,
        reemplazada_id: resultado.reemplazada_id
    });
}));

router.patch('/imagenes/:id', R.asincrono(async (req, res) => {
    json(req);

    V.camposPermitidos(req.body, [
        'tipo', 'articulo_id',
        'texto_alt', 'orden', 'principal', 'activo'
    ]);

    const destino = validarDestino(
        req.body.tipo, req.body.articulo_id
    );

    const datos = {
        tipo: destino.tipo,
        id: destino.id,
        imagen_id: V.id(req.params.id),
        usuario_id: req.comercial.usuarioId
    };

    let cambios = 0;

    if (Object.hasOwn(req.body, 'texto_alt')) {
        datos.texto_alt = V.texto(
            req.body.texto_alt, 'texto_alt',
            { max: 255, opcional: true }
        ) || '';

        cambios++;
    }

    if (Object.hasOwn(req.body, 'orden')) {
        datos.orden = V.entero(
            req.body.orden, 'orden', { max: 100000 }
        );

        cambios++;
    }

    for (const campo of ['principal', 'activo']) {
        if (Object.hasOwn(req.body, campo)) {
            datos[campo] = V.booleano(req.body[campo], campo);
            cambios++;
        }
    }

    if (!cambios) {
        V.fallar('datos', 'Indica qué información deseas modificar.');
    }

    const servicio = require('../../servicios/imagenes.service');

    const resultado = await ejecutarServicio(
        servicio, 'editarImagen', datos
    );

    return R.exito(res, resultado, 'Imagen actualizada.');
}));

// =====================================================
// PREVISUALIZACIÓN DE EXCEL
// =====================================================

router.post(
    '/excel/previsualizar',
    recibirExcel,
    R.asincrono(async (req, res) => {
        V.camposPermitidos(req.body, ['tipo']);

        const tipo = V.opcion(
            req.body.tipo, 'tipo', ['PRODUCTO', 'MATERIAL']
        );

        const servicio = require('../../servicios/excel.service');

        let resultado;

        try {
            resultado = await servicio.previsualizarImportacion(
                req.file.buffer, tipo
            );
        } catch (error) {
            if (error.status === 400) {
                throw new R.ErrorComercial(400, error.message);
            }

            throw new R.ErrorComercial(
                400, 'No se pudo interpretar el archivo Excel.'
            );
        }

        return R.exito(res, resultado);
    })
);

// =====================================================
// IMPORTACIÓN CONTROLADA DE EXCEL
// =====================================================

router.post('/excel/importar', recibirExcel, R.asincrono(async (req, res) => {
    V.camposPermitidos(req.body, [
        'tipo', 'sha256', 'confirmar_advertencias', 'acciones'
    ]);

    const tipo = V.opcion(
        req.body.tipo, 'tipo', ['PRODUCTO', 'MATERIAL']
    );

    const config = ARTICULOS[tipo];

    if (
        typeof req.body.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(req.body.sha256)
    ) {
        V.fallar('sha256', 'Debes previsualizar el archivo primero.');
    }

    let acciones;

    try {
        acciones = JSON.parse(req.body.acciones);
    } catch {
        V.fallar('acciones', 'Las acciones de importación no son válidas.');
    }

    V.objeto(acciones, 'acciones');

    const confirmar = V.booleano(
        req.body.confirmar_advertencias,
        'confirmar_advertencias',
        { opcional: true }
    ) ?? false;

    const servicio = require('../../servicios/excel.service');

    let previa;

    try {
        previa = await servicio.previsualizarImportacion(
            req.file.buffer, tipo
        );
    } catch {
        throw new R.ErrorComercial(
            400, 'No se pudo interpretar el archivo Excel.'
        );
    }

    if (previa.sha256 !== req.body.sha256) {
        conflicto('El archivo cambió. Realiza una nueva previsualización.');
    }

    if (previa.errores.length || !previa.filas.length) {
        condicion('El archivo está vacío o contiene errores.');
    }

    if (previa.advertencias.length && !confirmar) {
        condicion('Debes confirmar las advertencias de importación.');
    }

    const filasValidas = new Set(
        previa.filas.map(x => String(x.fila))
    );

    if (
        Object.keys(acciones).length !== previa.filas.length ||
        Object.keys(acciones).some(k => !filasValidas.has(k))
    ) {
        V.fallar('acciones', 'Indica una acción para cada fila.');
    }

    const resultado = await conTransaccion(req.app, async c => {
        const clave =
            `importacion_${tipo.toLowerCase()}_${previa.sha256}`;

        const resumen = {
            creados: 0,
            actualizados: 0,
            omitidos: 0
        };

        // La clave única impide confirmar dos veces el mismo archivo.
        try {
            await c.execute(`
                INSERT INTO tienda_configuracion
                (clave, valor, descripcion, activo, actualizado_por)
                VALUES (?, ?, ?, 1, ?)
            `, [
                clave,
                JSON.stringify(resumen),
                'Control de importación de catálogo',
                req.comercial.usuarioId
            ]);
        } catch (error) {
            if (error?.code === 'ER_DUP_ENTRY') {
                conflicto('Este archivo ya fue importado. Consulta el catálogo antes de repetir.');
            }
            throw error;
        }

        const actualizados = new Set();

        for (const fila of previa.filas) {
            const accion = acciones[String(fila.fila)];

            V.camposPermitidos(accion, [
                'tipo', 'id', 'version',
                'unidad', 'confirmar_codigo_repetido'
            ], `fila_${fila.fila}`);

            const operacion = V.opcion(
                accion.tipo,
                `fila_${fila.fila}`,
                ['CREAR', 'ACTUALIZAR', 'OMITIR']
            );

            if (operacion === 'OMITIR') {
                resumen.omitidos++;
                continue;
            }

            const camposImportados = Object.fromEntries(
                config.campos
                    .filter(campo =>
                        Object.hasOwn(fila.datos, campo) &&
                        fila.datos[campo] !== null
                    )
                    .map(campo => [campo, fila.datos[campo]])
            );

            if (accion.unidad !== undefined) {
                camposImportados.unidad = accion.unidad;
            }

            if (operacion === 'CREAR') {
                const datos = validarArticulo(tipo, {
                    ...camposImportados,
                    activo: true,
                    visible: false
                });

                if (datos.codigo) {
                    const [existentes] = await c.execute(`
                        SELECT id
                        FROM ${config.tabla}
                        WHERE codigo = ?
                        FOR UPDATE
                    `, [datos.codigo]);

                    if (
                        existentes.length &&
                        accion.confirmar_codigo_repetido !== true
                    ) {
                        conflicto(
                            `Código existente en la fila ${fila.fila}.`
                        );
                    }
                }

                await crearArticulo(c, req, tipo, datos);
                resumen.creados++;

            } else {
                const id = V.id(accion.id);

                if (actualizados.has(id)) {
                    conflicto('Un artículo aparece en varias actualizaciones.');
                }

                actualizados.add(id);

                const anterior = await leer(c, config, id, true);

                const datos = validarArticulo(tipo, {
                    ...anterior,
                    ...camposImportados,
                    activo: Number(anterior.activo) === 1,
                    visible: Number(anterior.visible) === 1
                });

                // Un código nuevo que coincida con otro artículo requiere la
                // misma confirmación que una creación; jamás fusionar por código.
                if (datos.codigo && datos.codigo !== anterior.codigo) {
                    const [existentes] = await c.execute(`
                        SELECT id
                        FROM ${config.tabla}
                        WHERE codigo = ? AND id <> ?
                        LIMIT 1 FOR UPDATE
                    `, [datos.codigo, id]);
                    if (existentes.length && accion.confirmar_codigo_repetido !== true) {
                        conflicto(`Código existente en la fila ${fila.fila}.`);
                    }
                }

                await actualizarArticulo(
                    c, req, tipo, id, datos, accion.version
                );

                resumen.actualizados++;
            }
        }

        if (!resumen.creados && !resumen.actualizados) {
            condicion('No seleccionaste registros para importar.');
        }

        await c.execute(`
            UPDATE tienda_configuracion
            SET valor = ?
            WHERE clave = ?
        `, [JSON.stringify(resumen), clave]);

        await auditar(
            c, req, tipo, 'IMPORTAR',
            null, null, resumen
        );

        return resumen;
    });

    return R.creado(res, resultado, 'Importación completada.');
}));

// =====================================================
// EXPORTACIÓN COMPLETA DE CATÁLOGO
// =====================================================

router.get('/excel/exportar', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, []);

    const ExcelJS = require('exceljs');

    const hojas = await conTransaccion(req.app, async c => {
        const resultado = [];
        let bytes = 0;
        const MAX_EXPORTACION = 32 * 1024 * 1024;
        const consultas = [
            [
                'Productos',
                'tienda_productos',
                ['id', ...ARTICULOS.PRODUCTO.campos]
            ],
            [
                'Materiales',
                'tienda_materiales',
                ['id', ...ARTICULOS.MATERIAL.campos]
            ],
            [
                'Categorias',
                'tienda_categorias',
                ['id', ...CATEGORIA.campos]
            ],
            [
                'Variantes',
                'tienda_variantes',
                ['id', ...VARIANTE.campos]
            ],
            [
                'Precios',
                'tienda_precios_historial',
                ['id', ...CAMPOS_PRECIO]
            ],
            [
                'Imagenes',
                'tienda_imagenes',
                [
                    'id', 'producto_id', 'material_id',
                    'variante_id', 'proveedor', 'url',
                    'texto_alt', 'orden', 'principal', 'activo'
                ]
            ]
        ];

        for (const [nombre, tabla, campos] of consultas) {
            const columnas = campos.map(k =>
                ['fecha_inicio', 'fecha_fin'].includes(k)
                    ? `DATE_FORMAT(${k}, '%Y-%m-%d %H:%i:%s') AS ${k}`
                    : k
            );

            const [filas] = await c.execute(`
                SELECT ${columnas.join(',')}
                FROM ${tabla}
                ORDER BY id
                LIMIT 5001
            `);

            if (filas.length > 5000) {
                condicion(
                    `La hoja ${nombre} supera el máximo de 5000 registros.`
                );
            }

            for (const fila of filas) {
                for (const campo of campos) {
                    if (fila[campo] != null) bytes += Buffer.byteLength(String(fila[campo]), 'utf8');
                }
                if (bytes > MAX_EXPORTACION) {
                    condicion('El catálogo supera el tamaño de exportación permitido. Requiere una exportación por partes.');
                }
            }
            resultado.push({ nombre, campos, filas });
        }

        return resultado;
    });

    const libro = new ExcelJS.Workbook();

    libro.creator = 'Procesados Margarita S.A.S.';

    for (const { nombre, campos, filas } of hojas) {
        const hoja = libro.addWorksheet(nombre);

        hoja.columns = campos.map(campo => ({
            header: campo,
            key: campo,
            width: campo === 'descripcion' ? 45 : 22
        }));

        for (const fila of filas) {
            hoja.addRow(
                campos.map(campo =>
                    fila[campo] === null
                        ? null
                        : String(fila[campo])
                )
            );
        }

        hoja.views = [{
            state: 'frozen',
            ySplit: 1
        }];

        hoja.getRow(1).font = {
            bold: true,
            color: { argb: 'FFFFFFFF' }
        };

        hoja.getRow(1).fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF032B1D' }
        };

        hoja.autoFilter = {
            from: { row: 1, column: 1 },
            to: { row: 1, column: campos.length }
        };
    }

    const archivo = Buffer.from(await libro.xlsx.writeBuffer());

    await conTransaccion(req.app, c =>
        auditar(
            c, req, 'PRODUCTO', 'EXPORTAR',
            null, null, null
        )
    );

    return res
        .attachment('catalogo-comercial.xlsx')
        .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .send(archivo);
}));

// =====================================================
// CONSULTA DE CONTENIDO Y ELIMINACIÓN DEFINITIVA
// =====================================================

// Misma contraseña personal del ERP que utiliza Nómina/Novedades.
// No se registra la contraseña en auditoría ni se devuelve al navegador.
const intentosEliminacion = new Map();
const VENTANA_ELIMINACION_MS = 10 * 60 * 1000;

function validarConfirmacion(req, adicionales = []) {
    json(req);
    V.camposPermitidos(req.body, ['version', 'password', ...adicionales]);
    const password = req.body.password;
    if (typeof password !== 'string' || !password.length ||
        Buffer.byteLength(password, 'utf8') > 72 ||
        password.includes('\0')) {
        V.fallar('password', 'Introduce la contraseña de tu cuenta ERP.');
    }
    return V.id(req.comercial.usuarioId, 'usuario');
}

async function confirmarEliminacion(c, req, usuarioId) {
    const ahora = Date.now();
    for (const [id, intento] of intentosEliminacion) {
        if (!intento.enCurso && intento.vence <= ahora) intentosEliminacion.delete(id);
    }
    let intento = intentosEliminacion.get(usuarioId);
    if (!intento) {
        if (intentosEliminacion.size >= 10000) throw new R.ErrorComercial(503);
        intento = { fallos: 0, vence: ahora + VENTANA_ELIMINACION_MS, enCurso: false };
        intentosEliminacion.set(usuarioId, intento);
    }
    if (intento.enCurso || intento.fallos >= 5) {
        throw new R.ErrorComercial(429, 'Espera antes de volver a confirmar una eliminación.');
    }
    intento.enCurso = true;
    try {
        const [[cuenta]] = await c.execute(`
            SELECT password_hash
            FROM usuarios
            WHERE ID = ? AND bloqueado = 0
              AND cambio_password = 0 AND primera_vez = 0
            FOR UPDATE
        `, [usuarioId]);
        let coincide = false;
        if (typeof cuenta?.password_hash === 'string' &&
            /^\$2[aby]\$/.test(cuenta.password_hash)) {
            coincide = await require('bcrypt').compare(req.body.password, cuenta.password_hash);
        }
        if (!coincide) {
            intento.fallos++;
            throw new R.ErrorComercial(403, 'Contraseña incorrecta.', 'CONTRASENA_INCORRECTA');
        }
        intentosEliminacion.delete(usuarioId);
    } finally {
        intento.enCurso = false;
    }
}

async function eliminarFila(c, tabla, id) {
    const [r] = await c.execute(`DELETE FROM ${tabla} WHERE id = ?`, [id]);
    if (r.affectedRows !== 1) conflicto('No se pudo confirmar la eliminación.');
}

async function comprobarHistorial(c, columna, id) {
    for (const [tabla, mensaje] of [
        ['tienda_pedidos_detalle', 'El artículo está asociado a pedidos.'],
        ['tienda_cotizaciones_detalle', 'El artículo está asociado a cotizaciones.'],
        ['tienda_inventario', 'El artículo tiene registros de inventario.']
    ]) {
        if (await existeRelacion(c, tabla, columna, id)) conflicto(mensaje);
    }
}

async function comprobarPrecioSinUso(c, id) {
    for (const tabla of ['tienda_pedidos_detalle', 'tienda_cotizaciones_detalle']) {
        if (await existeRelacion(c, tabla, 'precio_id', id)) {
            conflicto('El precio está asociado a pedidos o cotizaciones y debe conservarse.');
        }
    }
}

async function eliminarPrecioSeguro(c, req, fila) {
    await comprobarPrecioSinUso(c, fila.id);
    await eliminarFila(c, 'tienda_precios_historial', fila.id);
    await auditar(c, req, 'PRECIO', 'ELIMINAR', fila.id, fila, null);
}

// Las referencias técnicas de catálogo se retiran en la misma transacción.
// Cualquier dependencia comercial o inventario impide eliminar todo el conjunto.
async function retirarReferenciasCatalogo(c, req, columna, id, imagenes) {
    await comprobarHistorial(c, columna, id);
    const [precios] = await c.execute(`
        SELECT ${SELECT_PRECIO} FROM tienda_precios_historial
        WHERE ${columna} = ? ORDER BY id FOR UPDATE
    `, [id]);
    for (const precio of precios) await eliminarPrecioSeguro(c, req, precio);

    const [fotos] = await c.execute(`
        SELECT id, proveedor, url, principal, activo, orden,
               producto_id, material_id, variante_id
        FROM tienda_imagenes
        WHERE ${columna} = ? ORDER BY id FOR UPDATE
    `, [id]);
    for (const foto of fotos) {
        await eliminarFila(c, 'tienda_imagenes', foto.id);
        await auditar(c, req, 'IMAGEN', 'ELIMINAR', foto.id, foto, null);
        imagenes.push({ proveedor: foto.proveedor, url: foto.url });
    }
}

// Solo después de COMMIT confirmado. Las fotos legadas o de Cloudinary
// se conservan para conciliación manual; nunca se borra una ruta arbitraria.
async function limpiarFotosEliminadas(req, imagenes) {
    const fs = require('node:fs/promises');
    const path = require('node:path');
    let eliminadas = 0, pendientes = 0, conservadas = 0;
    const unicas = new Map(imagenes.map(f => [f.url, f]));
    for (const foto of unicas.values()) {
        try {
            const servicio = require('../../servicios/imagenes.service');
            if (foto.proveedor !== 'LOCAL' || !servicio.rutaImagenLocal(foto.url)) {
                pendientes++;
                continue;
            }
            const [referencias] = await db(req).execute(
                'SELECT id FROM tienda_imagenes WHERE url = ? LIMIT 1', [foto.url]
            );
            if (referencias.length) {
                conservadas++;
                continue;
            }
            const [carpeta, nombre] = foto.url.split('/').slice(-2);
            const raiz = servicio.directorioImagenes();
            const directorio = path.join(raiz, carpeta);
            const archivo = path.join(directorio, nombre);
            const [a, b, f] = await Promise.all([
                fs.lstat(raiz), fs.lstat(directorio), fs.lstat(archivo)
            ]);
            if (!a.isDirectory() || a.isSymbolicLink() ||
                !b.isDirectory() || b.isSymbolicLink() ||
                !f.isFile() || f.isSymbolicLink()) {
                pendientes++;
                continue;
            }
            await fs.unlink(archivo);
            eliminadas++;
        } catch (e) {
            if (e?.code === 'ENOENT') eliminadas++;
            else {
                pendientes++;
                console.warn('[Comercial] Limpieza de fotografía pendiente:', e?.code || e?.name);
            }
        }
    }
    return { eliminadas, pendientes, conservadas };
}

for (const [tipo, config] of Object.entries(ARTICULOS)) {
    router.delete(`/${config.ruta}/:id`, R.asincrono(async (req, res) => {
        const usuarioId = validarConfirmacion(req);
        const id = V.id(req.params.id);
        const fotos = await conTransaccion(req.app, async c => {
            await confirmarEliminacion(c, req, usuarioId);
            const anterior = await leer(c, config, id, true);
            verificarVersion(req.body.version, anterior, config.campos);
            await comprobarHistorial(c, config.columna, id);

            const [variantes] = await c.execute(`
                SELECT id, ${VARIANTE.campos.join(',')}
                FROM tienda_variantes
                WHERE ${config.columna} = ? ORDER BY id FOR UPDATE
            `, [id]);

            const retiradas = [];
            for (const variante of variantes) {
                await retirarReferenciasCatalogo(c, req, 'variante_id', variante.id, retiradas);
                await eliminarFila(c, VARIANTE.tabla, variante.id);
                await auditar(c, req, 'VARIANTE', 'ELIMINAR', variante.id, variante, null);
            }
            await retirarReferenciasCatalogo(c, req, config.columna, id, retiradas);
            await eliminarFila(c, config.tabla, id);
            await auditar(c, req, tipo, 'ELIMINAR', id, anterior, null);
            return retiradas;
        });

        const limpieza = await limpiarFotosEliminadas(req, fotos);
        return R.exito(res, { id, tipo, eliminado: true, limpieza },
            limpieza.pendientes
                ? 'Artículo eliminado. Hay archivos históricos pendientes de conciliación.'
                : 'Artículo eliminado definitivamente.');
    }));
}

router.get('/categorias/:id/contenido', R.asincrono(async (req, res) => {
    V.camposPermitidos(req.query, ['pagina', 'limite', 'tipo']);
    const id = V.id(req.params.id);
    const { pagina, limite, offset } = V.paginacion(req.query);
    const tipo = V.opcion(req.query.tipo, 'tipo', ['PRODUCTO', 'MATERIAL'], { opcional: true });
    const resultado = await conTransaccion(req.app, async c => {
        const categoria = await leer(c, CATEGORIA, id);
        const resumen = {};
        for (const [t, config] of Object.entries(ARTICULOS)) {
            const [[fila]] = await c.execute(`
                SELECT COUNT(*) AS total,
                    COALESCE(SUM(activo = 1),0) AS activos,
                    COALESCE(SUM(activo = 1 AND visible = 1),0) AS visibles
                FROM ${config.tabla} WHERE categoria_id = ?
            `, [id]);
            resumen[t] = {
                total: Number(fila.total),
                activos: Number(fila.activos),
                visibles: Number(fila.visibles),
                inactivos: Number(fila.total) - Number(fila.activos)
            };
        }

        const tipos = tipo ? [tipo] : Object.keys(ARTICULOS);
        const union = tipos.map(t => {
            const config = ARTICULOS[t];
            return `SELECT a.id, '${t}' AS tipo, a.codigo, a.nombre, a.unidad,
                    a.activo, a.visible,
                    (SELECT i.url FROM tienda_imagenes i
                     WHERE i.${config.columna}=a.id AND i.activo=1
                     ORDER BY i.principal DESC,i.orden,i.id LIMIT 1) AS imagen
                    FROM ${config.tabla} a WHERE a.categoria_id=?`;
        }).join(' UNION ALL ');
        const [registros] = await c.execute(
            `SELECT * FROM (${union}) contenido ORDER BY nombre,tipo,id
             ${paginacionSQL(limite, offset)}`, tipos.map(() => id)
        );
        const total = tipos.reduce((n,t) => n + resumen[t].total, 0);
        return {
            categoria: presentar(categoria, CATEGORIA.campos),
            resumen,
            registros: registros.map(f => ({
                ...f, activo: Number(f.activo) === 1, visible: Number(f.visible) === 1
            })),
            paginacion: { total, pagina, limite, paginas: Math.ceil(total / limite) }
        };
    });
    return R.exito(res, resultado);
}));

router.delete('/categorias/:id', R.asincrono(async (req, res) => {
    const usuarioId = validarConfirmacion(req, ['categoria_destino_id']);
    const id = V.id(req.params.id);
    const destinoId = V.id(req.body.categoria_destino_id, 'categoria_destino_id', true);
    if (destinoId === id) V.fallar('categoria_destino_id', 'Selecciona otra categoría.');
    const resultado = await conTransaccion(req.app, async c => {
        await confirmarEliminacion(c, req, usuarioId);
        const categorias = new Map();
        for (const n of [id, ...(destinoId == null ? [] : [destinoId])].sort((a,b) => a-b)) {
            categorias.set(n, await leer(c, CATEGORIA, n, true));
        }
        const anterior = categorias.get(id);
        const destino = categorias.get(destinoId);
        verificarVersion(req.body.version, anterior, CATEGORIA.campos);
        let reasignados = 0;
        for (const [tipo, config] of Object.entries(ARTICULOS)) {
            const [filas] = await c.execute(`
                SELECT id, ${config.campos.join(',')}
                FROM ${config.tabla}
                WHERE categoria_id=? ORDER BY id FOR UPDATE
            `, [id]);
            if (!filas.length) continue;
            if (!destino) conflicto('La categoría contiene artículos. Selecciona una categoría de destino.');
            if (Number(destino.activo) !== 1 || ![tipo, 'AMBOS'].includes(destino.tipo)) {
                conflicto('La categoría de destino debe estar activa y admitir todos los artículos.');
            }
            for (const fila of filas) {
                await c.execute(`UPDATE ${config.tabla}
                    SET categoria_id=?, actualizado_por=? WHERE id=?`,
                    [destinoId, usuarioId, fila.id]);
                await auditar(c, req, tipo, 'ACTUALIZAR', fila.id, fila,
                    { ...fila, categoria_id: destinoId });
                reasignados++;
            }
        }
        await eliminarFila(c, CATEGORIA.tabla, id);
        await auditar(c, req, 'CATEGORIA', 'ELIMINAR', id, anterior, null);
        return { id, eliminado: true, reasignados };
    });
    return R.exito(res, resultado, 'Categoría eliminada definitivamente.');
}));

router.delete('/precios/:id', R.asincrono(async (req, res) => {
    const usuarioId = validarConfirmacion(req);
    const id = V.id(req.params.id);
    const resultado = await conTransaccion(req.app, async c => {
        await confirmarEliminacion(c, req, usuarioId);
        const referencia = await leerPrecio(c, id);
        const destino = destinoPrecio(referencia);
        await consultarDestino(c, destino, true);
        const anterior = await leerPrecio(c, id, true);
        const actual = destinoPrecio(anterior);
        if (actual.tipo !== destino.tipo || actual.id !== destino.id) {
            conflicto('El artículo asociado al precio cambió. Actualiza la consulta.');
        }
        verificarVersion(req.body.version, anterior, CAMPOS_PRECIO);
        await eliminarPrecioSeguro(c, req, anterior);
        return { id, eliminado: true };
    });
    return R.exito(res, resultado, 'Precio eliminado definitivamente.');
}));

// =====================================================
// CONTROL FINAL DE RUTAS Y ERRORES
// =====================================================

router.use((req, res) => {
    return R.fallo(
        res, 404,
        'Ruta de catálogo no encontrada.'
    );
});

router.use(R.manejarError);

module.exports = router;