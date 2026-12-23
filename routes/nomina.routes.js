const express = require('express');
const path = require('path');


const router = express.Router();
const { proteger, soloAdminGeneral } = require('../middlewares/auth');
router.use('/api/nomina/configuracion', proteger, (req, res, next) => {
    if (req.method === 'GET') return next();
    return soloAdminGeneral(req, res, next);
});

function precioCOP(valor) {
    if (typeof valor === 'number') return valor;
    const texto = String(valor ?? '').trim();
    if (!texto) return NaN;
    if (texto.includes(',')) return Number(texto.replace(/\./g, '').replace(',', '.'));
    if (/^\d{1,3}(\.\d{3})+$/.test(texto)) return Number(texto.replace(/\./g, ''));
    return Number(texto);
}
function fechaValida(fecha) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
    const d = new Date(fecha + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === fecha;
}

/* =========================================================
   💰 MÓDULO DE NÓMINA
   ========================================================= */

router.get('/nomina', (req, res) => {
    res.sendFile(
        path.join(__dirname, '../public/nomina.html')
    );
});


/* =========================================================
   ⚙️ CONFIGURACIÓN DE NÓMINA
   ========================================================= */



/* =========================================================
   💰 MÓDULO DE NÓMINA
   ========================================================= */

// Helper: ¿es admin?
function esAdminSesion(req) {
    const rol = String((req.session && req.session.rol) || '').toUpperCase();
    return rol.includes('ADMIN') || rol.includes('SUPER');
}





// 🔥 Vista de Gastos Diarios
router.get('/nomina/gastos-diarios', (req, res) => {
    if (!req.session || !req.session.usuarioID) {
        return res.redirect('/login');
    }
    res.sendFile(path.join(__dirname, '../public/gastos-diarios.html'));
});

// 🔥 Vista de Novedades (solo admin/super admin)
router.get('/nomina/novedades', (req, res) => {
    // Si no hay sesión → al login
    if (!req.session || !req.session.usuarioID) {
        return res.redirect('/login');
    }
    // Si NO es admin → a sus propias novedades
    if (!esAdminSesion(req)) {
        return res.redirect('/mis-novedades');
    }
    res.sendFile(path.join(__dirname, '../public/nomina-novedades.html'));
});

// 🔥 Vista de Mis Novedades (todos los usuarios)
router.get('/mis-novedades', (req, res) => {
    if (!req.session || !req.session.usuarioID) {
        return res.redirect('/login');
    }
    res.sendFile(path.join(__dirname, '../public/mis-novedades.html'));
});

/* =========================================================
   📋 OBTENER PARÁMETROS GENERALES
   ========================================================= */

router.get('/api/nomina/configuracion/parametros', async (req, res) => {

    const db = req.app.get('db');

    try {

        const [rows] = await db.query(`
            SELECT
                id,
                codigo,
                nombre,
                descripcion,
                valor,
                tipo_dato,
                unidad,
                fecha_inicio,
                fecha_fin,
                activo
            FROM nomina_parametros
            WHERE activo = 1
            ORDER BY id ASC
        `);

        res.json({
            ok: true,
            parametros: rows
        });

    } catch (error) {

        console.error(
            '❌ Error obteniendo parámetros de nómina:',
            error
        );

        res.status(500).json({
            ok: false,
            error: 'No fue posible cargar los parámetros.'
        });

    }

});


/* =========================================================
   ✏️ ACTUALIZAR PARÁMETRO
   ========================================================= */

router.put(
    '/api/nomina/configuracion/parametros/:id',
    async (req, res) => {

        const db = req.app.get('db');

        const parametroId = Number(req.params.id);

        const {
            valor,
            fecha_inicio
        } = req.body;


        /* =====================================================
           VALIDACIONES
           ===================================================== */

        if (!parametroId || Number.isNaN(parametroId)) {

            return res.status(400).json({
                ok: false,
                error: 'ID de parámetro inválido.'
            });

        }


        if (
            valor === undefined ||
            valor === null ||
            String(valor).trim() === ''
        ) {

            return res.status(400).json({
                ok: false,
                error: 'Debes ingresar un valor.'
            });

        }


        if (!fecha_inicio) {

            return res.status(400).json({
                ok: false,
                error: 'Debes seleccionar la fecha de vigencia.'
            });

        }


        /* =====================================================
           VALIDAR FORMATO DE FECHA
           ===================================================== */

        const fechaNuevaTexto = String(fecha_inicio).substring(0, 10);

        if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaNuevaTexto)) {

            return res.status(400).json({
                ok: false,
                error: 'La fecha de vigencia no tiene un formato válido.'
            });

        }


        let connection;


        try {

            connection = await db.getConnection();

            await connection.beginTransaction();


            /* =================================================
               🔎 BUSCAR PARÁMETRO ACTUAL
               ================================================= */

            const [actualRows] = await connection.query(`
    SELECT
        id,
        codigo,
        nombre,
        descripcion,
        valor,
        tipo_dato,
        unidad,
        DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
        DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin,
        activo
    FROM nomina_parametros
    WHERE id = ?
    LIMIT 1
`, [parametroId]);


            if (actualRows.length === 0) {

                await connection.rollback();

                return res.status(404).json({
                    ok: false,
                    error: 'El parámetro no existe.'
                });

            }


            const actual = actualRows[0];

/* =================================================
   📅 VALIDAR FECHAS
   ================================================= */

const fechaActualTexto = String(actual.fecha_inicio).substring(0, 10);

const fechaNueva = new Date(
    `${fechaNuevaTexto}T00:00:00`
);

const fechaActual = new Date(
    `${fechaActualTexto}T00:00:00`
);


/* =================================================
   🔎 VALIDAR QUE LAS FECHAS SEAN VÁLIDAS
   ================================================= */

if (
    Number.isNaN(fechaNueva.getTime()) ||
    Number.isNaN(fechaActual.getTime())
) {

    await connection.rollback();

    return res.status(400).json({
        ok: false,
        error: 'No fue posible validar las fechas.'
    });

}


/* =================================================
   🚫 LA NUEVA FECHA DEBE SER POSTERIOR
   ================================================= */

if (fechaNueva <= fechaActual) {

    await connection.rollback();

    return res.status(400).json({
        ok: false,
        error:
            'La nueva fecha debe ser posterior a la vigencia actual.'
    });

}


            /* =================================================
               🔒 CERRAR VIGENCIA ANTERIOR
               ================================================= */

            const fechaFinAnterior =
                new Date(fechaNueva);

            fechaFinAnterior.setDate(
                fechaFinAnterior.getDate() - 1
            );


            const fechaFinAnteriorSQL =
                fechaFinAnterior
                    .toISOString()
                    .substring(0, 10);


            await connection.query(`
                UPDATE nomina_parametros
                SET
                    fecha_fin = ?,
                    activo = 0,
                    updated_at = NOW()
                WHERE id = ?
            `, [
                fechaFinAnteriorSQL,
                parametroId
            ]);


            /* =================================================
               ➕ CREAR NUEVA VIGENCIA
               ================================================= */

            await connection.query(`
                INSERT INTO nomina_parametros
                (
                    codigo,
                    nombre,
                    descripcion,
                    valor,
                    tipo_dato,
                    unidad,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    created_at,
                    updated_at
                )
                VALUES
                (
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    NULL,
                    1,
                    NOW(),
                    NOW()
                )
            `, [

                actual.codigo,
                actual.nombre,
                actual.descripcion,
                String(valor).trim(),
                actual.tipo_dato,
                actual.unidad,
                fechaNuevaTexto

            ]);


            /* =================================================
               💾 CONFIRMAR TRANSACCIÓN
               ================================================= */

            await connection.commit();


            /* =================================================
               ✅ RESPUESTA
               ================================================= */

            res.json({

                ok: true,

                mensaje:
                    'Parámetro actualizado correctamente.',

                fecha_anterior_fin:
                    fechaFinAnteriorSQL

            });


        } catch (error) {

            if (connection) {

                await connection.rollback();

            }


            console.error(
                '❌ Error actualizando parámetro:',
                error
            );


            res.status(500).json({

                ok: false,

                error:
                    'No fue posible actualizar el parámetro.'

            });


        } finally {

            if (connection) {

                connection.release();

            }

        }

    }
);


/* =========================================================
   📊 OBTENER HISTORIAL DE UN PARÁMETRO
   ========================================================= */

router.get(
    '/api/nomina/configuracion/parametros/:id/historial',
    async (req, res) => {

        const db = req.app.get('db');

        const parametroId = Number(req.params.id);


        if (!parametroId || Number.isNaN(parametroId)) {

            return res.status(400).json({

                ok: false,

                error:
                    'ID de parámetro inválido.'

            });

        }


        try {

            const [rows] = await db.query(`

                SELECT

                    id,
                    codigo,
                    nombre,
                    descripcion,
                    valor,
                    tipo_dato,
                    unidad,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    created_at,
                    updated_at

                FROM nomina_parametros

                WHERE codigo = (

                    SELECT codigo

                    FROM nomina_parametros

                    WHERE id = ?

                    LIMIT 1

                )

                ORDER BY fecha_inicio DESC

            `, [parametroId]);


            res.json({

                ok: true,

                historial: rows

            });


        } catch (error) {

            console.error(
                '❌ Error obteniendo historial:',
                error
            );


            res.status(500).json({

                ok: false,

                error:
                    'No fue posible obtener el historial.'

            });

        }

    }
);

// =========================================================
// ⏱️ OBTENER TIPOS DE HORAS EXTRA
// =========================================================

router.get('/api/nomina/configuracion/horas-extra', async (req, res) => {

    const db = req.app.get('db');

    try {

        const [rows] = await db.query(`
            SELECT
                id,
                codigo,
                nombre,
                descripcion,
                tipo_jornada,
                tipo_dia,
                porcentaje_recargo,
                factor_pago,
                formula,
                hora_inicio,
                hora_fin,
                requiere_autorizacion,
                limite_diario,
                limite_semanal,
                fecha_inicio,
                fecha_fin,
                activo
            FROM nomina_tipos_horas_extra
            WHERE activo = 1
            ORDER BY id ASC
        `);

        res.json({
            ok: true,
            data: rows
        });

    } catch (error) {

        console.error(
            '❌ Error obteniendo tipos de horas extra:',
            error
        );

        res.status(500).json({
            ok: false,
            mensaje: 'No fue posible cargar las horas extra.',
            error: error.message
        });

    }

});

// =========================================================
// ✏️ ACTUALIZAR TIPO DE HORA EXTRA
// =========================================================

router.put(
    '/api/nomina/configuracion/horas-extra/:id',
    async (req, res) => {

        const db = req.app.get('db');

        const id = Number(req.params.id);

        const {
            porcentaje_recargo,
            formula,
            requiere_autorizacion,
            limite_diario,
            limite_semanal,
            fecha_inicio,
            descripcion
        } = req.body;


        // =================================================
        // VALIDAR ID
        // =================================================

        if (!id || !Number.isInteger(id)) {

            return res.status(400).json({
                ok: false,
                mensaje: 'ID de hora extra inválido.'
            });

        }


        // =================================================
        // VALIDAR FECHA
        // =================================================

        if (!fecha_inicio) {

            return res.status(400).json({
                ok: false,
                mensaje: 'Debe indicar la fecha de vigencia.'
            });

        }


        const fechaNueva = String(fecha_inicio)
            .substring(0, 10);


        if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaNueva)) {

            return res.status(400).json({
                ok: false,
                mensaje: 'La fecha de vigencia no tiene un formato válido.'
            });

        }


        // =================================================
        // VALIDAR PORCENTAJE
        // =================================================

        if (
            porcentaje_recargo === undefined ||
            porcentaje_recargo === null ||
            String(porcentaje_recargo).trim() === ''
        ) {

            return res.status(400).json({
                ok: false,
                mensaje: 'Debe ingresar el porcentaje de recargo.'
            });

        }


        const porcentaje = Number(
            String(porcentaje_recargo)
                .replace(',', '.')
        );


        if (
            Number.isNaN(porcentaje) ||
            porcentaje < 0 ||
            porcentaje > 1000
        ) {

            return res.status(400).json({
                ok: false,
                mensaje: 'El porcentaje de recargo no es válido.'
            });

        }


        // =================================================
        // 🧮 CONVERTIR PORCENTAJE A FACTOR
        // =================================================

        const factorPago =
            1 + (porcentaje / 100);


        // =================================================
        // VALIDAR LÍMITE DIARIO
        // =================================================

        let limiteDiario = null;

        if (
            limite_diario !== undefined &&
            limite_diario !== null &&
            String(limite_diario).trim() !== ''
        ) {

            limiteDiario = Number(limite_diario);

            if (
                Number.isNaN(limiteDiario) ||
                !Number.isInteger(limiteDiario) ||
                limiteDiario < 0
            ) {

                return res.status(400).json({
                    ok: false,
                    mensaje: 'El límite diario debe ser un número entero de horas.'
                });

            }

        }


        // =================================================
        // VALIDAR LÍMITE SEMANAL
        // =================================================

        let limiteSemanal = null;

        if (
            limite_semanal !== undefined &&
            limite_semanal !== null &&
            String(limite_semanal).trim() !== ''
        ) {

            limiteSemanal = Number(limite_semanal);

            if (
                Number.isNaN(limiteSemanal) ||
                !Number.isInteger(limiteSemanal) ||
                limiteSemanal < 0
            ) {

                return res.status(400).json({
                    ok: false,
                    mensaje: 'El límite semanal debe ser un número entero de horas.'
                });

            }

        }


        // =================================================
        // VALIDAR RELACIÓN DE LÍMITES
        // =================================================

        if (
            limiteDiario !== null &&
            limiteSemanal !== null &&
            limiteDiario > limiteSemanal
        ) {

            return res.status(400).json({
                ok: false,
                mensaje: 'El límite diario no puede ser mayor que el límite semanal.'
            });

        }


        let connection;


        try {

            connection = await db.getConnection();

            await connection.beginTransaction();


            // =================================================
            // 🔎 OBTENER REGISTRO ACTUAL
            // =================================================

            const [rows] = await connection.query(`

                SELECT
                    id,
                    codigo,
                    nombre,
                    descripcion,
                    tipo_jornada,
                    tipo_dia,
                    porcentaje_recargo,
                    factor_pago,
                    formula,
                    hora_inicio,
                    hora_fin,
                    requiere_autorizacion,
                    limite_diario,
                    limite_semanal,
                    fecha_inicio,
                    fecha_fin,
                    activo

                FROM nomina_tipos_horas_extra

                WHERE id = ?

                LIMIT 1

            `, [id]);


            if (rows.length === 0) {

                await connection.rollback();

                return res.status(404).json({
                    ok: false,
                    mensaje: 'La hora extra no existe.'
                });

            }


            const actual = rows[0];


            // =================================================
            // 📅 OBTENER FECHA ACTUAL
            // =================================================

            const fechaActual =
                actual.fecha_inicio instanceof Date

                    ? actual.fecha_inicio
                        .toISOString()
                        .substring(0, 10)

                    : String(actual.fecha_inicio)
                        .substring(0, 10);


            // =================================================
            // 🚫 LA NUEVA FECHA DEBE SER POSTERIOR
            // =================================================

            if (fechaNueva <= fechaActual) {

                await connection.rollback();

                return res.status(400).json({

                    ok: false,

                    mensaje:
                        `La nueva fecha debe ser posterior a ${fechaActual}.`

                });

            }


            // =================================================
            // 📅 CALCULAR FIN DE VIGENCIA ANTERIOR
            // =================================================

            const fechaObj =
                new Date(`${fechaNueva}T00:00:00`);


            fechaObj.setDate(
                fechaObj.getDate() - 1
            );


            const fechaFinAnterior =
                fechaObj
                    .toISOString()
                    .substring(0, 10);


            // =================================================
            // 🔒 CERRAR REGISTRO ANTERIOR
            // =================================================

            await connection.query(`

                UPDATE nomina_tipos_horas_extra

                SET
                    fecha_fin = ?,
                    activo = 0,
                    updated_at = NOW()

                WHERE id = ?

            `, [
                fechaFinAnterior,
                id
            ]);


            // =================================================
            // ➕ CREAR NUEVA VIGENCIA
            // =================================================

            await connection.query(`

                INSERT INTO nomina_tipos_horas_extra
                (
                    codigo,
                    nombre,
                    descripcion,
                    tipo_jornada,
                    tipo_dia,
                    porcentaje_recargo,
                    factor_pago,
                    formula,
                    hora_inicio,
                    hora_fin,
                    requiere_autorizacion,
                    limite_diario,
                    limite_semanal,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    created_at,
                    updated_at
                )

                VALUES
                (
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    ?,
                    NULL,
                    1,
                    NOW(),
                    NOW()
                )

            `, [

                actual.codigo,
                actual.nombre,
                descripcion !== undefined
                    ? (
                        descripcion === null ||
                        String(descripcion).trim() === ''
                            ? null
                            : String(descripcion).trim()
                    )
                    : actual.descripcion,
                actual.tipo_jornada,
                actual.tipo_dia,
                porcentaje / 100,
                factorPago,
                formula !== undefined
                    ? (
                        formula === null ||
                        String(formula).trim() === ''
                            ? null
                            : String(formula).trim()
                    )
                    : actual.formula,
                actual.hora_inicio,
                actual.hora_fin,
                requiere_autorizacion
                    ? 1
                    : 0,
                limiteDiario,
                limiteSemanal,
                fechaNueva

            ]);


            // =================================================
            // 💾 CONFIRMAR
            // =================================================

            await connection.commit();


            console.log(
                `✅ Hora extra ${actual.codigo} actualizada correctamente.`
            );


            // =================================================
            // ✅ RESPUESTA
            // =================================================

            return res.json({

                ok: true,

                mensaje:
                    'Hora extra actualizada correctamente.',

                codigo:
                    actual.codigo,

                porcentaje_recargo:
                    porcentaje,

                factor_pago:
                    factorPago,

                requiere_autorizacion:
                    requiere_autorizacion ? 1 : 0,

                limite_diario:
                    limiteDiario,

                limite_semanal:
                    limiteSemanal,

                fecha_anterior_fin:
                    fechaFinAnterior,

                nueva_fecha_inicio:
                    fechaNueva

            });


        } catch (error) {


            if (connection) {

                try {

                    await connection.rollback();

                } catch (rollbackError) {

                    console.error(
                        '❌ Error haciendo rollback:',
                        rollbackError
                    );

                }

            }


            console.error(
                '❌ Error actualizando hora extra:',
                error
            );


            return res.status(500).json({

                ok: false,

                mensaje:
                    'No fue posible actualizar la hora extra.',

                error:
                    error.message

            });


        } finally {

            if (connection) {

                connection.release();

            }

        }

    }
);

// =========================================================
// 🌙 OBTENER RECARGOS VIGENTES
// =========================================================

router.get(
    '/api/nomina/configuracion/recargos',
    async (req, res) => {

        const db = req.app.get('db');

        try {

            const [rows] = await db.query(`
                SELECT
                    id,
                    codigo,
                    nombre,
                    descripcion,
                    porcentaje_recargo,
                    factor_pago,
                    formula,
                    fecha_inicio,
                    fecha_fin,
                    activo
                FROM nomina_tipos_recargos
                WHERE activo = 1
                ORDER BY codigo ASC
            `);

            res.json({
                ok: true,
                data: rows
            });

        } catch (error) {

            console.error(
                '❌ Error obteniendo recargos de nómina:',
                error
            );

            res.status(500).json({
                ok: false,
                mensaje:
                    'No fue posible cargar los recargos.',
                error:
                    error.message
            });

        }

    }
);

// =========================================================
// 🌙 ACTUALIZAR RECARGO
// =========================================================

router.put(
    '/api/nomina/configuracion/recargos/:codigo',
    async (req, res) => {

        const db = req.app.get('db');

        const codigo = String(
            req.params.codigo || ''
        ).trim();

        const {
            porcentaje_recargo,
            factor_pago,
            fecha_inicio
        } = req.body;


        // =====================================================
        // VALIDACIONES BÁSICAS
        // =====================================================

        if (!codigo) {

            return res.status(400).json({
                ok: false,
                mensaje: 'Código de recargo inválido.'
            });

        }


        if (
            porcentaje_recargo === undefined ||
            porcentaje_recargo === null ||
            Number.isNaN(
                Number(porcentaje_recargo)
            )
        ) {

            return res.status(400).json({
                ok: false,
                mensaje: 'Debe indicar el porcentaje de recargo.'
            });

        }


        if (
            factor_pago === undefined ||
            factor_pago === null ||
            Number.isNaN(
                Number(factor_pago)
            )
        ) {

            return res.status(400).json({
                ok: false,
                mensaje: 'Debe indicar el factor de pago.'
            });

        }


        if (!fecha_inicio) {

            return res.status(400).json({
                ok: false,
                mensaje: 'Debe indicar la nueva fecha de vigencia.'
            });

        }


        // =====================================================
        // CONVERTIR VALORES
        // =====================================================

        const porcentaje = Number(
            porcentaje_recargo
        );

        const factor = Number(
            factor_pago
        );


        if (porcentaje < 0) {

            return res.status(400).json({
                ok: false,
                mensaje: 'El porcentaje no puede ser negativo.'
            });

        }


        if (factor < 1) {

            return res.status(400).json({
                ok: false,
                mensaje: 'El factor de pago no puede ser menor que 1.'
            });

        }


        // =====================================================
        // CONEXIÓN Y TRANSACCIÓN
        // =====================================================

        let connection;

        try {

            connection =
                await db.getConnection();

            await connection.beginTransaction();


            // =================================================
            // 🔎 BUSCAR RECARGO ACTUAL
            // =================================================

            const [
                recargoRows
            ] = await connection.query(
                `
                SELECT
                    id,
                    codigo,
                    nombre,
                    descripcion,
                    porcentaje_recargo,
                    factor_pago,
                    formula,
                    DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
                    fecha_fin,
                    activo
                FROM nomina_tipos_recargos
                WHERE codigo = ?
                  AND activo = 1
                ORDER BY fecha_inicio DESC
                LIMIT 1
                `,
                [codigo]
            );


            if (
                recargoRows.length === 0
            ) {

                await connection.rollback();

                return res.status(404).json({
                    ok: false,
                    mensaje:
                        'No se encontró el recargo activo.'
                });

            }


            const actual =
                recargoRows[0];


            // =================================================
            // 📅 VALIDAR FECHA DE VIGENCIA
            // =================================================

            const fechaNueva =
                new Date(
                    `${fecha_inicio}T00:00:00`
                );


            const fechaActual =
                new Date(
                    `${String(actual.fecha_inicio)
                        .substring(0, 10)}T00:00:00`
                );


            if (
                Number.isNaN(
                    fechaNueva.getTime()
                )
            ) {

                await connection.rollback();

                return res.status(400).json({
                    ok: false,
                    mensaje:
                        'La nueva fecha de vigencia no es válida.'
                });

            }


            if (
                fechaNueva <= fechaActual
            ) {

                await connection.rollback();

                return res.status(400).json({
                    ok: false,
                    mensaje:
                        'La nueva fecha de vigencia debe ser posterior a la vigencia actual.'
                });

            }


            // =================================================
            // 📅 CALCULAR FECHA FINAL ANTERIOR
            // =================================================

            const fechaFinAnterior =
                new Date(fechaNueva);

            fechaFinAnterior.setDate(
                fechaFinAnterior.getDate() - 1
            );


            const fechaFinAnteriorSQL =
                fechaFinAnterior
                    .toISOString()
                    .substring(0, 10);


            // =================================================
// 🔒 CERRAR TODAS LAS VIGENCIAS ACTIVAS ANTERIORES
// =================================================

await connection.query(
    `
    UPDATE nomina_tipos_recargos
    SET
        fecha_fin = ?,
        activo = 0,
        updated_at = NOW()
    WHERE codigo = ?
      AND activo = 1
    `,
    [
        fechaFinAnteriorSQL,
        actual.codigo
    ]
);


            // =================================================
            // ➕ CREAR NUEVA VIGENCIA
            // =================================================

            await connection.query(
                `
                INSERT INTO nomina_tipos_recargos
                (
                    codigo,
                    nombre,
                    descripcion,
                    porcentaje_recargo,
                    factor_pago,
                    formula,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    created_at,
                    updated_at
                )
                VALUES
                (
                    ?, ?, ?, ?, ?, ?, ?, NULL, 1, NOW(), NOW()
                )
                `,
                [
                    actual.codigo,
                    actual.nombre,
                    actual.descripcion,
                    porcentaje,
                    factor,
                    actual.formula,
                    fecha_inicio
                ]
            );


            // =================================================
            // 💾 CONFIRMAR
            // =================================================

            await connection.commit();


            return res.json({

                ok: true,

                mensaje:
                    'Recargo actualizado correctamente.',

                codigo: actual.codigo,

                porcentaje_recargo:
                    porcentaje,

                factor_pago:
                    factor,

                fecha_anterior_fin:
                    fechaFinAnteriorSQL,

                nueva_fecha_inicio:
                    fecha_inicio

            });


        } catch (error) {


            if (connection) {
                await connection.rollback();
            }


            console.error(
                '❌ Error actualizando recargo:',
                error
            );


            return res.status(500).json({

                ok: false,

                mensaje:
                    'No fue posible actualizar el recargo.',

                error:
                    error.message

            });


        } finally {


            if (connection) {
                connection.release();
            }

        }

    }
);

// =========================================================
// 💰 SALARIO MÍNIMO LEGAL VIGENTE
// =========================================================

// ---------------------------------------------------------
// OBTENER SALARIO MÍNIMO ACTIVO
// ---------------------------------------------------------
router.get(
    '/api/nomina/configuracion/salarios',
    async (req, res) => {

        const db = req.app.get('db');

        try {

            const [rows] = await db.query(`
                SELECT
                    id,
                    valor,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    observacion,
                    created_at,
                    updated_at
                FROM nomina_salario_minimo
                WHERE activo = 1
                ORDER BY fecha_inicio DESC, id DESC
            `);

            res.json({
                ok: true,
                data: rows
            });

        } catch (error) {

            console.error(
                '❌ Error cargando salario mínimo:',
                error
            );

            res.status(500).json({
                ok: false,
                error: error.message
            });

        }

    }
);


// ---------------------------------------------------------
// CREAR NUEVA VIGENCIA DE SALARIO MÍNIMO
// ---------------------------------------------------------
router.post(
    '/api/nomina/configuracion/salarios',
    async (req, res) => {

        const db = req.app.get('db');

        const connection =
            await db.getConnection();

        try {

            const {
                valor,
                fecha_inicio,
                observacion
            } = req.body;


            // =============================================
            // VALIDACIONES
            // =============================================

            if (
                valor === undefined ||
                valor === null ||
                valor === '' ||
                !fecha_inicio
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El valor y la fecha de inicio son obligatorios.'
                });

            }


            const nuevoValor =
                Number(valor);


            if (
                Number.isNaN(nuevoValor) ||
                nuevoValor <= 0
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El valor del salario mínimo no es válido.'
                });

            }


            await connection.beginTransaction();


            // =============================================
            // BUSCAR VIGENCIA ACTUAL
            // =============================================

            const [actuales] =
                await connection.query(`
                    SELECT
    id,
    DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio
FROM nomina_salario_minimo
WHERE activo = 1
ORDER BY fecha_inicio DESC, id DESC
LIMIT 1
                `);


            // =============================================
            // VALIDAR FECHA
            // =============================================

            if (actuales.length > 0) {

                const fechaActual =
    actuales[0].fecha_inicio;

if (
    fecha_inicio <= fechaActual
) {

                    await connection.rollback();

                    return res.status(400).json({
                        ok: false,
                        error:
                            'La nueva fecha debe ser posterior a la vigencia actual.'
                    });

                }

            }


            // =============================================
            // CALCULAR FECHA FINAL ANTERIOR
            // =============================================

            let fechaFinAnterior = null;

            if (actuales.length > 0) {

                const fecha =
                    new Date(
                        `${fecha_inicio}T00:00:00`
                    );

                fecha.setDate(
                    fecha.getDate() - 1
                );

                fechaFinAnterior =
                    fecha.toISOString()
                        .substring(0, 10);


                // =========================================
                // CERRAR VIGENCIA ANTERIOR
                // =========================================

                await connection.query(`
                    UPDATE nomina_salario_minimo
                    SET
                        fecha_fin = ?,
                        activo = 0,
                        updated_at = NOW()
                    WHERE id = ?
                `, [
                    fechaFinAnterior,
                    actuales[0].id
                ]);

            }


            // =============================================
            // CREAR NUEVA VIGENCIA
            // =============================================

            await connection.query(`
                INSERT INTO nomina_salario_minimo
                (
                    valor,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    observacion,
                    created_at,
                    updated_at
                )
                VALUES
                (
                    ?,
                    ?,
                    NULL,
                    1,
                    ?,
                    NOW(),
                    NOW()
                )
            `, [
                nuevoValor,
                fecha_inicio,
                observacion || null
            ]);


            await connection.commit();


            res.json({
                ok: true,
                mensaje:
                    'Salario mínimo actualizado correctamente.'
            });


        } catch (error) {

            await connection.rollback();

            console.error(
                '❌ Error guardando salario mínimo:',
                error
            );

            res.status(500).json({
                ok: false,
                error: error.message
            });

        } finally {

            connection.release();

        }

    }
);

// =========================================================
// 🚍 AUXILIO DE TRANSPORTE
// =========================================================

// ---------------------------------------------------------
// OBTENER AUXILIO DE TRANSPORTE VIGENTE
// ---------------------------------------------------------

router.get(
    '/api/nomina/configuracion/auxilio-transporte',
    async (req, res) => {

        const db = req.app.get('db');

        try {

            const [rows] = await db.query(`
                SELECT
                    id,
                    valor,
                    salario_maximo_aplica,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    observacion,
                    created_at,
                    updated_at
                FROM nomina_auxilio_transporte
                WHERE activo = 1
                ORDER BY fecha_inicio DESC, id DESC
            `);

            res.json({
                ok: true,
                data: rows
            });

        } catch (error) {

            console.error(
                '❌ Error cargando auxilio de transporte:',
                error
            );

            res.status(500).json({
                ok: false,
                error: error.message
            });

        }

    }
);


// ---------------------------------------------------------
// CREAR NUEVA VIGENCIA DE AUXILIO DE TRANSPORTE
// ---------------------------------------------------------

router.post(
    '/api/nomina/configuracion/auxilio-transporte',
    async (req, res) => {

        const db = req.app.get('db');

        let connection;

        try {

            const {
                valor,
                salario_maximo_aplica,
                fecha_inicio,
                observacion
            } = req.body;


            // =================================================
            // VALIDACIONES
            // =================================================

            if (
                valor === undefined ||
                valor === null ||
                valor === '' ||
                !fecha_inicio
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El valor y la fecha de inicio son obligatorios.'
                });

            }


            const nuevoValor =
                Number(valor);


            if (
                Number.isNaN(nuevoValor) ||
                nuevoValor <= 0
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El valor del auxilio no es válido.'
                });

            }


            // =================================================
            // VALIDAR SALARIO MÁXIMO
            // =================================================

            let salarioMaximo = null;

            if (
                salario_maximo_aplica !== undefined &&
                salario_maximo_aplica !== null &&
                String(salario_maximo_aplica).trim() !== ''
            ) {

                salarioMaximo =
                    Number(salario_maximo_aplica);

                if (
                    Number.isNaN(salarioMaximo) ||
                    salarioMaximo < 0
                ) {

                    return res.status(400).json({
                        ok: false,
                        error:
                            'El salario máximo para aplicar no es válido.'
                    });

                }

            }


            // =================================================
            // VALIDAR FECHA
            // =================================================

            const fechaNuevaTexto =
                String(fecha_inicio).substring(0, 10);


            if (
                !/^\d{4}-\d{2}-\d{2}$/.test(
                    fechaNuevaTexto
                )
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La fecha de inicio no tiene un formato válido.'
                });

            }


            const fechaNueva =
                new Date(
                    `${fechaNuevaTexto}T00:00:00`
                );


            if (
                Number.isNaN(
                    fechaNueva.getTime()
                )
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La fecha de inicio no es válida.'
                });

            }


            // =================================================
            // CONEXIÓN
            // =================================================

            connection =
                await db.getConnection();

            await connection.beginTransaction();


            // =================================================
            // BUSCAR VIGENCIA ACTUAL
            // =================================================

            const [actuales] =
                await connection.query(`
                    SELECT
                        id,
                        DATE_FORMAT(
                            fecha_inicio,
                            '%Y-%m-%d'
                        ) AS fecha_inicio
                    FROM nomina_auxilio_transporte
                    WHERE activo = 1
                    ORDER BY fecha_inicio DESC, id DESC
                    LIMIT 1
                `);


            // =================================================
            // VALIDAR QUE LA NUEVA FECHA SEA POSTERIOR
            // =================================================

            if (actuales.length > 0) {

                const fechaActualTexto =
                    actuales[0].fecha_inicio;

                const fechaActual =
                    new Date(
                        `${fechaActualTexto}T00:00:00`
                    );


                if (
                    Number.isNaN(
                        fechaActual.getTime()
                    )
                ) {

                    await connection.rollback();

                    return res.status(400).json({
                        ok: false,
                        error:
                            'No fue posible validar la vigencia actual.'
                    });

                }


                if (
                    fechaNueva <= fechaActual
                ) {

                    await connection.rollback();

                    return res.status(400).json({
                        ok: false,
                        error:
                            'La nueva fecha debe ser posterior a la vigencia actual.'
                    });

                }

            }


            // =================================================
            // CALCULAR FECHA FINAL ANTERIOR
            // =================================================

            let fechaFinAnterior = null;


            if (actuales.length > 0) {

                const fechaFin =
                    new Date(fechaNueva);

                fechaFin.setDate(
                    fechaFin.getDate() - 1
                );


                fechaFinAnterior =
                    fechaFin
                        .toISOString()
                        .substring(0, 10);


                // =============================================
                // CERRAR VIGENCIA ANTERIOR
                // =============================================

                await connection.query(`
                    UPDATE nomina_auxilio_transporte
                    SET
                        fecha_fin = ?,
                        activo = 0,
                        updated_at = NOW()
                    WHERE id = ?
                `, [
                    fechaFinAnterior,
                    actuales[0].id
                ]);

            }


            // =================================================
            // CREAR NUEVA VIGENCIA
            // =================================================

            await connection.query(`
                INSERT INTO nomina_auxilio_transporte
                (
                    valor,
                    salario_maximo_aplica,
                    fecha_inicio,
                    fecha_fin,
                    activo,
                    observacion,
                    created_at,
                    updated_at
                )
                VALUES
                (
                    ?,
                    ?,
                    ?,
                    NULL,
                    1,
                    ?,
                    NOW(),
                    NOW()
                )
            `, [
                nuevoValor,
                salarioMaximo,
                fechaNuevaTexto,
                observacion
                    ? String(observacion).trim()
                    : null
            ]);


            // =================================================
            // CONFIRMAR
            // =================================================

            await connection.commit();


            // =================================================
            // RESPUESTA
            // =================================================

            res.json({
                ok: true,
                mensaje:
                    'Auxilio de transporte actualizado correctamente.',
                fecha_anterior_fin:
                    fechaFinAnterior,
                nueva_fecha_inicio:
                    fechaNuevaTexto
            });


        } catch (error) {

            if (connection) {

                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error(
                        '❌ Error haciendo rollback:',
                        rollbackError
                    );
                }

            }


            console.error(
                '❌ Error guardando auxilio de transporte:',
                error
            );


            res.status(500).json({
                ok: false,
                error: error.message
            });


        } finally {

            if (connection) {
                connection.release();
            }

        }

    }
);

// =========================================================
// 🧱 MATERIALES DE PRODUCCIÓN
// =========================================================


// ---------------------------------------------------------
// OBTENER MATERIALES
// ---------------------------------------------------------

router.get(
    '/api/nomina/configuracion/materiales',
    async (req, res) => {

        const db = req.app.get('db');

        try {

            const [rows] = await db.query(`
                SELECT
                    m.id,
                    m.codigo,
                    m.nombre,
                    m.descripcion,
                    m.unidad,
                    m.activo,
                    m.created_at,
                    m.updated_at,

                    p.id AS precio_id,
                    p.precio_por_unidad AS precio_por_unidad,
                    p.fecha_inicio,
                    p.fecha_fin,
                    CASE WHEN p.id IS NULL THEN 0 ELSE 1 END AS precio_activo

                FROM nomina_materiales m

                LEFT JOIN nomina_materiales_tarifas p
                    ON p.id = (
                        SELECT p2.id
                        FROM nomina_materiales_tarifas p2
                        WHERE p2.material_id = m.id
                          AND p2.fecha_inicio <= CURDATE()
                          AND (
                              p2.fecha_fin IS NULL
                              OR p2.fecha_fin >= CURDATE()
                          )
                        ORDER BY p2.fecha_inicio DESC, p2.id DESC
                        LIMIT 1
                    )

                ORDER BY m.nombre ASC, m.id ASC
            `);


            res.json({
                ok: true,
                data: rows
            });


        } catch (error) {

            console.error(
                '❌ Error obteniendo materiales de producción:',
                error
            );


            res.status(500).json({
                ok: false,
                error:
                    'No fue posible cargar los materiales de producción.'
            });

        }

    }
);


// ---------------------------------------------------------
// CREAR MATERIAL
// ---------------------------------------------------------

router.post(
    '/api/nomina/configuracion/materiales',
    async (req, res) => {

        const db = req.app.get('db');

        let connection = null;

        try {

            const {
                nombre,
                descripcion,
                unidad,
                precio_por_unidad,
                fecha_inicio
            } = req.body;


            // =================================================
            // VALIDAR NOMBRE
            // =================================================

            const nombreLimpio =
                String(nombre || '').trim();


            if (!nombreLimpio) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El nombre del material es obligatorio.'
                });

            }


            // =================================================
            // VALIDAR UNIDAD
            // =================================================

            const unidadLimpia =
                String(unidad || '').trim();


            if (!unidadLimpia) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La unidad del material es obligatoria.'
                });

            }


            // =================================================
            // VALIDAR PRECIO
            // =================================================

            const precio =
                precioCOP(precio_por_unidad);


            if (
                !Number.isFinite(precio) ||
                precio < 0
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El precio por unidad no es válido.'
                });

            }


            // =================================================
            // VALIDAR FECHA
            // =================================================

            if (!fecha_inicio) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La fecha de inicio es obligatoria.'
                });

            }


            const fechaInicio =
                String(fecha_inicio).substring(0, 10);


            if (
                 !fechaValida(fechaInicio)
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La fecha de inicio no tiene un formato válido.'
                });

            }


            const fechaObj =
                new Date(`${fechaInicio}T00:00:00`);


            if (
                Number.isNaN(fechaObj.getTime())
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La fecha de inicio no es válida.'
                });

            }


            // =================================================
            // LIMPIAR OBSERVACIÓN
            // =================================================

            const observacionLimpia =
                descripcion !== undefined &&
                descripcion !== null &&
                String(descripcion).trim() !== ''
                    ? String(descripcion).trim()
                    : null;


            // =================================================
            // INICIAR TRANSACCIÓN
            // =================================================

            connection =
                await db.getConnection();

            await connection.beginTransaction();


            // =================================================
// CREAR MATERIAL
// =================================================

const codigoTemporal =
    `TMP-${Date.now()}-${Math.floor(Math.random() * 100000)}`;


const [resultadoMaterial] =
    await connection.query(`
        INSERT INTO nomina_materiales
        (
            codigo,
            nombre,
            unidad,
            activo,
            descripcion,
            fecha_inicio,
            precio_por_unidad,
            fecha_fin,
            created_at,
            updated_at
        )
        VALUES
        (
            ?,
            ?,
            ?,
            1,
            ?,
            ?,
            ?,
            NULL,
            NOW(),
            NOW()
        )
    `,
    [
        codigoTemporal,
        nombreLimpio,
        unidadLimpia,
        observacionLimpia,
        fechaInicio,
        precio
    ]);


const materialId =
    resultadoMaterial.insertId;


// =================================================
// GENERAR CÓDIGO AUTOMÁTICO
// =================================================

const codigo =
    `MAT-${String(materialId).padStart(3, '0')}`;


// =================================================
// ACTUALIZAR CÓDIGO DEL MATERIAL
// =================================================

await connection.query(`
    UPDATE nomina_materiales
    SET
        codigo = ?,
        updated_at = NOW()
    WHERE id = ?
`,
[
    codigo,
    materialId
]);


// =================================================
// CREAR PRECIO INICIAL
// =================================================

await connection.query(`
    INSERT INTO nomina_materiales_precios
    (
        material_id,
        precio,
        fecha_inicio,
        fecha_fin,
        activo,
        observacion,
        created_at,
        updated_at
    )
    VALUES
    (
        ?,
        ?,
        ?,
        NULL,
        1,
        NULL,
        NOW(),
        NOW()
    )
`,
[
    materialId,
    precio,
    fechaInicio
]);


            await connection.query(`
                INSERT INTO nomina_materiales_tarifas
                    (material_id, precio_por_unidad, fecha_inicio, fecha_fin)
                VALUES (?, ?, ?, NULL)
            `, [materialId, precio, fechaInicio]);

            // =================================================
            // CONFIRMAR TRANSACCIÓN
            // =================================================

            await connection.commit();


            // =================================================
            // REGISTRO EN CONSOLA
            // =================================================

            console.log(
                `✅ Material ${codigo} creado correctamente.`
            );


            // =================================================
            // RESPUESTA
            // =================================================

            return res.status(201).json({

                ok: true,

                mensaje:
                    'Material creado correctamente.',

                id:
                    materialId,

                codigo:
                    codigo

            });


        } catch (error) {


            // =================================================
            // ROLLBACK
            // =================================================

            if (connection) {

                try {

                    await connection.rollback();

                } catch (rollbackError) {

                    console.error(
                        '❌ Error haciendo rollback:',
                        rollbackError
                    );

                }

            }


            // =================================================
            // ERROR
            // =================================================

            console.error(
                '❌ Error creando material:',
                error
            );


            return res.status(500).json({

                ok: false,

                error:
                    'No fue posible crear el material.'

            });


        } finally {


            // =================================================
            // LIBERAR CONEXIÓN
            // =================================================

            if (connection) {

                connection.release();

            }

        }

    }
);


// ---------------------------------------------------------
// EDITAR MATERIAL
// ---------------------------------------------------------

router.put(
    '/api/nomina/configuracion/materiales/:id',
    async (req, res) => {

        const db = req.app.get('db');

        let connection = null;

        try {

            const id =
                Number(req.params.id);


            // =================================================
            // VALIDAR ID
            // =================================================

            if (
                !id ||
                !Number.isInteger(id)
            ) {

                return res.status(400).json({
                    ok: false,
                    error: 'ID de material inválido.'
                });

            }


            // =================================================
            // DATOS RECIBIDOS
            // =================================================

            const {
                nombre,
                descripcion,
                unidad,
                precio_por_unidad,
                fecha_inicio
            } = req.body;


            const nombreLimpio =
                String(nombre || '').trim();


            const unidadLimpia =
                String(unidad || '').trim();


            const descripcionLimpia =
                descripcion !== undefined &&
                descripcion !== null &&
                String(descripcion).trim() !== ''
                    ? String(descripcion).trim()
                    : null;


            // =================================================
            // VALIDAR NOMBRE
            // =================================================

            if (!nombreLimpio) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El nombre del material es obligatorio.'
                });

            }


            // =================================================
            // VALIDAR UNIDAD
            // =================================================

            if (!unidadLimpia) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La unidad del material es obligatoria.'
                });

            }


            // =================================================
            // VALIDAR PRECIO
            // =================================================

            const precio =
                precioCOP(precio_por_unidad);


            if (
                !Number.isFinite(precio) ||
                precio < 0
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'El precio del material no es válido.'
                });

            }


            // =================================================
            // VALIDAR FECHA
            // =================================================

            if (!fecha_inicio) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La fecha de inicio es obligatoria.'
                });

            }


            const fechaInicio =
                String(fecha_inicio)
                    .substring(0, 10);


            if (
                 !fechaValida(fechaInicio)
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'La fecha de inicio no es válida.'
                });

            }


            // =================================================
            // INICIAR TRANSACCIÓN
            // =================================================

            connection =
                await db.getConnection();

            await connection.beginTransaction();


            // =================================================
            // BUSCAR MATERIAL
            // =================================================

            const [materiales] =
    await connection.query(`
        SELECT
            id,
            codigo,
            nombre,
            unidad,
            descripcion
        FROM nomina_materiales
        WHERE id = ?
        LIMIT 1 FOR UPDATE
    `,
    [
        id
    ]);


            if (
                materiales.length === 0
            ) {

                await connection.rollback();
                connection.release();
                connection = null;

                return res.status(404).json({
                    ok: false,
                    error:
                        'El material no existe.'
                });

            }


            // =================================================
            // OBTENER PRECIO VIGENTE
            // =================================================

            const [tarifas] = await connection.query(`
                SELECT id, precio_por_unidad,
                       DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
                       DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
                FROM nomina_materiales_tarifas
                WHERE material_id = ? ORDER BY fecha_inicio DESC, id DESC FOR UPDATE
            `, [id]);
            const ultima = tarifas[0];
            if (ultima && fechaInicio < ultima.fecha_inicio) {
                await connection.rollback();
                return res.status(400).json({ok:false,error:`La fecha debe ser igual o posterior a ${ultima.fecha_inicio}.`});
            }
            await connection.query(`
    UPDATE nomina_materiales
    SET
        nombre = ?,
        unidad = ?,
        descripcion = ?,
        updated_at = NOW()
    WHERE id = ?
`,
[
    nombreLimpio,
    unidadLimpia,
    descripcionLimpia,
    id
]);

            if (ultima && fechaInicio === ultima.fecha_inicio) {
                await connection.query(`UPDATE nomina_materiales_tarifas SET precio_por_unidad = ? WHERE id = ?`, [precio, ultima.id]);
            } else {
                if (ultima) await connection.query(`UPDATE nomina_materiales_tarifas SET fecha_fin = DATE_SUB(?, INTERVAL 1 DAY) WHERE id = ?`, [fechaInicio, ultima.id]);
                await connection.query(`INSERT INTO nomina_materiales_tarifas (material_id, precio_por_unidad, fecha_inicio, fecha_fin) VALUES (?, ?, ?, NULL)`, [id, precio, fechaInicio]);
            }
            // Mantener la tabla anterior para consumidores existentes.
            const [legado] = await connection.query(`SELECT id, DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio FROM nomina_materiales_precios WHERE material_id = ? ORDER BY fecha_inicio DESC, id DESC LIMIT 1 FOR UPDATE`, [id]);
            if (legado[0] && legado[0].fecha_inicio === fechaInicio) {
                await connection.query(`UPDATE nomina_materiales_precios SET precio = ?, updated_at = NOW() WHERE id = ?`, [precio, legado[0].id]);
            } else if (!legado[0] || legado[0].fecha_inicio < fechaInicio) {
                if (legado[0]) await connection.query(`UPDATE nomina_materiales_precios SET fecha_fin = DATE_SUB(?, INTERVAL 1 DAY), updated_at = NOW() WHERE id = ?`, [fechaInicio, legado[0].id]);
                await connection.query(`INSERT INTO nomina_materiales_precios (material_id, precio, fecha_inicio, fecha_fin, activo, created_at, updated_at) VALUES (?, ?, ?, NULL, 1, NOW(), NOW())`, [id, precio, fechaInicio]);
            }

            // =================================================
            // CONFIRMAR
            // =================================================

            await connection.commit();


            console.log(
                `✅ Material ${materiales[0].codigo} actualizado correctamente.`
            );


            return res.json({

                ok: true,

                mensaje:
                    'Material actualizado correctamente.',

                id:
                    id,

                codigo:
                    materiales[0].codigo

            });


        } catch (error) {


            // =================================================
            // ROLLBACK
            // =================================================

            if (connection) {

                try {

                    await connection.rollback();

                } catch (rollbackError) {

                    console.error(
                        '❌ Error haciendo rollback:',
                        rollbackError
                    );

                }

            }


            console.error(
                '❌ Error actualizando material:',
                error
            );


            return res.status(500).json({

                ok: false,

                error:
                    'No fue posible actualizar el material.'

            });


        } finally {


            if (connection) {

                connection.release();

            }

        }

    }
);


// ---------------------------------------------------------
// ACTIVAR / DESACTIVAR MATERIAL
// ---------------------------------------------------------

router.patch(
    '/api/nomina/configuracion/materiales/:id/estado',
    async (req, res) => {

        const db = req.app.get('db');

        try {

            const id =
                Number(req.params.id);


            if (
                !id ||
                !Number.isInteger(id)
            ) {

                return res.status(400).json({
                    ok: false,
                    error:
                        'ID de material inválido.'
                });

            }


            const activo =
                req.body.activo ? 1 : 0;


            const [resultado] =
                await db.query(`
                    UPDATE nomina_materiales
                    SET
                        activo = ?,
                        updated_at = NOW()
                    WHERE id = ?
                `, [
                    activo,
                    id
                ]);


            if (
                resultado.affectedRows === 0
            ) {

                return res.status(404).json({
                    ok: false,
                    error:
                        'El material no existe.'
                });

            }


            res.json({

                ok: true,

                mensaje:
                    activo
                        ? 'Material activado correctamente.'
                        : 'Material desactivado correctamente.'

            });


        } catch (error) {

            console.error(
                '❌ Error cambiando estado del material:',
                error
            );


            res.status(500).json({

                ok: false,

                error:
                    'No fue posible cambiar el estado del material.'

            });

        }

    }
);

// Salarios individuales: API compartida por configuración y liquidación.
const rutaSalariosColaboradores = '/api/nomina/configuracion/salarios-colaboradores';

router.get(rutaSalariosColaboradores, soloAdminGeneral, async (req, res) => {
    try {
        const fecha = req.query.fecha || new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(new Date());
        if (typeof fecha !== 'string' || !fechaValida(fecha)) {
            return res.status(400).json({ ok: false, mensaje: 'Fecha inválida.' });
        }
        const [data] = await req.app.get('db').query(`
            SELECT e.id AS empleado_id, e.codigo, e.nombre,
                   s.id AS salario_id, s.salario, s.tipo_salario,
                   DATE_FORMAT(s.fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
                   DATE_FORMAT(s.fecha_fin, '%Y-%m-%d') AS fecha_fin
            FROM empleados e
            LEFT JOIN nomina_salarios s ON s.id = (
                SELECT x.id FROM nomina_salarios x
                WHERE x.empleado_id = e.id AND x.activo = 1
                  AND x.fecha_inicio <= ? AND (x.fecha_fin IS NULL OR x.fecha_fin >= ?)
                ORDER BY x.fecha_inicio DESC, x.id DESC LIMIT 1
            )
            WHERE e.activo = 'SI' ORDER BY e.nombre, e.id`, [fecha, fecha]);
        res.json({ ok: true, data, fecha });
    } catch (error) {
        console.error('Error consultando salarios individuales:', error);
        res.status(500).json({ ok: false, mensaje: 'No fue posible consultar los salarios.' });
    }
});

router.get(rutaSalariosColaboradores + '/:empleadoId', soloAdminGeneral, async (req, res) => {
    const id = Number(req.params.empleadoId);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ ok: false, mensaje: 'Empleado inválido.' });
    try {
        const [data] = await req.app.get('db').query(`
            SELECT id, empleado_id, salario, tipo_salario, activo, observacion,
                   DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
                   DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
            FROM nomina_salarios WHERE empleado_id = ?
            ORDER BY fecha_inicio DESC, id DESC`, [id]);
        res.json({ ok: true, data });
    } catch (error) {
        console.error('Error consultando historial salarial:', error);
        res.status(500).json({ ok: false, mensaje: 'No fue posible consultar el historial.' });
    }
});

router.post(rutaSalariosColaboradores + '/:empleadoId', soloAdminGeneral, async (req, res) => {
    const id = Number(req.params.empleadoId);
    const { salario, tipo_salario, fecha_inicio, observacion = null } = req.body || {};
    // La API recibe un número o cadena decimal sin separadores de miles.
    const importe = typeof salario === 'number' || typeof salario === 'string' ? String(salario).trim() : '';
    if (!Number.isSafeInteger(id) || id <= 0 || !/^\d{1,13}(\.\d{1,2})?$/.test(importe) || Number(importe) <= 0 ||
        !['MENSUAL', 'DIARIO', 'HORA'].includes(tipo_salario) || typeof fecha_inicio !== 'string' ||
        fecha_inicio < '1000-01-01' || !fechaValida(fecha_inicio) ||
        (observacion !== null && (typeof observacion !== 'string' || observacion.length > 500))) {
        return res.status(400).json({ ok: false, mensaje: 'Verifica salario, tipo, fecha y observación.' });
    }
    let connection;
    try {
        connection = await req.app.get('db').getConnection();
        await connection.beginTransaction();
        const [empleados] = await connection.query('SELECT id FROM empleados WHERE id = ? AND activo = \'SI\' FOR UPDATE', [id]);
        if (!empleados.length) {
            await connection.rollback();
            return res.status(404).json({ ok: false, mensaje: 'Empleado activo no encontrado.' });
        }
        const [historial] = await connection.query(`SELECT id, DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS inicio,
            DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fin FROM nomina_salarios
            WHERE empleado_id = ? AND activo = 1 ORDER BY fecha_inicio, id FOR UPDATE`, [id]);
        for (let i = 1; i < historial.length; i++) {
            if (!historial[i-1].fin || historial[i-1].fin >= historial[i].inicio) {
                await connection.rollback();
                return res.status(409).json({ ok: false, mensaje: 'Existen vigencias superpuestas; revisa el historial.' });
            }
        }
        const mismo = historial.find(s => s.inicio === fecha_inicio);
        const anterior = historial.filter(s => s.inicio < fecha_inicio).pop();
        const siguiente = historial.find(s => s.inicio > fecha_inicio);
        const fin = mismo ? mismo.fin : siguiente ? new Date(Date.parse(siguiente.inicio + 'T00:00:00Z') - 86400000).toISOString().slice(0,10) : null;
        // No cambiar salarios aplicables a liquidaciones definitivas existentes.
        const [liquidadas] = await connection.query(`SELECT id FROM nomina_liquidaciones
            WHERE empleado_id = ? AND estado <> 'ANULADA' AND periodo_fin >= ?
              AND (? IS NULL OR periodo_inicio <= ?) LIMIT 1`, [id, fecha_inicio, fin, fin]);
        const [cierres] = await connection.query(`SELECT id FROM nomina_cierres_nomina
            WHERE periodo >= LEFT(?, 7) AND (? IS NULL OR periodo <= LEFT(?, 7)) LIMIT 1`, [fecha_inicio, fin, fin]);
        if (liquidadas.length || cierres.length) {
            await connection.rollback();
            return res.status(409).json({ ok: false, mensaje: 'La vigencia afecta un período cerrado o liquidado.' });
        }
        let salarioId;
        if (mismo) {
            await connection.query('UPDATE nomina_salarios SET salario = ?, tipo_salario = ?, observacion = ? WHERE id = ?', [importe, tipo_salario, observacion, mismo.id]);
            salarioId = mismo.id;
        } else {
            if (anterior && (!anterior.fin || anterior.fin >= fecha_inicio)) {
                await connection.query('UPDATE nomina_salarios SET fecha_fin = DATE_SUB(?, INTERVAL 1 DAY) WHERE id = ?', [fecha_inicio, anterior.id]);
            }
            const [resultado] = await connection.query(`INSERT INTO nomina_salarios
                (empleado_id, salario, tipo_salario, fecha_inicio, fecha_fin, observacion, activo)
                VALUES (?, ?, ?, ?, ?, ?, 1)`, [id, importe, tipo_salario, fecha_inicio, fin, observacion]);
            salarioId = resultado.insertId;
        }
        await connection.commit();
        res.status(mismo ? 200 : 201).json({ ok: true, id: salarioId, mensaje: 'Salario guardado correctamente.' });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => {});
        console.error('Error guardando salario individual:', error);
        res.status(500).json({ ok: false, mensaje: 'No fue posible guardar el salario.' });
    } finally {
        if (connection) connection.release();
    }
});

module.exports = router;