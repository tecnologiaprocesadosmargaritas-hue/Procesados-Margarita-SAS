// ============================================================
// routes/nomina-novedades.routes.js
// BACKEND - NÓMINA NOVEDADES
// ============================================================

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');

// ------------------------------------------------------------
// MULTER
// ------------------------------------------------------------
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = path.join(__dirname, '..', 'uploads', 'novedades');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, unique + path.extname(file.originalname));
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const permitidos = /^\.(jpeg|jpg|png|pdf|doc|docx)$/i;
        if (permitidos.test(path.extname(file.originalname))) return cb(null, true);
        cb(new Error('Formato de archivo no permitido'));
    }
});

// ------------------------------------------------------------
// Helpers de sesión y roles
// ------------------------------------------------------------
function getDB(req) {
    return req.app.get('db');
}

function getRol(req) {
    return String((req.session && req.session.rol) || '').trim().toUpperCase();
}

function esAdmin(req) {
    const rol = getRol(req);
    return ['ADMIN','ADMINISTRADOR','SUPERADMIN'].includes(rol);
}

function sesionValida(req) {
    return !!(req.session && req.session.usuarioID);
}

function soloAdmin(req, res, next) {
    if (!sesionValida(req)) {
        return res.status(401).json({ success: false, message: 'Sesión no válida' });
    }
    if (!esAdmin(req)) {
        return res.status(403).json({ success: false, message: 'No autorizado' });
    }
    next();
}

function requiereSesion(req, res, next) {
    if (!sesionValida(req)) {
        return res.status(401).json({ success: false, message: 'Sesión no válida' });
    }
    if (!esAdmin(req) && (!Number.isSafeInteger(Number(req.session.empleadoID)) || Number(req.session.empleadoID) <= 0)) {
        return res.status(403).json({ success: false, message: 'La sesión no tiene un empleado asociado' });
    }
    next();
}

function normalizarBody(body) {
    const b = body || {};
    
    let motivoFinal = b.motivo || b.concepto || '';
    const detalle = b.tipo_detalle || b.tipo_ausencia || b.tipo_incapacidad || b.tipo_permiso || b.tipo_licencia || b.tipo_hora;
    if (detalle) motivoFinal = `[${detalle}] ${motivoFinal}`.trim();

    let obsFinal = b.observacion || '';
    if (b.valor || b.monto) obsFinal = `Valor: $${b.valor || b.monto} | ${obsFinal}`.trim();
    if (b.cuotas && b.cuotas > 1) obsFinal = `Cuotas: ${b.cuotas} | ${obsFinal}`.trim();

    return {
        tipo_novedad_id: b.tipo_novedad_id ? Number(b.tipo_novedad_id) : null,
        empleado_id: b.empleado_id ? Number(b.empleado_id) : null,
        fecha_inicio: b.fecha_inicio || b.fecha_permiso || b.fecha_trabajo || null,
        fecha_fin: b.fecha_fin || null,
        hora_inicio: b.hora_inicio || null,
        hora_fin: b.hora_fin || null,
        cantidad_dias: b.cantidad_dias ? Number(b.cantidad_dias) : null,
        cantidad_horas: b.cantidad_horas ? Number(b.cantidad_horas) : null,
        motivo: motivoFinal || null,
        observacion: obsFinal || null,
        monto: b.monto ? Number(b.monto) : (b.valor ? Number(b.valor) : null),
        cuotas: b.cuotas ? Number(b.cuotas) : null // <-- NUEVO CAMPO AGREGADO
    };
}

// Validaciones y persistencia atómica de las tablas existentes.
function errorNovedad(message, status = 400) {
    return Object.assign(new Error(message), { status });
}

async function crearNovedad(req, data, soportes = []) {
    const db = getDB(req);
    let conn;
    try {
        conn = await db.getConnection();
        await conn.beginTransaction();
        const b = req.body || {};
        const rutas = {
            '/ausencia': ['AUSENCIA'], '/incapacidad': ['INCAPACIDAD'],
            '/permiso': ['PERMISO'], '/licencia': ['LICENCIA'],
            '/horas-extra': ['HORAS_EXTRA'], '/descuento': ['DESCUENTO_AUTORIZADO'],
            '/ingreso': ['INGRESO_VARIABLE'], '/prestamo': ['ANTICIPO_SALARIO', 'SOLICITUD_PRESTAMO'],
            '/vacaciones': ['VACACIONES']
        };
        const [tipos] = await conn.query('SELECT * FROM nomina_novedades_tipos WHERE id = ? AND activo = 1', [data.tipo_novedad_id]);
        const tipo = tipos[0];
        if (!tipo || !rutas[req.path]?.includes(tipo.codigo)) throw errorNovedad('Tipo de novedad no disponible para esta ruta');
        if (!esAdmin(req) && !Number(tipo.permite_empleado)) throw errorNovedad('Tipo no autorizado para empleados', 403);
        if (!Number.isInteger(Number(data.empleado_id)) || data.empleado_id <= 0) throw errorNovedad('Empleado obligatorio');
        const [empleados] = await conn.query('SELECT id FROM empleados WHERE id = ? AND activo = \'SI\'', [data.empleado_id]);
        if (!empleados.length) throw errorNovedad('Empleado no disponible');
        if (['LICENCIA','INGRESO_VARIABLE'].includes(tipo.codigo) && getRol(req) !== 'SUPERADMIN') throw errorNovedad('Solo SuperAdmin puede registrar este tipo', 403);
        if (Number(tipo.requiere_soporte) && !soportes.length) throw errorNovedad('El soporte es obligatorio');
        const codigo = tipo.codigo;
        const financiera = ['DESCUENTO_AUTORIZADO','INGRESO_VARIABLE','ANTICIPO_SALARIO','SOLICITUD_PRESTAMO'].includes(codigo);
        const positiva = (v) => Number.isFinite(Number(v)) && Number(v) > 0;
        const fechaValida = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;
        if (!financiera && !fechaValida(data.fecha_inicio)) throw errorNovedad('Fecha de inicio inválida');
        if (data.fecha_inicio && !fechaValida(data.fecha_inicio)) throw errorNovedad('Fecha inválida');
        if (data.fecha_fin && (!fechaValida(data.fecha_fin) || data.fecha_fin < data.fecha_inicio)) throw errorNovedad('Fecha final inválida');
        if (financiera && (!positiva(data.monto) || data.monto > 9999999999.99)) throw errorNovedad('Valor obligatorio y mayor que cero');
        if (['AUSENCIA','INCAPACIDAD','LICENCIA','VACACIONES'].includes(codigo)) {
            if (!data.fecha_fin) throw errorNovedad('Fecha final obligatoria');
            data.cantidad_dias = (Date.parse(data.fecha_fin)-Date.parse(data.fecha_inicio))/86400000+1;
        }
        if (['PERMISO','HORAS_EXTRA'].includes(codigo)) {
            const minutos = v => { const m = /^(\d{2}):(\d{2})(?::00)?$/.exec(v || ''); return m && +m[1]<24 && +m[2]<60 ? +m[1]*60 + +m[2] : NaN; };
            const horas = (minutos(data.hora_fin)-minutos(data.hora_inicio))/60;
            if (!positiva(horas)) throw errorNovedad('Horario inválido');
            data.cantidad_horas = Math.round(horas*100)/100;
        }
        if (codigo === 'SOLICITUD_PRESTAMO' && (!Number.isInteger(data.cuotas) || data.cuotas < 1)) throw errorNovedad('Número de cuotas inválido');
        if (codigo === 'ANTICIPO_SALARIO') data.cuotas = 1;
        const estado = Number(tipo.requiere_aprobacion) ? 'PENDIENTE' : 'APROBADA';
        const [result] = await conn.query(`INSERT INTO nomina_novedades
            (empleado_id,tipo_novedad_id,fecha_inicio,fecha_fin,hora_inicio,hora_fin,cantidad_dias,cantidad_horas,motivo,observacion,monto,cuotas,genera_gasto,estado,usuario_creacion,fecha_creacion)
            VALUES (?,?,COALESCE(?,CURDATE()),?,?,?,?,?,?,?,?,?,?,?,?,NOW())`,
            [data.empleado_id,tipo.id,data.fecha_inicio,data.fecha_fin,data.hora_inicio,data.hora_fin,data.cantidad_dias,data.cantidad_horas,data.motivo,data.observacion,data.monto,data.cuotas,Number(tipo.genera_gasto || 0),estado,req.session.usuarioID]);
        const id = result.insertId;
        const base = [id,data.empleado_id];
        const usuario = req.session.usuarioID;
        const obs = b.observacion || null;
        const motivo = b.motivo || null;
        const elegir = (v, opciones) => { if (!opciones.includes(v)) throw errorNovedad('Subtipo inválido'); return v; };
        const insertar = async (tabla, columnas, valores) => conn.query(`INSERT INTO ${tabla} (novedad_id,empleado_id,${columnas},usuario_id) VALUES (${[...base,...valores,usuario].map(()=>'?').join(',')})`, [...base,...valores,usuario]);
        switch (codigo) {
            case 'AUSENCIA': await insertar('nomina_novedades_ausencias','tipo_ausencia,fecha_inicio,fecha_fin,cantidad_dias,motivo,observacion',[elegir(b.tipo_ausencia,['JUSTIFICADA','INJUSTIFICADA']),data.fecha_inicio,data.fecha_fin,data.cantidad_dias,motivo,obs]); break;
            case 'INCAPACIDAD': await insertar('nomina_novedades_incapacidades','tipo_incapacidad,fecha_inicio,fecha_fin,cantidad_dias,observacion',[elegir(b.tipo_incapacidad,['ENFERMEDAD_GENERAL','ACCIDENTE_TRABAJO','ACCIDENTE_ORIGEN_COMUN']),data.fecha_inicio,data.fecha_fin,data.cantidad_dias,obs]); break;
            case 'PERMISO': await insertar('nomina_novedades_permisos','tipo_permiso,fecha_permiso,hora_inicio,hora_fin,cantidad_horas,motivo,observacion',[elegir(b.tipo_permiso,['REMUNERADO','NO_REMUNERADO','COMPENSATORIO']),data.fecha_inicio,data.hora_inicio,data.hora_fin,data.cantidad_horas,motivo,obs]); break;
            case 'LICENCIA': if (!b.tipo_licencia || String(b.tipo_licencia).length>50) throw errorNovedad('Tipo de licencia obligatorio'); await insertar('nomina_novedades_licencias','tipo_licencia,fecha_inicio,fecha_fin,cantidad_dias,motivo,observacion',[b.tipo_licencia,data.fecha_inicio,data.fecha_fin,data.cantidad_dias,motivo,obs]); break;
            case 'HORAS_EXTRA': await insertar('nomina_novedades_horas_extra','tipo_hora,fecha_trabajo,hora_inicio,hora_fin,cantidad_horas,observacion',[elegir(b.tipo_hora,['HED','HEN','HEDF','HENF','RN','RDF','RNDF']),data.fecha_inicio,data.hora_inicio,data.hora_fin,data.cantidad_horas,obs]); break;
            case 'INGRESO_VARIABLE': if (!b.concepto) throw errorNovedad('Concepto obligatorio'); await insertar('nomina_novedades_ingresos_variables','concepto,valor,observacion',[b.concepto,data.monto,obs]); break;
            case 'ANTICIPO_SALARIO': await insertar('nomina_novedades_anticipos_salario','valor_solicitado,motivo',[data.monto,motivo || obs]); break;
            case 'SOLICITUD_PRESTAMO': await insertar('nomina_novedades_solicitudes_prestamo','valor_solicitado,numero_cuotas,valor_cuota,observacion',[data.monto,data.cuotas,(data.monto/data.cuotas).toFixed(2),obs]); break;
        }
        for (const soporte of soportes) await conn.query('INSERT INTO nomina_novedades_soportes (novedad_id,nombre_archivo,nombre_original,extension,tipo_mime,ruta_archivo,usuario_id) VALUES (?,?,?,?,?,?,?)',[id,soporte.filename,soporte.originalname,path.extname(soporte.originalname),soporte.mimetype,`/uploads/novedades/${soporte.filename}`,usuario]);
        await conn.query('INSERT INTO nomina_novedades_historial (novedad_id,estado_anterior,estado_nuevo,usuario_id,fecha_registro) VALUES (?,NULL,?,?,NOW())',[id,estado,usuario]);
        await conn.commit();
        return id;
    } catch (err) {
        if (conn) await conn.rollback().catch(console.error);
        for (const soporte of soportes) if (soporte.path) await fs.promises.unlink(soporte.path).catch(()=>{});
        throw err;
    } finally { if (conn) conn.release(); }
}

async function verificarPassword(db, userId, password) {
    const [rows] = await db.query(
        `SELECT password_hash FROM usuarios WHERE id = ? LIMIT 1`,
        [userId]
    );

    if (!rows.length) return false;

    const hash = rows[0].password_hash;

    if (typeof hash === 'string' && hash.startsWith('$2')) {
        try {
            const bcrypt = require('bcrypt');
            return await bcrypt.compare(password, hash);
        } catch (e) {
            return false;
        }
    }

    return false;
}

// ============================================================
// NOVEDADES (CRUD) - Rutas estáticas primero
// ============================================================

router.get('/kpis', requiereSesion, async (req, res) => {
    try {
        const db = getDB(req);

        let sql = `
            SELECT estado, COUNT(*) AS total
            FROM nomina_novedades
        `;

        const params = [];

        if (!esAdmin(req)) {
            sql += ` WHERE empleado_id = ?`;
            params.push(req.session.empleadoID);
        }

        sql += ` GROUP BY estado`;

        const [rows] = await db.query(sql, params);

        const kpis = {
            pendientes: 0,
            aprobadas: 0,
            rechazadas: 0,
            historial: 0,
            procesadas: 0
        };

        rows.forEach(r => {
            if (r.estado === 'PENDIENTE') {
                kpis.pendientes = r.total;
            }

            if (r.estado === 'APROBADA') {
                kpis.aprobadas = r.total;
            }

            if (r.estado === 'RECHAZADA') {
                kpis.rechazadas = r.total;
            }

            if (r.estado === 'PROCESADA') {
                kpis.procesadas = r.total;
            }

            if (r.estado === 'EN_HISTORIAL') {
                kpis.historial = r.total;
            }
        });

        res.json({ success: true, kpis });

    } catch (err) {
        res.status(500).json({
            success: false,
            message: err.message
        });
    }
});

router.get('/tipos', requiereSesion, async (req, res) => {
    try {
        const db = getDB(req);

        const [rows] = await db.query(`
            SELECT
                id,
                nombre,
                codigo,
                categoria,
                descripcion,
                permite_empleado,
                requiere_soporte,
                requiere_aprobacion,
                IFNULL(genera_gasto, 0) AS genera_gasto
            FROM nomina_novedades_tipos
            WHERE activo = 1
            ORDER BY categoria, nombre
        `);

        res.json({
            success: true,
            tipos: rows.filter(t => esAdmin(req) ? (getRol(req) === 'SUPERADMIN' || !['LICENCIA','INGRESO_VARIABLE'].includes(t.codigo)) : Number(t.permite_empleado) === 1)
        });

    } catch (err) {
        console.error('ERROR REAL EN /tipos:', err);

        res.status(500).json({
            success: false,
            message: err.message
        });
    }
});

// ============================================================
// HISTORIAL
// ============================================================

router.get('/historial', requiereSesion, async (req, res) => {
    try {
        const db = getDB(req);

        const {
            buscar,
            tipo,
            estado,
            tipo_fecha,
            fecha,
            mes,
            ano,
            desde,
            hasta
        } = req.query;

        let sql = `
            SELECT
                n.*,
                e.nombre AS empleado_nombre,
                e.numero_documento,
                t.nombre AS tipo_novedad,
                t.categoria,
                n.id AS id_historial
            FROM nomina_novedades n
            LEFT JOIN empleados e
                ON e.id = n.empleado_id
            LEFT JOIN nomina_novedades_tipos t
                ON t.id = n.tipo_novedad_id
            WHERE n.estado = 'EN_HISTORIAL'
        `;

        const params = [];

        if (!esAdmin(req)) {
            sql += ` AND n.empleado_id = ?`;
            params.push(req.session.empleadoID);
        }

        if (buscar) {
            sql += `
                AND (
                    e.nombre LIKE ?
                    OR e.numero_documento LIKE ?
                    OR t.nombre LIKE ?
                )
            `;

            const like = `%${buscar}%`;
            params.push(like, like, like);
        }

        if (tipo) {
            sql += ` AND n.tipo_novedad_id = ?`;
            params.push(tipo);
        }

        if (estado) {
            sql += ` AND (SELECT h.estado_anterior FROM nomina_novedades_historial h WHERE h.novedad_id=n.id AND h.estado_nuevo='EN_HISTORIAL' ORDER BY h.id DESC LIMIT 1) = ?`;
            params.push(estado);
        }

        if (tipo_fecha === 'dia' && fecha) {
            sql += ` AND DATE(n.fecha_inicio) = ?`;
            params.push(fecha);

        } else if (tipo_fecha === 'mes' && mes) {
            sql += ` AND DATE_FORMAT(n.fecha_inicio, '%Y-%m') = ?`;
            params.push(mes);

        } else if (tipo_fecha === 'ano' && ano) {
            sql += ` AND YEAR(n.fecha_inicio) = ?`;
            params.push(ano);

        } else if (
            tipo_fecha === 'rango' &&
            desde &&
            hasta
        ) {
            sql += ` AND DATE(n.fecha_inicio) BETWEEN ? AND ?`;
            params.push(desde, hasta);
        }

        sql += ` ORDER BY n.fecha_creacion DESC`;

        const [rows] = await db.query(sql, params);

        res.json({
            success: true,
            novedades: rows
        });

    } catch (err) {
        console.error('Error GET /historial:', err);

        res.status(500).json({
            success: false,
            message: err.message
        });
    }
});

router.get('/historial/exportar', requiereSesion, async (req, res) => {
    try {
        const db = getDB(req);

        let sql = `
            SELECT
                n.id,
                e.nombre AS empleado_nombre,
                e.numero_documento,
                t.nombre AS tipo_novedad,
                n.fecha_inicio,
                n.fecha_fin,
                n.cantidad_dias,
                n.cantidad_horas,
                n.estado,
                n.fecha_creacion
            FROM nomina_novedades n
            LEFT JOIN empleados e
                ON e.id = n.empleado_id
            LEFT JOIN nomina_novedades_tipos t
                ON t.id = n.tipo_novedad_id
            WHERE n.estado = 'EN_HISTORIAL'
        `;

        const params = [];

        if (!esAdmin(req)) {
            sql += ` AND n.empleado_id = ?`;
            params.push(req.session.empleadoID);
        }

        sql += ` ORDER BY n.fecha_creacion DESC`;

        const [rows] = await db.query(sql, params);

        const cols = [
            'ID',
            'Empleado',
            'Documento',
            'Tipo',
            'Inicio',
            'Fin',
            'Días',
            'Horas',
            'Estado',
            'Registro'
        ];

        let csv = '\uFEFF' + cols.join(';') + '\n';

        rows.forEach(r => {
            csv += [
                r.id,
                r.empleado_nombre || '',
                r.numero_documento || '',
                r.tipo_novedad || '',
                r.fecha_inicio || '',
                r.fecha_fin || '',
                r.cantidad_dias || '',
                r.cantidad_horas || '',
                r.estado || '',
                r.fecha_creacion || ''
            ]
                .map(v =>
                    `"${String(v ?? '').replace(/"/g, '""')}"`
                )
                .join(';') + '\n';
        });

        res.setHeader(
            'Content-Type',
            'text/csv; charset=utf-8'
        );

        res.setHeader(
            'Content-Disposition',
            `attachment; filename="historial_${new Date().toISOString().slice(0, 10)}.csv"`
        );

        res.send(csv);

    } catch (err) {
        res.status(500).json({
            success: false,
            message: err.message
        });
    }
});

// Bloqueo y auditoría de cambios de estado.
async function cambiarEstado(req, res, destino) {
    let conn;
    try {
        conn = await getDB(req).getConnection();
        await conn.beginTransaction();
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id <= 0) throw errorNovedad('Identificador inválido');
        const [rows] = await conn.query(`SELECT n.*, t.codigo FROM nomina_novedades n JOIN nomina_novedades_tipos t ON t.id=n.tipo_novedad_id WHERE n.id=? FOR UPDATE`, [id]);
        const n = rows[0];
        if (!n) throw errorNovedad('No encontrada', 404);
        const [gastos] = await conn.query('SELECT id FROM gastos_diarios WHERE novedad_id=? FOR UPDATE',[id]);
        const [prestamos] = await conn.query('SELECT prestamo_id FROM nomina_novedades_solicitudes_prestamo WHERE novedad_id=? FOR UPDATE',[id]);
        const vinculado = n.gasto_diario_id || gastos.length || prestamos.some(p=>p.prestamo_id);
        let estado = destino;
        if (destino === 'RESTAURAR' || destino === 'ELIMINAR') {
            if (n.estado !== 'EN_HISTORIAL') throw errorNovedad('Solo se permiten registros archivados',409);
            const [hist] = await conn.query("SELECT estado_anterior FROM nomina_novedades_historial WHERE novedad_id=? AND estado_nuevo='EN_HISTORIAL' ORDER BY id DESC LIMIT 1",[id]);
            estado = hist[0]?.estado_anterior;
            if (!['PENDIENTE','RECHAZADA','APROBADA','ANULADA','PROCESADA'].includes(estado)) throw errorNovedad('No se conoce el estado anterior',409);
        }
        if (destino === 'ELIMINAR') {
            if (vinculado || !['PENDIENTE','RECHAZADA','ANULADA'].includes(estado)) throw errorNovedad('Registro protegido por trazabilidad',409);
            if (!req.body?.password || !await verificarPassword(conn,req.session.usuarioID,req.body.password)) throw errorNovedad('Contraseña incorrecta',403);
            const [soportes] = await conn.query('SELECT nombre_archivo FROM nomina_novedades_soportes WHERE novedad_id=?',[id]);
            await conn.query('DELETE FROM nomina_novedades WHERE id=?',[id]);
            await conn.commit();
            for (const s of soportes) if (s.nombre_archivo === path.basename(s.nombre_archivo)) await fs.promises.unlink(path.join(__dirname,'..','uploads','novedades',s.nombre_archivo)).catch(()=>{});
            return res.json({success:true,message:'Eliminado definitivamente'});
        }
        if (['APROBADA','RECHAZADA'].includes(destino) && (n.estado !== 'PENDIENTE' || vinculado)) throw errorNovedad('Solo se permiten novedades pendientes sin movimientos vinculados',409);
        if (destino === 'APROBADA' && n.codigo === 'DESCUENTO_AUTORIZADO') throw errorNovedad('Pendiente de aceptación del empleado',409);
        if (destino === 'EN_HISTORIAL' && (n.estado === 'EN_HISTORIAL' || (n.estado === 'PENDIENTE' && vinculado))) throw errorNovedad('La novedad ya esta archivada o tiene movimientos vinculados pendientes de resolver',409);
        const revision = ['APROBADA','RECHAZADA'].includes(destino);
        const obs = req.body?.observacion || null;
        if (revision) {
            await conn.query('UPDATE nomina_novedades SET estado=?, usuario_revision=?, fecha_revision=NOW(), observacion_rechazo=? WHERE id=?',[estado,req.session.usuarioID,estado==='RECHAZADA'?obs:null,id]);
            await conn.query('INSERT INTO nomina_novedades_aprobaciones (novedad_id,estado_anterior,estado_nuevo,observacion,usuario_id) VALUES (?,?,?,?,?)',[id,n.estado,estado,obs,req.session.usuarioID]);
            if (n.codigo==='ANTICIPO_SALARIO') await conn.query('UPDATE nomina_novedades_anticipos_salario SET estado_solicitud=?,valor_aprobado=?,observacion_respuesta=?,usuario_respuesta=?,fecha_respuesta=NOW() WHERE novedad_id=?',[estado,estado==='APROBADA'?n.monto:null,obs,req.session.usuarioID,id]);
            if (n.codigo==='SOLICITUD_PRESTAMO') await conn.query('UPDATE nomina_novedades_solicitudes_prestamo SET estado_solicitud=? WHERE novedad_id=?',[estado,id]);
        } else await conn.query('UPDATE nomina_novedades SET estado=? WHERE id=?',[estado,id]);
        await conn.query('INSERT INTO nomina_novedades_historial (novedad_id,estado_anterior,estado_nuevo,observacion,usuario_id) VALUES (?,?,?,?,?)',[id,n.estado,estado,destino==='RESTAURAR'?'Restaurada':obs,req.session.usuarioID]);
        // La aprobación no constituye un desembolso efectivo.
        await conn.commit();
        res.json({success:true,gastoCreado:null});
    } catch(err) {
        if(conn) await conn.rollback().catch(console.error);
        res.status(err.status || 500).json({success:false,message:err.message});
    } finally { if(conn) conn.release(); }
}

router.put('/historial/:id/restaurar', soloAdmin, async (req, res) => {
    await cambiarEstado(req, res, 'RESTAURAR');
});

router.delete('/historial/:id', soloAdmin, async (req, res) => {
    await cambiarEstado(req, res, 'ELIMINAR');
});

// ============================================================
// CIERRE DE PERÍODO
// ============================================================

router.post('/cierre-periodo/validar', soloAdmin, async (req, res) => {
    try {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(req.body?.periodo || '')) {
            return res.status(400).json({ success: false, message: 'Periodo inválido' });
        }
        const db = getDB(req);

        const [rows] = await db.query(
            `SELECT id
             FROM nomina_novedades
             WHERE estado = 'PENDIENTE'
               AND DATE_FORMAT(fecha_inicio, '%Y-%m') = ?`,
            [req.body.periodo]
        );

        res.json({
            success: true,
            pendientes: rows
        });

    } catch (err) {
        res.status(500).json({
            success: false,
            message: err.message
        });
    }
});

router.post('/cierre-periodo', soloAdmin, async (req, res) => {
    let conn;
    try {
        const periodo = req.body?.periodo;
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo || '')) throw errorNovedad('Periodo inválido');
        conn = await getDB(req).getConnection();
        await conn.beginTransaction();
        const [rows] = await conn.query(`SELECT n.id,n.estado,t.codigo FROM nomina_novedades n JOIN nomina_novedades_tipos t ON t.id=n.tipo_novedad_id WHERE DATE_FORMAT(n.fecha_inicio,'%Y-%m')=? AND n.estado IN ('PENDIENTE','APROBADA') FOR UPDATE`,[periodo]);
        if (rows.some(n=>n.estado==='PENDIENTE' || ['ANTICIPO_SALARIO','SOLICITUD_PRESTAMO','DESCUENTO_AUTORIZADO'].includes(n.codigo))) throw errorNovedad('Existen novedades pendientes de resolución o procesamiento financiero',409);
        for (const n of rows) {
            await conn.query("UPDATE nomina_novedades SET estado='PROCESADA' WHERE id=?",[n.id]);
            await conn.query("INSERT INTO nomina_novedades_historial (novedad_id,estado_anterior,estado_nuevo,usuario_id) VALUES (?,'APROBADA','PROCESADA',?)",[n.id,req.session.usuarioID]);
        }
        await conn.commit();
        res.json({success:true,actualizadas:rows.length});
    } catch(err) {
        if(conn) await conn.rollback().catch(console.error);
        res.status(err.status || 500).json({success:false,message:err.message});
    } finally { if(conn) conn.release(); }
});

// ============================================================
// POST (Rutas de creación)
// ============================================================

function forzarEmpleadoPropio(req, data) {
    // Los usuarios normales solo pueden registrar novedades propias.
    // Los administradores pueden seleccionar otro empleado.
    // Los administradores deben seleccionar el empleado explícitamente.
    if (!esAdmin(req)) {
        data.empleado_id = req.session.empleadoID || null;
    }

    return data;
}

// ------------------------------------------------------------
// AUSENCIA
// ------------------------------------------------------------

router.post(
    '/ausencia',
    requiereSesion,
    upload.single('soporte'),
    async (req, res) => {
        try {
            const data = forzarEmpleadoPropio(
                req,
                normalizarBody(req.body)
            );

            const id = await crearNovedad(
                req,
                data,
                req.file ? [req.file] : []
            );

            res.json({
                success: true,
                id
            });

        } catch (err) {
            res.status(err.status || 500).json({
                success: false,
                message: err.message
            });
        }
    }
);

// ------------------------------------------------------------
// INCAPACIDAD
// ------------------------------------------------------------

router.post(
    '/incapacidad',
    requiereSesion,
    upload.single('soporte'),
    async (req, res) => {
        try {
            const data = forzarEmpleadoPropio(
                req,
                normalizarBody(req.body)
            );

            const id = await crearNovedad(
                req,
                data,
                req.file ? [req.file] : []
            );

            res.json({
                success: true,
                id
            });

        } catch (err) {
            res.status(err.status || 500).json({
                success: false,
                message: err.message
            });
        }
    }
);

// ------------------------------------------------------------
// PERMISO
// ------------------------------------------------------------

router.post('/permiso', requiereSesion, async (req, res) => {
    try {
        const data = forzarEmpleadoPropio(
            req,
            normalizarBody(req.body)
        );

        const id = await crearNovedad(req, data);

        res.json({
            success: true,
            id
        });

    } catch (err) {
        res.status(err.status || 500).json({
            success: false,
            message: err.message
        });
    }
});

// ------------------------------------------------------------
// LICENCIA
// ------------------------------------------------------------

router.post('/licencia', requiereSesion, async (req, res) => {
    try {
        const data = forzarEmpleadoPropio(
            req,
            normalizarBody(req.body)
        );

        const id = await crearNovedad(req, data);

        res.json({
            success: true,
            id
        });

    } catch (err) {
        res.status(err.status || 500).json({
            success: false,
            message: err.message
        });
    }
});

// ------------------------------------------------------------
// VACACIONES
// ------------------------------------------------------------

router.post('/vacaciones', requiereSesion, async (req, res) => {
    try {
        const data = forzarEmpleadoPropio(
            req,
            normalizarBody(req.body)
        );

        if (!data.motivo) {
            data.motivo = 'Vacaciones';
        }

        const id = await crearNovedad(req, data);

        res.json({
            success: true,
            id
        });

    } catch (err) {
        res.status(err.status || 500).json({
            success: false,
            message: err.message
        });
    }
});

// ------------------------------------------------------------
// HORAS EXTRA
// ------------------------------------------------------------

router.post('/horas-extra', requiereSesion, async (req, res) => {
    try {
        const data = forzarEmpleadoPropio(
            req,
            normalizarBody(req.body)
        );

        const id = await crearNovedad(req, data);

        res.json({
            success: true,
            id
        });

    } catch (err) {
        res.status(err.status || 500).json({
            success: false,
            message: err.message
        });
    }
});

// ------------------------------------------------------------
// DESCUENTO
// ------------------------------------------------------------

router.post(
    '/descuento',
    requiereSesion,
    upload.single('soporte'),
    async (req, res) => {
        try {
            const data = forzarEmpleadoPropio(
                req,
                normalizarBody(req.body)
            );

            const id = await crearNovedad(
                req,
                data,
                req.file ? [req.file] : []
            );

            res.json({
                success: true,
                id
            });

        } catch (err) {
            res.status(err.status || 500).json({
                success: false,
                message: err.message
            });
        }
    }
);

// ------------------------------------------------------------
// INGRESO
// ------------------------------------------------------------

router.post('/ingreso', requiereSesion, async (req, res) => {
    try {
        const data = forzarEmpleadoPropio(
            req,
            normalizarBody(req.body)
        );

        const id = await crearNovedad(req, data);

        res.json({
            success: true,
            id
        });

    } catch (err) {
        res.status(err.status || 500).json({
            success: false,
            message: err.message
        });
    }
});

// ------------------------------------------------------------
// PRÉSTAMO / ANTICIPO
// ------------------------------------------------------------

router.post('/prestamo', requiereSesion, async (req, res) => {
    try {
        const data = forzarEmpleadoPropio(
            req,
            normalizarBody(req.body)
        );

        const id = await crearNovedad(req, data);

        res.json({
            success: true,
            id
        });

    } catch (err) {
        console.error('ERROR AL GUARDAR PRÉSTAMO:', err);

        res.status(err.status || 500).json({
            success: false,
            message: err.message
        });
    }
});

// ============================================================
// GET PRINCIPAL (Ruta raíz)
// ============================================================

router.get('/', requiereSesion, async (req, res) => {
    try {
        const db = getDB(req);

        let sql = `
            SELECT
                n.*,
                e.nombre AS empleado_nombre,
                e.numero_documento,
                t.nombre AS tipo_novedad,
                t.categoria,
                n.id AS id_historial
            FROM nomina_novedades n
            LEFT JOIN empleados e
                ON e.id = n.empleado_id
            LEFT JOIN nomina_novedades_tipos t
                ON t.id = n.tipo_novedad_id
            WHERE n.estado <> 'EN_HISTORIAL'
        `;

        const params = [];

        if (!esAdmin(req)) {
            sql += ` AND n.empleado_id = ?`;
            params.push(req.session.empleadoID);
        }

        sql += ` ORDER BY n.fecha_creacion DESC`;

        const [rows] = await db.query(sql, params);

        res.json(rows);

    } catch (err) {
        res.status(500).json({
            success: false,
            message: err.message
        });
    }
});

// ============================================================
// RUTAS DINÁMICAS
// Al final para evitar conflictos con las rutas estáticas
// ============================================================

router.get('/:id', requiereSesion, async (req, res) => {
    try {
        const db = getDB(req);

        const [rows] = await db.query(`
            SELECT
                n.*,
                e.nombre AS empleado_nombre,
                e.numero_documento,
                t.nombre AS tipo_novedad,
                n.id AS id_historial
            FROM nomina_novedades n
            LEFT JOIN empleados e
                ON e.id = n.empleado_id
            LEFT JOIN nomina_novedades_tipos t
                ON t.id = n.tipo_novedad_id
            WHERE n.id = ?
        `, [req.params.id]);

        if (!rows.length) {
            return res.status(404).json({
                success: false,
                message: 'No encontrada'
            });
        }

        if (
            !esAdmin(req) &&
            Number(rows[0].empleado_id) !==
            Number(req.session.empleadoID)
        ) {
            return res.status(403).json({
                success: false,
                message: 'No autorizado'
            });
        }

        const [soportes] = await db.query(
            `SELECT *
             FROM nomina_novedades_soportes
             WHERE novedad_id = ?`,
            [req.params.id]
        );

        const [historial] = await db.query(
            `SELECT *
             FROM nomina_novedades_historial
             WHERE novedad_id = ?
             ORDER BY fecha_registro ASC`,
            [req.params.id]
        );

        res.json({
            success: true,
            novedad: rows[0],
            soportes,
            historial
        });

    } catch (err) {
        res.status(500).json({
            success: false,
            message: err.message
        });
    }
});

// ============================================================
// PATCH (Solo Admin)
// ============================================================

// ------------------------------------------------------------
// APROBAR NOVEDAD
// ------------------------------------------------------------

router.patch('/:id/aprobar', soloAdmin, async (req, res) => {
    await cambiarEstado(req, res, 'APROBADA');
});

// ------------------------------------------------------------
// RECHAZAR NOVEDAD
// ------------------------------------------------------------

router.patch('/:id/rechazar', soloAdmin, async (req, res) => {
    await cambiarEstado(req, res, 'RECHAZADA');
});

// ============================================================
// DELETE (Solo Admin)
// ============================================================

// ------------------------------------------------------------
// ELIMINACIÓN LÓGICA
// Envía la novedad al historial
// ------------------------------------------------------------

router.delete('/:id', soloAdmin, async (req, res) => {
    await cambiarEstado(req, res, 'EN_HISTORIAL');
});

// ============================================================
// EXPORTACIÓN DEL ROUTER
// ============================================================

router.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        return res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'El soporte supera los 10 MB' : 'Error al cargar el soporte' });
    }
    if (err.message === 'Formato de archivo no permitido') {
        return res.status(400).json({ success: false, message: err.message });
    }
    next(err);
});

module.exports = router