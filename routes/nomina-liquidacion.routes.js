const express = require('express');
const router = express.Router();

function fechaLiquidacionValida(valor) {
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor) || valor < '1000-01-01') return false;
    const fecha = new Date(`${valor}T00:00:00Z`);
    return Number.isFinite(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
}


const {
    proteger,
    soloAdminGeneral
} = require('../middlewares/auth');

// =========================================================
// VALIDAR DATOS DE PRELIQUIDACIÓN
// =========================================================

function validarDatosPreliquidacion(datos) {

    const {
        empleado_id,
        contrato_id,
        inicio,
        fin,
        tramos = []
    } = datos;

    const formatoFecha = /^\d{4}-\d{2}-\d{2}$/;

    if (
        !Number.isInteger(Number(empleado_id)) ||
        Number(empleado_id) <= 0 ||
        !Number.isInteger(Number(contrato_id)) ||
        Number(contrato_id) <= 0 ||
        !formatoFecha.test(inicio || '') ||
        !formatoFecha.test(fin || '') ||
        inicio > fin ||
        !Array.isArray(tramos)
    ) {
        return {
            valido: false,
            mensaje: 'Los datos del período o del empleado no son válidos.'
        };
    }

    return {
        valido: true,
        datos: {
            empleado_id: Number(empleado_id),
            contrato_id: Number(contrato_id),
            inicio,
            fin,
            tramos
        }
    };
}

// =========================================================
// CREAR ERRORES CONTROLADOS DE LIQUIDACIÓN
// =========================================================

function crearErrorLiquidacion(status, mensaje) {
    const error = new Error(mensaje);
    error.status = status;
    error.esErrorLiquidacion = true;

    return error;
}

// =========================================================
// 🔎 BÚSQUEDA DE EMPLEADOS PARA LIQUIDACIÓN
// =========================================================

router.get(
    '/api/nomina/buscar-empleados',
    proteger,
    soloAdminGeneral,
    async (req, res) => {
        try {
            const db = req.app.get('db');
            const buscar = typeof req.query.buscar === 'string' ? req.query.buscar.trim() : '';
            const inicio = req.query.inicio;
            const fin = req.query.fin;

            if (buscar.length < 2) {
                return res.status(400).json({
                    success: false,
                    message: 'Escribe al menos dos caracteres para buscar.'
                });
            }


            if (
                !inicio ||
                !fin ||
                !fechaLiquidacionValida(inicio) ||
                !fechaLiquidacionValida(fin) ||
                inicio > fin
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'Selecciona un período de liquidación válido.'
                });
            }

            const termino = `%${buscar}%`;

            const sql = `
    SELECT
        e.id AS empleado_id,
        e.codigo,
        e.nombre,
        e.tipo_documento,
        e.numero_documento,
        e.telefono,
        e.email,
        c.id AS contrato_id,
        c.tipo_vinculacion,
        c.tipo_contrato,
        c.fecha_inicio,
        c.fecha_fin
    FROM empleados e
    INNER JOIN contratos c
        ON c.empleado_id = e.id
       AND c.id = (
            SELECT c2.id
            FROM contratos c2
            WHERE c2.empleado_id = e.id
            ORDER BY
                c2.fecha_inicio DESC,
                c2.id DESC
            LIMIT 1
       )
    WHERE
        e.activo = 'SI'
        AND c.tipo_vinculacion IN ('Dependiente', 'Aprendiz Sena')
        AND (
            e.nombre LIKE ?
            OR e.numero_documento LIKE ?
            OR e.codigo LIKE ?
        )
    ORDER BY e.nombre ASC
    LIMIT 20
`;

            const [empleados] = await db.execute(sql, [
    termino,
    termino,
    termino
]);

            return res.json({
                success: true,
                total: empleados.length,
                empleados
            });

        } catch (error) {
            console.error(
                'ERROR BUSCANDO EMPLEADOS PARA LIQUIDACIÓN:',
                error
            );

            return res.status(500).json({
                success: false,
                message: 'Error al consultar los empleados.'
            });
        }
    }
);

// =========================================================
// ⚙️ CONSULTAR CONFIGURACIÓN PARA LIQUIDACIÓN
// Solo lectura. Respeta las vigencias históricas.
// =========================================================

router.get(
    '/api/nomina/liquidacion/configuracion',
    proteger,
    soloAdminGeneral,
    async (req, res) => {
        try {
            const db = req.app.get('db');

            const inicio = String(
                req.query.inicio || ''
            ).trim();

            const fin = String(
                req.query.fin || ''
            ).trim();


            if (
                !fechaLiquidacionValida(inicio) ||
                !fechaLiquidacionValida(fin) ||
                inicio > fin
            ) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'Debes indicar un período válido con formato YYYY-MM-DD.'
                });
            }

            // Busca todas las vigencias que se cruzan
            // con el período de liquidación.
            const condicionVigencia = `
                WHERE fecha_inicio <= ?
                  AND (
                      fecha_fin IS NULL
                      OR fecha_fin >= ?
                  )
            `;

            const parametros = [fin, inicio];

            const consultas = await Promise.all([

                // PARÁMETROS GENERALES
                db.query(`
                    SELECT
                        id,
                        codigo,
                        nombre,
                        descripcion,
                        valor,
                        tipo_dato,
                        unidad,
                        DATE_FORMAT(
                            fecha_inicio, '%Y-%m-%d'
                        ) AS fecha_inicio,
                        DATE_FORMAT(
                            fecha_fin, '%Y-%m-%d'
                        ) AS fecha_fin,
                        activo
                    FROM nomina_parametros
                    ${condicionVigencia}
                    ORDER BY codigo, fecha_inicio, id
                `, parametros),

                // SALARIOS MÍNIMOS
                db.query(`
                    SELECT
                        id,
                        valor,
                        DATE_FORMAT(
                            fecha_inicio, '%Y-%m-%d'
                        ) AS fecha_inicio,
                        DATE_FORMAT(
                            fecha_fin, '%Y-%m-%d'
                        ) AS fecha_fin,
                        activo,
                        observacion
                    FROM nomina_salario_minimo
                    ${condicionVigencia}
                    ORDER BY fecha_inicio, id
                `, parametros),

                // AUXILIO DE TRANSPORTE
                db.query(`
                    SELECT
                        id,
                        valor,
                        salario_maximo_aplica,
                        DATE_FORMAT(
                            fecha_inicio, '%Y-%m-%d'
                        ) AS fecha_inicio,
                        DATE_FORMAT(
                            fecha_fin, '%Y-%m-%d'
                        ) AS fecha_fin,
                        activo,
                        observacion
                    FROM nomina_auxilio_transporte
                    ${condicionVigencia}
                    ORDER BY fecha_inicio, id
                `, parametros),

                // TIPOS DE HORAS EXTRA
                db.query(`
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
                        DATE_FORMAT(
                            fecha_inicio, '%Y-%m-%d'
                        ) AS fecha_inicio,
                        DATE_FORMAT(
                            fecha_fin, '%Y-%m-%d'
                        ) AS fecha_fin,
                        activo
                    FROM nomina_tipos_horas_extra
                    ${condicionVigencia}
                    ORDER BY codigo, fecha_inicio, id
                `, parametros),

                // TIPOS DE RECARGOS
                db.query(`
                    SELECT
                        id,
                        codigo,
                        nombre,
                        descripcion,
                        porcentaje_recargo,
                        factor_pago,
                        formula,
                        DATE_FORMAT(
                            fecha_inicio, '%Y-%m-%d'
                        ) AS fecha_inicio,
                        DATE_FORMAT(
                            fecha_fin, '%Y-%m-%d'
                        ) AS fecha_fin,
                        activo
                    FROM nomina_tipos_recargos
                    ${condicionVigencia}
                    ORDER BY codigo, fecha_inicio, id
                `, parametros)

            ]);

            const [parametrosRows] = consultas[0];
            const [salariosRows] = consultas[1];
            const [auxiliosRows] = consultas[2];
            const [horasExtraRows] = consultas[3];
            const [recargosRows] = consultas[4];

            return res.json({
                ok: true,
                periodo: {
                    inicio,
                    fin
                },
                configuracion: {
                    parametros: parametrosRows,
                    salarios_minimos: salariosRows,
                    auxilios_transporte: auxiliosRows,
                    horas_extra: horasExtraRows,
                    recargos: recargosRows
                }
            });

        } catch (error) {
            console.error(
                'ERROR CONSULTANDO CONFIGURACIÓN PARA LIQUIDACIÓN:',
                error
            );

            return res.status(500).json({
                ok: false,
                mensaje: 'No fue posible consultar la configuración del período.'
            });
        }
    }
);


// =========================================================
// 🧮 PREPARAR PRELIQUIDACIÓN
// No guarda ni modifica información.
// =========================================================

router.post(
    '/api/nomina/liquidacion/preparar',
    proteger,
    soloAdminGeneral,
    async (req, res) => {
        try {
            const db = req.app.get('db');

            const validacion = validarDatosPreliquidacion(req.body || {});

if (!validacion.valido) {
    return res.status(400).json({
        ok: false,
        mensaje: validacion.mensaje
    });
}

const {
    empleado_id,
    contrato_id,
    inicio,
    fin,
    tramos
} = validacion.datos;
            const {
                empleado_id,
                contrato_id,
                inicio,
                fin,
                tramos = []
            } = req.body;


            if (
                (!Number.isSafeInteger(Number(empleado_id)) || Number(empleado_id) <= 0) ||
                (!Number.isSafeInteger(Number(contrato_id)) || Number(contrato_id) <= 0) ||
                !fechaLiquidacionValida(inicio || '') ||
                !fechaLiquidacionValida(fin || '') ||
                inicio > fin
            ) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'Los datos del período o del empleado no son válidos.'
                });
            }

            // =============================================
// VALIDAR EMPLEADO ACTIVO
// =============================================

const [empleados] = await db.query(`
    SELECT
        id,
        nombre,
        numero_documento,
        activo
    FROM empleados
    WHERE id = ?
      AND activo = 'SI'
    LIMIT 1
`, [empleado_id]);

if (!empleados.length) {
    throw crearErrorLiquidacion(
        404,
        'El empleado no existe o se encuentra inactivo.'
    );
}

// =============================================
// CONSULTAR VINCULACIÓN DEL EMPLEADO
// No validar fechas del contrato.
// =============================================

const [contratos] = await db.query(`
    SELECT
        id,
        empleado_id,
        tipo_vinculacion,
        tipo_contrato,
        fecha_inicio,
        fecha_fin
    FROM contratos
    WHERE id = ?
      AND empleado_id = ?
      AND tipo_vinculacion IN ('Dependiente', 'Aprendiz Sena')
    LIMIT 1
`, [contrato_id, empleado_id]);

if (!contratos.length) {
    throw crearErrorLiquidacion(
        404,
        'No se encontró un contrato válido para este empleado.'
    );
}

const contrato = contratos[0];
const vinculacion = contrato.tipo_vinculacion;

            // Obtener configuración vigente para el período.
            const [salarios] = await db.query(`
    SELECT
        valor,
        DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
        DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
    FROM nomina_salario_minimo
    WHERE fecha_inicio <= ?
      AND (fecha_fin IS NULL OR fecha_fin >= ?)
      AND activo = 1
    ORDER BY fecha_inicio DESC, id DESC
`, [fin, inicio]);

            const [auxilios] = await db.query(`
    SELECT
        valor,
        salario_maximo_aplica,
        DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
        DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
    FROM nomina_auxilio_transporte
    WHERE fecha_inicio <= ?
      AND (fecha_fin IS NULL OR fecha_fin >= ?)
      AND activo = 1
    ORDER BY fecha_inicio DESC, id DESC
`, [fin, inicio]);

            if (!salarios.length) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'No existe salario mínimo configurado para el período.'
                });
            }

            if (!auxilios.length) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'No existe auxilio de transporte configurado para el período.'
                });
            }

            // Por ahora exigimos una sola vigencia que cubra
            // todo el período. Luego implementaremos períodos
            // que atraviesen cambios de vigencia.
            const salarioMinimo = salarios.find(s =>
                String(s.fecha_inicio).substring(0, 10) <= inicio &&
                (!s.fecha_fin || String(s.fecha_fin).substring(0, 10) >= fin)
            );

            const auxilio = auxilios.find(a =>
                String(a.fecha_inicio).substring(0, 10) <= inicio &&
                (!a.fecha_fin || String(a.fecha_fin).substring(0, 10) >= fin)
            );

            if (!salarioMinimo || !auxilio) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'El período cruza un cambio de vigencia. Debemos dividir el cálculo por fechas.'
                });
            }

            const dias = Math.round(
                (new Date(`${fin}T00:00:00Z`) -
                 new Date(`${inicio}T00:00:00Z`)) / 86400000
            ) + 1;

            const minimo = Number(salarioMinimo.valor);
            const valorAuxilio = Number(auxilio.valor);
            if (!Number.isFinite(minimo) || minimo <= 0 || !Number.isFinite(valorAuxilio) || valorAuxilio < 0) {
                return res.status(400).json({ ok: false, mensaje: 'Los valores de salario mínimo o auxilio no son válidos.' });
            }


            let salarioIndividual = null;
            let salarioMensual = 0;
let salarioPeriodo = 0;
let auxilioPeriodo = 0;
let auxilioProductivoPeriodo = 0;
let ingresoBaseCotizacionProductiva = 0;
let detalleEtapas = [];

            if (vinculacion === 'Aprendiz Sena') {

    if (!Array.isArray(tramos) || !tramos.length) {
        return res.status(400).json({
            ok: false,
            mensaje: 'Debes indicar las etapas del aprendiz.'
        });
    }

    const fechas = new Set();

    const salarioMaximo = Number(auxilio.salario_maximo_aplica);

    for (const tramo of tramos) {

        if (
            !['lectiva', 'productiva'].includes(tramo.etapa) ||
            !formatoFecha.test(tramo.desde || '') ||
            !formatoFecha.test(tramo.hasta || '') ||
            tramo.desde < inicio ||
            tramo.hasta > fin ||
            tramo.desde > tramo.hasta
        ) {
            return res.status(400).json({
                ok: false,
                mensaje: 'Hay un tramo de etapa inválido.'
            });
        }

        const desde = new Date(`${tramo.desde}T00:00:00Z`);
        const hasta = new Date(`${tramo.hasta}T00:00:00Z`);

        let diasTramo = 0;

        for (
            let fecha = new Date(desde);
            fecha <= hasta;
            fecha.setUTCDate(fecha.getUTCDate() + 1)
        ) {

            const clave = fecha.toISOString().substring(0, 10);

            if (fechas.has(clave)) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'Los tramos tienen fechas superpuestas.'
                });
            }

            fechas.add(clave);
            diasTramo++;
        }

        const porcentaje =
            tramo.etapa === 'lectiva' ? 0.75 : 1;

        const valorMensual = minimo * porcentaje;

        const valorTramo =
            (valorMensual / 30) * diasTramo;

        salarioPeriodo += valorTramo;

        // Salud y pensión únicamente sobre etapa productiva.
        if (tramo.etapa === 'productiva') {
            ingresoBaseCotizacionProductiva += valorTramo;
        }

        // Auxilio de transporte según el límite configurado.
        let auxilioTramo = 0;

if (
    Number.isFinite(salarioMaximo) &&
    valorMensual <= salarioMaximo
) {
    auxilioTramo = Math.round(
        (valorAuxilio / 30) * diasTramo
    );

    auxilioPeriodo += auxilioTramo;
}

if (tramo.etapa === 'productiva') {
    auxilioProductivoPeriodo += auxilioTramo;
}
        detalleEtapas.push({
            etapa: tramo.etapa,
            desde: tramo.desde,
            hasta: tramo.hasta,
            dias: diasTramo,
            porcentaje: porcentaje * 100,
            valor: Math.round(valorTramo),
            auxilio: Math.round(auxilioTramo)
        });
    }

    if (fechas.size !== dias) {
        return res.status(400).json({
            ok: false,
            mensaje: 'Los tramos deben cubrir todos los días del período.'
        });
    }

    salarioMensual = minimo;

} else if (vinculacion === 'Dependiente') {

    // Consultar el salario individual vigente durante todo el período.
    const [salariosIndividuales] = await db.query(`
        SELECT id, salario, tipo_salario,
               DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
               DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
        FROM nomina_salarios
        WHERE empleado_id = ? AND activo = 1
          AND fecha_inicio <= ? AND (fecha_fin IS NULL OR fecha_fin >= ?)
        ORDER BY fecha_inicio, id
    `, [empleado_id, fin, inicio]);
    const individual = salariosIndividuales[0];
    if (salariosIndividuales.length !== 1 || !individual ||
        individual.fecha_inicio > inicio || (individual.fecha_fin && individual.fecha_fin < fin)) {
        return res.status(409).json({ ok: false, codigo: 'SALARIO_VIGENCIA',
            mensaje: 'Configura un salario individual que cubra todo el período, sin vigencias superpuestas.' });
    }
    if (individual.tipo_salario !== 'MENSUAL') {
        return res.status(422).json({ ok: false, codigo: 'SALARIO_TIPO_PENDIENTE',
            mensaje: 'El cálculo por día u hora requiere validar los días u horas remunerados. No se aplicará una conversión automática.' });
    }
    salarioMensual = Number(individual.salario);
    if (!Number.isFinite(salarioMensual) || salarioMensual <= 0) {
        return res.status(422).json({ ok: false, mensaje: 'El salario individual no es válido.' });
    }
    salarioIndividual = individual;

    // Calcular salario correspondiente a los días del período.
    salarioPeriodo = (salarioMensual / 30) * dias;

    // El auxilio se aplica según el límite configurado.
    const salarioMaximo = Number(auxilio.salario_maximo_aplica);

    if (
        Number.isFinite(salarioMaximo) &&
        salarioMensual <= salarioMaximo
    ) {
        auxilioPeriodo = (valorAuxilio / 30) * dias;
    }

    detalleEtapas = [];

            } else {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'La vinculación no está habilitada para liquidación.'
                });
            }


// =============================================
// CONSULTAR NOVEDADES APROBADAS DEL PERÍODO
// =============================================

const [novedadesAprobadas] = await db.query(`
    SELECT
        n.id,
        n.empleado_id,
        n.fecha_inicio,
        n.fecha_fin,
        n.cantidad_dias,
        n.cantidad_horas,
        n.motivo,
        n.observacion,
        n.monto,
        n.estado,
        p.tipo_permiso,
DATE_FORMAT(p.fecha_permiso, '%Y-%m-%d') AS fecha_permiso,
p.cantidad_horas AS horas_permiso,

        t.nombre AS tipo_novedad,
        t.codigo,
        t.categoria,

        a.tipo_ausencia
        ,
ant.valor_solicitado AS anticipo_solicitado,
ant.valor_aprobado AS anticipo_aprobado,
ant.estado_solicitud AS estado_anticipo

    FROM nomina_novedades n

    INNER JOIN nomina_novedades_tipos t
        ON t.id = n.tipo_novedad_id

    LEFT JOIN nomina_novedades_ausencias a
        ON a.novedad_id = n.id

        LEFT JOIN nomina_novedades_permisos p
    ON p.novedad_id = n.id

    LEFT JOIN nomina_novedades_anticipos_salario ant
    ON ant.novedad_id = n.id

    WHERE n.empleado_id = ?
      AND n.estado = 'APROBADA'
      AND n.fecha_inicio <= ?
      AND (n.fecha_fin IS NULL OR n.fecha_fin >= ?)

    ORDER BY n.fecha_inicio ASC, n.id ASC
`, [empleado_id, fin, inicio]);

// =============================================
// CONFIGURACIÓN DE HORAS EXTRAS Y RECARGOS
// =============================================

const [tiposHorasExtra] = await db.query(`
    SELECT
        codigo,
        nombre,
        factor_pago,
        DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
        DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
    FROM nomina_tipos_horas_extra
    WHERE fecha_inicio <= ?
  AND (fecha_fin IS NULL OR fecha_fin >= ?)
    ORDER BY fecha_inicio DESC, id DESC
`, [fin, inicio]);

const [tiposRecargos] = await db.query(`
    SELECT
        codigo,
        nombre,
        factor_pago,
        DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
        DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
    FROM nomina_tipos_recargos
WHERE fecha_inicio <= ?
  AND (fecha_fin IS NULL OR fecha_fin >= ?)
    ORDER BY fecha_inicio DESC, id DESC
`, [fin, inicio]);

const codigosHoras = new Set([
    ...tiposHorasExtra.map(x => String(x.codigo).toUpperCase()),
    ...tiposRecargos.map(x => String(x.codigo).toUpperCase())
]);

const obtenerConfiguracionHora = (codigo, fecha) => {
    const configuraciones = [
        ...tiposHorasExtra,
        ...tiposRecargos
    ];

    return configuraciones.find(x =>
        String(x.codigo).toUpperCase() === codigo &&
        String(x.fecha_inicio).substring(0, 10) <= fecha &&
        (
            !x.fecha_fin ||
            String(x.fecha_fin).substring(0, 10) >= fecha
        )
    );
};

let otrosDevengados = 0;
let deduccionesNovedades = 0;

let diasAusenciaInjustificadaProductiva = 0;
const fechasAusenciaInjustificada = new Set();
const fechasIncapacidad = new Set();

const detalleAusencias = [];
const detalleNovedades = [];
const novedadesPendientesCalculo = [];
// =============================================
// DÍAS DE NOVEDAD QUE COINCIDEN CON ETAPA PRODUCTIVA
// =============================================

const contarDiasProductivos = (fechaInicio, fechaFin) => {
    if (vinculacion !== 'Aprendiz Sena') {
        return 0;
    }

    const inicioNovedad = String(fechaInicio).substring(0, 10);
    const finNovedad = String(fechaFin || fechaInicio).substring(0, 10);

    const fechasProductivas = new Set();

    for (const tramo of tramos) {
        if (tramo.etapa !== 'productiva') continue;

        const desde = new Date(`${tramo.desde}T00:00:00Z`);
        const hasta = new Date(`${tramo.hasta}T00:00:00Z`);

        for (
            let fecha = new Date(desde);
            fecha <= hasta;
            fecha.setUTCDate(fecha.getUTCDate() + 1)
        ) {
            fechasProductivas.add(
                fecha.toISOString().substring(0, 10)
            );
        }
    }

    let cantidad = 0;

    const desdeNovedad = new Date(`${inicioNovedad}T00:00:00Z`);
    const hastaNovedad = new Date(`${finNovedad}T00:00:00Z`);

    for (
        let fecha = new Date(desdeNovedad);
        fecha <= hastaNovedad;
        fecha.setUTCDate(fecha.getUTCDate() + 1)
    ) {
        const clave = fecha.toISOString().substring(0, 10);

        if (fechasProductivas.has(clave)) {
            cantidad++;
        }
    }

    return cantidad;
};

// =============================================
// CONFIGURACIÓN DE HORAS DIARIAS
// Para calcular permisos no remunerados.
// =============================================

let jornadaDiaria = 0;

const tienePermisoNoRemunerado = novedadesAprobadas.some(
    n =>
        String(n.codigo || '').toUpperCase() === 'PERMISO' &&
        n.tipo_permiso === 'NO_REMUNERADO'
);

const tieneHorasExtraRecargos = novedadesAprobadas.some(n => {
    const coincidencia = String(n.motivo || '')
        .match(/\[([A-Z0-9_]+)\]/i);

    const codigoHora = coincidencia
        ? coincidencia[1].toUpperCase()
        : '';

    return codigosHoras.has(codigoHora);
});

if (tienePermisoNoRemunerado || tieneHorasExtraRecargos) {

    const [parametrosJornada] = await db.query(`
        SELECT
            valor,
            DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
            DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
        FROM nomina_parametros
WHERE codigo = 'JORNADA_MAXIMA_DIARIA'
  AND fecha_inicio <= ?
  AND (fecha_fin IS NULL OR fecha_fin >= ?)

ORDER BY fecha_inicio DESC, id DESC
    `, [fin, inicio]);

    const parametroJornada = parametrosJornada.find(p =>
        p.fecha_inicio <= inicio &&
        (!p.fecha_fin || p.fecha_fin >= fin)
    );

    if (!parametroJornada) {
        return res.status(400).json({
            ok: false,
            mensaje: 'No existe una jornada diaria configurada para todo el período.'
        });
    }

    jornadaDiaria = Number(parametroJornada.valor);

    if (!Number.isFinite(jornadaDiaria) || jornadaDiaria <= 0) {
        return res.status(400).json({
            ok: false,
            mensaje: 'La jornada diaria configurada no es válida.'
        });
    }
}

for (const novedad of novedadesAprobadas) {

    // Extraer el valor guardado en observacion:
    // Ejemplo: Valor: $150000
    const coincidencia = String(novedad.observacion || '')
        .match(/Valor:\s*\$?\s*([\d.,]+)/i);

    const valor = coincidencia
        ? Number(coincidencia[1].replace(/[.,]/g, ''))
        : null;

    const codigo = String(novedad.codigo || '').toUpperCase();
    const categoria = String(novedad.categoria || '').toUpperCase();

    let tratamiento = 'PENDIENTE_DE_CALCULO';

    // =============================================
    // VALIDAR SI LA NOVEDAD APLICA EN ETAPA PRODUCTIVA
    // =============================================

    let diasProductivosNovedad = null;

    if (vinculacion === 'Aprendiz Sena') {

        diasProductivosNovedad = contarDiasProductivos(
            novedad.fecha_inicio,
            novedad.fecha_fin
        );

        if (diasProductivosNovedad === 0) {
            tratamiento = 'NO_APLICA_ETAPA_LECTIVA';
        }
    }

    // =============================================
    // PROCESAR NOVEDADES APLICABLES
    // =============================================

    if (tratamiento !== 'NO_APLICA_ETAPA_LECTIVA') {

        // AUSENCIA JUSTIFICADA
        if (
            codigo === 'AUSENCIA' &&
            novedad.tipo_ausencia === 'JUSTIFICADA'
        ) {
            tratamiento = 'SIN_DESCUENTO_JUSTIFICADA';
        }

        // AUSENCIA INJUSTIFICADA
else if (
    codigo === 'AUSENCIA' &&
    novedad.tipo_ausencia === 'INJUSTIFICADA'
) {
    const fechaInicio = String(novedad.fecha_inicio).substring(0, 10);
const fechaFin = String(
    novedad.fecha_fin || novedad.fecha_inicio
).substring(0, 10);

// Limitar las fechas al período de liquidación.
const fechaDesde = fechaInicio < inicio ? inicio : fechaInicio;
const fechaHasta = fechaFin > fin ? fin : fechaFin;

const desde = new Date(`${fechaDesde}T00:00:00Z`);
const hasta = new Date(`${fechaHasta}T00:00:00Z`);

    let diasNuevos = 0;

    for (
        let fecha = new Date(desde);
        fecha <= hasta;
        fecha.setUTCDate(fecha.getUTCDate() + 1)
    ) {
        const clave = fecha.toISOString().substring(0, 10);

        // Para aprendices, solo contar fechas productivas.
        const aplicaFecha =
            vinculacion !== 'Aprendiz Sena' ||
            contarDiasProductivos(clave, clave) > 0;

        if (
            aplicaFecha &&
            !fechasAusenciaInjustificada.has(clave)
        ) {
            fechasAusenciaInjustificada.add(clave);
            diasNuevos++;
        }
    }

    if (diasNuevos > 0) {
        diasAusenciaInjustificadaProductiva =
            fechasAusenciaInjustificada.size;

        detalleAusencias.push({
            id: novedad.id,
            tipo: 'INJUSTIFICADA',
            dias_registrados: Number(novedad.cantidad_dias || 0),
            dias_aplicables: diasNuevos,
            fecha_inicio: novedad.fecha_inicio,
            fecha_fin: novedad.fecha_fin
        });

        tratamiento = 'DESCUENTO_AUSENCIA';
    } else {
        tratamiento = 'SIN_DIAS_APLICABLES';
    }
}

// =============================================
// INCAPACIDAD: DESCUENTA SOLO AUXILIO
// =============================================
else if (codigo === 'INCAPACIDAD') {

    const fechaInicio = String(novedad.fecha_inicio).substring(0, 10);
    const fechaFin = String(
        novedad.fecha_fin || novedad.fecha_inicio
    ).substring(0, 10);

    // Limitar las fechas al período de liquidación.
    const fechaDesde = fechaInicio < inicio ? inicio : fechaInicio;
    const fechaHasta = fechaFin > fin ? fin : fechaFin;

    const desde = new Date(`${fechaDesde}T00:00:00Z`);
    const hasta = new Date(`${fechaHasta}T00:00:00Z`);

    let diasIncapacidadAplicables = 0;

    for (
        let fecha = new Date(desde);
        fecha <= hasta;
        fecha.setUTCDate(fecha.getUTCDate() + 1)
    ) {
        const clave = fecha.toISOString().substring(0, 10);

        // Para aprendices, solo cuentan los días productivos.
        const aplicaFecha =
            vinculacion !== 'Aprendiz Sena' ||
            contarDiasProductivos(clave, clave) > 0;

        if (aplicaFecha && !fechasIncapacidad.has(clave)) {
            fechasIncapacidad.add(clave);
            diasIncapacidadAplicables++;
        }
    }

    if (diasIncapacidadAplicables > 0) {
        tratamiento = 'DESCUENTO_SOLO_AUXILIO';
    } else {
        tratamiento = 'SIN_DIAS_APLICABLES';
    }

    novedad.dias_incapacidad_aplicables = diasIncapacidadAplicables;
}

// =============================================
// HORAS EXTRAS Y RECARGOS
// =============================================

const coincidenciaHora = String(novedad.motivo || '')
    .match(/\[([A-Z0-9_]+)\]/i);

const codigoHora = coincidenciaHora
    ? coincidenciaHora[1].toUpperCase()
    : '';

if (codigosHoras.has(codigoHora)) {

    const fechaTrabajo = String(novedad.fecha_inicio)
        .substring(0, 10);

    const horas = Number(novedad.cantidad_horas || 0);

    const configuracionHora = obtenerConfiguracionHora(
        codigoHora,
        fechaTrabajo
    );

    if (
        !configuracionHora ||
        !Number.isFinite(horas) ||
        horas <= 0
    ) {
        tratamiento = 'PENDIENTE_DE_CALCULO';

    } else if (
        vinculacion === 'Aprendiz Sena' &&
        contarDiasProductivos(fechaTrabajo, fechaTrabajo) === 0
    ) {
        tratamiento = 'NO_APLICA_ETAPA_LECTIVA';

    } else if (!Number.isFinite(jornadaDiaria) || jornadaDiaria <= 0) {
        tratamiento = 'PENDIENTE_DE_CALCULO';

    } else {

        const factor = Number(configuracionHora.factor_pago);

        if (!Number.isFinite(factor) || factor <= 0) {

            tratamiento = 'PENDIENTE_DE_CALCULO';

        } else {

            const valorHoraOrdinaria = minimo / (30 * jornadaDiaria);

            const valorLiquidado = Math.round(
                valorHoraOrdinaria * horas * factor
            );

            otrosDevengados += valorLiquidado;

            novedad.codigo_hora = codigoHora;
            novedad.nombre_concepto_hora = configuracionHora.nombre;
            novedad.factor_pago = factor;
            novedad.horas_liquidadas = horas;
            novedad.valor_devengado = valorLiquidado;

            tratamiento = 'DEVENGADO_HORAS_EXTRA';
        }
    }
}

        // INGRESO VARIABLE
        else if (codigo === 'INGRESO_VARIABLE') {

            if (valor !== null && Number.isFinite(valor)) {
                otrosDevengados += valor;
                tratamiento = 'DEVENGADO';
            }
        }

        // DESCUENTO AUTORIZADO
        else if (codigo === 'DESCUENTO_AUTORIZADO') {
            tratamiento = 'INFORMATIVO';
        }

// Solo es un registro informativo.
// No afecta la liquidación.
else if (codigo === 'ANTICIPO_SALARIO') {
    tratamiento = 'INFORMATIVO';
}

        // SOLICITUD DE PRÉSTAMO
        else if (codigo === 'SOLICITUD_PRESTAMO') {
            tratamiento = 'NO_DESCONTAR_SOLICITUD';
        }

        // =============================================
// PERMISOS
// Solo descuenta los permisos NO REMUNERADOS.
// =============================================

else if (codigo === 'PERMISO') {

    if (novedad.tipo_permiso === 'NO_REMUNERADO') {

        const horasPermiso = Number(novedad.horas_permiso || 0);

        const fechaPermiso = String(
            novedad.fecha_permiso || ''
        ).substring(0, 10);

        if (
            !Number.isFinite(horasPermiso) ||
            horasPermiso <= 0 ||
            !fechaPermiso
        ) {
            tratamiento = 'PENDIENTE_DE_CALCULO';

        } else {

            // Los aprendices solamente tienen descuento
            // cuando el permiso corresponde a etapa productiva.
            const aplicaEtapa =
                vinculacion !== 'Aprendiz Sena' ||
                contarDiasProductivos(fechaPermiso, fechaPermiso) > 0;

            if (!aplicaEtapa) {

                tratamiento = 'NO_APLICA_ETAPA_LECTIVA';

            } else {

                const porcentajeSalario =
                    vinculacion === 'Aprendiz Sena' ? 1 : 1;

                const valorHora =
                    (minimo * porcentajeSalario) /
                    (30 * jornadaDiaria);

                const descuentoPermiso = Math.round(
                    valorHora * horasPermiso
                );

                deduccionesNovedades += descuentoPermiso;

                novedad.valor_descuento = descuentoPermiso;

                tratamiento = 'DESCUENTO_PERMISO_NO_REMUNERADO';
            }
        }

    } else if (
        ['REMUNERADO', 'COMPENSATORIO'].includes(
            novedad.tipo_permiso
        )
    ) {
        tratamiento = 'SIN_DESCUENTO_PERMISO';

    } else {
        tratamiento = 'PENDIENTE_DE_CALCULO';
    }
}
    }

    const detalle = {
        id: novedad.id,
        tipo: novedad.tipo_novedad,
        codigo,
        categoria,
        fecha_inicio: novedad.fecha_inicio,
        fecha_fin: novedad.fecha_fin,
        cantidad_dias: novedad.cantidad_dias,
        cantidad_horas: novedad.cantidad_horas,
        dias_productivos_aplicables: diasProductivosNovedad,
        motivo: novedad.motivo,
        observacion: novedad.observacion,
        tipo_permiso: novedad.tipo_permiso || null,
horas_permiso: novedad.horas_permiso || 0,
valor_descuento: novedad.valor_descuento || 0,
codigo_hora: novedad.codigo_hora || null,
nombre_concepto_hora: novedad.nombre_concepto_hora || null,
factor_pago: novedad.factor_pago || null,
horas_liquidadas: novedad.horas_liquidadas || 0,
valor_devengado: novedad.valor_devengado || 0,
        valor,
        tratamiento
    };

    detalleNovedades.push(detalle);

    if (tratamiento === 'PENDIENTE_DE_CALCULO') {
        novedadesPendientesCalculo.push(detalle);
    }
}

// =============================================
// DESCUENTOS POR AUSENCIAS INJUSTIFICADAS
// =============================================

let descuentoSalarioAusencias = 0;
let descuentoAuxilioAusencias = 0;

if (
    diasAusenciaInjustificadaProductiva > 0 ||
    fechasIncapacidad.size > 0
) {

    const valorDiaSalario = minimo / 30;
    const valorDiaAuxilio = valorAuxilio / 30;

    // Descuento proporcional del salario.
    descuentoSalarioAusencias = Math.round(
        valorDiaSalario * diasAusenciaInjustificadaProductiva
    );

    // Descuento de auxilio por ausencias injustificadas
// e incapacidades, sin duplicar fechas.
const fechasDescuentoAuxilio = new Set([
    ...fechasAusenciaInjustificada,
    ...fechasIncapacidad
]);

const diasDescuentoAuxilio = fechasDescuentoAuxilio.size;

const auxilioBaseParaDescuento =
    vinculacion === 'Aprendiz Sena'
        ? auxilioProductivoPeriodo
        : auxilioPeriodo;

descuentoAuxilioAusencias = Math.min(
    Math.max(0, Math.round(auxilioBaseParaDescuento)),
    Math.round(valorDiaAuxilio * diasDescuentoAuxilio)
);

    // Aplicar los descuentos a los valores del período.
    salarioPeriodo = Math.max(
        0,
        salarioPeriodo - descuentoSalarioAusencias
    );

    auxilioPeriodo = Math.max(
        0,
        auxilioPeriodo - descuentoAuxilioAusencias
    );
}

// =============================================
// SEGURIDAD SOCIAL: SALUD Y PENSIÓN
// =============================================

let porcentajeSalud = 0;
let porcentajePension = 0;

let descuentoSalud = 0;
let descuentoPension = 0;

let ingresoBaseCotizacion = 0;

// Los aportes se calculan para Dependientes
// y para Aprendices Sena en etapa productiva.
const tieneBaseSeguridadSocial =
    vinculacion === 'Dependiente' ||
    (
        vinculacion === 'Aprendiz Sena' &&
        ingresoBaseCotizacionProductiva > 0
    );

if (tieneBaseSeguridadSocial) {

    const [parametrosSeguridadSocial] = await db.query(`
        SELECT
            codigo,
            valor,
            DATE_FORMAT(fecha_inicio, '%Y-%m-%d') AS fecha_inicio,
            DATE_FORMAT(fecha_fin, '%Y-%m-%d') AS fecha_fin
        FROM nomina_parametros
        WHERE codigo IN (
            'PORCENTAJE_SALUD_TRABAJADOR',
            'PORCENTAJE_PENSION_TRABAJADOR'
        )
          AND fecha_inicio <= ?
          AND (fecha_fin IS NULL OR fecha_fin >= ?)
          AND activo = 1
        ORDER BY fecha_inicio DESC, id DESC
    `, [fin, inicio]);

    const obtenerParametro = codigo =>
        parametrosSeguridadSocial.find(p =>
            p.codigo === codigo &&
            p.fecha_inicio <= inicio &&
            (!p.fecha_fin || p.fecha_fin >= fin)
        );

    const parametroSalud = obtenerParametro(
        'PORCENTAJE_SALUD_TRABAJADOR'
    );

    const parametroPension = obtenerParametro(
        'PORCENTAJE_PENSION_TRABAJADOR'
    );

    if (!parametroSalud || !parametroPension) {
        return res.status(400).json({
            ok: false,
            mensaje: 'No existen porcentajes de salud y pensión vigentes para todo el período.'
        });
    }

    porcentajeSalud = Number(parametroSalud.valor);
    porcentajePension = Number(parametroPension.valor);

    if (
        !Number.isFinite(porcentajeSalud) ||
        !Number.isFinite(porcentajePension) ||
        porcentajeSalud < 0 ||
        porcentajePension < 0
    ) {
        return res.status(400).json({
            ok: false,
            mensaje: 'Los porcentajes de seguridad social no son válidos.'
        });
    }

    // El IBC no incluye auxilio de transporte.
    if (vinculacion === 'Dependiente') {

        ingresoBaseCotizacion = Math.round(salarioPeriodo);

    } else if (vinculacion === 'Aprendiz Sena') {

        // Únicamente se cotiza por los días productivos.
        ingresoBaseCotizacion = Math.round(
            ingresoBaseCotizacionProductiva
        );

    }

    descuentoSalud = Math.round(
        ingresoBaseCotizacion * porcentajeSalud / 100
    );

    descuentoPension = Math.round(
        ingresoBaseCotizacion * porcentajePension / 100
    );
}


// =============================================
// CONSULTAR CUOTAS DE PRÉSTAMOS DEL PERÍODO
// Solo lectura. No aplica descuentos automáticamente.
// =============================================

const [cuotasPrestamos] = await db.query(`
    SELECT
        p.id AS prestamo_id,
        p.valor_prestamo,
        p.saldo_pendiente AS saldo_pendiente_prestamo,
        p.fecha_prestamo,

        c.id AS cuota_id,
        c.numero_cuota,
        c.fecha_programada,
        c.valor_capital,
        c.valor_interes,
        c.valor_cuota,
        c.estado AS estado_cuota,

        GREATEST(
            c.valor_cuota - COALESCE(
                (
                    SELECT SUM(m.valor)
                    FROM nomina_prestamos_movimientos m
                    WHERE m.cuota_id = c.id
                      AND m.tipo_movimiento IN (
                          'PAGO_CUOTA',
                          'ABONO_EXTRAORDINARIO',
                          'DESCUENTO_NOMINA'
                      )
                ),
                0
            ),
            0
        ) AS saldo_cuota

    FROM nomina_prestamos p

    INNER JOIN nomina_prestamos_cuotas c
        ON c.prestamo_id = p.id

    WHERE p.empleado_id = ?
  AND p.estado = 'ACTIVO'
  AND c.estado IN ('PENDIENTE', 'VENCIDA')
  AND p.saldo_pendiente > 0

    ORDER BY
        c.fecha_programada ASC,
        p.id ASC,
        c.numero_cuota ASC
`, [empleado_id]);

const detallePrestamos = cuotasPrestamos
    .filter(c => Number(c.saldo_cuota) > 0)
    .map(c => ({
        prestamo_id: c.prestamo_id,
        cuota_id: c.cuota_id,
        numero_cuota: c.numero_cuota,
        fecha_programada: c.fecha_programada,
        valor_cuota: Number(c.valor_cuota),
        saldo_cuota: Number(c.saldo_cuota),
        saldo_pendiente_prestamo: Number(
            c.saldo_pendiente_prestamo
        ),

        // Se muestra como propuesta.
        // No significa que ya esté autorizado el descuento.
        valor_propuesto: Math.min(
            Number(c.saldo_cuota),
            Number(c.saldo_pendiente_prestamo)
        ),

        seleccionado: false
    }));


// =============================================
// TOTALES DE LA PRELIQUIDACIÓN
// =============================================

const totalDevengadoBase = Math.round(
    salarioPeriodo + auxilioPeriodo
);

const totalDevengados = Math.round(
    totalDevengadoBase + otrosDevengados
);

const totalSeguridadSocial =
    descuentoSalud + descuentoPension;

const totalDeducciones = Math.round(
    deduccionesNovedades + totalSeguridadSocial
);

const netoPagar = Math.round(
    totalDevengados - totalDeducciones
);


            return res.json({
                ok: true,
                empleado: empleados[0],
                contrato: {
                    id: contrato.id,
                    tipo_vinculacion: vinculacion,
                    tipo_contrato: contrato.tipo_contrato
                },
                periodo: {
                    inicio,
                    fin,
                    dias
                },
                
calculo: {
    salario_individual: salarioIndividual,
    salario_mensual: Math.round(salarioMensual),
    salario_periodo: Math.round(salarioPeriodo),
    auxilio_transporte: Math.round(auxilioPeriodo),

    total_devengado_base: totalDevengadoBase,
    otros_devengados: Math.round(otrosDevengados),
    total_devengados: totalDevengados,

    total_deducciones: totalDeducciones,
    neto_pagar: netoPagar,

    seguridad_social: {
    ingreso_base_cotizacion: ingresoBaseCotizacion,

    salud: {
        porcentaje: porcentajeSalud,
        valor: descuentoSalud
    },

    pension: {
        porcentaje: porcentajePension,
        valor: descuentoPension
    },

    total: totalSeguridadSocial
},

    etapas: detalleEtapas
},

novedades: {
    total: detalleNovedades.length,
    detalle: detalleNovedades,
    pendientes_calculo: novedadesPendientesCalculo
},

prestamos: {
    total_cuotas: detallePrestamos.length,
    saldo_total: detallePrestamos.reduce(
        (total, p) => total + p.saldo_cuota,
        0
    ),
    detalle: detallePrestamos
},

estado: 'PRELIQUIDACION'

            });

        } catch (error) {
            console.error('ERROR PREPARANDO PRELIQUIDACIÓN:', error);

            return res.status(500).json({
                ok: false,
                mensaje: 'No fue posible preparar la preliquidación.'
            });
        }
    }
);


// =========================================================
// REGISTRAR LIQUIDACIÓN Y PAGO DE NÓMINA
// =========================================================

router.post(
    '/api/nomina/liquidacion/registrar-pago',
    proteger,
    soloAdminGeneral,
    async (req, res) => {

        const db = req.app.get('db');
        let conexion;

        try {
            const {
    empleado_id,
    contrato_id,
    periodo,
    calculo,
    novedades,
    prestamos,
    medio_pago,
    observacion
} = req.body;

            const usuarioId = Number(req.session.usuarioID);

            // Fecha automática según la zona horaria de Colombia.
const fecha_pago = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
}).format(new Date());

            // -----------------------------------------
            // VALIDACIONES BÁSICAS
            // -----------------------------------------

            const formatoFecha = /^\d{4}-\d{2}-\d{2}$/;

            if (
                !Number.isInteger(Number(empleado_id)) ||
                Number(empleado_id) <= 0 ||
                !Number.isInteger(Number(contrato_id)) ||
                Number(contrato_id) <= 0 ||
                !periodo ||
                !formatoFecha.test(periodo.inicio || '') ||
                !formatoFecha.test(periodo.fin || '') ||
                periodo.inicio > periodo.fin
            ) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'Los datos del empleado o período no son válidos.'
                });
            }

            if (
    !['TRANSFERENCIA', 'EFECTIVO'].includes(medio_pago)
) {
    return res.status(400).json({
        ok: false,
        mensaje: 'Debes seleccionar un método de pago válido.'
    });
}

            if (!calculo || !Number.isFinite(Number(calculo.neto_pagar))) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'No se recibieron los valores de la liquidación.'
                });
            }

            const totalDevengados = Number(calculo.total_devengados);
            const totalDeducciones = Number(calculo.total_deducciones);
            const netoPagar = Number(calculo.neto_pagar);

            if (
                !Number.isFinite(totalDevengados) ||
                !Number.isFinite(totalDeducciones) ||
                totalDevengados < 0 ||
                totalDeducciones < 0 ||
                netoPagar < 0 ||
                Math.round(totalDevengados - totalDeducciones) !== Math.round(netoPagar)
            ) {
                return res.status(400).json({
                    ok: false,
                    mensaje: 'Los totales de la liquidación no son coherentes.'
                });
            }

            if (!usuarioId) {
                return res.status(401).json({
                    ok: false,
                    mensaje: 'No se pudo identificar al usuario.'
                });
            }

            // -----------------------------------------
            // INICIAR TRANSACCIÓN
            // -----------------------------------------

            conexion = await db.getConnection();
            await conexion.beginTransaction();

            // -----------------------------------------
            // VALIDAR EMPLEADO Y CONTRATO
            // -----------------------------------------

            const [contratos] = await conexion.execute(`
                SELECT
                    c.id,
                    c.empleado_id
                FROM contratos c
                INNER JOIN empleados e
                    ON e.id = c.empleado_id
                WHERE c.id = ?
                  AND c.empleado_id = ?
                  AND e.activo = 'SI'
                  AND c.tipo_vinculacion IN (
                      'Dependiente',
                      'Aprendiz Sena'
                  )
                LIMIT 1
                FOR UPDATE
            `, [contrato_id, empleado_id]);

            if (!contratos.length) {
                throw crearErrorLiquidacion(
                    404,
                    'No se encontró un contrato válido para el empleado.'
                );
            }

            // -----------------------------------------
            // VERIFICAR QUE NO EXISTA LA LIQUIDACIÓN
            // -----------------------------------------

            const [existentes] = await conexion.execute(`
                SELECT id
                FROM nomina_liquidaciones
                WHERE contrato_id = ?
                  AND periodo_inicio = ?
                  AND periodo_fin = ?
                LIMIT 1
                FOR UPDATE
            `, [
                contrato_id,
                periodo.inicio,
                periodo.fin
            ]);

            if (existentes.length) {
                throw crearErrorLiquidacion(
                    409,
                    'Ya existe una liquidación para este contrato y período.'
                );
            }


// -----------------------------------------
// PROCESAR CUOTAS DE PRÉSTAMOS SELECCIONADAS
// -----------------------------------------

const cuotasSeleccionadas = Array.isArray(prestamos?.detalle)
    ? prestamos.detalle.filter(c => c.seleccionado === true)
    : [];

const cuotasIds = cuotasSeleccionadas.map(c => Number(c.cuota_id));

if (
    cuotasIds.some(id => !Number.isInteger(id) || id <= 0) ||
    new Set(cuotasIds).size !== cuotasIds.length
) {
    throw crearErrorLiquidacion(
        400,
        'Las cuotas seleccionadas no son válidas.'
    );
}

const detalleDescuentosPrestamos = cuotasSeleccionadas.map(c => {
    const valor = Number(c.valor_aplicado ?? c.valor_propuesto);

    if (
        !Number.isFinite(valor) ||
        valor <= 0 ||
        valor > Number(c.valor_propuesto)
    ) {
        throw crearErrorLiquidacion(
            400,
            'El valor de una cuota seleccionada no es válido.'
        );
    }

    return {
        prestamo_id: Number(c.prestamo_id),
        cuota_id: Number(c.cuota_id),
        valor_aplicado: Math.round(valor)
    };
});

const descuentoPrestamos = detalleDescuentosPrestamos.reduce(
    (total, c) => total + c.valor_aplicado,
    0
);

const totalDeduccionesFinal = totalDeducciones + descuentoPrestamos;
const netoPagarFinal = totalDevengados - totalDeduccionesFinal;

if (netoPagarFinal < 0) {
    throw crearErrorLiquidacion(
        400,
        'El descuento de los préstamos supera el neto disponible.'
    );
}


            // -----------------------------------------
            // GUARDAR INFORMACIÓN COMPLETA
            // -----------------------------------------

            const datosLiquidacion = {
                empleado_id: Number(empleado_id),
                contrato_id: Number(contrato_id),
                periodo,
                calculo,
                novedades: novedades || {},
                prestamos: prestamos || {}
            };

            const diasLiquidados = Math.round(
                (
                    new Date(`${periodo.fin}T00:00:00`) -
                    new Date(`${periodo.inicio}T00:00:00`)
                ) / 86400000
            ) + 1;

            const salarioBase = Number(
                calculo.salario_mensual || 0
            );

            const auxilioTransporte = Number(
                calculo.auxilio_transporte || 0
            );

            const [resultadoLiquidacion] = await conexion.execute(`
                INSERT INTO nomina_liquidaciones (
                    empleado_id,
                    contrato_id,
                    periodo_inicio,
                    periodo_fin,
                    dias_liquidados,
                    salario_base,
                    auxilio_transporte,
                    total_devengados,
                    total_deducciones,
                    descuento_prestamos,
                    neto_pagar,
                    estado,
                    datos_liquidacion,
                    observacion,
                    usuario_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PAGADA', ?, ?, ?)
            `, [
                empleado_id,
                contrato_id,
                periodo.inicio,
                periodo.fin,
                diasLiquidados,
                salarioBase,
                auxilioTransporte,
                totalDevengados,
                totalDeducciones,
                descuentoPrestamos,
                netoPagarFinal,
                JSON.stringify(datosLiquidacion),
                observacion || null,
                usuarioId
            ]);

            const liquidacionId = resultadoLiquidacion.insertId;

            // Consecutivo automático del comprobante de nómina.
const referencia = `NOM-${String(liquidacionId).padStart(8, '0')}`;


            // -----------------------------------------
            // REGISTRAR DESCUENTOS DE PRÉSTAMOS
            // -----------------------------------------

            let descuentoPrestamoId = null;

            if (detalleDescuentosPrestamos.length > 0) {

                // Consultar cuotas y préstamos seleccionados.
                for (const cuota of detalleDescuentosPrestamos) {

                    const [cuotasDB] = await conexion.execute(`
                        SELECT
                            c.id AS cuota_id,
                            c.prestamo_id,
                            c.valor_cuota,
                            c.estado AS estado_cuota,
                            p.saldo_pendiente,
                            p.estado AS estado_prestamo,
                            GREATEST(
                                c.valor_cuota - COALESCE((
                                    SELECT SUM(m.valor)
                                    FROM nomina_prestamos_movimientos m
                                    WHERE m.cuota_id = c.id
                                      AND m.tipo_movimiento IN (
                                          'PAGO_CUOTA',
                                          'ABONO_EXTRAORDINARIO',
                                          'DESCUENTO_NOMINA'
                                      )
                                ), 0),
                                0
                            ) AS saldo_cuota
                        FROM nomina_prestamos_cuotas c
                        INNER JOIN nomina_prestamos p
                            ON p.id = c.prestamo_id
                        WHERE c.id = ?
                          AND c.prestamo_id = ?
                          AND p.empleado_id = ?
                        LIMIT 1
                        FOR UPDATE
                    `, [
                        cuota.cuota_id,
                        cuota.prestamo_id,
                        empleado_id
                    ]);

                    if (
                        !cuotasDB.length ||
                        cuotasDB[0].estado_prestamo !== 'ACTIVO' ||
                        !['PENDIENTE', 'VENCIDA'].includes(
                            cuotasDB[0].estado_cuota
                        )
                    ) {
                        throw crearErrorLiquidacion(
                            400,
                            'Una de las cuotas seleccionadas ya no está disponible.'
                        );
                    }

                    const saldoCuota = Number(cuotasDB[0].saldo_cuota);
                    const saldoPrestamo = Number(cuotasDB[0].saldo_pendiente);
                    const valorAplicado = Number(cuota.valor_aplicado);

                    if (
                        valorAplicado > saldoCuota ||
                        valorAplicado > saldoPrestamo
                    ) {
                        throw crearErrorLiquidacion(
                            400,
                            'El descuento supera el saldo pendiente de una cuota o préstamo.'
                        );
                    }
                }

                // Saldo total de los préstamos activos del empleado.
                const [saldos] = await conexion.execute(`
                    SELECT COALESCE(SUM(saldo_pendiente), 0) AS saldo_inicial
                    FROM nomina_prestamos
                    WHERE empleado_id = ?
                      AND estado = 'ACTIVO'
                `, [empleado_id]);

                const saldoInicial = Number(saldos[0].saldo_inicial);
                const saldoFinal = saldoInicial - descuentoPrestamos;

                // Determinar la quincena según la fecha de inicio.
                const diaInicio = Number(periodo.inicio.substring(8, 10));
                const tipoPeriodo = diaInicio <= 15
                    ? 'QUINCENA_1'
                    : 'QUINCENA_2';

                // Crear cabecera del descuento.
                const [resultadoDescuento] = await conexion.execute(`
                    INSERT INTO nomina_descuentos_prestamos (
                        empleado_id,
                        fecha_descuento,
                        tipo_periodo,
                        saldo_inicial,
                        valor_descuento,
                        saldo_final,
                        observacion,
                        usuario_id,
                        fecha_registro
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
                `, [
                    empleado_id,
                    fecha_pago,
                    tipoPeriodo,
                    saldoInicial,
                    descuentoPrestamos,
                    saldoFinal,
                    'Descuento aplicado desde liquidación de nómina',
                    usuarioId
                ]);

                descuentoPrestamoId = resultadoDescuento.insertId;

                // Registrar cada cuota descontada.
                
const resumenPrestamos = new Map();

for (let i = 0; i < detalleDescuentosPrestamos.length; i++) {
    const cuota = detalleDescuentosPrestamos[i];

    const [cuotasDB] = await conexion.execute(`
        SELECT
            c.id AS cuota_id,
            c.prestamo_id,
            c.valor_cuota,
            c.valor_capital,
            c.valor_interes,
            c.estado,
            c.fecha_pago,
            p.saldo_pendiente,
            p.estado AS estado_prestamo
        FROM nomina_prestamos_cuotas c
        INNER JOIN nomina_prestamos p
            ON p.id = c.prestamo_id
        WHERE c.id = ?
          AND c.prestamo_id = ?
          AND p.empleado_id = ?
        LIMIT 1
        FOR UPDATE
    `, [cuota.cuota_id, cuota.prestamo_id, empleado_id]);

    if (!cuotasDB.length) {
        throw crearErrorLiquidacion(
            400,
            'No se encontró una de las cuotas seleccionadas.'
        );
    }

    const c = cuotasDB[0];
    const valorAplicado = Number(cuota.valor_aplicado);

    if (!Number.isFinite(valorAplicado) || valorAplicado <= 0) {
        throw crearErrorLiquidacion(
            400,
            'El valor aplicado a una cuota no es válido.'
        );
    }

    if (
        c.estado_prestamo !== 'ACTIVO' ||
        !['PENDIENTE', 'VENCIDA'].includes(c.estado_cuota)
    ) {
        throw crearErrorLiquidacion(
            400,
            'Una de las cuotas seleccionadas ya no está disponible.'
        );
    }

    const [movimientos] = await conexion.execute(`
        SELECT
            COALESCE(SUM(valor), 0) AS total_pagado,
            COALESCE(SUM(valor_capital), 0) AS capital_pagado,
            COALESCE(SUM(valor_interes), 0) AS interes_pagado
        FROM nomina_prestamos_movimientos
        WHERE cuota_id = ?
          AND tipo_movimiento IN (
              'PAGO_CUOTA',
              'ABONO_EXTRAORDINARIO',
              'DESCUENTO_NOMINA'
          )
    `, [cuota.cuota_id]);

    const saldoCuota =
        Number(c.valor_cuota) -
        Number(movimientos[0].total_pagado);

    const interesPendiente = Math.max(
        0,
        Number(c.valor_interes) -
        Number(movimientos[0].interes_pagado)
    );

    const capitalPendiente = Math.max(
        0,
        Number(c.valor_capital) -
        Number(movimientos[0].capital_pagado)
    );

    if (valorAplicado > saldoCuota + 0.01) {
        throw crearErrorLiquidacion(
            400,
            'El descuento supera el saldo pendiente de una cuota.'
        );
    }

    // Aplicar primero a intereses y luego a capital.
    const interesAplicado = Math.min(
        valorAplicado,
        interesPendiente
    );

    const capitalAplicado = Number(
        (valorAplicado - interesAplicado).toFixed(2)
    );

    // Agrupar los descuentos por préstamo.
    if (!resumenPrestamos.has(Number(c.prestamo_id))) {
        resumenPrestamos.set(Number(c.prestamo_id), {
            saldoAnterior: Number(c.saldo_pendiente),
            capitalAplicado: 0
        });
    }

    const resumen = resumenPrestamos.get(Number(c.prestamo_id));

    resumen.capitalAplicado = Number(
        (resumen.capitalAplicado + capitalAplicado).toFixed(2)
    );

    if (resumen.capitalAplicado > resumen.saldoAnterior + 0.01) {
        throw crearErrorLiquidacion(
            400,
            'El descuento supera el capital pendiente del préstamo.'
        );
    }

    // Registrar movimiento.
    await conexion.execute(`
        INSERT INTO nomina_prestamos_movimientos (
            prestamo_id,
            cuota_id,
            liquidacion_id,
            tipo_movimiento,
            fecha_movimiento,
            valor,
            valor_capital,
            valor_interes,
            medio_pago,
            observacion,
            usuario_id
        ) VALUES (
            ?, ?, ?, 'DESCUENTO_NOMINA',
            ?, ?, ?, ?, 'NOMINA', ?, ?
        )
    `, [
        c.prestamo_id,
        c.cuota_id,
        liquidacionId,
        fecha_pago,
        valorAplicado,
        capitalAplicado,
        interesAplicado,
        'Descuento por nómina',
        usuarioId
    ]);

    const saldoCuotaNuevo = Math.max(
        0,
        Number((saldoCuota - valorAplicado).toFixed(2))
    );

    const nuevoEstado = saldoCuotaNuevo <= 0.01
        ? 'PAGADA'
        : c.estado;

    await conexion.execute(`
        UPDATE nomina_prestamos_cuotas
        SET estado = ?,
            fecha_pago = CASE
                WHEN ? = 'PAGADA' THEN ?
                ELSE fecha_pago
            END
        WHERE id = ?
    `, [
        nuevoEstado,
        nuevoEstado,
        fecha_pago,
        c.cuota_id
    ]);
}

// Actualizar cada préstamo una sola vez.
let ordenAplicacion = 1;
let capitalTotalAplicado = 0;

for (const [prestamoId, resumen] of resumenPrestamos) {
    const saldoNuevo = Math.max(
        0,
        Number(
            (resumen.saldoAnterior - resumen.capitalAplicado).toFixed(2)
        )
    );

    capitalTotalAplicado += resumen.capitalAplicado;

    await conexion.execute(`
        UPDATE nomina_prestamos
        SET saldo_pendiente = ?,
            estado = ?,
            fecha_finalizacion = ?
        WHERE id = ?
          AND empleado_id = ?
    `, [
        saldoNuevo,
        saldoNuevo <= 0.01 ? 'PAGADO' : 'ACTIVO',
        saldoNuevo <= 0.01 ? fecha_pago : null,
        prestamoId,
        empleado_id
    ]);

    await conexion.execute(`
        INSERT INTO nomina_descuentos_prestamos_detalle (
            descuento_id,
            prestamo_id,
            orden_aplicacion,
            saldo_anterior,
            valor_aplicado,
            saldo_nuevo,
            fecha_registro
        ) VALUES (?, ?, ?, ?, ?, ?, NOW())
    `, [
        descuentoPrestamoId,
        prestamoId,
        ordenAplicacion++,
        resumen.saldoAnterior,
        resumen.capitalAplicado,
        saldoNuevo
    ]);
}

// El saldo final del registro corresponde al capital pendiente.
const saldoFinalPrestamos = Math.max(
    0,
    Number((saldoInicial - capitalTotalAplicado).toFixed(2))
);

await conexion.execute(`
    UPDATE nomina_descuentos_prestamos
    SET saldo_final = ?
    WHERE id = ?
`, [
    saldoFinalPrestamos,
    descuentoPrestamoId
]);
}


            // -----------------------------------------
            // REGISTRAR PAGO
            // -----------------------------------------

            await conexion.execute(`
                INSERT INTO nomina_pagos (
    liquidacion_id,
    descuento_prestamo_id,
    fecha_pago,
    medio_pago,
    referencia,
    valor_pagado,
    observacion,
    usuario_id
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                liquidacionId,
                descuentoPrestamoId,
                fecha_pago,
                medio_pago,
                referencia || null,
                netoPagarFinal,
                observacion || null,
                usuarioId
            ]);

            // -----------------------------------------
            // CONFIRMAR TRANSACCIÓN
            // -----------------------------------------

            await conexion.commit();

            return res.status(201).json({
    ok: true,
    mensaje: 'La liquidación y el pago se registraron correctamente.',
    liquidacion_id: liquidacionId,
    referencia: referencia,
    fecha_pago: fecha_pago,
    medio_pago: medio_pago,
    estado: 'PAGADA',
    valor_pagado: netoPagarFinal
});

        } catch (error) {

            if (conexion) {
                await conexion.rollback();
            }

            console.error(
                'ERROR REGISTRANDO LIQUIDACIÓN Y PAGO:',
                error
            );

            return res.status(error.status || 500).json({
                ok: false,
                mensaje: error.esErrorLiquidacion
                    ? error.message
                    : 'No fue posible registrar la liquidación y el pago.'
            });

        } finally {
            if (conexion) {
                conexion.release();
            }
        }
    }
);


module.exports = router;