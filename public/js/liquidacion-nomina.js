document.addEventListener('DOMContentLoaded', () => {

    console.log('Liquidación de Nómina inicializada');

    const fechaInicio = document.getElementById('fechaInicio');
    const fechaFin = document.getElementById('fechaFin');

    const listaTramos = document.getElementById('listaTramosEtapa');
    const btnAgregarTramo = document.getElementById('btnAgregarTramo');

    const totalDiasEtapa = document.getElementById('totalDiasEtapa');
    const mensajeEtapas = document.getElementById('mensajeEtapas');

    const seccionEtapas = document.getElementById('seccionEtapasSena');
    const modoEtapaSena = document.getElementById('modoEtapaSena');
const etapaUnicaSena = document.getElementById('etapaUnicaSena');

const contenedorEtapaUnica = document.getElementById('contenedorEtapaUnica');
const contenedorTramosEtapa = document.getElementById('contenedorTramosEtapa');

    let tramos = [];
    let siguienteId = 1;

    // ==========================================
// CONTROL DE VERSIONES DE CONSULTAS
// ==========================================

let revisionValores = 0;

function invalidarValores() {
    revisionValores++;
}

    // ==========================================
// PRÉSTAMOS DEL COLABORADOR
// ==========================================

let prestamosEmpleado = [];
let saldoTotalPrestamos = 0;
let descuentoPrestamos = 0;
let distribucionPrestamos = [];

    const formatoMoneda = valor =>
        new Intl.NumberFormat('es-CO', {
            style: 'currency',
            currency: 'COP',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        }).format(valor);


    // ==========================================
    // CONFIGURAR QUINCENAS
    // ==========================================

    function establecerQuincena(tipo) {

        const hoy = new Date();
        const anio = hoy.getFullYear();
        const mes = hoy.getMonth();

        let inicio;
        let fin;

        if (tipo === 1) {

            inicio = new Date(anio, mes, 1);
            fin = new Date(anio, mes, 15);

        } else {

            inicio = new Date(anio, mes, 16);
            fin = new Date(anio, mes + 1, 0);

        }

        fechaInicio.value = convertirFecha(inicio);
        fechaFin.value = convertirFecha(fin);

        actualizarPeriodo();

    }

    function convertirFecha(fecha) {

        const anio = fecha.getFullYear();
        const mes = String(fecha.getMonth() + 1).padStart(2, '0');
        const dia = String(fecha.getDate()).padStart(2, '0');

        return `${anio}-${mes}-${dia}`;

    }

 async function actualizarPeriodo() {
        invalidarValores();
        consultaActual++;
        await cargarSalario();

        if (!fechaInicio.value || !fechaFin.value) return;

        if (fechaInicio.value > fechaFin.value) {
            alert('La fecha inicial no puede ser posterior a la fecha final.');
            return;
        }

        const dias = obtenerDiasPeriodo();

        document.getElementById('resumenPeriodo').textContent =
            `${fechaInicio.value} al ${fechaFin.value}`;

        totalDiasEtapa.textContent = `0 / ${dias} días`;

        if (!seccionEtapas.hidden) {

    if (modoEtapaSena.value === 'unica') {

        sincronizarModoEtapaSena();

    } else if (tramos.length > 0) {

        renderizarTramos();

    }

}
if (
    empleadoSeleccionado &&
    (seccionEtapas.hidden || validarTramos())
) {
    await consultarValoresEmpleado();
}

    }

    function obtenerDiasPeriodo() {

        if (!fechaInicio.value || !fechaFin.value) return 0;

        const inicio = new Date(`${fechaInicio.value}T00:00:00`);
        const fin = new Date(`${fechaFin.value}T00:00:00`);

        return Math.floor((fin - inicio) / 86400000) + 1;

    }

    // ==========================================
// SINCRONIZAR MODO DE ETAPA SENA
// ==========================================

function sincronizarModoEtapaSena() {

    if (!fechaInicio.value || !fechaFin.value) return;

    const modo = modoEtapaSena.value;

    contenedorEtapaUnica.hidden = modo !== 'unica';
    contenedorTramosEtapa.hidden = modo !== 'cambio';

    if (modo === 'unica') {

        tramos = [{
            id: siguienteId++,
            etapa: etapaUnicaSena.value,
            desde: fechaInicio.value,
            hasta: fechaFin.value
        }];

        validarTramos();

    } else {

        if (tramos.length === 0) {

            tramos = [{
                id: siguienteId++,
                etapa: 'lectiva',
                desde: fechaInicio.value,
                hasta: fechaFin.value
            }];

        }

        renderizarTramos();

    }

}

modoEtapaSena.addEventListener('change', async () => {

    sincronizarModoEtapaSena();

    if (empleadoSeleccionado && validarTramos()) {
        await consultarValoresEmpleado();
    }

});

etapaUnicaSena.addEventListener('change', async () => {

    if (modoEtapaSena.value === 'unica') {

        sincronizarModoEtapaSena();

        await consultarValoresEmpleado();

    }

});

    document.getElementById('btnQuincena1')
        .addEventListener('click', () => establecerQuincena(1));

    document.getElementById('btnQuincena2')
        .addEventListener('click', () => establecerQuincena(2));

    fechaInicio.addEventListener('change', actualizarPeriodo);
    fechaFin.addEventListener('change', actualizarPeriodo);


    // ==========================================
    // MANEJO DE TRAMOS SENA
    // ==========================================

async function agregarTramo() {

        const inicio = fechaInicio.value;
        const fin = fechaFin.value;

        if (!inicio || !fin || inicio > fin) {
            alert('Primero selecciona un período válido.');
            return;
        }

        tramos.push({
            id: siguienteId++,
            etapa: 'lectiva',
            desde: inicio,
            hasta: fin
        });

        renderizarTramos();
        if (validarTramos()) {
    await consultarValoresEmpleado();
}

    }

   async function eliminarTramo(id) {

    tramos = tramos.filter(tramo => tramo.id !== id);

    renderizarTramos();

    if (validarTramos()) {
        await consultarValoresEmpleado();
    }

}

    function renderizarTramos() {

        listaTramos.innerHTML = '';

        tramos.forEach(tramo => {

            const fila = document.createElement('div');

            fila.className = 'tramo-etapa';

            fila.innerHTML = `
                <div>
                    <label>Etapa</label>

                    <select class="select-etapa">
                        <option value="lectiva"
                            ${tramo.etapa === 'lectiva' ? 'selected' : ''}>
                            Lectiva - 75%
                        </option>

                        <option value="productiva"
                            ${tramo.etapa === 'productiva' ? 'selected' : ''}>
                            Productiva - 100%
                        </option>
                    </select>
                </div>

                <div>
                    <label>Desde</label>
                    <input type="date" class="fecha-tramo-inicio"
                        value="${tramo.desde}">
                </div>

                <div>
                    <label>Hasta</label>
                    <input type="date" class="fecha-tramo-fin"
                        value="${tramo.hasta}">
                </div>

                <button type="button"
                    class="btn-eliminar-tramo"
                    title="Eliminar tramo">
                    <i class="fas fa-trash"></i>
                </button>
            `;

            const select = fila.querySelector('.select-etapa');
            const desde = fila.querySelector('.fecha-tramo-inicio');
            const hasta = fila.querySelector('.fecha-tramo-fin');
            const eliminar = fila.querySelector('.btn-eliminar-tramo');

            select.addEventListener('change', async () => {

    tramo.etapa = select.value;

    if (validarTramos()) {
        await consultarValoresEmpleado();
    }

});

            desde.addEventListener('change', async () => {

    tramo.desde = desde.value;

    if (validarTramos()) {
        await consultarValoresEmpleado();
    }

});

            hasta.addEventListener('change', async () => {

    tramo.hasta = hasta.value;

    if (validarTramos()) {
        await consultarValoresEmpleado();
    }

});

            eliminar.addEventListener('click', () => {
                eliminarTramo(tramo.id);
            });

            listaTramos.appendChild(fila);

        });

        validarTramos();

    }

    function validarTramos() {
        invalidarValores();

        const diasPeriodo = obtenerDiasPeriodo();

        let diasTotales = 0;
        let fechasOcupadas = new Set();

        let error = '';

        for (const tramo of tramos) {

            if (!tramo.desde || !tramo.hasta) {
                error = 'Completa las fechas de todos los tramos.';
                break;
            }

            if (
                tramo.desde < fechaInicio.value ||
                tramo.hasta > fechaFin.value ||
                tramo.desde > tramo.hasta
            ) {
                error = 'Los tramos deben estar dentro del período seleccionado.';
                break;
            }

            const inicio = new Date(`${tramo.desde}T00:00:00`);
            const fin = new Date(`${tramo.hasta}T00:00:00`);

            for (
                let fecha = new Date(inicio);
                fecha <= fin;
                fecha.setDate(fecha.getDate() + 1)
            ) {

                const clave = convertirFecha(fecha);

                if (fechasOcupadas.has(clave)) {
                    error = 'Hay fechas superpuestas entre los tramos.';
                    break;
                }

                fechasOcupadas.add(clave);

            }

            if (error) break;

            diasTotales += Math.floor((fin - inicio) / 86400000) + 1;

        }

        if (!error && diasTotales !== diasPeriodo) {
            error = 'Debes distribuir todos los días de la quincena.';
        }

        totalDiasEtapa.textContent =
            `${diasTotales} / ${diasPeriodo} días`;

        mensajeEtapas.textContent = error || 'Distribución de etapas completa.';

        mensajeEtapas.style.color = error ? '#dc2626' : '#16a34a';

        return !error && diasTotales === diasPeriodo && tramos.length > 0;

    }

    btnAgregarTramo.addEventListener('click', agregarTramo);


    // ==========================================
    // SELECCIÓN DE COLABORADOR
    // ==========================================

    const inputBuscar = document.getElementById('buscarColaborador');

    const btnCambiar = document.getElementById('btnCambiarColaborador');

    function limpiarSeleccion() {
    invalidarValores();
    consultaActual++;
    clearTimeout(temporizadorBusqueda);
    prestamosEmpleado = [];
    saldoTotalPrestamos = 0;

    // Limpiar empleado seleccionado
    empleadoSeleccionado = null;
    void cargarSalario();

    // Limpiar buscador y resultados
    inputBuscar.value = '';
    resultados.innerHTML = '';
    resultados.hidden = true;

    // Ocultar información del colaborador
    document.getElementById('informacionColaborador').hidden = true;
    document.getElementById('seccionEtapasSena').hidden = true;

    // Restablecer detalle
    document.getElementById('detallePlaceholder').hidden = false;
    document.getElementById('detalleLiquidacion').hidden = true;

    // Restablecer resumen
    document.getElementById('resumenEmpleado').textContent = 'Ninguno';
    document.getElementById('resumenNombre').textContent = 'Sin colaborador';

    // Limpiar tramos SENA
    tramos = [];
    listaTramos.innerHTML = '';

    // Bloquear preparación
    document.getElementById('btnPrepararLiquidacion').disabled = true;
}


    // ==========================================
    // 🔎 BUSCADOR REAL DE EMPLEADOS
    // ==========================================

    const resultados = document.getElementById(
        'resultadosColaboradores'
    );

    let empleadoSeleccionado = null;
    let consultaActual = 0;

    let temporizadorBusqueda;

    async function buscarEmpleados() {

        const texto = inputBuscar.value.trim();

        resultados.innerHTML = '';
        resultados.hidden = true;

        if (texto.length < 2) return;

        if (!fechaInicio.value || !fechaFin.value) {
            resultados.hidden = false;
            resultados.textContent =
                'Selecciona primero el período de liquidación.';
            return;
        }

        const numeroConsulta = ++consultaActual;

        const parametros = new URLSearchParams({
            buscar: texto,
            inicio: fechaInicio.value,
            fin: fechaFin.value
        });

        try {

            const respuesta = await fetch(
                `/api/nomina/buscar-empleados?${parametros}`,
                {
                    method: 'GET',
                    credentials: 'same-origin'
                }
            );

            const data = await respuesta.json();

            if (numeroConsulta !== consultaActual) return;

            if (!respuesta.ok) {

                if (respuesta.status === 401) {
                    resultados.textContent =
                        'Tu sesión ha expirado. Inicia sesión nuevamente.';
                } else if (respuesta.status === 403) {
                    resultados.textContent =
                        'No tienes permisos para consultar empleados.';
                } else {
                    resultados.textContent =
                        data.message || 'No se pudo realizar la búsqueda.';
                }

                resultados.hidden = false;
                return;
            }

            if (!data.empleados || data.empleados.length === 0) {

                resultados.textContent =
                    'No se encontraron colaboradores para este período.';

                resultados.hidden = false;
                return;

            }

            data.empleados.forEach(empleado => {

                const boton = document.createElement('button');

                boton.type = 'button';
                boton.className = 'resultado-colaborador';

                const nombre = document.createElement('strong');

                nombre.textContent = empleado.nombre;

                const informacion = document.createElement('small');

                informacion.textContent =
                    `${empleado.tipo_documento || ''} ` +
                    `${empleado.numero_documento || ''} · ` +
                    `${empleado.tipo_vinculacion}`;

                boton.appendChild(nombre);
                boton.appendChild(informacion);

                boton.addEventListener('click', () => {
                    seleccionarEmpleado(empleado);
                });

                resultados.appendChild(boton);

            });

            resultados.hidden = false;

        } catch (error) {

            console.error('Error buscando empleados:', error);

            resultados.textContent =
                'No fue posible conectar con el servidor.';

            resultados.hidden = false;

        }

    }


    // ==========================================
    // SELECCIONAR EMPLEADO
    // ==========================================

async function seleccionarEmpleado(empleado) {
        invalidarValores();
        consultaActual++;
        clearTimeout(temporizadorBusqueda);

        empleadoSeleccionado = empleado;
        void cargarSalario();

        inputBuscar.value = empleado.nombre;

        resultados.hidden = true;

        document.getElementById(
            'informacionColaborador'
        ).hidden = false;

        document.getElementById(
            'nombreColaborador'
        ).textContent = empleado.nombre;

        document.getElementById(
            'documentoColaborador'
        ).textContent =
            `${empleado.tipo_documento || ''} ` +
            `${empleado.numero_documento || ''}`;

        document.getElementById(
            'vinculacionColaborador'
        ).textContent = empleado.tipo_vinculacion;

        document.getElementById(
            'contratoColaborador'
        ).textContent = empleado.tipo_contrato || 'No especificado';

        document.getElementById(
    'salarioColaborador'
).textContent = 'Listo para liquidar';

        document.getElementById(
            'resumenEmpleado'
        ).textContent = empleado.nombre;

        document.getElementById(
            'resumenNombre'
        ).textContent = empleado.nombre;

        document.getElementById(
            'detallePlaceholder'
        ).hidden = true;

        document.getElementById(
            'detalleLiquidacion'
        ).hidden = false;

        const esAprendiz =
            empleado.tipo_vinculacion
                .toLowerCase()
                .trim() === 'aprendiz sena';

        seccionEtapas.hidden = !esAprendiz;

        if (esAprendiz) {

    modoEtapaSena.value = 'unica';
    etapaUnicaSena.value = 'lectiva';

    tramos = [];

    sincronizarModoEtapaSena();

} else {

    tramos = [];
    listaTramos.innerHTML = '';

}

        const botonPreparar = document.getElementById(
    'btnPrepararLiquidacion'
);

botonPreparar.disabled = true;

// Consultar automáticamente los valores del empleado.
await consultarValoresEmpleado();

// La consulta habilita el botón únicamente si finaliza correctamente.

    }

    // ==========================================
// CONSULTAR PRÉSTAMOS ACTIVOS
// ==========================================

async function consultarPrestamosEmpleado(empleadoId) {

    try {

        const respuesta = await fetch(
    `/nomina/prestamos/empleado/${empleadoId}/consolidado`,
            {
                method: 'GET',
                credentials: 'same-origin',
                headers: {
                    'Accept': 'application/json'
                }
            }
        );

        const contenido = await respuesta.text();

console.log('Estado de consulta de préstamos:', respuesta.status);
console.log('Respuesta del servidor:', contenido);

let data;

try {
    data = JSON.parse(contenido);
} catch (error) {
    throw new Error(
        'El servidor no devolvió JSON. Revisa la ruta de préstamos. Respuesta: ' +
        contenido.substring(0, 300)
    );
}

        if (!respuesta.ok || !data.ok) {
            throw new Error(
                data.error || 'No fue posible consultar los préstamos.'
            );
        }

        prestamosEmpleado = data.prestamos || [];

        saldoTotalPrestamos = Number(data.saldo_total || 0);

        console.log('Préstamos activos:', prestamosEmpleado);
        console.log('Saldo total de préstamos:', saldoTotalPrestamos);

        return data;

    } catch (error) {

        console.error('Error consultando préstamos:', error);

        throw error;

    }
}
    // ==========================================
// CONSULTAR VALORES AUTOMÁTICAMENTE
// ==========================================

async function consultarValoresEmpleado() {
    invalidarValores();
    const revision = revisionValores;

    if (!empleadoSeleccionado) return;

    const esAprendiz =
        empleadoSeleccionado.tipo_vinculacion
            .toLowerCase()
            .trim() === 'aprendiz sena';

    try {

        const respuesta = await fetch(
            '/api/nomina/liquidacion/preparar',
            {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                },
                body: JSON.stringify({
                    empleado_id: empleadoSeleccionado.empleado_id,
                    contrato_id: empleadoSeleccionado.contrato_id,
                    inicio: fechaInicio.value,
                    fin: fechaFin.value,
                    tramos: esAprendiz ? tramos : []
                })
            }
        );

        const data = await respuesta.json();
        if (revision !== revisionValores) return;

        if (!respuesta.ok || !data.ok) {
            throw new Error(
                data.mensaje || 'No se pudieron consultar los valores.'
            );
        }

        const calculo = data.calculo || {};

        const salarioMensual = Number(
            calculo.salario_mensual || 0
        );

        const salarioPeriodo = Number(
            calculo.salario_periodo || 0
        );

        const auxilio = Number(
            calculo.auxilio_transporte || 0
        );

        const totalDevengados = Number(
            calculo.total_devengados ??
            calculo.total_devengado_base ??
            (salarioPeriodo + auxilio)
        );

        // El endpoint actual todavía no devuelve
        // las deducciones calculadas.
        const totalDeducciones = Number(
            calculo.total_deducciones || 0
        );

        const neto = Number(
            calculo.neto_pagar ??
            (totalDevengados - totalDeducciones)
        );

        const moneda = valor => formatoMoneda(valor);

        // Información del colaborador.
        document.getElementById(
            'salarioColaborador'
        ).textContent = moneda(salarioMensual);

        // Resumen lateral.
        document.getElementById(
            'resumenSalario'
        ).textContent = moneda(salarioPeriodo + auxilio);

        document.getElementById(
            'resumenDevengados'
        ).textContent = moneda(
            Number(calculo.otros_devengados || 0)
        );

        document.getElementById(
            'resumenDescuentos'
        ).textContent = moneda(totalDeducciones);

        document.getElementById(
            'resumenNetoFinal'
        ).textContent = moneda(neto);

        document.getElementById(
            'resumenNeto'
        ).textContent = moneda(neto);

        document.getElementById(
            'resumenTotal'
        ).textContent = moneda(neto);

        // Totales del detalle.
        document.getElementById(
            'totalDevengado'
        ).textContent = moneda(totalDevengados);

        document.getElementById(
            'totalDeducciones'
        ).textContent = moneda(totalDeducciones);

        document.getElementById(
            'totalNeto'
        ).textContent = moneda(neto);

        document.getElementById(
            'resumenFecha'
        ).textContent =
            `${data.periodo.inicio} al ${data.periodo.fin}`;

    document.getElementById("btnPrepararLiquidacion").disabled = preparando || guardandoSalario;
    } catch (error) {
        if (revision !== revisionValores) return;

        console.error(
            'Error consultando valores del colaborador:',
            error
        );

        alert(error.message);

    }
}


    // ==========================================
    // EVENTO DE BÚSQUEDA
    // ==========================================

    inputBuscar.addEventListener('input', () => {

        clearTimeout(temporizadorBusqueda);
        consultaActual++;
        invalidarValores();

        empleadoSeleccionado = null;
        void cargarSalario();

        document.getElementById(
            'informacionColaborador'
        ).hidden = true;

        document.getElementById(
            'seccionEtapasSena'
        ).hidden = true;

        document.getElementById(
            'detallePlaceholder'
        ).hidden = false;

        document.getElementById(
            'detalleLiquidacion'
        ).hidden = true;

        document.getElementById(
            'btnPrepararLiquidacion'
        ).disabled = true;

        document.getElementById(
            'resumenEmpleado'
        ).textContent = 'Ninguno';

        document.getElementById(
            'resumenNombre'
        ).textContent = 'Sin colaborador';

        temporizadorBusqueda = setTimeout(
            buscarEmpleados,
            350
        );

    });

    // ==========================================
// NAVEGACIÓN ENTRE PASOS
// ==========================================


function mostrarPaso(numero) {

    const paso1 = document.querySelector('.layout-liquidacion');
    const paso2 = document.getElementById('contenidoPaso2');
    const paso3 = document.getElementById('contenidoPaso3');
    const paso4 = document.getElementById('contenidoPaso4');

    paso1.hidden = numero !== 1;
    paso2.hidden = numero !== 2;
    paso3.hidden = numero !== 3;

    if (paso4) {
        paso4.hidden = numero !== 4;
    }

    const indicadores = [
        'indicadorPaso1',
        'indicadorPaso2',
        'indicadorPaso3',
        'indicadorPaso4'
    ];

    indicadores.forEach((id, indice) => {

        const indicador = document.getElementById(id);

        if (!indicador) return;

        indicador.classList.toggle(
            'activo',
            indice + 1 === numero
        );

        indicador.classList.toggle(
            'completado',
            indice + 1 < numero
        );

    });

    window.scrollTo({
        top: 0,
        behavior: 'smooth'
    });
}


// =========================================================
// PREPARAR PRELIQUIDACIÓN
// =========================================================

async function prepararLiquidacion() {
    if (preparando || guardandoSalario) return;

    if (!empleadoSeleccionado) {
        alert('Selecciona primero un colaborador.');
        return;
    }

    if (!fechaInicio.value || !fechaFin.value) {
        alert('Selecciona el período de liquidación.');
        return;
    }

    const esAprendiz =
        empleadoSeleccionado.tipo_vinculacion
            .toLowerCase()
            .trim() === 'aprendiz sena';

    if (esAprendiz && !validarTramos()) {
        alert('Revisa la distribución de las etapas del aprendiz.');
        return;
    }

    const boton = document.getElementById(
        'btnPrepararLiquidacion'
    );

    boton.disabled = true;
    boton.textContent = 'Preparando...';
    preparando = true;
    const revision = revisionValores;
    const empleadoId = empleadoSeleccionado.empleado_id;

    try {

        const respuesta = await fetch(
            '/api/nomina/liquidacion/preparar',
            {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                },
                body: JSON.stringify({
                    empleado_id: empleadoSeleccionado.empleado_id,
                    contrato_id: empleadoSeleccionado.contrato_id,
                    inicio: fechaInicio.value,
                    fin: fechaFin.value,
                    tramos: esAprendiz ? tramos : []
                })
            }
        );

        // Consultar todos los préstamos activos del colaborador.
// Primero validar la respuesta de la liquidación.
const data = await respuesta.json();

if (!respuesta.ok || !data.ok) {
    throw new Error(
        data.mensaje || 'No fue posible preparar la liquidación.'
    );
}

// Consultar todos los préstamos activos del colaborador.
await consultarPrestamosEmpleado(
    empleadoSeleccionado.empleado_id
);

console.log(
    'Saldo total pendiente:',
    formatoMoneda(saldoTotalPrestamos)
);

// Mostrar la preliquidación.
mostrarPreliquidacion(data);

    } catch (error) {

        console.error('Error preparando liquidación:', error);
        alert(error.message);

    } finally {

        preparando = false;
        boton.disabled = revision !== revisionValores;
        boton.innerHTML = 'Preparar liquidación';

    }
}


// =========================================================
// MOSTRAR RESULTADO EN PANTALLA
// =========================================================


function mostrarPreliquidacion(data) {

    const panel = document.getElementById(
        'resultadoPreliquidacion'
    );

    if (!panel) {
        console.error('No se encontró el contenedor de preliquidación.');
        return;
    }

    const moneda = valor => formatoMoneda(Number(valor || 0));

const formatearFechaPrestamo = fecha => {
    if (!fecha) return '-';

    const fechaTexto = String(fecha).substring(0, 10);
    const [anio, mes, dia] = fechaTexto.split('-');

    return `${dia}/${mes}/${anio}`;
};

    const calculo = data.calculo || {};
    const novedades = data.novedades?.detalle || [];

    const etapas = calculo.etapas || [];

    const etapasHTML = etapas.map(etapa => `
    <tr>
        <td>${escaparHTML(etapa.etapa)}</td>
        <td>${escaparHTML(etapa.desde)} al ${escaparHTML(etapa.hasta)}</td>
        <td>${escaparHTML(etapa.dias)}</td>
        <td>${escaparHTML(etapa.porcentaje)}%</td>
        <td>${moneda(etapa.valor)}</td>
        <td>${moneda(etapa.auxilio)}</td>
    </tr>
`).join('');

    const novedadesHTML = novedades.map(novedad => {

    const esHoraExtra = [
        'DEVENGADO_HORAS_EXTRA',
        'PENDIENTE_DE_CALCULO',
        'NO_APLICA_ETAPA_LECTIVA'
    ].includes(novedad.tratamiento) &&
    Boolean(novedad.codigo_hora);

    let detalleConcepto = '-';

    if (esHoraExtra) {
        detalleConcepto = `
            <strong>${novedad.codigo_hora}</strong>
            ${novedad.nombre_concepto_hora || ''}
            <br>
            <small>
                Horas: ${Number(novedad.horas_liquidadas || novedad.cantidad_horas || 0)}
                |
                Factor: ${novedad.factor_pago
                    ? Number(novedad.factor_pago).toFixed(4)
                    : '-'}
            </small>
        `;
    }

    let tratamientoTexto = 'Deducción';

    if (novedad.tratamiento === 'PENDIENTE_DE_CALCULO') {
        tratamientoTexto = 'Pendiente de cálculo';
    } else if (novedad.tratamiento === 'NO_DESCONTAR_SOLICITUD') {
        tratamientoTexto = 'No genera descuento';
    } else if (novedad.tratamiento === 'DEVENGADO') {
        tratamientoTexto = 'Devengado';
    } else if (novedad.tratamiento === 'DEVENGADO_HORAS_EXTRA') {
        tratamientoTexto = 'Devengado - Horas extra/recargo';
    } else if (novedad.tratamiento === 'NO_APLICA_ETAPA_LECTIVA') {
        tratamientoTexto = 'No aplica en etapa lectiva';
    }

    const valorNovedad = novedad.valor_devengado ??
        novedad.valor;

    return `
        <tr>
            <td>${escaparHTML(novedad.tipo || '-')}</td>
            <td>${escaparHTML(novedad.fecha_inicio || '-')}</td>
            <td>${escaparHTML(novedad.fecha_fin || '-')}</td>
            <td>${detalleConcepto}</td>
            <td>${novedad.tratamiento === 'INFORMATIVO' ? 'Informativo' : tratamientoTexto}</td>
            <td>${valorNovedad !== null && valorNovedad !== undefined
                ? moneda(valorNovedad)
                : 'Por determinar'}</td>
        </tr>
    `;
}).join('');

    const totalDevengados = Number(
        calculo.total_devengados ?? calculo.total_devengado_base ?? 0
    );

    const totalDeduccionesBase = Number(
    calculo.total_deducciones || 0
);

// Descuento por permisos no remunerados.
const descuentoPermisosNoRemunerados = novedades
    .filter(novedad =>
        novedad.tipo_permiso === 'NO_REMUNERADO'
    )
    .reduce((total, novedad) => {
        return total + Number(
            novedad.valor_descuento ?? novedad.valor ?? 0
        );
    }, 0);

let totalDeducciones = totalDeduccionesBase;

const netoPagarBase = Number(
    calculo.neto_pagar ??
    (totalDevengados - totalDeduccionesBase)
);

let netoPagar = netoPagarBase;

// Reiniciar la simulación para cada preliquidación.
descuentoPrestamos = 0;
distribucionPrestamos = [];

    // SEGURIDAD SOCIAL
const seguridadSocial = calculo.seguridad_social || {};

const descuentoSalud = Number(
    seguridadSocial.salud?.valor || 0
);

const descuentoPension = Number(
    seguridadSocial.pension?.valor || 0
);

const porcentajeSalud = Number(
    seguridadSocial.salud?.porcentaje || 0
);

const porcentajePension = Number(
    seguridadSocial.pension?.porcentaje || 0
);


// =============================================
// ACTUALIZAR VALORES DE LA INTERFAZ
// =============================================

// Salario del período + auxilio de transporte
const salarioApoyos =
    Number(calculo.salario_periodo || 0) +
    Number(calculo.auxilio_transporte || 0);

// Salario y apoyos
document.getElementById('resumenSalario').textContent =
    moneda(salarioApoyos);

// Otros devengados
document.getElementById('resumenDevengados').textContent =
    moneda(calculo.otros_devengados || 0);

// Deducciones
document.getElementById('resumenDescuentos').textContent =
    moneda(totalDeducciones);

// Neto del resumen lateral
document.getElementById('resumenNetoFinal').textContent =
    moneda(netoPagar);

// Neto superior
document.getElementById('resumenNeto').textContent =
    moneda(netoPagar);

// Total del encabezado lateral
document.getElementById('resumenTotal').textContent =
    moneda(netoPagar);

// Detalle de liquidación
document.getElementById('totalDevengado').textContent =
    moneda(totalDevengados);

document.getElementById('totalDeducciones').textContent =
    moneda(totalDeducciones);

document.getElementById('totalNeto').textContent =
    moneda(netoPagar);

// Salario mensual de referencia
document.getElementById('salarioColaborador').textContent =
    moneda(calculo.salario_mensual || 0);

// Fecha del período
document.getElementById('resumenFecha').textContent =
    `${escaparHTML(data.periodo.inicio)} al ${escaparHTML(data.periodo.fin)}`;


    
panel.innerHTML = `
    <div class="liq-encabezado">
        <div>
            <span class="liq-etiqueta">DOCUMENTO DE LIQUIDACIÓN</span>
            <h2>Preliquidación de nómina</h2>
            <p>Revisión de conceptos, novedades y descuentos del colaborador.</p>
        </div>
        <div class="liq-estado">
            <i class="fas fa-circle-check"></i>
            En revisión
        </div>
    </div>

    <div class="liq-datos-colaborador">
        <div class="liq-avatar">
            <i class="fas fa-user"></i>
        </div>
        <div class="liq-datos-principales">
            <span>COLABORADOR</span>
            <strong>${escaparHTML(data.empleado.nombre)}</strong>
            <small>Documento: ${escaparHTML(data.empleado.numero_documento)}</small>
        </div>
        <div class="liq-datos-secundarios">
            <div>
                <span>PERÍODO</span>
                <strong>${escaparHTML(data.periodo.inicio)} al ${escaparHTML(data.periodo.fin)}</strong>
            </div>
            <div>
                <span>VINCULACIÓN</span>
                <strong>${escaparHTML(data.contrato.tipo_vinculacion)}</strong>
            </div>
        </div>
    </div>

    <div class="liq-seccion">
        <div class="liq-titulo-seccion">
            <div class="liq-icono devengado">
                <i class="fas fa-arrow-trend-up"></i>
            </div>
            <div>
                <h4>Devengados</h4>
                <p>Valores que se generan a favor del colaborador.</p>
            </div>
        </div>

        <div class="liq-tarjetas-valores">
            <div class="liq-valor-card">
                <span>Salario del período</span>
                <strong>${moneda(calculo.salario_periodo)}</strong>
                <small><i class="fas fa-wallet"></i> Salario base</small>
            </div>

            <div class="liq-valor-card">
                <span>Auxilio de transporte</span>
                <strong>${moneda(calculo.auxilio_transporte)}</strong>
                <small><i class="fas fa-bus"></i> Auxilio del período</small>
            </div>

            <div class="liq-valor-card destacado-verde">
                <span>Otros devengados</span>
                <strong>${moneda(calculo.otros_devengados)}</strong>
                <small><i class="fas fa-plus-circle"></i> Variables, extras y recargos</small>
            </div>
        </div>

        <div class="liq-total-fila devengado-total">
            <span>Total devengado</span>
            <strong>${moneda(totalDevengados)}</strong>
        </div>
    </div>

    ${etapas.length ? `
        <div class="liq-seccion">
            <div class="liq-titulo-seccion">
                <div class="liq-icono etapa">
                    <i class="fas fa-graduation-cap"></i>
                </div>
                <div>
                    <h4>Distribución de etapas SENA</h4>
                    <p>Detalle de los días y valores correspondientes a cada etapa.</p>
                </div>
            </div>

            <div class="table-responsive liq-tabla-contenedor">
                <table class="table liq-tabla">
                    <thead>
                        <tr>
                            <th>Etapa</th>
                            <th>Fechas</th>
                            <th>Días</th>
                            <th>Porcentaje</th>
                            <th>Salario</th>
                            <th>Auxilio de transporte</th>
                        </tr>
                    </thead>
                    <tbody>${etapasHTML}</tbody>
                </table>
            </div>
        </div>
    ` : ''}

    <div class="liq-seccion">
        <div class="liq-titulo-seccion">
            <div class="liq-icono novedades">
                <i class="fas fa-clipboard-list"></i>
            </div>
            <div>
                <h4>Novedades del período</h4>
                <p>Eventos aprobados que intervienen en esta liquidación.</p>
            </div>
        </div>

        ${novedades.length ? `
            <div class="table-responsive liq-tabla-contenedor">
                <table class="table liq-tabla">
                    <thead>
                        <tr>
                            <th>Concepto</th>
                            <th>Inicio</th>
                            <th>Fin</th>
                            <th>Detalle</th>
                            <th>Tratamiento</th>
                            <th class="text-end">Valor</th>
                        </tr>
                    </thead>
                    <tbody>${novedadesHTML}</tbody>
                </table>
            </div>
        ` : `
            <div class="liq-vacio">
                <div><i class="fas fa-calendar-check"></i></div>
                <strong>No hay novedades registradas</strong>
                <span>No se encontraron novedades aprobadas para este período.</span>
            </div>
        `}
    </div>

    <div class="liq-seccion">
        <div class="liq-titulo-seccion">
            <div class="liq-icono deduccion">
                <i class="fas fa-arrow-trend-down"></i>
            </div>
            <div>
                <h4>Deducciones</h4>
                <p>Descuentos aplicados al colaborador durante el período.</p>
            </div>
        </div>

        <div class="liq-deducciones">
            ${descuentoSalud > 0 ? `
                <div class="liq-deduccion-fila">
                    <div>
                        <span>Salud</span>
                        <small>Aporte del trabajador (${porcentajeSalud}%)</small>
                    </div>
                    <strong>${moneda(descuentoSalud)}</strong>
                </div>
            ` : ''}

            ${descuentoPension > 0 ? `
                <div class="liq-deduccion-fila">
                    <div>
                        <span>Pensión</span>
                        <small>Aporte del trabajador (${porcentajePension}%)</small>
                    </div>
                    <strong>${moneda(descuentoPension)}</strong>
                </div>
            ` : ''}

            ${descuentoPermisosNoRemunerados > 0 ? `
                <div class="liq-deduccion-fila">
                    <div>
                        <span>Permisos no remunerados</span>
                        <small>Descuento por tiempo no remunerado</small>
                    </div>
                    <strong>${moneda(descuentoPermisosNoRemunerados)}</strong>
                </div>
            ` : ''}

            <div class="liq-deduccion-fila">
                <div>
                    <span>Otras deducciones y anticipos</span>
                    <small>Otros descuentos incluidos en la liquidación</small>
                </div>
                <strong>
                    ${moneda(
                        totalDeducciones -
                        descuentoSalud -
                        descuentoPension -
                        descuentoPermisosNoRemunerados
                    )}
                </strong>
            </div>

            <div class="liq-deduccion-fila">
                <div>
                    <span>Descuento de préstamos</span>
                    <small>Valor que se simula para esta quincena</small>
                </div>
                <strong id="valorDescuentoPrestamos">${moneda(0)}</strong>
            </div>
        </div><strong id="totalPrestamosSeleccionados">${moneda(0)}</strong>

        <div class="liq-total-fila deduccion-total">
            <span>Total deducciones</span>
            <strong id="totalDeduccionesPreliquidacion">${moneda(totalDeducciones)}</strong>
        </div>
    </div>


<div class="liq-seccion liq-seccion-prestamos">
    <div class="liq-titulo-seccion">
        <div class="liq-icono prestamo">
            <i class="fas fa-hand-holding-dollar"></i>
        </div>
        <div>
            <h4>Préstamos activos</h4>
            <p>Selecciona las cuotas que deseas descontar en esta quincena.</p>
        </div>
    </div>

        <div class="liq-prestamo-resumen">
            <div>
                <span>Saldo total pendiente</span>
                <strong>${moneda(saldoTotalPrestamos)}</strong>
            </div>
            <div class="liq-campo-descuento">
                <label for="descuentoPrestamosInput">Descuento para esta quincena</label>
                <input
                    type="text"
                    id="descuentoPrestamosInput"
                    inputmode="numeric"
                    autocomplete="off"
                    min="0"
                    max="${saldoTotalPrestamos}"
                    placeholder="$ 0"
                    value=""
                >
                <small>El descuento no puede superar el saldo pendiente.</small>
            </div>
        </div>

    ${prestamosEmpleado.length > 0 ? `
        <div class="table-responsive liq-tabla-contenedor">
            <table class="table liq-tabla">
                <thead>
                    <tr>
                        <th>Seleccionar</th>
                        <th>Cuota</th>
                        <th>Fecha programada</th>
                        <th>Valor de cuota</th>
                        <th>Saldo pendiente</th>
                        <th>Descuento</th>
                        <th>Saldo restante</th>
                    </tr>
                </thead>
                <tbody id="tablaDistribucionPrestamos">
                    ${prestamosEmpleado.map(cuota => `
                        <tr data-cuota-id="${cuota.cuota_id}">
                            <td>
                                <input
                                    type="checkbox"
                                    class="check-cuota-prestamo"
                                    data-cuota-id="${cuota.cuota_id}"
                                >
                            </td>
                            <td>${cuota.numero_cuota}</td>
                            <td>${formatearFechaPrestamo(cuota.fecha_programada)}</td>
                            <td>${moneda(cuota.valor_cuota)}</td>
                            <td>${moneda(cuota.saldo_cuota)}</td>
                            <td>
                                <input
                                    type="number"
                                    class="form-control input-valor-cuota"
                                    data-cuota-id="${cuota.cuota_id}"
                                    min="1"
                                    max="${cuota.valor_propuesto}"
                                    step="1"
                                    value="${cuota.valor_propuesto}"
                                    disabled
                                >
                            </td>
                            <td id="saldo-restante-${cuota.cuota_id}">
                                ${moneda(cuota.saldo_cuota)}
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    ` : `
        <div class="liq-vacio">
            <div><i class="fas fa-circle-check"></i></div>
            <strong>Sin cuotas pendientes</strong>
            <span>El colaborador no tiene cuotas pendientes por pagar.</span>
        </div>
    `}
</div>

        <div>
            <span>VALOR NETO ESTIMADO A PAGAR</span>
            <small>Devengados menos deducciones y descuentos simulados.</small>
        </div>
        <strong id="liqNetoVisual">${moneda(netoPagar)}</strong>
    </div>
`;



 // =============================================
 // SELECCIÓN Y SIMULACIÓN DE CUOTAS DE PRÉSTAMOS
 // =============================================

const checksCuotas = document.querySelectorAll(
    '.check-cuota-prestamo'
);

if (inputDescuento) {

    inputDescuento.addEventListener('focus', () => {
    inputDescuento.value =
        inputDescuento.value.replace(/\D/g, '');
});

inputDescuento.addEventListener('blur', () => {
    const digitos = inputDescuento.value.replace(/\D/g, '');
    let valor = Number(digitos || 0);

    valor = Math.min(valor, saldoTotalPrestamos);

    inputDescuento.value = formatoMoneda(valor);
});

    inputDescuento.addEventListener('input', () => {

        const digitos = inputDescuento.value.replace(/\D/g, '');

let valor = Number(digitos || 0);

        // No permitir descuentos negativos.
        valor = Math.max(valor, 0);

        // No superar el saldo total pendiente.
        valor = Math.min(valor, saldoTotalPrestamos);

        descuentoPrestamos = valor;

        inputDescuento.value = digitos
    ? String(valor)
    : '';

        let restante = valor;

        distribucionPrestamos = prestamosEmpleado.map(prestamo => {

            const saldo = Number(prestamo.saldo_pendiente || 0);

            const aplicado = Math.min(restante, saldo);

            restante -= aplicado;

            return {
                prestamo_id: prestamo.id,
                saldo_anterior: saldo,
                valor_aplicado: aplicado,
                saldo_nuevo: saldo - aplicado
            };
        });

        const tabla = document.getElementById(
            'tablaDistribucionPrestamos'
        );

        if (tabla) {
            tabla.innerHTML = distribucionPrestamos.map((item, index) => `
                <tr>
                    <td>${formatearFechaPrestamo(
                        prestamosEmpleado[index].fecha_prestamo
                    )}</td>
                    <td>${moneda(
                        Number(prestamosEmpleado[index].valor_prestamo || 0) +
                        Number(prestamosEmpleado[index].valor_interes || 0)
                    )}</td>
                    <td>${moneda(item.saldo_anterior)}</td>
                    <td>${moneda(item.valor_aplicado)}</td>
                    <td>${moneda(item.saldo_nuevo)}</td>
                </tr>
            `).join('');
        }

        // Actualizar deducciones y neto.
        totalDeducciones = totalDeduccionesBase + valor;
        netoPagar = netoPagarBase - valor;

        const netoVisual = document.getElementById('liqNetoVisual');

        if (elemento) {
            elemento.textContent = moneda(valor);
        }
    });

    actualizarTexto('valorDescuentoPrestamos', descuentoPrestamos);
    actualizarTexto('totalDeduccionesPreliquidacion', totalDeducciones);
    actualizarTexto('totalDeducciones', totalDeducciones);
    actualizarTexto('totalNeto', netoPagar);
    actualizarTexto('resumenDescuentos', totalDeducciones);
    actualizarTexto('resumenNetoFinal', netoPagar);
    actualizarTexto('resumenNeto', netoPagar);
    actualizarTexto('resumenTotal', netoPagar);
    actualizarTexto('liqNetoVisual', netoPagar);
}

// Al seleccionar una cuota, habilitar su valor de descuento.
checksCuotas.forEach(check => {

    check.addEventListener('change', () => {

        const cuotaId = Number(check.dataset.cuotaId);

        const cuota = prestamosEmpleado.find(
            c => Number(c.cuota_id) === cuotaId
        );

        const input = document.querySelector(
            `.input-valor-cuota[data-cuota-id="${cuotaId}"]`
        );

        if (check.checked && cuota) {
            input.value = Number(cuota.valor_propuesto);
        } else {
            input.value = Number(cuota.valor_propuesto);
        }

        actualizarDescuentosPrestamos();
    });
});

// Cuando se modifica el valor de una cuota.
inputsCuotas.forEach(input => {

    input.addEventListener('input', () => {
        actualizarDescuentosPrestamos();
    });

    input.addEventListener('blur', () => {

        if (input.value === '' || Number(input.value) <= 0) {

            const check = document.querySelector(
                `.check-cuota-prestamo[data-cuota-id="${input.dataset.cuotaId}"]`
            );

            if (check && check.checked) {
                input.value = 1;
            }
        }

        actualizarDescuentosPrestamos();
    });
});

// Iniciar sin cuotas seleccionadas.
actualizarDescuentosPrestamos();

// =============================================
// PASAR AL PASO 3: CONFIRMACIÓN DEL PAGO
// =============================================

const btnContinuarPago = document.getElementById('btnContinuarPaso3');

btnContinuarPago.disabled = false;

btnContinuarPago.onclick = () => {

    const novedadesConfirmacion = novedades.map(novedad => {

        const valor = Number(
            novedad.valor_devengado ??
            novedad.valor_descuento ??
            novedad.valor ??
            0
        );

        return `
            <tr>
                <td>${novedad.tipo || 'Novedad'}</td>
                <td>${novedad.fecha_inicio || '-'}</td>
                <td>${novedad.fecha_fin || '-'}</td>
                <td>${novedad.tratamiento || 'Sin especificar'}</td>
                <td class="text-end">${moneda(valor)}</td>
            </tr>
        `;
    }).join('');

    const distribucionHTML = distribucionPrestamos.length
    ? distribucionPrestamos
        .filter(item => Number(item.valor_aplicado) > 0)
        .map(item => `
            <tr>
                <td>${item.numero_cuota}</td>
                <td>${formatearFechaPrestamo(item.fecha_programada)}</td>
                <td>${moneda(item.saldo_anterior)}</td>
                <td>${moneda(item.valor_aplicado)}</td>
                <td>${moneda(item.saldo_nuevo)}</td>
            </tr>
        `).join('')
    : `
        <tr>
            <td colspan="5" class="text-center">
                No se aplicaron descuentos de préstamos.
            </td>
        </tr>
    `;
        
    const totalPrestamos = Number(descuentoPrestamos || 0);
    const totalFinalDeducciones = Number(totalDeducciones);
    const netoFinal = Number(netoPagar);

    const saludPension = descuentoSalud + descuentoPension;
    const otrasDeducciones = Math.max(
        0,
        totalDeduccionesBase - saludPension
    );

    const contenedor = document.getElementById(
        'resumenConfirmacionPago'
    );

    contenedor.innerHTML = `

        <div class="liq-confirmacion-colaborador">
            <div>
                <span>COLABORADOR</span>
                <strong>${data.empleado.nombre}</strong>
                <small>
                    Documento: ${data.empleado.numero_documento}
                </small>
            </div>

            <div>
                <span>PERÍODO LIQUIDADO</span>
                <strong>
                    ${data.periodo.inicio} al ${data.periodo.fin}
                </strong>
            </div>

            <div>
                <span>VINCULACIÓN</span>
                <strong>${data.contrato.tipo_vinculacion}</strong>
            </div>
        </div>

        <div class="liq-confirmacion-seccion">
            <h4>
                <i class="fas fa-arrow-trend-up"></i>
                Devengados
            </h4>

            <div class="liq-confirmacion-fila">
                <span>Salario del período</span>
                <strong>${moneda(calculo.salario_periodo)}</strong>
            </div>

            <div class="liq-confirmacion-fila">
                <span>Auxilio de transporte</span>
                <strong>${moneda(calculo.auxilio_transporte)}</strong>
            </div>

            <div class="liq-confirmacion-fila">
                <span>Otros devengados, variables, extras y recargos</span>
                <strong>${moneda(calculo.otros_devengados)}</strong>
            </div>

            <div class="liq-confirmacion-total verde">
                <span>Total devengado</span>
                <strong>${moneda(totalDevengados)}</strong>
            </div>
        </div>

        <div class="liq-confirmacion-seccion">
            <h4>
                <i class="fas fa-arrow-trend-down"></i>
                Deducciones
            </h4>

            ${descuentoSalud > 0 ? `
                <div class="liq-confirmacion-fila">
                    <span>Salud (${porcentajeSalud}%)</span>
                    <strong>${moneda(descuentoSalud)}</strong>
                </div>
            ` : ''}

            ${descuentoPension > 0 ? `
                <div class="liq-confirmacion-fila">
                    <span>Pensión (${porcentajePension}%)</span>
                    <strong>${moneda(descuentoPension)}</strong>
                </div>
            ` : ''}

            ${otrasDeducciones > 0 ? `
                <div class="liq-confirmacion-fila">
                    <span>Otras deducciones de nómina</span>
                    <strong>${moneda(otrasDeducciones)}</strong>
                </div>
            ` : ''}

            <div class="liq-confirmacion-fila">
                <span>Descuento de préstamos</span>
                <strong>${moneda(totalPrestamos)}</strong>
            </div>

            <div class="liq-confirmacion-total rojo">
                <span>Total deducciones</span>
                <strong>${moneda(totalFinalDeducciones)}</strong>
            </div>
        </div>

        <div class="liq-confirmacion-seccion">
            <h4>
                <i class="fas fa-clipboard-list"></i>
                Detalle de novedades aplicadas
            </h4>

            ${novedades.length ? `
                <div class="table-responsive liq-tabla-contenedor">
                    <table class="table liq-tabla">
                        <thead>
                            <tr>
                                <th>Concepto</th>
                                <th>Inicio</th>
                                <th>Fin</th>
                                <th>Tratamiento</th>
                                <th class="text-end">Valor</th>
                            </tr>
                        </thead>
                        <tbody>${novedadesConfirmacion}</tbody>
                    </table>
                </div>
            ` : `
                <div class="liq-vacio">
                    <strong>No hay novedades aprobadas</strong>
                    <span>No se aplicaron novedades en este período.</span>
                </div>
            `}
        </div>

        <div class="liq-confirmacion-seccion">
            <h4>
                <i class="fas fa-hand-holding-dollar"></i>
                Distribución de descuentos de préstamos
            </h4>

            <div class="table-responsive liq-tabla-contenedor">
                <table class="table liq-tabla">
                    <thead>
                        <tr>
                            <th>Cuota</th>
<th>Fecha programada</th>
<th>Saldo anterior</th>
<th>Descuento aplicado</th>
<th>Saldo restante</th>
                        </tr>
                    </thead>
                    <tbody>${distribucionHTML}</tbody>
                </table>
            </div>
        </div>

        <div class="liq-confirmacion-neto">
            <div>
                <span>VALOR DEFINITIVO A PAGAR</span>
                <small>
                    Total devengado menos todas las deducciones.
                </small>
            </div>
            <strong>${moneda(netoFinal)}</strong>
        </div>
    `;
    mostrarPaso(3);
};

mostrarPaso(2);

panel.scrollIntoView({
    behavior: 'smooth',
    block: 'start'
});

}
    // ==========================================
    // INICIALIZACIÓN
    // ==========================================

    // Gestión salarial: comparte la API de Configuración de Nómina.
    const sal = id => document.getElementById(id + 'SalarioLiquidacion');
    let consultaSalario = 0, guardandoSalario = false, historialSalario = [];
    const rutaSalario = '/api/nomina/configuracion/salarios-colaboradores/';
    async function cargarSalario() {
        const turno = ++consultaSalario;
        const empleado = empleadoSeleccionado;
        const panel = sal('gestion');
        if (!panel) return;
        panel.hidden = !empleado || empleado.tipo_vinculacion !== 'Dependiente';
        sal('form').hidden = true;
        sal('historial').hidden = true;
        historialSalario = [];
        sal('btnEditar').disabled = sal('btnHistorial').disabled = true;
        if (panel.hidden) return;
        sal('estado').textContent = 'Consultando salario individual...';
        try {
            const r = await fetch(rutaSalario + empleado.empleado_id, {credentials:'same-origin', cache:'no-store'});
            const d = await r.json();
            if (turno !== consultaSalario) return;
            if (!r.ok || !d.ok || !Array.isArray(d.data)) throw new Error(d.mensaje || 'No fue posible consultar el salario.');
            historialSalario = d.data;
            const vigente = historialSalario.find(x => Number(x.activo) === 1 && x.fecha_inicio <= fechaInicio.value && (!x.fecha_fin || x.fecha_fin >= fechaInicio.value));
            sal('estado').textContent = vigente ? `${formatoMoneda(Number(vigente.salario))} · ${vigente.tipo_salario} · Desde ${vigente.fecha_inicio}` : 'Sin salario configurado para el inicio del período.';
            sal('btnEditar').disabled = sal('btnHistorial').disabled = guardandoSalario;
        } catch(e) { if (turno === consultaSalario) sal('estado').textContent = e.message; }
    }
    if (sal('gestion')) {
        sal('btnEditar').addEventListener('click', () => {
            const v = historialSalario.find(x => Number(x.activo) === 1 && x.fecha_inicio <= fechaInicio.value && (!x.fecha_fin || x.fecha_fin >= fechaInicio.value));
            sal('valor').value = v?.salario ?? '';
            sal('tipo').value = v?.tipo_salario ?? 'MENSUAL';
            sal('vigencia').value = fechaInicio.value;
            sal('observacion').value = v?.observacion ?? '';
            sal('form').hidden = false;
        });
        sal('btnCancelar').addEventListener('click', () => { sal('form').hidden = true; });
        sal('btnHistorial').addEventListener('click', () => {
            const h = sal('historial');
            h.hidden = !h.hidden;
            h.replaceChildren();
            if (!historialSalario.length) h.textContent = 'Sin historial salarial.';
            for (const x of historialSalario) {
                const fila = document.createElement('p');
                fila.textContent = `${formatoMoneda(Number(x.salario))} · ${x.tipo_salario} · ${x.fecha_inicio} a ${x.fecha_fin || 'Sin fecha final'} · ${Number(x.activo) === 1 ? 'Activo' : 'Inactivo'}`;
                h.appendChild(fila);
            }
        });
        sal('form').addEventListener('submit', async e => {
            e.preventDefault();
            if (guardandoSalario || !empleadoSeleccionado || !sal('form').reportValidity()) return;
            const id = empleadoSeleccionado.empleado_id;
            const turno = consultaSalario;
            guardandoSalario = true;
            sal('btnGuardar').disabled = true;
            invalidarValores();
            try {
                const r = await fetch(rutaSalario + id, {method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({salario:sal('valor').value,tipo_salario:sal('tipo').value,fecha_inicio:sal('vigencia').value,observacion:sal('observacion').value})});
                const d = await r.json();
                if (!r.ok || !d.ok) throw new Error(d.mensaje || 'No fue posible guardar el salario.');
                if (turno === consultaSalario) sal('form').hidden = true;
                alert(d.mensaje || 'Salario guardado.');
            } catch(e) { alert(e.message); }
            finally {
                guardandoSalario = false;
                sal('btnGuardar').disabled = false;
                await cargarSalario();
                if (empleadoSeleccionado && (seccionEtapas.hidden || validarTramos())) await consultarValoresEmpleado();
            }
        });
    }

    limpiarSeleccion();

document.getElementById('btnPrepararLiquidacion')
    .addEventListener('click', prepararLiquidacion);

    // ==========================================
// EVENTOS DE NAVEGACIÓN
// ==========================================

document.getElementById('btnVolverPaso1')
    .addEventListener('click', () => {
        mostrarPaso(1);
    });

// ==========================================
// GENERAR COMPROBANTE DE PAGO
// ==========================================
function generarComprobante() {

    if (!resultadoPagoRegistrado || !datosPreliquidacion) {
        console.error('No hay datos confirmados para generar el comprobante.');
        return;
    }

    const empleado = datosPreliquidacion.empleado || {};
    const contrato = datosPreliquidacion.contrato || {};
    const periodo = datosPreliquidacion.periodo || {};
    const calculo = datosPreliquidacion.calculo || {};
    const pago = resultadoPagoRegistrado;

    const cuotasSeleccionadas = distribucionPrestamos
        .filter(c => Number(c.valor_aplicado) > 0);

    const descuentoPrestamos = cuotasSeleccionadas.reduce(
        (total, cuota) => total + Number(cuota.valor_aplicado || 0), 0
    );

    const totalDevengados = Number(calculo.total_devengados || 0);
    const netoPagado = Number(pago.valor_pagado || 0);
    const totalDeduccionesFinal = totalDevengados - netoPagado;

    const moneda = valor => formatoMoneda(Number(valor || 0));

    const fecha = valor => {
        if (!valor) return '-';
        const [anio, mes, dia] = String(valor).substring(0, 10).split('-');
        return `${dia}/${mes}/${anio}`;
    };

    const escapar = valor => String(valor ?? '').replace(/[&<>"']/g, caracter => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[caracter]);

    const medioPago = pago.medio_pago === 'TRANSFERENCIA'
        ? 'Transferencia bancaria'
        : 'Efectivo';

    // Recuperar el logo que ya utiliza el ERP en su interfaz.
    const imagenLogo = document.querySelector('img')?.src || '';

    const contenedor = document.getElementById('comprobantePago');

    contenedor.innerHTML = `
        <div class="comprobante-nomina">

            <header class="comp-header">

                <div class="comp-empresa">
                    ${imagenLogo ? `
                        <img src="${imagenLogo}" class="comp-logo" alt="Logo Procesados Margarita">
                    ` : ''}

                    <div class="comp-empresa-info">
                        <h2>PROCESADOS MARGARITA S.A.S.</h2>
                        <span>Comprobante de pago de nómina</span>
                    </div>
                </div>

                <div class="comp-consecutivo">
                    <span class="comp-etiqueta">COMPROBANTE No.</span>
                    <strong>${escapar(pago.referencia || '-')}</strong>
                    <span class="comp-estado">PAGADA</span>
                </div>

            </header>

            <div class="comp-franja"></div>

            <section class="comp-seccion">
                <h3>Información del colaborador</h3>

                <div class="comp-grid">
                    <div class="comp-dato">
                        <span>Nombre completo</span>
                        <strong>${escapar(empleado.nombre || '-')}</strong>
                    </div>

                    <div class="comp-dato">
                        <span>Documento de identidad</span>
                        <strong>${escapar(empleado.numero_documento || '-')}</strong>
                    </div>

                    <div class="comp-dato">
                        <span>Tipo de vinculación</span>
                        <strong>${escapar(contrato.tipo_vinculacion || '-')}</strong>
                    </div>

                    <div class="comp-dato">
                        <span>Tipo de contrato</span>
                        <strong>${escapar(contrato.tipo_contrato || '-')}</strong>
                    </div>
                </div>
            </section>

            <section class="comp-periodo">
                <div>
                    <span>Período liquidado</span>
                    <strong>${fecha(periodo.inicio)} al ${fecha(periodo.fin)}</strong>
                </div>

                <div>
                    <span>Fecha de pago</span>
                    <strong>${fecha(pago.fecha_pago)}</strong>
                </div>

                <div>
                    <span>Medio de pago</span>
                    <strong>${medioPago}</strong>
                </div>
            </section>

            <section class="comp-seccion">
                <h3>Detalle de la liquidación</h3>

                <table class="tabla-comprobante">
                    <thead>
                        <tr>
                            <th>Concepto</th>
                            <th class="comp-valor">Valor</th>
                        </tr>
                    </thead>

                    <tbody>
                        <tr>
                            <td>Salario del período</td>
                            <td class="comp-valor">${moneda(calculo.salario_periodo)}</td>
                        </tr>

                        <tr>
                            <td>Auxilio de transporte</td>
                            <td class="comp-valor">${moneda(calculo.auxilio_transporte)}</td>
                        </tr>

                        <tr>
                            <td>Otros devengados</td>
                            <td class="comp-valor">${moneda(calculo.otros_devengados)}</td>
                        </tr>

                        <tr class="fila-total">
                            <td>Total devengados</td>
                            <td class="comp-valor">${moneda(totalDevengados)}</td>
                        </tr>

                        <tr>
                            <td>Deducciones de nómina</td>
                            <td class="comp-valor">${moneda(calculo.total_deducciones)}</td>
                        </tr>

                        <tr>
                            <td>Descuentos de préstamos</td>
                            <td class="comp-valor">${moneda(descuentoPrestamos)}</td>
                        </tr>

                        <tr class="fila-total">
                            <td>Total deducciones</td>
                            <td class="comp-valor">${moneda(totalDeduccionesFinal)}</td>
                        </tr>
                    </tbody>
                </table>
            </section>

            ${cuotasSeleccionadas.length > 0 ? `
                <section class="comp-seccion">
                    <h3>Detalle de préstamos aplicados</h3>

                    <table class="tabla-comprobante">
                        <thead>
                            <tr>
                                <th>Préstamo</th>
                                <th>Cuota</th>
                                <th class="comp-valor">Valor aplicado</th>
                            </tr>
                        </thead>

                        <tbody>
                            ${cuotasSeleccionadas.map(c => `
                                <tr>
                                    <td>${escapar(c.prestamo_id)}</td>
                                    <td>${escapar(c.numero_cuota)}</td>
                                    <td class="comp-valor">${moneda(c.valor_aplicado)}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </section>
            ` : ''}

            <section class="comp-total-pagar">
                <div>
                    <span>NETO PAGADO</span>
                    <small>Valor final recibido por el colaborador</small>
                </div>

                <strong>${moneda(netoPagado)}</strong>
            </section>

            <footer class="comp-footer">
                <p>Este comprobante certifica el registro del pago de nómina en el sistema de Procesados Margarita S.A.S.</p>

                <p class="comp-pie">Documento generado electrónicamente por el ERP Empresarial.</p>
                <strong>PROCESADOS MARGARITA S.A.S.</strong>
            </footer>

        </div>
    `;
}

// ==========================================
// REGISTRO DEFINITIVO DE LIQUIDACIÓN Y PAGO
// ==========================================

let resultadoPagoRegistrado = null;

const btnConfirmarPago = document.getElementById('btnConfirmarPago');

btnConfirmarPago.addEventListener('click', async () => {

    if (!datosPreliquidacion || !empleadoSeleccionado) {
        alert('No se encontraron los datos de la preliquidación.');
        return;
    }

    const medioPago = document.getElementById('metodoPago').value;

    if (!medioPago) {
        alert('Selecciona el método de pago.');
        return;
    }

    const cuotasSeleccionadas = distribucionPrestamos
        .filter(c => Number(c.valor_aplicado) > 0)
        .map(c => ({
            ...c,
            seleccionado: true
        }));

    const datosEnvio = {
        empleado_id: Number(empleadoSeleccionado.empleado_id),
        contrato_id: Number(empleadoSeleccionado.contrato_id),

        periodo: {
            inicio: datosPreliquidacion.periodo.inicio,
            fin: datosPreliquidacion.periodo.fin
        },

        calculo: datosPreliquidacion.calculo,
        novedades: datosPreliquidacion.novedades || {},

        prestamos: {
            ...datosPreliquidacion.prestamos,
            detalle: cuotasSeleccionadas
        },

        medio_pago: medioPago,
        observacion: null
    };

    btnConfirmarPago.disabled = true;
    btnConfirmarPago.textContent = 'Registrando pago...';

    try {

        const respuesta = await fetch(
            '/api/nomina/liquidacion/registrar-pago',
            {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                },
                body: JSON.stringify(datosEnvio)
            }
        );

        const resultado = await respuesta.json();

        if (!respuesta.ok || !resultado.ok) {
            throw new Error(
                resultado.mensaje ||
                'No fue posible registrar la liquidación.'
            );
        }

        // Guardar la confirmación del servidor.
resultadoPagoRegistrado = resultado;

// Generar el comprobante con los datos confirmados.
generarComprobante();

// Abrir automáticamente el paso 4.
mostrarPaso(4);

console.log('Comprobante generado:', resultado);

    } catch (error) {

    console.error('Error registrando pago:', error);

    // Restaurar el botón antes de mostrar la alerta.
    btnConfirmarPago.disabled = false;
    btnConfirmarPago.innerHTML =
        '<i class="fas fa-file-invoice-dollar"></i> Finalizar y generar comprobante';

    const mensaje = error.message || 'Ocurrió un error al registrar el pago.';

    if (mensaje.toLowerCase().includes('ya existe una liquidación')) {

        await mostrarAlerta(
            'warning',
            'Liquidación ya registrada',
            'Ya existe una liquidación para este contrato y período. No es posible registrar el mismo pago nuevamente.'
        );

    } else {

        await mostrarAlerta(
            'error',
            'No se pudo registrar el pago',
            mensaje
        );

    }
}

});

// ==========================================
// IMPRIMIR COMPROBANTE
// ==========================================

document.getElementById('btnImprimirComprobante')
    .addEventListener('click', () => {
        window.print();
    });
    console.log('Interfaz de liquidación lista.');

});