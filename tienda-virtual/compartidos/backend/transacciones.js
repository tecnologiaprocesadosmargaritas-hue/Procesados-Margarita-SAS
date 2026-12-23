'use strict';

// Gestión Comercial: transacciones compartidas para mysql2/promise.
const { setTimeout: esperar } = require('node:timers/promises');

function obtenerPool(origen) {
    const pool = typeof origen?.get === 'function' ? origen.get('db') : origen;
    if (!pool || typeof pool.getConnection !== 'function') {
        throw new TypeError('Se requiere un pool MySQL compatible con promesas.');
    }
    return pool;
}

function esReintentable(error) {
    return ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error?.code);
}

// Los fallos de limpieza no deben ocultar el error original ni un COMMIT exitoso.
function descartarConexion(conexion) {
    try {
        conexion.destroy();
    } catch (error) {
        console.error('[Comercial] Falló descarte de conexión:', error?.code || error?.name || 'ERROR_DESCONOCIDO');
    }
}

/**
 * Ejecuta trabajo exclusivamente transaccional en una conexión dedicada.
 * No enviar correos, subir archivos ni responder HTTP dentro del callback.
 * No ejecutar DDL ni controlar COMMIT/ROLLBACK desde el callback.
 * Los reintentos son optativos y requieren trabajo repetible.
 */
async function conTransaccion(origen, trabajo, opciones = {}) {
    const pool = obtenerPool(origen);
    if (typeof trabajo !== 'function') throw new TypeError('Trabajo inválido.');
    const reintentos = opciones.reintentos ?? 0;
    if (!Number.isInteger(reintentos) || reintentos < 0 || reintentos > 3) {
        throw new RangeError('Reintentos fuera de rango (0 a 3).');
    }

    for (let intento = 0; ; intento++) {
        const conexion = await pool.getConnection();
        let iniciada = false;
        let confirmando = false;
        let descartada = false;
        let repetir = false;

        try {
            await conexion.beginTransaction();
            iniciada = true;
            const resultado = await trabajo(conexion);
            confirmando = true;
            await conexion.commit();
            iniciada = false;
            return resultado;
        } catch (error) {
            let revertida = false;
            if (iniciada && !confirmando) {
                try {
                    await conexion.rollback();
                    revertida = true;
                } catch (errorRollback) {
                    console.error('[Comercial] Falló rollback:', errorRollback?.code || errorRollback?.name || 'ERROR_DESCONOCIDO');
                }
            }

            // Un COMMIT fallido puede haber sido aplicado: jamás repetirlo automáticamente.
            // Si BEGIN o ROLLBACK fallan, tampoco se conoce con certeza el estado de la conexión.
            if (confirmando || !revertida || error?.fatal) {
                descartada = true;
                descartarConexion(conexion);
            }
            if (confirmando) {
                const incierto = new Error('No se pudo confirmar el resultado de la transacción.', { cause: error });
                incierto.code = 'COMERCIAL_COMMIT_INCIERTO';
                throw incierto;
            }
            repetir = revertida && !descartada && esReintentable(error) && intento < reintentos;
            if (!repetir) throw error;
        } finally {
            if (!descartada) {
                try {
                    conexion.release();
                } catch (errorRelease) {
                    console.error('[Comercial] Falló liberación de conexión:', errorRelease?.code || errorRelease?.name || 'ERROR_DESCONOCIDO');
                    descartarConexion(conexion);
                }
            }
        }
        await esperar(50 * (intento + 1) + Math.floor(Math.random() * 50));
    }
}

module.exports = { obtenerPool, conTransaccion, esReintentable };