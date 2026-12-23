const express = require('express');
const router = express.Router();
const { proteger, soloAdminGeneral } = require('../middlewares/auth');

function getDB(req) {
    return req.app.get('db');
}

const asyncHandler = (fn) => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

function fechaValida(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(s + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function idValido(n) { return Number.isSafeInteger(n) && n > 0; }
function centavos(v, max) {
    if (typeof v !== 'number' && typeof v !== 'string') return null;
    if (!/^\d+(\.\d{1,2})?$/.test(String(v))) return null;
    const n = Math.round(Number(v) * 100);
    return Number.isSafeInteger(n) && n >= 0 && n <= max ? BigInt(n) : null;
}
function decimal(n) { return (n / 100n).toString() + '.' + (n % 100n).toString().padStart(2, '0'); }

router.use('/api/nomina/produccion', proteger, soloAdminGeneral);

// 1. GET COLABORADORES
router.get('/api/nomina/produccion/colaboradores', asyncHandler(async (req, res) => {
    const db = getDB(req);
    const [rows] = await db.query(`
        SELECT c.id AS contrato_id, c.empleado_id AS empleado_id, e.*, c.tipo_vinculacion
        FROM contratos c INNER JOIN empleados e ON e.id = c.empleado_id
        WHERE c.tipo_vinculacion = 'INDEPENDIENTE'
    `);
    const colaboradores = rows.map((r) => {
        const nombres = r.nombres || r.nombre || r.primer_nombre || '';
        const apellidos = r.apellidos || r.apellido || r.primer_apellido || '';
        return {
            contratoId: r.contrato_id, empleadoId: r.empleado_id,
            nombre: `${nombres} ${apellidos}`.trim() || 'Empleado sin nombre',
            documento: r.numero_documento || r.documento || r.cedula || r.identificacion || '—',
            tipoVinculacion: r.tipo_vinculacion || 'INDEPENDIENTE',
        };
    });
    res.json({ ok: true, colaboradores });
}));

// 2. GET MATERIALES
router.get('/api/nomina/produccion/materiales', asyncHandler(async (req, res) => {
    const db = getDB(req);
    const [rows] = await db.query(`
        SELECT m.*, t.precio_por_unidad AS tarifa_vigente
        FROM nomina_materiales m
        LEFT JOIN nomina_materiales_tarifas t ON t.id = (
            SELECT t2.id FROM nomina_materiales_tarifas t2
            WHERE t2.material_id = m.id AND t2.fecha_inicio <= CURDATE()
              AND (t2.fecha_fin IS NULL OR t2.fecha_fin >= CURDATE())
            ORDER BY t2.fecha_inicio DESC, t2.id DESC LIMIT 1
        ) WHERE m.activo = 1
    `);
    const materiales = rows.map(r => ({
        materialId: r.id,
        nombreMaterial: r.nombre || r.descripcion || 'Material',
        tarifaKilo: r.tarifa_vigente == null ? 0 : Number(r.tarifa_vigente),
        tarifaDisponible: r.tarifa_vigente != null
    }));
    res.json({ ok: true, materiales });
}));

// 3. GET KILOS
router.get('/api/nomina/produccion/kilos', asyncHandler(async (req, res) => {
    const db = getDB(req);
    const contratoId = Number(req.query.contratoId);
    const { desde, hasta } = req.query;
    if (!idValido(contratoId) || !fechaValida(desde) || !fechaValida(hasta) || desde > hasta)
        return res.status(400).json({ ok: false, msg: 'Contrato o periodo inválido.' });
    const [rows] = await db.query(`
        SELECT material_id, SUM(kilos) AS total_kilos FROM produccion
        WHERE contrato_id = ? AND fecha BETWEEN ? AND ? GROUP BY material_id
    `, [contratoId, desde, hasta]);
    const kilosPorMaterial = {};
    rows.forEach(r => { kilosPorMaterial[r.material_id] = Number(r.total_kilos) || 0; });
    res.json({ ok: true, kilosPorMaterial });
}));

// 4. POST LIQUIDAR (conserva valores manuales; calcula totales en servidor)
router.post('/api/nomina/produccion/liquidar', asyncHandler(async (req, res) => {
    const db = getDB(req);
    const { contratoId, periodoInicio, periodoFin, detalle } = req.body || {};
    const usuarioId = req.session?.usuarioID || null;
    if (!idValido(Number(contratoId)) || !fechaValida(periodoInicio) || !fechaValida(periodoFin) || periodoInicio > periodoFin || !Array.isArray(detalle) || !detalle.length)
        return res.status(400).json({ ok: false, msg: 'Contrato, periodo o detalle inválido.' });
    const filas = [];
    let totalKilos = 0n, totalPagar = 0n;
    for (const d of detalle) {
        const materialId = Number(d?.materialId);
        const kilos = centavos(d?.kilos, 9999999999);
        const tarifa = centavos(d?.tarifaKilo, 9999999999);
        if (!idValido(materialId) || kilos === null || tarifa === null)
            return res.status(400).json({ ok: false, msg: 'Material, kilos o tarifa inválidos.' });
        if (kilos === 0n) continue;
        const subtotal = (kilos * tarifa + 50n) / 100n;
        totalKilos += kilos; totalPagar += subtotal;
        filas.push({ materialId, kilos, tarifa, subtotal });
    }
    if (!filas.length || totalKilos > 9999999999n || totalPagar > 999999999999n)
        return res.status(400).json({ ok: false, msg: 'Detalle vacío o totales fuera de rango.' });
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const [contratos] = await conn.query(`SELECT id FROM contratos WHERE id = ? AND tipo_vinculacion = 'INDEPENDIENTE' FOR UPDATE`, [Number(contratoId)]);
        if (!contratos.length) {
            await conn.rollback();
            return res.status(400).json({ ok: false, msg: 'Contrato independiente no encontrado.' });
        }
        const [previas] = await conn.query(`SELECT id FROM nomina_liquidaciones_produccion WHERE contrato_id = ? AND periodo_inicio <= ? AND periodo_fin >= ? LIMIT 1 FOR UPDATE`, [Number(contratoId), periodoFin, periodoInicio]);
        if (previas.length) {
            await conn.rollback();
            return res.status(409).json({ ok: false, msg: 'Ya existe una liquidación para un periodo superpuesto.' });
        }
        const ids = [...new Set(filas.map(d => d.materialId))];
        const [materiales] = await conn.query('SELECT id, nombre FROM nomina_materiales WHERE id IN (?)', [ids]);
        const nombres = new Map(materiales.map(m => [Number(m.id), m.nombre]));
        if (ids.some(id => !nombres.has(id))) {
            await conn.rollback();
            return res.status(400).json({ ok: false, msg: 'Existe un material no registrado.' });
        }
        const [result] = await conn.query(`
            INSERT INTO nomina_liquidaciones_produccion
            (contrato_id, usuario_id, periodo_inicio, periodo_fin, total_kilos, total_pagar)
            VALUES (?, ?, ?, ?, ?, ?)
        `, [Number(contratoId), usuarioId, periodoInicio, periodoFin, decimal(totalKilos), decimal(totalPagar)]);
        const liquidacionId = result.insertId;
        await conn.query(`INSERT INTO nomina_liquidaciones_produccion_detalle
            (liquidacion_id, material_id, material_nombre, kilos, tarifa_kilo, subtotal) VALUES ?`,
            [filas.map(d => [liquidacionId, d.materialId, nombres.get(d.materialId), decimal(d.kilos), decimal(d.tarifa), decimal(d.subtotal)])]);
        await conn.commit();
        res.status(201).json({ ok: true, liquidacionId });
    } catch (error) {
        await conn.rollback();
        console.error('Error liquidando producción:', error);
        res.status(500).json({ ok: false, msg: 'No fue posible guardar la liquidación.' });
    } finally { conn.release(); }
}));

// 5. GET HISTORIAL
router.get('/api/nomina/produccion/liquidaciones', asyncHandler(async (req, res) => {
    const db = getDB(req);
    const [rows] = await db.query(`
        SELECT l.id AS liquidacion_id, l.contrato_id, e.*, l.periodo_inicio, l.periodo_fin, l.total_kilos, l.total_pagar, l.fecha_generacion
        FROM nomina_liquidaciones_produccion l
        LEFT JOIN contratos c ON c.id = l.contrato_id LEFT JOIN empleados e ON e.id = c.empleado_id
        ORDER BY l.fecha_generacion DESC LIMIT 100
    `);
    const detalles = new Map();
    if (rows.length) {
        const [items] = await db.query(`SELECT liquidacion_id, material_id, material_nombre, kilos, tarifa_kilo, subtotal FROM nomina_liquidaciones_produccion_detalle WHERE liquidacion_id IN (?) ORDER BY id`, [rows.map(r => r.liquidacion_id)]);
        for (const d of items) {
            const id = Number(d.liquidacion_id);
            if (!detalles.has(id)) detalles.set(id, []);
            detalles.get(id).push({ materialId: d.material_id, material: d.material_nombre, kilos: Number(d.kilos), tarifaKilo: Number(d.tarifa_kilo), subtotal: Number(d.subtotal) });
        }
    }
    const liquidaciones = rows.map(r => {
        const nombres = r.nombres || r.nombre || r.primer_nombre || '';
        const apellidos = r.apellidos || r.apellido || r.primer_apellido || '';
        return {
            liquidacionId: r.liquidacion_id,
            colaborador: `${nombres} ${apellidos}`.trim() || 'Desconocido',
            periodoInicio: r.periodo_inicio, periodoFin: r.periodo_fin,
            totalKilos: Number(r.total_kilos) || 0, totalPagar: Number(r.total_pagar) || 0,
            fechaGeneracion: r.fecha_generacion, detalle: detalles.get(Number(r.liquidacion_id)) || []
        };
    });
    res.json({ ok: true, liquidaciones });
}));

module.exports = router;