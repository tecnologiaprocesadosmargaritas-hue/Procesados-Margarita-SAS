const express = require('express');
const router = express.Router();

const bcrypt = require('bcrypt');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

require('dotenv').config({ quiet: true });

const { proteger } = require('../middlewares/auth');

const SALT_ROUNDS = 10;

// Escapar texto variable antes de incorporarlo a plantillas HTML.
function escaparHTML(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Renovar el identificador al autenticar para prevenir fijación de sesión.
function regenerarSesion(req) {
    return new Promise((resolve, reject) => {
        req.session.regenerate(error => error ? reject(error) : resolve());
    });
}

// ============================================
// VALIDAR DOCUMENTOS OBLIGATORIOS PENDIENTES
// ============================================

async function tieneDocumentosPendientes(db, empleadoID) {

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

    return documentos[0].pendientes > 0;
}

// ============================================
// CONFIG EMAIL (HOSTINGER — unificado con app.js)
// ============================================

const transporter = nodemailer.createTransport({
    host: "smtp.hostinger.com",
    port: 465,
    secure: true,
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    },
    tls: {
        rejectUnauthorized: true
    }
});

transporter.verify()
    .catch(err => console.error('SMTP error (auth.routes):', err.message));

// ============================================
// LOGIN
// ============================================

router.post('/api/login', async (req, res) => {
    try {
        const db = req.app.get('db');
        const { usuario, password } = req.body;

        const sql = `
    SELECT 
        u.*,
        r.nombre as rol,
        e.nombre as nombre,
        e.activo,
        e.id as empleado_id,
        u.bloqueado,
        u.intentos_fallidos,
        u.fecha_ultimo_login
    FROM usuarios u
    JOIN rol r ON u.rol_id = r.id
    JOIN empleados e ON u.empleado_id = e.id
    WHERE u.Usuario = ?
`;

        const [results] = await db.query(sql, [usuario]);

        if (results.length === 0) {
            return res.json({
                success: false,
                message: "Usuario no encontrado"
            });
        }

        const user = results[0];

        // No registrar el objeto completo del usuario,
        // porque contiene información sensible.

        // =========================================
        // EMPLEADO INACTIVO
        // =========================================

        if (user.activo === 'NO') {
            return res.json({
                success: false,
                inactivo: true,
                message: 'Empleado inactivo. Comuníquese con el administrador.'
            });
        }

        // =========================================
        // USUARIO BLOQUEADO
        // =========================================

        if (parseInt(user.bloqueado) === 1) {
            return res.json({
                success: false,
                bloqueado: true,
                message: 'Usuario bloqueado por el administrador.'
            });
        }

        // =========================================
        // BLOQUEO POR INTENTOS
        // =========================================

        if (parseInt(user.intentos_fallidos) >= 3) {
            await db.query(
                `UPDATE usuarios SET bloqueado = 1 WHERE ID = ?`,
                [user.ID]
            );

            return res.json({
                success: false,
                bloqueado: true,
                message: 'Usuario bloqueado por múltiples intentos fallidos.'
            });
        }

        // =========================================
        // VALIDAR PASSWORD
        // =========================================

        const passwordMatch = await bcrypt.compare(password, user.password_hash);

        // =========================================
        // PASSWORD INCORRECTO
        // =========================================

        if (!passwordMatch) {
            await db.query(
                `UPDATE usuarios SET intentos_fallidos = intentos_fallidos + 1 WHERE ID = ?`,
                [user.ID]
            );

            const [nuevoIntento] = await db.query(
                `SELECT intentos_fallidos FROM usuarios WHERE ID = ?`,
                [user.ID]
            );

            const intentos = nuevoIntento[0].intentos_fallidos;

            if (intentos >= 3) {
                await db.query(
                    `UPDATE usuarios SET bloqueado = 1 WHERE ID = ?`,
                    [user.ID]
                );

                return res.json({
                    success: false,
                    bloqueado: true,
                    message: 'Usuario bloqueado por múltiples intentos fallidos.'
                });
            }

            return res.json({
                success: false,
                message: `Contraseña incorrecta. Intento ${intentos} de 3`
            });
        }

        // =========================================
        // RESETEAR INTENTOS Y LOGIN
        // =========================================

        await db.query(
            `UPDATE usuarios SET intentos_fallidos = 0, fecha_ultimo_login = NOW() WHERE ID = ?`,
            [user.ID]
        );

        // =========================================
        // CREAR SESIÓN
        // =========================================

        await regenerarSesion(req);

        req.session.usuarioID = user.ID;
        req.session.empleadoID = user.empleado_id;
        req.session.rolID = user.rol_id;
        req.session.rol = user.rol;

        console.log(`[Auth] Sesión iniciada | Rol: ${req.session.rol}`);

        // =========================================
        // CAMBIO PASSWORD OBLIGATORIO
        // =========================================

        if (parseInt(user.cambio_password) === 1) {
            return req.session.save(error => {
                if (error) {
                    console.error('[Auth] Error al guardar sesión:', error);
                    return res.status(500).json({
                        success: false,
                        message: 'No se pudo iniciar la sesión.'
                    });
                }
                res.json({
                    success: true,
                    redirect: "/cambiar-password"
                });
            });
        }

        // =========================================
        // VALIDAR INDUCCIÓN
        // =========================================

        const sqlCheck = `
            SELECT
    (
        SELECT COUNT(*)
        FROM evaluaciones_induccion
        WHERE estado = 'ACTIVA'
    ) AS total,
    (
        SELECT COUNT(DISTINCT evaluacion_id)
        FROM resultados_evaluaciones
        WHERE usuario_id = ?
        AND aprobado = 1
    ) AS aprobados,
    (
        SELECT COUNT(*)
        FROM certificados_usuario
        WHERE usuario_id = ?
    ) AS tiene_certificado
        `;

        const [results2] = await db.query(
            sqlCheck,
            [req.session.usuarioID, req.session.usuarioID]
        );

        let destino = "/dashboard";

        if (results2.length > 0) {
            const total = results2[0].total || 0;
            const aprobados = results2[0].aprobados || 0;
            const tieneCertificado = results2[0].tiene_certificado > 0;

            if (tieneCertificado) {
                destino = "/dashboard";
            } else if (aprobados < total) {
                destino = "/induccion";
            } else {
                destino = "/firma";
            }
        }

        req.session.save(error => {
            if (error) {
                console.error('[Auth] Error al guardar sesión:', error);
                return res.status(500).json({
                    success: false,
                    message: 'No se pudo iniciar la sesión.'
                });
            }
            res.json({
                success: true,
                redirect: destino,
                usuario: {
                    id: user.ID,
                    empleado_id: user.empleado_id,
                    rol_id: user.rol_id,
                    nombre: user.nombre,
                    rol: user.rol,
                    activo: user.activo,
                    fecha_ultimo_login: user.fecha_ultimo_login
                }
            });
        });

    } catch (error) {
        console.error('ERROR LOGIN COMPLETO:', error);
        return res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
});

// ============================================
// /api/me (ACTUALIZADO CON CONTEOS MIGRADOS)
// ============================================

router.get('/api/me', proteger, async (req, res) => {
    try {

        // Evitar respuestas de autenticación almacenadas
        // en caché al consultar los datos del usuario.

        res.setHeader(
            'Cache-Control',
            'no-store, no-cache, must-revalidate, private'
        );

        const db = req.app.get('db');
        const usuario_id = req.session.usuarioID;

        const sql = `
            SELECT 
                e.codigo,
                e.nombre,
                e.tipo_documento,
                e.numero_documento,
                e.rh,
                e.fecha_nacimiento,
                e.lugar_nacimiento,
                e.estado_civil,
                e.direccion,
                e.barrio_localidad,
                e.telefono,
                e.email,
                e.activo,
                c.nombre as cargo,
                a.nombre as area,
                s.nombre as sede,
                u.cambio_password,
                e.foto,
                r.nombre as rol,

                /* Datos de progreso individuales */
                (SELECT COUNT(DISTINCT capitulo_id) FROM preguntas_induccion) as total,
                (SELECT COUNT(DISTINCT capitulo_id) FROM resultados_evaluaciones WHERE usuario_id = ? AND aprobado = 1) as aprobados,
                (SELECT COUNT(*) FROM certificados_usuario WHERE usuario_id = ?) as tiene_certificado,

                /* Conteos analíticos globales para las tarjetas del Dashboard */
                (SELECT COUNT(*) FROM empleados WHERE activo = 'SI') as total_empleados_activos,
                (SELECT COUNT(*) FROM usuarios WHERE bloqueado = 0) as total_usuarios_sistema,
                (SELECT COUNT(*)
FROM capacitaciones
WHERE estado = 'ACTIVO') AS total_capacitaciones,
                (SELECT COUNT(*) FROM certificados_usuario) as total_certificados_emitidos
            FROM usuarios u
            JOIN empleados e ON u.empleado_id = e.id
            LEFT JOIN cargos c ON e.cargo_id = c.id
            LEFT JOIN areas a ON e.area_id = a.id
            LEFT JOIN sedes s ON e.sede_id = s.id
            JOIN rol r ON u.rol_id = r.id
            WHERE u.id = ?
        `;

        const [results] = await db.query(
            sql,
            [usuario_id, usuario_id, usuario_id]
        );

        if (results.length === 0) {
            return res.json({ success: false });
        }

        const u = results[0];

        if (u.activo === 'NO') {
            req.session.destroy();
            return res.json({ success: false });
        }

        const total = u.total || 0;
        const aprobados = u.aprobados || 0;
        const tieneCertificado = (u.tiene_certificado || 0) > 0;
        const completo = aprobados >= total && total > 0;

        let redirect = "/dashboard";

        if (parseInt(u.cambio_password) === 1) {
            redirect = "/cambiar-password";
        } else if (!completo) {
            redirect = "/induccion";
        } else if (completo && !tieneCertificado) {
            redirect = "/firma";
        } else {
            redirect = "/dashboard";
        }

        // =========================================
        // VALIDAR DOCUMENTOS OBLIGATORIOS
        // =========================================

        if (redirect === "/dashboard") {

            const pendientes = await tieneDocumentosPendientes(
                db,
                req.session.empleadoID
            );

            if (pendientes) {
                redirect = "/documentos-lectura";
            }
        }

        res.json({
            success: true,
            usuario: u,
            completo,
            tiene_certificado: tieneCertificado,
            redirect,
            conteos: {
                empleados: u.total_empleados_activos || 0,
                usuarios: u.total_usuarios_sistema || 0,
                capacitaciones: u.total_capacitaciones || 0,
                certificates: u.total_certificados_emitidos || 0
            }
        });

    } catch (error) {
        console.error("ERROR EN /api/me:", error);
        res.status(500).json({ success: false });
    }
});

// ============================================
// RECUPERAR PASSWORD TOKEN (CORREGIDO)
// ============================================

router.post('/api/recuperar', async (req, res) => {
    try {
        const db = req.app.get('db');
        const { documento } = req.body;

        if (!documento) {
            return res.status(400).json({
                success: false,
                message: 'Debe ingresar el número de documento'
            });
        }

        const sql = `
            SELECT u.id, e.nombre, e.email
            FROM usuarios u
            JOIN empleados e ON u.empleado_id = e.id
            WHERE e.numero_documento = ?
        `;

        const [results] = await db.query(sql, [documento]);

        // Respuesta genérica si no existe (seguridad)

        if (results.length === 0) {
            return res.json({
                success: true,
                message: 'Si la cuenta existe se enviará un correo.'
            });
        }

        const usuario = results[0];

        if (!usuario.email) {
            return res.json({
                success: true,
                message: 'Si la cuenta existe se enviará un correo.'
            });
        }

        const token = crypto.randomBytes(32).toString('hex');

        await db.query(
            `UPDATE usuarios SET token_reset = ?, token_expira = DATE_ADD(NOW(), INTERVAL 10 MINUTE) WHERE id = ?`,
            [token, usuario.id]
        );

        const baseUrl = process.env.BASE_URL || 'https://procesadosmargaritasas.com';
        const resetLink = `${baseUrl}/reset/${token}`;

        // Envío de correo — si falla, se registra
        // pero NO se devuelve 500 al cliente.

        try {
            await transporter.sendMail({
                from: `"Procesados Margarita SAS" <${process.env.EMAIL_USER}>`,
                to: usuario.email,
                subject: 'Recuperación de contraseña ERP',
                html: `
                    <div style="font-family:Arial; padding:20px;">
                        <h2>Recuperación de acceso</h2>
                        <p>Hola ${escaparHTML(usuario.nombre)}.</p>
                        <p>Haz clic aquí para restablecer tu clave de acceso:</p>
                        <br>
                        <a href="${resetLink}" style="display:inline-block; padding:12px 25px; background:#2563eb; color:white; text-decoration:none; border-radius:10px; font-weight:bold;">
                            Restablecer contraseña
                        </a>
                        <p style="margin-top:20px; color:#888; font-size:12px;">
                            Este enlace expira en 10 minutos.
                        </p>
                    </div>
                `
            });

            console.log(`Correo de recuperación enviado a ${usuario.email}`);

        } catch (emailError) {
            console.error(
                'ERROR EMAIL (pero respondemos OK por seguridad):',
                emailError.message
            );

            // Limpiar el token si el correo no se pudo enviar.

            await db.query(
                `UPDATE usuarios SET token_reset = NULL, token_expira = NULL WHERE id = ?`,
                [usuario.id]
            );
        }

        // Respuesta uniforme: siempre success para no revelar info.

        return res.json({
            success: true,
            message: 'Si la cuenta existe se enviará un correo.'
        });

    } catch (error) {
        console.error('ERROR RECUPERAR:', error);
        return res.status(500).json({
            success: false,
            message: 'Error interno del servidor'
        });
    }
});

// ============================================
// CAMBIAR PASSWORD LOGUEADO
// ============================================

router.post('/api/cambiar-password', proteger, async (req, res) => {
    try {
        const db = req.app.get('db');
        const { nuevaPassword } = req.body;

        if (!nuevaPassword) {
            return res.status(400).json({
                success: false,
                message: 'Password requerida'
            });
        }

        const hash = await bcrypt.hash(nuevaPassword, SALT_ROUNDS);

        await db.query(
            `UPDATE usuarios SET password_hash = ?, cambio_password = 0, primera_vez = 0, fecha_cambio_password = NOW() WHERE id = ?`,
            [hash, req.session.usuarioID]
        );

        req.session.destroy(err => {
            if (err) {
                return res.status(500).json({
                    success: false,
                    message: 'No se pudo cerrar la sesión.'
                });
            }

            res.clearCookie('connect.sid', { path: '/' });

            res.json({
                success: true,
                redirect: '/login'
            });
        });

    } catch (error) {
        console.error('ERROR CAMBIAR PASSWORD:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor'
        });
    }
});

// ============================================
// LOGOUT UNIFICADO (COMPATIBLE CON FETCH JSON)
// ============================================

const limpiarSesionCompleta = (req, res) => {
    res.setHeader(
        'Cache-Control',
        'no-store, no-cache, must-revalidate, private'
    );

    req.session.destroy(err => {
        if (err) {
            console.error("Error destruyendo req.session:", err);
            return res.status(500).json({
                success: false,
                message: 'No se pudo cerrar la sesión'
            });
        }

        console.log('[Auth] Sesión cerrada.');

        res.clearCookie('connect.sid', { path: '/' });

        if (
            req.xhr ||
            req.headers.accept?.includes('json') ||
            req.originalUrl.includes('/api/')
        ) {
            return res.json({
                success: true,
                redirect: '/login'
            });
        }

        res.redirect('/login');
    });
};

router.all('/api/logout', limpiarSesionCompleta);
router.all('/logout', limpiarSesionCompleta);

// ============================================
// RESET PASSWORD TOKEN
// ============================================

router.post('/api/reset-password', async (req, res) => {
    try {
        const db = req.app.get('db');
        const { token, password } = req.body;

        if (!token || !password) {
            return res.status(400).json({
                success: false,
                message: 'Datos incompletos'
            });
        }

        const sql = `
            SELECT * FROM usuarios 
            WHERE token_reset = ? AND token_expira > NOW()
        `;

        const [results] = await db.query(sql, [token]);

        if (results.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'El enlace expiró o no es válido'
            });
        }

        const usuario = results[0];
        const hash = await bcrypt.hash(password, SALT_ROUNDS);

        await db.query(
            `UPDATE usuarios SET password_hash = ?, token_reset = NULL, token_expira = NULL, cambio_password = 0, primera_vez = 0, fecha_cambio_password = NOW() WHERE id = ?`,
            [hash, usuario.id]
        );

        res.json({
            success: true,
            message: 'Contraseña actualizada'
        });

    } catch (error) {
        console.error('ERROR RESET PASSWORD:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor'
        });
    }
});

module.exports = router;