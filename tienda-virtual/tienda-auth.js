'use strict';

// tienda-virtual/tienda-auth.js
// Autorización independiente de Gestión Comercial.
// PROCESADOS MARGARITA S.A.S.

// ============================================================
// 1. RUTAS Y ROLES AUTORIZADOS
// ============================================================

const RUTAS = Object.freeze([
    '/comercial',
    '/comercial-catalogo',
    '/comercial-ventas',
    '/comercial-inventario',
    '/comercial-clientes',
    '/comercial-servicio-cliente',
    '/comercial-administracion'
]);

const ROLES = Object.freeze([
    'SADM',
    'ADM'
]);

// ============================================================
// 2. FUNCIONES DE VALIDACIÓN
// ============================================================

function idPositivo(valor) {
    if (typeof valor !== 'number' && typeof valor !== 'string') {
        return null;
    }

    if (typeof valor === 'string' && !/^[1-9]\d*$/.test(valor)) {
        return null;
    }

    const id = Number(valor);

    return Number.isSafeInteger(id) && id > 0
        ? id
        : null;
}

function indicador(valor, esperado) {
    return valor === esperado ||
        valor === String(esperado) ||
        valor === Boolean(esperado);
}

// ============================================================
// 3. RESPUESTAS DE AUTORIZACIÓN
// ============================================================

function responder(req, res, status, mensaje, codigo) {
    res.set('Cache-Control', 'no-store');

    if (/^\/api(?:\/|\?|$)/i.test(req.originalUrl || '')) {
        return res.status(status).json({
            ok: false,
            success: false,
            mensaje,
            message: mensaje,
            codigo
        });
    }

    if (status === 401) {
        return res.redirect('/login');
    }

    return res
        .status(status)
        .type('text/plain')
        .send(mensaje);
}

function sesionRequerida(req, res) {
    return responder(
        req,
        res,
        401,
        'Inicia sesión para continuar.',
        'ACCESO_REQUERIDO'
    );
}

// ============================================================
// 4. CONSULTA DEL USUARIO
// ============================================================

// Consultar en cada petición para que los cambios de permisos
// tengan efecto sin necesidad de cerrar sesión.

async function consultarUsuario(db, usuarioId) {
    const [usuarios] = await db.execute(`
        SELECT
            u.ID,
            u.rol_id,
            u.empleado_id,
            u.bloqueado,
            u.cambio_password,
            u.primera_vez,
            r.CodigoRol,
            r.activo AS rol_activo,
            e.activo AS empleado_activo
        FROM usuarios u
        INNER JOIN rol r
            ON r.ID = u.rol_id
        INNER JOIN empleados e
            ON e.id = u.empleado_id
        WHERE u.ID = ?
        LIMIT 1
    `, [usuarioId]);

    return usuarios[0];
}

// ============================================================
// 5. CONSULTA DE PERMISOS COMERCIALES
// ============================================================

// La segunda consulta revalida el estado actual de usuario,
// empleado y rol; no depende únicamente de la primera lectura.
// Debe existir exactamente una raíz comercial activa y el
// usuario necesita tanto su permiso como el del módulo solicitado.

async function consultarPermiso(db, ruta, usuario) {
    const [permisos] = await db.execute(`
        SELECT DISTINCT m.id
        FROM modulos m

        INNER JOIN permisos_roles p
            ON p.modulo_id = m.id

        INNER JOIN usuarios u
            ON u.ID = ?
            AND u.rol_id = p.rol_id

        INNER JOIN rol r
            ON r.ID = u.rol_id

        INNER JOIN empleados e
            ON e.id = u.empleado_id

        WHERE m.ruta = ?
          AND m.activo = 1
          AND m.tipo = 'ERP'
          AND p.rol_id = ?
          AND p.activo = 1
          AND u.empleado_id = ?
          AND u.bloqueado = 0
          AND u.cambio_password = 0
          AND u.primera_vez = 0
          AND r.activo = 1
          AND r.CodigoRol = ?
          AND e.activo = 'SI'

          -- Rechazar rutas activas duplicadas aunque el rol solo
          -- tenga permiso sobre una de ellas.
          AND (
              SELECT COUNT(*)
              FROM modulos modulo_unico
              WHERE modulo_unico.ruta = m.ruta
                AND modulo_unico.activo = 1
                AND modulo_unico.tipo = 'ERP'
          ) = 1

          AND (
              SELECT COUNT(*)
              FROM modulos raiz_unica
              WHERE raiz_unica.ruta = '/comercial'
                AND raiz_unica.activo = 1
                AND raiz_unica.tipo = 'ERP'
                AND raiz_unica.padre_id IS NULL
          ) = 1

          AND EXISTS (
              SELECT 1
              FROM modulos raiz

              INNER JOIN permisos_roles pr
                  ON pr.modulo_id = raiz.id

              WHERE raiz.ruta = '/comercial'
                AND raiz.activo = 1
                AND raiz.tipo = 'ERP'
                AND raiz.padre_id IS NULL
                AND pr.rol_id = p.rol_id
                AND pr.activo = 1
                AND (
                    (m.ruta = '/comercial' AND m.id = raiz.id)
                    OR (m.ruta <> '/comercial' AND m.padre_id = raiz.id)
                )
          )
    `, [
        usuario.ID,
        ruta,
        usuario.rol_id,
        usuario.empleado_id,
        usuario.CodigoRol
    ]);

    // Ausencia de permiso, identificador inválido o rutas
    // ambiguas: no autorizar.
    return permisos.length === 1
        ? idPositivo(permisos[0]?.id)
        : null;
}

// ============================================================
// 6. MIDDLEWARE DE AUTORIZACIÓN COMERCIAL
// ============================================================

function permisoComercial(ruta) {

    if (!RUTAS.includes(ruta)) {
        throw new Error('Ruta comercial no reconocida');
    }

    return async function validarPermisoComercial(req, res, next) {

        res.set('Cache-Control', 'no-store');

        // No reutilizar un contexto anterior sin validar
        // nuevamente la sesión y el permiso solicitado.
        delete req.comercial;

        const usuarioId = idPositivo(
            req.session?.usuarioID
        );

        // ----------------------------------------------------
        // Validar sesión
        // ----------------------------------------------------

        if (!usuarioId) {
            return sesionRequerida(req, res);
        }

        try {

            const db = req.app.get('db');

            if (!db || typeof db.execute !== 'function') {
                throw new Error('Conexión no disponible');
            }

            const usuario = await consultarUsuario(
                db,
                usuarioId
            );

            if (idPositivo(req.session?.usuarioID) !== usuarioId) {
                return sesionRequerida(req, res);
            }

            // ------------------------------------------------
            // Validar estado de la cuenta
            // ------------------------------------------------

            if (
                !usuario ||
                idPositivo(usuario.ID) !== usuarioId ||
                !indicador(usuario.bloqueado, 0) ||
                usuario.empleado_activo !== 'SI' ||
                !idPositivo(usuario.empleado_id) ||
                !idPositivo(usuario.rol_id)
            ) {
                return responder(
                    req,
                    res,
                    403,
                    'Cuenta no habilitada.',
                    'CUENTA_NO_HABILITADA'
                );
            }

            // ------------------------------------------------
            // Validar rol autorizado
            // ------------------------------------------------

            if (
                !indicador(usuario.rol_activo, 1) ||
                !ROLES.includes(usuario.CodigoRol)
            ) {
                return responder(
                    req,
                    res,
                    403,
                    'No tienes acceso a Gestión Comercial.',
                    'ROL_NO_AUTORIZADO'
                );
            }

            // ------------------------------------------------
            // Validar requisitos de acceso
            // ------------------------------------------------

            if (
                !indicador(usuario.cambio_password, 0) ||
                !indicador(usuario.primera_vez, 0)
            ) {
                return responder(
                    req,
                    res,
                    403,
                    'Completa los requisitos de acceso de tu cuenta.',
                    'REQUISITOS_ACCESO'
                );
            }

            // ------------------------------------------------
            // Validar permiso específico del módulo
            // ------------------------------------------------

            const moduloId = await consultarPermiso(
                db,
                ruta,
                usuario
            );

            // Revalidar el identificador de sesión después de
            // la consulta asíncrona antes de conceder acceso.
            if (idPositivo(req.session?.usuarioID) !== usuarioId) {
                return sesionRequerida(req, res);
            }

            if (!moduloId) {
                return responder(
                    req,
                    res,
                    403,
                    'No tienes permiso para este módulo.',
                    'PERMISO_COMERCIAL_DENEGADO'
                );
            }

            // ------------------------------------------------
            // Contexto comercial autorizado
            // ------------------------------------------------

            req.comercial = Object.freeze({
                usuarioId,
                empleadoId: idPositivo(usuario.empleado_id),
                rolId: idPositivo(usuario.rol_id),
                codigoRol: usuario.CodigoRol,
                moduloId,
                ruta
            });

        } catch (error) {

            const codigo = typeof error?.code === 'string' &&
                /^[A-Z0-9_]{1,64}$/.test(error.code)
                ? error.code
                : 'ERROR_AUTORIZACION';

            console.error(
                '[Gestión Comercial] Error de autorización:',
                codigo
            );

            return responder(
                req,
                res,
                500,
                'No fue posible validar el acceso.',
                'ERROR_SERVIDOR'
            );
        }

        return next();
    };
}

// ============================================================
// 7. EXPORTACIONES
// ============================================================

module.exports = {
    permisoComercial,
    RUTAS
};