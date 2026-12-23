'use strict';

// Cliente compartido de Gestión Comercial.
// Cargar antes del JS de cada módulo.
(() => {
    const BASE = '/api/tienda/admin/';
    const MAX_DESCARGA = 64 * 1024 * 1024;

    const MODULOS = Object.freeze([
        'panel',
        'catalogo',
        'ventas',
        'inventarios',
        'clientes',
        'servicio-cliente',
        'administracion'
    ]);

    class ErrorAPI extends Error {
        constructor(mensaje, status = 0, codigo = 'ERROR_API', campo = null) {
            super(mensaje);
            this.name = 'ErrorAPI';
            this.status = status;
            this.statusCode = status;
            this.statusHTTP = status;
            this.codigo = codigo;
            this.code = codigo;
            this.incierto = false;
            this.campo = campo;
        }
    }

    function construirURL(modulo, ruta = '', consulta = {}) {
        if (!MODULOS.includes(modulo)) throw new TypeError('Módulo inválido');
        if (typeof ruta !== 'string') throw new TypeError('Ruta inválida');

        if (!consulta || typeof consulta !== 'object' || Array.isArray(consulta) ||
            ![Object.prototype, null].includes(Object.getPrototypeOf(consulta))) {
            throw new TypeError('Consulta inválida');
        }

        const segmentos = ruta.replace(/^\//, '').split('/').filter(Boolean);

        if (segmentos.some(s => !/^[a-zA-Z0-9_-]+$/.test(s))) {
            throw new TypeError('Ruta inválida');
        }

        const url = new URL(
            BASE + modulo + (segmentos.length ? '/' + segmentos.join('/') : ''),
            location.origin
        );

        for (const [clave, valor] of Object.entries(consulta)) {
            if (!/^[a-zA-Z0-9_-]{1,80}$/.test(clave) || ['__proto__','constructor','prototype'].includes(clave)) {
                throw new TypeError('Nombre de filtro inválido');
            }
            if (valor === undefined || valor === null || valor === '') continue;

            for (const v of Array.isArray(valor) ? valor : [valor]) {
                if (!['string', 'number', 'boolean'].includes(typeof v) ||
                    (typeof v === 'number' && !Number.isFinite(v))) {
                    throw new TypeError('Filtro inválido');
                }

                url.searchParams.append(clave, String(v));
            }
        }

        return url;
    }

    function mensajeHTTP(status) {
        return ({
            400: 'La solicitud contiene datos inválidos.',
            401: 'Inicia sesión para continuar.',
            403: 'No tienes permiso o debes completar los requisitos de acceso.',
            404: 'Registro o ruta no encontrada.',
            408: 'Tiempo de espera agotado.',
            409: 'Existe un conflicto. Consulta el estado antes de repetir la operación.',
            413: 'Archivo demasiado grande.',
            415: 'Formato de archivo no permitido.',
            422: 'No se cumplen las condiciones de la operación.',
            429: 'Demasiadas solicitudes.',
            503: 'Módulo temporalmente no disponible.'
        })[status] || 'No fue posible completar la solicitud.';
    }

    // No interpretar respuestas incompletas como escrituras confirmadas.
    // status 0 conserva la compatibilidad con los diálogos que bloquean
    // operaciones inciertas hasta que el usuario consulte el estado real.
    function respuestaIncierta(metodo, status, mensaje, codigo) {
        const escritura = metodo !== 'GET';
        const error = new ErrorAPI(
            mensaje + (escritura && !/consulta (?:su|el) estado/i.test(mensaje) ? ' Consulta el estado antes de repetir la operación.' : ''),
            escritura ? 0 : status,
            codigo
        );
        error.statusHTTP = status;
        error.incierto = escritura;
        return error;
    }

    function esJSON(tipo) {
        const mime = tipo.split(';', 1)[0].trim();
        return mime === 'application/json' || /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(mime);
    }

    async function leerArchivo(res, tipo, signal) {
        const longitud = res.headers.get('content-length');
        if (longitud !== null && (!/^\d+$/.test(longitud) || !Number.isSafeInteger(Number(longitud)) ||
            Number(longitud) <= 0 || Number(longitud) > MAX_DESCARGA)) {
            try { await res.body?.cancel(); } catch {}
            throw new ErrorAPI('El tamaño del archivo no es válido o supera 64 MB.', res.status, 'ARCHIVO_INVALIDO');
        }
        // Controlar el tamaño real aunque no exista Content-Length o se use compresión.
        if (!res.body || typeof res.body.getReader !== 'function') {
            throw new ErrorAPI('No se recibió un flujo de archivo válido.', res.status, 'ARCHIVO_INVALIDO');
        }
        const reader = res.body.getReader();
        const partes = [];
        let total = 0, completo = false;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (signal.aborted) throw new Error('Solicitud cancelada');
                if (done) { completo = true; break; }
                total += value.byteLength;
                if (total > MAX_DESCARGA) {
                    throw new ErrorAPI('El archivo supera el límite de 64 MB.', res.status, 'ARCHIVO_GRANDE');
                }
                partes.push(value);
            }
        } finally {
            if (!completo) {
                try { await reader.cancel(); } catch {}
            }
            reader.releaseLock();
        }
        if (!total) throw new ErrorAPI('El archivo recibido está vacío.', res.status, 'ARCHIVO_INVALIDO');
        return new Blob(partes, { type: tipo.split(';', 1)[0].trim() });
    }

    async function solicitar(modulo, ruta = '', opciones = {}) {
        const {
            metodo = 'GET',
            consulta = {},
            datos,
            archivo,
            signal,
            timeout = 30000,
            descarga = false
        } = opciones;

        if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(metodo)) {
            throw new TypeError('Método inválido');
        }

        if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 300000) {
            throw new TypeError('Tiempo de espera inválido');
        }

        if (datos !== undefined && archivo !== undefined) {
            throw new TypeError('Usa JSON o FormData, no ambos');
        }

        if (archivo !== undefined && !(archivo instanceof FormData)) {
            throw new TypeError('Se requiere FormData');
        }

        if (typeof descarga !== 'boolean' || (descarga && metodo !== 'GET')) {
            throw new TypeError('La descarga requiere GET');
        }

        if (metodo === 'GET' && (datos !== undefined || archivo !== undefined)) {
            throw new TypeError('GET no admite cuerpo');
        }

        if (signal != null &&
            (typeof signal.aborted !== 'boolean' ||
             typeof signal.addEventListener !== 'function' ||
             typeof signal.removeEventListener !== 'function')) {
            throw new TypeError('Se requiere una señal de cancelación válida');
        }

        const url = construirURL(modulo, ruta, consulta);

        const headers = new Headers({
            Accept: descarga
                ? 'application/octet-stream, application/pdf, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel, text/csv, application/json'
                : 'application/json'
        });

        let body = archivo;

        if (datos !== undefined) {
            headers.set('Content-Type', 'application/json');
            body = JSON.stringify(datos);
            if (body === undefined) throw new TypeError('Cuerpo JSON inválido');
        }

        const control = new AbortController();
        const cancelar = () => control.abort();

        if (signal?.aborted) cancelar();

        signal?.addEventListener('abort', cancelar, { once: true });

        let vencido = false;

        const reloj = setTimeout(() => {
            vencido = true;
            cancelar();
        }, timeout);

        try {
            if (control.signal.aborted) throw new Error('Solicitud cancelada');

            const res = await fetch(url, {
                method: metodo,
                headers,
                body,
                credentials: 'same-origin',
                cache: 'no-store',
                redirect: 'manual',
                signal: control.signal
            });

            if (
                res.type === 'opaqueredirect' ||
                (res.status >= 300 && res.status < 400)
            ) {
                throw new ErrorAPI(
                    'La sesión o los requisitos de acceso deben verificarse.',
                    401,
                    'ACCESO_REQUERIDO'
                );
            }

            if (control.signal.aborted) throw new Error('Solicitud cancelada');
            const tipo = (res.headers.get('content-type') || '').toLowerCase().trim();

            // El contrato comercial exige confirmación JSON de las escrituras.
            // Una respuesta 204 no confirma qué registro quedó guardado.
            if (res.status === 204 && !descarga) {
                if (metodo === 'GET') return null;
                throw respuestaIncierta(metodo, res.status,
                    'El servidor no confirmó los datos del registro.', 'RESPUESTA_INVALIDA');
            }

            const json = esJSON(tipo);

            let respuesta;

            if (json) {
                try {
                    respuesta = await res.json();
                } catch (e) {
                    if (control.signal.aborted) throw e;

                    // Si HTTP ya informa un error, conservar su estado aunque
                    // el cuerpo no pueda leerse. No perder avisos 401/403.
                    if (res.ok) {
                        throw respuestaIncierta(
                            metodo, res.status, 'Respuesta JSON inválida.', 'RESPUESTA_INVALIDA'
                        );
                    }
                }
            }

            if (control.signal.aborted) throw new Error('Solicitud cancelada');

            if (
                !res.ok ||
                respuesta?.ok === false ||
                respuesta?.success === false
            ) {
                const mensaje = res.status >= 500
                    ? mensajeHTTP(res.status)
                    : (
                        respuesta?.mensaje ||
                        respuesta?.message ||
                        mensajeHTTP(res.status)
                    );

                const texto = typeof mensaje === 'string' ? mensaje : mensajeHTTP(res.status);
                const codigo = typeof respuesta?.codigo === 'string' && /^[A-Z0-9_]{1,64}$/.test(respuesta.codigo)
                    ? respuesta.codigo : 'ERROR_HTTP';
                const campo = typeof respuesta?.campo === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(respuesta.campo) ? respuesta.campo : null;

                if (res.ok || (metodo !== 'GET' && ![401,403].includes(res.status) && (res.status === 408 || codigo === 'COMERCIAL_COMMIT_INCIERTO' || codigo === 'COMMIT_INCIERTO'))) {
                    throw respuestaIncierta(metodo, res.status, texto, codigo);
                }

                const aviso = metodo !== 'GET' && res.status >= 500
                    ? ' Consulta el estado antes de repetir la operación.' : '';
                const fallo = new ErrorAPI(texto + aviso, res.status, codigo, campo);
                fallo.incierto = metodo !== 'GET' && res.status >= 500;
                throw fallo;
            }

            if (descarga) {
                if (
                    json || res.status !== 200 ||
                    !/^(application\/(pdf|octet-stream|vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel)|text\/csv)$/.test(tipo.split(';', 1)[0].trim())
                ) {
                    throw new ErrorAPI(
                        'El servidor no devolvió un archivo permitido.',
                        res.status,
                        'ARCHIVO_INVALIDO'
                    );
                }

                const disposicion = res.headers.get('content-disposition') || '';
                if (!/^attachment(?:;|$)/i.test(disposicion.trim())) {
                    try { await res.body?.cancel(); } catch {}
                    throw new ErrorAPI('El servidor no confirmó una descarga de archivo.', res.status, 'ARCHIVO_INVALIDO');
                }
                const blob = await leerArchivo(res, tipo, control.signal);
                if (control.signal.aborted) throw new Error('Solicitud cancelada');
                return { blob, disposicion };
            }

            if (res.status === 206 || !json || !respuesta || typeof respuesta !== 'object' ||
                Array.isArray(respuesta) ||
                (metodo !== 'GET' && !Object.hasOwn(respuesta, 'datos')) ||
                (respuesta.ok !== true && respuesta.success !== true)) {
                throw respuestaIncierta(
                    metodo, res.status, 'Respuesta inesperada del servidor.', 'RESPUESTA_INVALIDA'
                );
            }

            return respuesta;

        } catch (error) {
            let fallo = error;

            if (!(error instanceof ErrorAPI)) {
                const aviso = metodo === 'GET'
                    ? ''
                    : ' Consulta el estado antes de repetir la operación.';

                fallo = new ErrorAPI(
                    (
                        vencido
                            ? 'Tiempo de espera agotado.'
                            : control.signal.aborted
                                ? 'Solicitud interrumpida.'
                                : 'No fue posible conectar con el servidor.'
                    ) + aviso,
                    0,
                    vencido
                        ? 'TIMEOUT'
                        : control.signal.aborted
                            ? 'CANCELADA'
                            : 'CONEXION'
                );
                fallo.incierto = metodo !== 'GET';
            }

            const confirmacionRechazada = modulo === 'catalogo' && metodo === 'DELETE' &&
                fallo.status === 403 && fallo.codigo === 'CONTRASENA_INCORRECTA';
            if (!confirmacionRechazada && (fallo.status === 401 || fallo.status === 403)) {
                window.dispatchEvent(
                    new CustomEvent('comercial:acceso', {
                        detail: {
                            status: fallo.status,
                            codigo: fallo.codigo
                        }
                    })
                );
            }

            throw fallo;

        } finally {
            clearTimeout(reloj);
            signal?.removeEventListener('abort', cancelar);
        }
    }

    async function descargar(
        modulo,
        ruta,
        consulta = {},
        nombre = 'reporte.xlsx',
        opciones = {}
    ) {
        const { blob } = await solicitar(modulo, ruta, {
            ...opciones,
            metodo: 'GET',
            consulta,
            descarga: true
        });

        const seguro = String(nombre)
            .replace(/[^a-zA-Z0-9_.-]/g, '_')
            .slice(0, 150)
            .replace(/^\.+/, '') || 'reporte';

        const url = URL.createObjectURL(blob);
        const enlace = document.createElement('a');

        enlace.href = url;
        enlace.download = seguro;

        try {
            document.body.appendChild(enlace);
            enlace.click();
        } finally {
            enlace.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
    }

    window.ComercialAPI = Object.freeze({
        ErrorAPI,
        solicitar,
        descargar,

        get: (m, r = '', consulta = {}, o = {}) =>
            solicitar(m, r, {
                ...o,
                metodo: 'GET',
                consulta
            }),

        post: (m, r, datos, o = {}) =>
            solicitar(m, r, {
                ...o,
                metodo: 'POST',
                datos
            }),

        put: (m, r, datos, o = {}) =>
            solicitar(m, r, {
                ...o,
                metodo: 'PUT',
                datos
            }),

        patch: (m, r, datos, o = {}) =>
            solicitar(m, r, {
                ...o,
                metodo: 'PATCH',
                datos
            }),

        eliminar: (m, r, datos, o = {}) =>
            solicitar(m, r, {
                ...o,
                metodo: 'DELETE',
                datos
            }),

        subir: (m, r, archivo, o = {}) =>
            solicitar(m, r, {
                ...o,
                metodo: 'POST',
                archivo,
                timeout: o.timeout ?? 120000
            })
    });
})();