'use strict';

const express = require('express');
const path = require('node:path');
const fs = require('node:fs');

const {
    proteger,
    verificarDocumentosPendientes
} = require('../middlewares/auth');

const {
    permisoComercial,
    RUTAS
} = require('./tienda-auth');

const { manejarError } = require('./compartidos/backend/respuestas');

// ============================================================
// 1. CONFIGURACIÓN GENERAL
// ============================================================

const RAIZ = __dirname;

// Registro explícito de los siete módulos comerciales.
// Nunca construir rutas de archivos con datos del cliente.

const MODULOS = Object.freeze({
    '/comercial': 'panel',
    '/comercial-catalogo': 'catalogo',
    '/comercial-ventas': 'ventas',
    '/comercial-inventario': 'inventarios',
    '/comercial-clientes': 'clientes',
    '/comercial-servicio-cliente': 'servicio-cliente',
    '/comercial-administracion': 'administracion'
});

const SIN_CACHE = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
};

// ============================================================
// 2. VALIDACIÓN DE ARCHIVOS Y CONFIGURACIÓN
// ============================================================

function identificarModulo(ruta) {
    if (!Object.prototype.hasOwnProperty.call(MODULOS, ruta)) {
        throw new Error(
            `Ruta comercial sin módulo asignado: ${ruta}`
        );
    }

    return MODULOS[ruta];
}

function validarConfiguracion() {
    if (!Array.isArray(RUTAS)) {
        throw new Error(
            'RUTAS comerciales debe ser un arreglo'
        );
    }

    const rutasEsperadas = Object.keys(MODULOS);
    const rutasRegistradas = new Set(RUTAS);

    if (
        RUTAS.length !== rutasEsperadas.length ||
        rutasRegistradas.size !== rutasEsperadas.length ||
        !rutasEsperadas.every(
            ruta => rutasRegistradas.has(ruta)
        )
    ) {
        throw new Error(
            'La configuración de rutas comerciales no coincide ' +
            'con los siete módulos definitivos.'
        );
    }

    return rutasEsperadas.map(ruta => ({
        ruta,
        modulo: identificarModulo(ruta)
    }));
}

function archivoDisponible(archivo) {
    try {
        const stat = fs.statSync(archivo);

        return stat.isFile() && stat.size > 0;

    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
            return false;
        }

        throw error;
    }
}

function enviarArchivo(archivo) {
    return (req, res, next) => {
        if (!archivoDisponible(archivo)) {
            return res
                .status(503)
                .type('text/plain')
                .send(
                    'Recurso comercial pendiente de implementación.'
                );
        }

        res.sendFile(archivo, error => {
            if (error) next(error);
        });
    };
}

// ============================================================
// 3. MIDDLEWARE DE ACCESO Y RESPUESTAS ADMINISTRATIVAS
// ============================================================

// Compatibilidad con middleware síncrono y asíncrono (incluido Express 4).
// Nunca se autoriza una petición por el solo hecho de resolver una promesa:
// el middleware debe invocar next() de forma explícita.
function accesoSeguro(middleware, redireccionAPI = null) {
    if (typeof middleware !== 'function') {
        throw new TypeError('Middleware comercial inválido.');
    }

    return (req, res, next) => {
        const redirectOriginal = res.redirect;
        let terminado = false;

        const restaurar = () => {
            if (redireccionAPI) res.redirect = redirectOriginal;
        };

        const continuar = error => {
            if (terminado) return;
            terminado = true;
            restaurar();
            // Si el middleware ya respondió, no ejecutar el siguiente
            // controlador sin necesidad. Los errores sí deben propagarse.
            if (!error && (res.headersSent || res.writableEnded)) return;
            next(error);
        };

        if (redireccionAPI) {
            // No devolver una página de login o documentos en una llamada API.
            res.redirect = function () {
                if (terminado || res.headersSent) return;
                terminado = true;
                restaurar();
                const { status, mensaje, codigo } = redireccionAPI;
                return res.status(status).json({
                    ok: false, success: false, mensaje, message: mensaje, codigo
                });
            };
        }

        try {
            const resultado = middleware(req, res, continuar);
            if (resultado && typeof resultado.then === 'function') {
                return Promise.resolve(resultado).catch(continuar).finally(() => {
                    if (!terminado && (res.headersSent || res.writableEnded)) {
                        terminado = true;
                        restaurar();
                    }
                });
            }
            if (!terminado && (res.headersSent || res.writableEnded)) {
                terminado = true;
                restaurar();
            }
            return resultado;
        } catch (error) {
            continuar(error);
        }
    };
}

const protegerPagina = accesoSeguro(proteger);
const documentosPagina = accesoSeguro(verificarDocumentosPendientes);
const protegerAPI = accesoSeguro(proteger, {
    status: 401,
    mensaje: 'Inicia sesión para continuar.',
    codigo: 'ACCESO_REQUERIDO'
});
const documentosAPI = accesoSeguro(verificarDocumentosPendientes, {
    status: 403,
    mensaje: 'Debe completar los documentos pendientes.',
    codigo: 'DOCUMENTOS_PENDIENTES'
});

function falloAPI(res, status, mensaje, codigo) {
    return res.status(status).json({
        ok: false, success: false, mensaje, message: mensaje, codigo
    });
}

// ============================================================
// 4. RECURSOS PÚBLICOS DE LA TIENDA
// ============================================================

function registrarRecursosPublicos(router) {
    const opciones = {
        index: false,
        dotfiles: 'deny',
        redirect: false
    };

    // Fotografías comerciales almacenadas fuera del repositorio.
    // Servir únicamente nombres generados por el servicio, nunca directorios
    // completos, archivos temporales ni otros documentos del ERP.
    const prefijoAlmacen = '/tienda-recursos/img/almacen';
    const noEncontrada = (res) => res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('Imagen no encontrada.');
    router.get(prefijoAlmacen + '/:carpeta/:nombre', async (req, res, next) => {
        try {
            const { directorioImagenes, rutaImagenLocal } = require('./servicios/imagenes.service');
            const { carpeta, nombre } = req.params;
            const url = prefijoAlmacen + '/' + carpeta + '/' + nombre;
            if (!rutaImagenLocal(url)) return noEncontrada(res);

            const raiz = directorioImagenes();
            const directorio = path.join(raiz, carpeta);
            const archivo = path.join(directorio, nombre);
            // Las carpetas y el archivo deben ser reales; no seguir enlaces.
            const [stRaiz, stDir, stArchivo] = await Promise.all([
                fs.promises.lstat(raiz),
                fs.promises.lstat(directorio),
                fs.promises.lstat(archivo)
            ]);
            if (!stRaiz.isDirectory() || stRaiz.isSymbolicLink() ||
                !stDir.isDirectory() || stDir.isSymbolicLink() ||
                !stArchivo.isFile() || stArchivo.isSymbolicLink()) {
                return noEncontrada(res);
            }
            res.set('X-Content-Type-Options', 'nosniff');
            res.set('Cache-Control', 'public, max-age=86400, immutable');
            return res.type('image/webp').sendFile(nombre, {
                root: directorio,
                dotfiles: 'deny',
                cacheControl: false
            }, (error) => {
                if (!error) return;
                if (res.headersSent) return next(error);
                if (error.status === 404 || error.code === 'ENOENT') return noEncontrada(res);
                return res.status(503).set('Cache-Control', 'no-store').type('text/plain').send('Imagen temporalmente no disponible.');
            });
        } catch (error) {
            if (res.headersSent) return next(error);
            if (['ENOENT', 'ENOTDIR'].includes(error?.code)) return noEncontrada(res);
            console.error('[Gestión Comercial] Imagen local no disponible:', error?.code || error?.name || 'ERROR');
            return res.status(503).set('Cache-Control', 'no-store').type('text/plain').send('Imagen temporalmente no disponible.');
        }
    });

    // No permitir que rutas incorrectas del almacenamiento pasen al estático legado.
    router.use(prefijoAlmacen, (req, res) => noEncontrada(res));

    router.use(
        '/tienda-recursos/img',
        express.static(
            path.join(RAIZ, 'img'),
            opciones
        )
    );

    for (const pagina of ['tienda', 'carrito']) {
        for (const extension of ['css', 'js']) {
            const nombre = `${pagina}.${extension}`;

            router.get(
                [
                    `/${extension}/${nombre}`,
                    `/tienda-recursos/${extension}/${nombre}`
                ],
                enviarArchivo(
                    path.join(RAIZ, extension, nombre)
                )
            );
        }

        router.get(
            [
                `/${pagina}`,
                `/${pagina}.html`
            ],
            enviarArchivo(
                path.join(RAIZ, `${pagina}.html`)
            )
        );
    }

    // Compatibilidad con las imágenes originales del catálogo.

    const imagenes = {
        'comederos_perros.png': 'Comederos_perros.png',
        'Comederos_perros.png': 'Comederos_perros.png',
        'ganchos_colores.png': 'ganchos_colores.png',
        'ganchos_negros.png': 'ganchos_negros.png',
        'parques_4.png': 'parques_4.png',
        'parques_6.png': 'parques_6.png'
    };

    for (const [url, archivo] of Object.entries(imagenes)) {
        router.get(
            `/img/productos_ejemplos/${url}`,
            enviarArchivo(
                path.join(
                    RAIZ,
                    'img',
                    'productos',
                    archivo
                )
            )
        );
    }
}

// ============================================================
// 5. RECURSOS COMPARTIDOS DE GESTIÓN COMERCIAL
// ============================================================

function registrarRecursosCompartidos(router) {
    const recursos = {
        css: [
            'comercial-base.css'
        ],
        js: [
            'comercial-api.js',
            'comercial-ui.js',
            'comercial-utils.js'
        ]
    };

    for (const [tipo, nombres] of Object.entries(recursos)) {
        for (const nombre of nombres) {
            router.get(
                `/tienda-recursos/compartidos/${tipo}/${nombre}`,
                SIN_CACHE,
                protegerPagina,
                accesoSeguro(permisoComercial('/comercial')),
                documentosPagina,
                enviarArchivo(
                    path.join(
                        RAIZ,
                        'compartidos',
                        tipo,
                        nombre
                    )
                )
            );
        }
    }
}

// ============================================================
// 6. REGISTRO INDIVIDUAL DE MÓDULOS
// ============================================================

function registrarModulo(router, ruta, modulo) {
    const carpeta = path.join(
        RAIZ,
        'modulos',
        modulo
    );

    const acceso = accesoSeguro(permisoComercial(ruta));
    const accesoAPI = accesoSeguro(permisoComercial(ruta), {
        status: 403,
        mensaje: 'No tiene permisos para acceder a este módulo.',
        codigo: 'PERMISO_DENEGADO'
    });

    // --------------------------------------------------------
    // Interfaz administrativa
    // --------------------------------------------------------

    router.get(
        ruta,
        SIN_CACHE,
        protegerPagina,
        acceso,
        documentosPagina,
        enviarArchivo(
            path.join(carpeta, `${modulo}.html`)
        )
    );

    // --------------------------------------------------------
    // Recursos privados del módulo
    // --------------------------------------------------------

    for (const extension of ['css', 'js']) {
        const nombre = `${modulo}.${extension}`;

        router.get(
            `/tienda-recursos/modulos/${modulo}/${nombre}`,
            SIN_CACHE,
            protegerPagina,
            acceso,
            documentosPagina,
            enviarArchivo(
                path.join(carpeta, nombre)
            )
        );
    }

    // --------------------------------------------------------
    // API administrativa del módulo
    // --------------------------------------------------------

    const archivo = path.join(
        carpeta,
        `${modulo}.routes.js`
    );

    const prefijo = `/api/tienda/admin/${modulo}`;

    const api = express.Router();

    api.use(
        SIN_CACHE,
        protegerAPI,
        accesoAPI,
        documentosAPI
    );

    const disponible = archivoDisponible(archivo);

    if (disponible) {
        const rutas = require(archivo);

        if (
            typeof rutas !== 'function' ||
            typeof rutas.use !== 'function'
        ) {
            throw new Error(
                `${modulo}.routes.js debe exportar un express.Router`
            );
        }

        api.use(rutas);

        api.use((req, res) => {
            return falloAPI(res, 404,
                'Ruta comercial no encontrada.', 'RUTA_NO_ENCONTRADA');
        });

    } else {
        api.use((req, res) => {
            return falloAPI(res, 503,
                'Módulo pendiente de implementación.', 'MODULO_NO_DISPONIBLE');
        });
    }

    // También captura fallos de los middleware anteriores al router del módulo.
    api.use(manejarError);
    router.use(prefijo, api);

    const faltantes = ['html', 'css', 'js', 'routes.js']
        .map(extension => `${modulo}.${extension}`)
        .filter(nombre => !archivoDisponible(path.join(carpeta, nombre)));

    return { disponible, faltantes };
}

// ============================================================
// 7. REGISTRO PRINCIPAL DE GESTIÓN COMERCIAL
// ============================================================

module.exports = function registrarTiendaVirtual(app) {

    // Evitar registros duplicados.

    if (app.locals.tiendaVirtualRegistrada) {
        return;
    }

    // Utilizar exclusivamente la conexión MySQL del ERP.

    const db = app.get('db');
    if (!db || typeof db.execute !== 'function' ||
        typeof db.getConnection !== 'function') {
        throw new Error(
            'La tienda requiere el pool MySQL del ERP compatible con promesas'
        );
    }

    const asignaciones = validarConfiguracion();

    const router = express.Router();

    const disponibles = [];
    const pendientes = [];
    const incompletos = [];

    // Recursos públicos.

    registrarRecursosPublicos(router);

    // Recursos administrativos compartidos.

    registrarRecursosCompartidos(router);

    // Registro de los siete módulos definitivos.

    for (const { ruta, modulo } of asignaciones) {
        const { disponible, faltantes } = registrarModulo(
            router,
            ruta,
            modulo
        );

        if (faltantes.length) incompletos.push(...faltantes.map(nombre => `${modulo}/${nombre}`));

        if (disponible) {
            disponibles.push(modulo);
        } else {
            pendientes.push(modulo);
        }
    }

    // Impedir que rutas administrativas desconocidas
    // lleguen a la API pública de la tienda.

    router.use(
        '/api/tienda/admin',
        SIN_CACHE,
        (req, res) => {
            return falloAPI(res, 404,
                'Ruta administrativa no encontrada.', 'RUTA_NO_ENCONTRADA');
        }
    );

    // API pública: catálogo, carrito, verificaciones,
    // pedidos, consultas y solicitudes comerciales.

    const rutasPublicas = require('./routes/tienda.routes');
    if (typeof rutasPublicas !== 'function' ||
        typeof rutasPublicas.use !== 'function') {
        throw new Error('tienda.routes.js debe exportar un express.Router');
    }

    const apiPublica = express.Router();
    apiPublica.use(SIN_CACHE, rutasPublicas);
    apiPublica.use((req, res) => falloAPI(
        res, 404, 'Ruta de tienda no encontrada.', 'RUTA_NO_ENCONTRADA'
    ));
    apiPublica.use(manejarError);
    router.use('/api/tienda', apiPublica);

    // Registrar únicamente después de completar
    // todas las validaciones anteriores.

    app.use(router);

    app.locals.tiendaVirtualRegistrada = true;

    // Información de diagnóstico.

    console.log(
        `[Gestión Comercial] Módulos con rutas disponibles: ` +
        `${disponibles.length}/${asignaciones.length}`
    );

    if (disponibles.length > 0) {
        console.log(
            '[Gestión Comercial] Disponibles:',
            disponibles.join(', ')
        );
    }

    if (incompletos.length > 0) {
        console.warn(
            '[Gestión Comercial] Archivos del módulo ausentes o vacíos:',
            incompletos.join(', ')
        );
    } else {
        console.log('[Gestión Comercial] 28 archivos de módulos presentes.');
    }

    if (pendientes.length > 0) {
        console.warn(
            '[Gestión Comercial] Pendientes:',
            pendientes.join(', ')
        );
    }
};