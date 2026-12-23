const express = require('express');
const router = express.Router();
const path = require('path');
const { proteger, soloAdminGeneral } = require('../middlewares/auth');
const { randomUUID } = require('crypto');

router.use('/api/gastos-diarios', proteger, soloAdminGeneral);

const fechaValida = fecha => {
    if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
    const d = new Date(fecha + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === fecha && fecha >= '1000-01-01';
};
const convertirMonto = valor => (typeof valor === 'number' || (typeof valor === 'string' && valor.trim() !== '')) ? Number(valor) : NaN;
const montoValido = monto => Number.isFinite(monto) && monto > 0 && monto <= 99999999.99 && Math.abs(monto * 100 - Math.round(monto * 100)) < 0.00001;
const codigoAutomatico = () => 'GD-' + randomUUID();

/* =========================================================
   PROCESADOS MARGARITA S.A.S.
   MÓDULO DE GASTOS DIARIOS (INGRESOS Y EGRESOS)
   ========================================================= */

// ============================================================
// 1. OBTENER MOVIMIENTOS POR FECHA
// ============================================================

router.get('/api/gastos-diarios', async (req, res) => {
    const db = req.app.get('db');
    const fecha = req.query.fecha;

    if (!fechaValida(fecha)) {
        return res.status(400).json({
            ok: false,
            mensaje: 'Debe proporcionar una fecha.'
        });
    }

    try {
        const [rows] = await db.query(`
            SELECT
                id,
                codigo_gasto,
                nombre_gasto,
                tipo,
                categoria,
                monto,
                DATE_FORMAT(fecha_registro, '%Y-%m-%d') AS fecha_registro,
                prestamo_id,
                origen,
                novedad_id
            FROM gastos_diarios
            WHERE fecha_registro = ?
            ORDER BY id DESC
        `, [fecha]);

        let totalIngresos = 0;
        let totalEgresos = 0;

        rows.forEach(r => {
            const monto = Math.round((parseFloat(r.monto) || 0) * 100);

            if ((r.tipo || 'EGRESO') === 'INGRESO') {
                totalIngresos += monto;
            } else {
                totalEgresos += monto;
            }
        });

        res.json({
            ok: true,
            data: rows,
            resumen: {
                ingresos: totalIngresos / 100,
                egresos: totalEgresos / 100,
                saldo: (totalIngresos - totalEgresos) / 100
            }
        });

    } catch (error) {
        console.error(
            'Error al obtener movimientos diarios:',
            error
        );

        res.status(500).json({
            ok: false,
            mensaje: 'Error al consultar la base de datos.'
        });
    }
});

// ============================================================
// 2. REGISTRAR UN NUEVO MOVIMIENTO
// ============================================================

router.post('/api/gastos-diarios', async (req, res) => {
    const db = req.app.get('db');

    const {
        codigo_gasto,
        nombre_gasto,
        tipo,
        categoria,
        monto,
        fecha_registro,
        prestamo_id,
        origen,
        novedad_id
    } = req.body;

    if (
        !nombre_gasto ||
        monto === undefined ||
        monto === null ||
        monto === '' ||
        !fechaValida(fecha_registro)
    ) {
        return res.status(400).json({
            ok: false,
            mensaje: 'Faltan campos obligatorios.'
        });
    }

    const montoNumerico = convertirMonto(monto);

    if (!montoValido(montoNumerico)) {
        return res.status(400).json({
            ok: false,
            mensaje: 'El monto debe ser un número mayor que cero.'
        });
    }

    const tipoFinal = String(tipo || 'EGRESO').trim().toUpperCase();

    if (!['INGRESO', 'EGRESO'].includes(tipoFinal) ||
        typeof nombre_gasto !== 'string' || !nombre_gasto.trim() ||
        nombre_gasto.length > 255 ||
        (codigo_gasto && (typeof codigo_gasto !== 'string' || codigo_gasto.length > 50)) ||
        (categoria && (typeof categoria !== 'string' || categoria.length > 60)) ||
        novedad_id || (origen && origen !== 'MANUAL')) {
        return res.status(400).json({ ok: false, mensaje: 'Datos del movimiento inválidos.' });
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const origenFinal = 'MANUAL';
        const novedadFinal = null;

        if (prestamo_id) {
            const id = Number(prestamo_id);
            if (!Number.isSafeInteger(id) || id <= 0 || !["string", "number"].includes(typeof prestamo_id)) {
                await connection.rollback();
                return res.status(400).json({ ok: false, mensaje: "ID de préstamo inválido." });
            }
            const [prestamos] = await connection.query(
                'SELECT id, valor_prestamo, estado, DATE_FORMAT(fecha_prestamo, "%Y-%m-%d") AS fecha FROM nomina_prestamos WHERE id = ? FOR UPDATE', [id]
            );
            const prestamo = prestamos[0];
            const [existentes] = await connection.query(
                "SELECT id FROM gastos_diarios WHERE prestamo_id = ? AND tipo = 'EGRESO' LIMIT 1", [id]
            );
            if (!Number.isInteger(id) || id <= 0 || !prestamo ||
                prestamo.estado !== 'ACTIVO' || tipoFinal !== 'EGRESO' ||
                Number(prestamo.valor_prestamo) !== montoNumerico ||
                prestamo.fecha !== fecha_registro || existentes.length) {
                await connection.rollback();
                return res.status(409).json({ ok: false, mensaje: 'Préstamo inválido o desembolso ya registrado.' });
            }
        }

        const [result] = await connection.query(`
            INSERT INTO gastos_diarios
            (
                codigo_gasto,
                nombre_gasto,
                tipo,
                categoria,
                monto,
                fecha_registro,
                prestamo_id,
                origen,
                novedad_id,
                created_at,
                updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
        `, [
            (codigo_gasto || '').trim() || codigoAutomatico(),
            nombre_gasto.trim(),
            tipoFinal,
            categoria || null,
            montoNumerico,
            fecha_registro,
            prestamo_id || null,
            origenFinal,
            novedadFinal
        ]);

        await connection.commit();
        res.status(201).json({
            ok: true,
            mensaje: 'Movimiento registrado correctamente.',
            id: result.insertId
        });

    } catch (error) {
        if (connection) await connection.rollback();
        console.error(
            'Error al guardar movimiento:',
            error
        );

        res.status(500).json({
            ok: false,
            mensaje: 'No se pudo guardar el movimiento.'
        });
    } finally {
        if (connection) connection.release();
    }
});

// ============================================================
// 3. ELIMINAR UN MOVIMIENTO
// ============================================================

router.delete('/api/gastos-diarios/:id', async (req, res) => {
    const db = req.app.get('db');
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({
            ok: false,
            mensaje: 'ID inválido.'
        });
    }

    try {
        const [result] = await db.query(
            'DELETE FROM gastos_diarios WHERE id = ? AND prestamo_id IS NULL AND novedad_id IS NULL AND NOT EXISTS (SELECT 1 FROM nomina_novedades n WHERE n.gasto_diario_id = gastos_diarios.id)',
            [id]
        );

        if (result.affectedRows === 0) {
            const [existentes] = await db.query('SELECT id FROM gastos_diarios WHERE id = ?', [id]);
            return res.status(existentes.length ? 409 : 404).json({
                ok: false,
                mensaje: existentes.length ? 'No se puede eliminar un movimiento vinculado.' : 'El movimiento no existe.'
            });
        }

        res.json({
            ok: true,
            mensaje: 'Movimiento eliminado correctamente.'
        });

    } catch (error) {
        console.error(
            'Error al eliminar movimiento:',
            error
        );

        res.status(500).json({
            ok: false,
            mensaje: 'No se pudo eliminar el movimiento.'
        });
    }
});

// ============================================================
// 4. PRÉSTAMOS ACTIVOS REGISTRADOS HOY
// ============================================================

router.get(
    '/api/gastos-diarios/prestamos-aprobados',
    async (req, res) => {
        const db = req.app.get('db');

        try {
            const [rows] = await db.query(`
                SELECT
                    p.id,
                    p.valor_prestamo AS monto,
                    e.nombre AS empleado_nombre
                FROM nomina_prestamos p
                LEFT JOIN empleados e
                    ON p.empleado_id = e.id
                WHERE p.estado = 'ACTIVO'
                  AND p.fecha_prestamo = CURDATE()
                  AND NOT EXISTS (SELECT 1 FROM gastos_diarios g WHERE g.prestamo_id = p.id AND g.tipo = 'EGRESO')
                ORDER BY p.id DESC
            `);

            res.json({
                ok: true,
                data: rows
            });

        } catch (error) {
            console.error(
                'Error al cargar los préstamos:',
                error
            );

            res.status(500).json({
                ok: false,
                mensaje: 'No se pudieron cargar los préstamos.',
                data: []
            });
        }
    }
);

// ============================================================
// 5. IMPORTAR MASIVAMENTE DESDE EXCEL
// ============================================================

router.post('/api/gastos-diarios/importar', async (req, res) => {
    const db = req.app.get('db');
    const { gastos } = req.body;

    if (
        !Array.isArray(gastos) ||
        gastos.length === 0
    ) {
        return res.status(400).json({
            ok: false,
            mensaje: 'No se enviaron datos válidos para importar.'
        });
    }

    let connection;

    try {
        const values = gastos.map(g => {
            if (!g || typeof g !== "object" || Array.isArray(g)) {
                throw Object.assign(new Error("Fila inválida en Excel."), { status: 400 });
            }
            const tipoImport = String(
                g.tipo || g.Tipo || 'EGRESO'
            ).toUpperCase();

            const tipoFinal = tipoImport.trim();
            if (!['INGRESO', 'EGRESO'].includes(tipoFinal) || g.prestamo_id || g.novedad_id) {
                throw Object.assign(new Error('Tipo inválido o movimiento vinculado en Excel.'), { status: 400 });
            }

            const montoImportado = convertirMonto(
                g.monto ?? g.Monto ?? g.valor ?? 0
            );

            if (
                !montoValido(montoImportado)
            ) {
                throw Object.assign(new Error('El archivo contiene un monto inválido.'), { status: 400 });
            }

            const fecha = g.fecha_registro || g.Fecha || g.fecha;
            if (!fechaValida(fecha)) {
                throw Object.assign(new Error('La fecha de cada fila debe tener formato AAAA-MM-DD.'), { status: 400 });
            }
            const codigo = g.codigo_gasto || g.Codigo || g.codigo || codigoAutomatico();
            const nombre = g.nombre_gasto || g.Nombre || g.nombre || "Sin nombre";
            const categoria = g.categoria || g.Categoria || g.categoría || null;
            if (String(codigo).length > 50 || typeof nombre !== "string" || !nombre.trim() || nombre.length > 255 || (categoria !== null && (typeof categoria !== "string" || categoria.length > 60))) {
                throw Object.assign(new Error("Código, descripción o categoría inválidos en Excel."), { status: 400 });
            }
            return [
                String(codigo),
                nombre.trim(),
                tipoFinal,
                categoria,

                montoImportado,

                fecha,

                g.prestamo_id || null,

                'EXCEL',

                null
            ];
        });

        connection = await db.getConnection();

        await connection.beginTransaction();

        // Construir un grupo de marcadores por cada movimiento.
        // Compatible con consultas parametrizadas de MySQL.

        const placeholders = values
            .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .join(', ');

        const parametros = values.flat();

        const sql = `
            INSERT INTO gastos_diarios
            (
                codigo_gasto,
                nombre_gasto,
                tipo,
                categoria,
                monto,
                fecha_registro,
                prestamo_id,
                origen,
                novedad_id
            )
            VALUES ${placeholders}
        `;

        await connection.query(sql, parametros);

        await connection.commit();

        res.json({
            ok: true,
            mensaje:
                `${values.length} movimientos importados correctamente.`
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error(
                    'Error al revertir la importación:',
                    rollbackError
                );
            }
        }

        console.error(
            'Error al importar Excel:',
            error
        );

        res.status(error.status === 400 ? 400 : 500).json({
            ok: false,
            mensaje: error.status === 400 ? error.message : 'Error al insertar los datos en la base de datos.'
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
});

// ============================================================
// 6. EXPORTAR MOVIMIENTOS A CSV
// ============================================================

router.get('/api/gastos-diarios/exportar', async (req, res) => {
    const db = req.app.get('db');
    const fecha = req.query.fecha;

    if (!fechaValida(fecha)) {
        return res.status(400).json({
            ok: false,
            mensaje: 'Debe proporcionar una fecha para exportar.'
        });
    }

    try {
        const [rows] = await db.query(`
            SELECT
                id,
                codigo_gasto,
                nombre_gasto,
                tipo,
                categoria,
                monto,
                DATE_FORMAT(fecha_registro, '%Y-%m-%d') AS fecha_registro,
                prestamo_id,
                origen,
                novedad_id
            FROM gastos_diarios
            WHERE fecha_registro = ?
            ORDER BY id DESC
        `, [fecha]);

        let csv = '\uFEFF';

        csv +=
            'ID,Codigo,Descripcion,Tipo,Categoria,Monto,Fecha,Origen,Prestamo_ID,Novedad_ID\n';

        const seguroCSV = valor => /^[\s]*[=+@-]/.test(valor) || /^[\t\r\n]/.test(valor) ? "'" + valor : valor;
        rows.forEach(r => {
            const codigo = String(
                r.codigo_gasto || ''
            ).replace(/"/g, '""');

            const nombre = String(
                r.nombre_gasto || ''
            ).replace(/"/g, '""');

            const tipo = String(
                r.tipo || 'EGRESO'
            ).replace(/"/g, '""');

            const categoria = String(
                r.categoria || ''
            ).replace(/"/g, '""');

            const origen = String(
                r.origen || 'MANUAL'
            ).replace(/"/g, '""');

            csv +=
                `${r.id},` +
                `"${seguroCSV(codigo)}",` +
                `"${seguroCSV(nombre)}",` +
                `"${seguroCSV(tipo)}",` +
                `"${seguroCSV(categoria)}",` +
                `${r.monto},` +
                `${r.fecha_registro},` +
                `"${seguroCSV(origen)}",` +
                `${r.prestamo_id || ''},` +
                `${r.novedad_id || ''}\n`;
        });

        res.setHeader(
            'Content-Type',
            'text/csv; charset=utf-8'
        );

        res.setHeader(
            'Content-Disposition',
            `attachment; filename="movimientos_${fecha}.csv"`
        );

        return res.status(200).send(csv);

    } catch (error) {
        console.error(
            'Error al exportar CSV:',
            error
        );

        return res.status(500).json({
            ok: false,
            mensaje: 'Error al generar el archivo.'
        });
    }
});

// ============================================================
// 7. VISTA HTML
// ============================================================

router.get('/nomina/gastos-diarios', proteger, soloAdminGeneral, (req, res) => {
    if (!req.session || !req.session.usuarioID) {
        return res.redirect('/login');
    }

    res.sendFile(
        path.join(
            __dirname,
            '../public/gastos-diarios.html'
        )
    );
});

// ============================================================
// EXPORTACIÓN DEL ROUTER
// ============================================================

module.exports = router;