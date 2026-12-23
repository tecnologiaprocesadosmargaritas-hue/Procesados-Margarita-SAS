'use strict';

const { ErrorValidacion } = require('./validaciones');

const MENSAJES = Object.freeze({
    400: 'La solicitud contiene datos inválidos.',
    401: 'Inicia sesión para continuar.',
    403: 'No tienes permiso para realizar esta operación.',
    404: 'El registro solicitado no existe.',
    409: 'La operación presenta un conflicto con los datos existentes.',
    413: 'El archivo o la solicitud supera el tamaño permitido.',
    415: 'Formato de archivo no permitido.',
    422: 'No se cumplen las condiciones de la operación.',
    429: 'Demasiadas solicitudes. Intenta nuevamente más tarde.',
    500: 'No fue posible completar la operación.',
    503: 'Servicio temporalmente no disponible.'
});

const MENSAJE_COMMIT_INCIERTO = 'No fue posible confirmar el resultado de la operación. Consulta su estado antes de volver a intentarla.';

function estadoValido(status) {
    return Number.isInteger(status) && Object.hasOwn(MENSAJES, status);
}

function mensajePublico(status, mensaje) {
    return status < 500 && typeof mensaje === 'string' && mensaje.trim()
        ? mensaje
        : MENSAJES[status];
}

function codigoValido(codigo) {
    return typeof codigo === 'string' && /^[A-Z0-9_]{1,64}$/.test(codigo);
}

class ErrorComercial extends Error {
    constructor(status, mensaje, codigo = 'ERROR_COMERCIAL') {
        if (!estadoValido(status)) throw new TypeError('Estado HTTP no admitido');
        super(mensajePublico(status, mensaje));
        this.name = 'ErrorComercial';
        this.status = status;
        this.statusCode = status;
        this.code = codigoValido(codigo) ? codigo : 'ERROR_COMERCIAL';
    }
}

function exito(res, datos = null, mensaje = 'Operación realizada correctamente.', status = 200) {
    if (![200, 201, 202].includes(status)) throw new TypeError('Estado de éxito inválido');
    return res.set('Cache-Control', 'no-store').status(status).json({
        ok: true, success: true, mensaje, message: mensaje, datos
    });
}

function creado(res, datos, mensaje = 'Registro creado correctamente.') {
    return exito(res, datos, mensaje, 201);
}

function paginado(res, registros, total, pagina, limite) {
    if (!Array.isArray(registros) || ![total, pagina, limite].every(Number.isSafeInteger) || total < 0 || pagina < 1 || limite < 1) {
        throw new TypeError('Paginación inválida');
    }
    return exito(res, { registros, paginacion: { total, pagina, limite, paginas: Math.ceil(total / limite) } });
}

function fallo(res, status, mensaje, codigo = 'ERROR_COMERCIAL', campo) {
    if (!estadoValido(status)) status = 500;
    const texto = mensajePublico(status, mensaje);
    const cuerpo = { ok: false, success: false, mensaje: texto, message: texto,
        codigo: status >= 500 ? 'ERROR_SERVIDOR' : (codigoValido(codigo) ? codigo : 'ERROR_COMERCIAL') };
    if (status === 400 && typeof campo === 'string') cuerpo.campo = campo;
    return res.set('Cache-Control', 'no-store').status(status).json(cuerpo);
}

function manejarError(error, req, res, next) {
    if (res.headersSent || res.writableEnded) return next(error);
    // Un COMMIT incierto no implica que la operación haya fallado.
    // Evitar 5xx genéricos que puedan provocar reintentos automáticos del cliente.
    if (error?.code === 'COMERCIAL_COMMIT_INCIERTO') {
        console.error('[Gestion Comercial]', {
            codigo: 'COMERCIAL_COMMIT_INCIERTO',
            modulo: req?.comercial?.moduloId ?? null
        });
        return fallo(res, 409, MENSAJE_COMMIT_INCIERTO, 'COMERCIAL_COMMIT_INCIERTO');
    }
    if (error instanceof ErrorValidacion) return fallo(res, 400, error.message, 'VALIDACION', error.campo);
    if (error instanceof ErrorComercial) return fallo(res, error.status, error.message, error.code);
    switch (error?.code) {
        case 'ER_DUP_ENTRY': return fallo(res, 409, 'Ya existe un registro con esos datos.', 'DUPLICADO');
        case 'ER_ROW_IS_REFERENCED_2': return fallo(res, 409, 'El registro está relacionado con otros datos.', 'REGISTRO_RELACIONADO');
        case 'ER_NO_REFERENCED_ROW_2': return fallo(res, 409, 'Uno de los registros relacionados ya no existe.', 'REFERENCIA_INVALIDA');
        case 'ER_LOCK_DEADLOCK':
        case 'ER_LOCK_WAIT_TIMEOUT': return fallo(res, 409, 'Existe otra operación en curso. Consulta el estado antes de volver a intentar.', 'CONFLICTO_CONCURRENCIA');
        case 'LIMIT_FILE_SIZE': return fallo(res, 413, null, 'ARCHIVO_GRANDE');
        case 'LIMIT_UNEXPECTED_FILE': return fallo(res, 400, 'Campo de archivo no permitido.', 'ARCHIVO_INVALIDO');
        case 'LIMIT_FIELD_VALUE':
        case 'LIMIT_FIELD_COUNT':
        case 'LIMIT_FILE_COUNT':
        case 'LIMIT_PART_COUNT': return fallo(res, 413, null, 'SOLICITUD_GRANDE');
        case 'LIMIT_FIELD_KEY': return fallo(res, 400, 'Nombre de campo inválido.', 'ARCHIVO_INVALIDO');
    }
    if (error?.type === 'entity.parse.failed') return fallo(res, 400, 'JSON inválido.', 'JSON_INVALIDO');
    if (error?.type === 'entity.too.large') return fallo(res, 413, null, 'SOLICITUD_GRANDE');
    if (error?.type === 'charset.unsupported' || error?.type === 'encoding.unsupported') {
        return fallo(res, 415, 'Codificación de la solicitud no permitida.', 'FORMATO_INVALIDO');
    }
    if (error?.type === 'request.aborted' || error?.type === 'request.size.invalid') {
        return fallo(res, 400, 'Solicitud incompleta o inválida.', 'SOLICITUD_INVALIDA');
    }
    // No registrar cuerpos, consultas, parámetros, credenciales ni mensajes SQL.
    const codigo = codigoValido(error?.code) ? error.code : 'ERROR_INTERNO';
    console.error('[Gestion Comercial]', { codigo, modulo: req?.comercial?.moduloId ?? null });
    return fallo(res, 500);
}

function asincrono(fn) {
    if (typeof fn !== 'function') throw new TypeError('Se requiere una función');
    return function ejecutar(req, res, next) {
        return Promise.resolve().then(() => fn(req, res, next)).catch(next);
    };
}

module.exports = { ErrorComercial, exito, creado, paginado, fallo, manejarError, asincrono };