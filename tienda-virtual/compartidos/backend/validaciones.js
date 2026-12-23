'use strict';

// Validaciones compartidas. No realizan consultas ni modifican datos.
class ErrorValidacion extends Error {
    constructor(campo, mensaje) {
        super(mensaje);
        this.name = 'ErrorValidacion';
        this.status = 400;
        this.statusCode = 400;
        this.code = 'VALIDACION';
        this.campo = campo;
    }
}
const fallar = (campo, mensaje) => { throw new ErrorValidacion(campo, mensaje); };
const ausente = v => v === undefined || v === null || v === '';

function objeto(valor, campo = 'datos') {
    if (!valor || typeof valor !== 'object' || Array.isArray(valor) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(valor))) {
        fallar(campo, `${campo} debe ser un objeto.`);
    }
    return valor;
}
function camposPermitidos(valor, permitidos, campo = 'datos') {
    objeto(valor, campo);
    for (const clave of Object.keys(valor)) {
        if (['__proto__', 'constructor', 'prototype'].includes(clave) || !permitidos.includes(clave)) {
            fallar(campo, 'Se recibió un campo no permitido.');
        }
    }
    return valor;
}
function texto(valor, campo, { min = 1, max = 255, opcional = false, multilinea = false } = {}) {
    if (opcional && ausente(valor)) return null;
    if (typeof valor !== 'string') fallar(campo, `${campo} debe ser texto.`);
    const limpio = valor.trim();
    if (opcional && !limpio) return null;
    const controles = multilinea ? /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/ : /[\x00-\x1F\x7F]/;
    if (controles.test(limpio) || [...limpio].length < min || [...limpio].length > max) {
        fallar(campo, `${campo} debe contener entre ${min} y ${max} caracteres válidos.`);
    }
    return limpio;
}
function entero(valor, campo, { min = 0, max = Number.MAX_SAFE_INTEGER, opcional = false } = {}) {
    if (opcional && ausente(valor)) return null;
    if (typeof valor !== 'number' && (typeof valor !== 'string' || !/^-?\d+$/.test(valor))) {
        fallar(campo, `${campo} debe ser un entero.`);
    }
    const n = Number(valor);
    if (!Number.isSafeInteger(n) || n < min || n > max) fallar(campo, `${campo} está fuera del rango permitido.`);
    return n;
}
function id(valor, campo = 'id', opcional = false) {
    return entero(valor, campo, { min: 1, max: 2147483647, opcional });
}
function booleano(valor, campo, { opcional = false } = {}) {
    if (opcional && ausente(valor)) return null;
    if ([true, 1, '1', 'true'].includes(valor)) return true;
    if ([false, 0, '0', 'false'].includes(valor)) return false;
    fallar(campo, `${campo} debe ser verdadero o falso.`);
}
function opcion(valor, campo, opciones, { opcional = false } = {}) {
    if (opcional && ausente(valor)) return null;
    if (!opciones.includes(valor)) fallar(campo, `${campo} contiene una opción inválida.`);
    return valor;
}
// Devuelve una cadena decimal exacta para MySQL, sin redondear ni usar flotantes.
function decimal(valor, campo, { precision = 15, escala = 2, positivo = false, opcional = false } = {}) {
    if (opcional && ausente(valor)) return null;
    if (!Number.isInteger(precision) || !Number.isInteger(escala) || escala < 0 || precision <= escala || precision > 65) throw new TypeError('Configuración decimal inválida');
    if (typeof valor === 'number' && (!Number.isSafeInteger(valor) || valor < 0)) fallar(campo, `${campo} debe enviarse como texto decimal exacto.`);
    if (typeof valor !== 'string' && typeof valor !== 'number') fallar(campo, `${campo} debe ser decimal.`);
    const s = String(valor);
    if (!/^\d+(?:\.\d+)?$/.test(s)) fallar(campo, `${campo} debe ser un decimal no negativo, sin separadores de miles.`);
    const [parte, fraccion = ''] = s.split('.');
    const base = parte.replace(/^0+(?=\d)/, '');
    if (base.length > precision - escala || fraccion.length > escala) fallar(campo, `${campo} excede la precisión permitida.`);
    const f = fraccion.padEnd(escala, '0');
    if (positivo && BigInt(base + f) === 0n) fallar(campo, `${campo} debe ser mayor que cero.`);
    return escala ? `${base}.${f}` : base;
}
const precio = (v, campo = 'precio', opciones = {}) => decimal(v, campo, { ...opciones, precision: 15, escala: 2 });
const cantidad = (v, campo = 'cantidad', opciones = {}) => decimal(v, campo, { positivo: true, ...opciones, precision: 15, escala: 3 });
function porcentaje(v, campo = 'porcentaje', opciones = {}) {
    const n = decimal(v, campo, { ...opciones, precision: 5, escala: 2 });
    if (n !== null && BigInt(n.replace('.', '')) > 10000n) fallar(campo, `${campo} no puede superar 100.`);
    return n;
}
function fecha(valor, campo = 'fecha', { opcional = false } = {}) {
    if (opcional && ausente(valor)) return null;
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor) || Number(valor.slice(0,4)) < 1000) fallar(campo, `${campo} debe tener formato AAAA-MM-DD.`);
    const d = new Date(`${valor}T00:00:00Z`);
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10) !== valor) fallar(campo, `${campo} no es una fecha válida.`);
    return valor;
}
function rangoFechas(inicio, fin) {
    const desde = fecha(inicio, 'fecha_inicio', { opcional: true });
    const hasta = fecha(fin, 'fecha_fin', { opcional: true });
    if (desde && hasta && desde > hasta) fallar('fecha_fin', 'La fecha final no puede ser anterior a la inicial.');
    return { desde, hasta };
}
function correo(valor, campo = 'correo', opciones = {}) {
    const s = texto(valor, campo, { ...opciones, max: 254 });
    if (s === null) return null;
    if (!/^[^\s@<>(),;:\\"\[\]]+@[^\s@<>(),;:\\"\[\]]+\.[^\s@<>(),;:\\"\[\]]+$/.test(s)) fallar(campo, 'Correo electrónico inválido.');
    const [local, dominio] = s.split('@');
    if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
        dominio.split('.').some(etiqueta => !etiqueta || etiqueta.startsWith('-') ||
            etiqueta.endsWith('-') || /[^\p{L}\p{N}\p{M}-]/u.test(etiqueta) || etiqueta.length > 63)) {
        fallar(campo, 'Correo electrónico inválido.');
    }
    return s.toLowerCase();
}
function uuid(valor, campo = 'idempotencia') {
    if (typeof valor !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(valor)) fallar(campo, `${campo} debe ser un UUID v4.`);
    return valor.toLowerCase();
}
function paginacion(datos = {}, { max = 100, defecto = 25 } = {}) {
    objeto(datos);
    const pagina = entero(datos.pagina ?? 1, 'pagina', { min: 1, max: 100000 });
    const limite = entero(datos.limite ?? defecto, 'limite', { min: 1, max });
    return { pagina, limite, offset: (pagina - 1) * limite };
}
const codigo = (v, campo = 'codigo', opciones = {}) => texto(v, campo, { ...opciones, max: 80 });
const nombre = (v, campo = 'nombre', opciones = {}) => texto(v, campo, { ...opciones, max: 150 });
module.exports = { ErrorValidacion, fallar, objeto, camposPermitidos, texto, entero, id, booleano, opcion, decimal, precio, cantidad, porcentaje, fecha, rangoFechas, correo, uuid, paginacion, codigo, nombre };
