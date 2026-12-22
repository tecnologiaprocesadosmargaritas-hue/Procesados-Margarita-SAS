// ============================================
// 🔒 MIDDLEWARE AUTENTICACIÓN Y ROLES
// ============================================

// 🔐 PROTEGER (LOGIN)
const proteger = (req, res, next) => {

    if (!req.session || !req.session.usuarioID) {

        if (req.originalUrl.startsWith('/api')) {
            return res.status(401).json({
                success: false,
                ok: false,
                message: "No autenticado",
                mensaje: "No autenticado"
            });
        }

        return res.redirect('/login');
    }

    next();
};

// ============================================
// 🔒 CONTROL DE ROLES (GENÉRICO)
// ============================================
const soloRol = (rolesPermitidos) => {

    return (req, res, next) => {

        if (!req.session || !req.session.usuarioID) {

            if (req.originalUrl.startsWith('/api')) {
                return res.status(401).json({
                    success: false,
                    ok: false,
                    message: "No autenticado",
                    mensaje: "No autenticado"
                });
            }

            return res.redirect('/login');
        }

        const rol = (req.session.rol || "").toLowerCase().trim();

        const permitido = rolesPermitidos.some(r => rol === r.toLowerCase().trim());

        if (!permitido) {

            if (req.originalUrl.startsWith('/api')) {
                return res.status(403).json({
                    success: false,
                    ok: false,
                    message: "No autorizado",
                    mensaje: "No autorizado"
                });
            }

            return res.redirect('/dashboard');
        }

        next();
    };
};

// ============================================
// 🔒 ROLES ESPECÍFICOS
// ============================================

const soloSuperAdmin = soloRol(['superadmin']);

const soloAdmin = soloRol(['admin', 'administrador']);

// Permitir acceso a SuperAdmin y Administrador
const soloAdminGeneral = soloRol(['superadmin', 'admin', 'administrador']);

const soloAuxiliar = soloRol(['auxiliar']);

// ============================================
// VALIDAR LECTURA OBLIGATORIA DE DOCUMENTOS
// ============================================

const verificarDocumentosPendientes = async (req, res, next) => {

    try {

        if (!req.session || !req.session.usuarioID) {

            if (req.originalUrl.startsWith('/api')) {
                return res.status(401).json({
                    success: false,
                    ok: false,
                    message: "No autenticado",
                    mensaje: "No autenticado"
                });
            }

            return res.redirect('/login');
        }

        const db = req.app.get('db');
        const empleadoID = Number(req.session.empleadoID);

        if (!Number.isInteger(empleadoID) || empleadoID <= 0) {

            if (req.originalUrl.startsWith('/api')) {
                return res.status(403).json({
                    success: false,
                    ok: false,
                    message: "Empleado no identificado",
                    mensaje: "Empleado no identificado"
                });
            }

            return res.status(403).send(
                'No se pudo identificar al empleado de la sesión.'
            );
        }

        const [documentos] = await db.query(`
            SELECT COUNT(*) AS pendientes
            FROM documentos_lectura d
            INNER JOIN versiones_documentos v
                ON d.version_actual_id = v.id
            LEFT JOIN aceptaciones_documentos a
                ON a.version_id = v.id
                AND a.empleado_id = ?
            WHERE d.estado = 'ACTIVO'
                AND v.estado = 'VIGENTE'
                AND a.id IS NULL
        `, [empleadoID]);

        if (documentos[0].pendientes > 0) {
            if (req.originalUrl.startsWith('/api')) {
                return res.status(403).json({
                    success: false,
                    ok: false,
                    message: "Debe completar los documentos pendientes.",
                    mensaje: "Debe completar los documentos pendientes."
                });
            }
            return res.redirect('/documentos-lectura');
        }

        next();

    } catch (error) {

        console.error('ERROR VALIDANDO DOCUMENTOS PENDIENTES:', error);

        if (req.originalUrl.startsWith('/api')) {
            return res.status(500).json({
                success: false,
                ok: false,
                message: "No se pudo verificar la lectura de los documentos obligatorios.",
                mensaje: "No se pudo verificar la lectura de los documentos obligatorios."
            });
        }

        return res.status(500).send(
            'No se pudo verificar la lectura de los documentos obligatorios.'
        );

    }
};

// ============================================
// EXPORTAR
// ============================================

module.exports = {
    proteger,
    verificarDocumentosPendientes,
    soloRol,
    soloSuperAdmin,
    soloAdmin,
    soloAdminGeneral,
    soloAuxiliar
};