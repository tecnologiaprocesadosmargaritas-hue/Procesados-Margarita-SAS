'use strict';
(() => {
    // Utilidades de presentación. El servidor conserva la autoridad sobre los cálculos.
    const locale = 'es-CO';
    const zona = 'America/Bogota';
    const ausente = v => v === null || v === undefined || v === '';

    function decimal(v, escala = 2, precision = 15) {
        if (!Number.isInteger(escala) || escala < 0 || escala > 6 ||
            !Number.isInteger(precision) || precision <= escala || precision > 30) {
            throw new TypeError('Precisión inválida');
        }
        if (typeof v === 'number' && (!Number.isSafeInteger(v) || v < 0)) {
            throw new TypeError('Usa texto decimal exacto.');
        }
        if (!['string','number'].includes(typeof v) || !/^\d+(?:\.\d+)?$/.test(String(v))) {
            throw new TypeError('Decimal no negativo inválido.');
        }
        const [a,b=''] = String(v).split('.');
        const entero = a.replace(/^0+(?=\d)/,'');
        if (entero.length > precision-escala || b.length > escala) throw new RangeError('Precisión excedida.');
        return escala ? `${entero}.${b.padEnd(escala,'0')}` : entero;
    }
    const unidades = (v,e,p=15) => BigInt(decimal(v,e,p).replace('.',''));
    function cadena(n,e) {
        if (n < 0n) throw new RangeError('Resultado negativo.');
        const s = n.toString().padStart(e+1,'0');
        return e ? `${s.slice(0,-e)}.${s.slice(-e)}` : s;
    }
    function dividir(n,d) {
        if (d <= 0n || n < 0n) throw new RangeError('División inválida.');
        return (n + d/2n)/d;
    }
    function precio(v) { return decimal(v,2); }
    // Se admite cero para representar saldos de inventario.
    function cantidad(v) { return decimal(v,3); }
    function porcentaje(v) {
        const s = decimal(v,2,5);
        if (unidades(s,2,5)>10000n) throw new RangeError('Porcentaje superior a 100.');
        return s;
    }
    function formato(v,e,recortar=false) {
        if (ausente(v)) return '—';
        const [a,b=''] = decimal(v,e).split('.');
        const f = recortar ? b.replace(/0+$/,'') : b;
        return a.replace(/\B(?=(\d{3})+(?!\d))/g,'.') + (f ? ','+f : '');
    }
    const moneda = v => ausente(v) ? '—' : '$ '+formato(v,2);
    const formatoCantidad = v => formato(v,3,true);
    const formatoPorcentaje = v => ausente(v) ? '—' : formato(porcentaje(v),2,true)+' %';

    // Estimación sin descuentos: precio por cantidad base, IVA incluido o adicional.
    // Redondeo comercial a centavos; no sustituye la liquidación del servidor.
    function calcularLinea({precio: p,cantidad: c,cantidadBase='1',iva,incluyeIva}) {
        const q = unidades(c,3), base = unidades(cantidadBase,3);
        if (q===0n || base===0n) throw new RangeError('Cantidad y base deben ser positivas.');
        if (ausente(iva) || typeof incluyeIva !== 'boolean') throw new TypeError('IVA sin definir.');
        const tasa = unidades(porcentaje(iva),2,5);
        const importe = dividir(unidades(p,2)*q,base);
        const impuestoIncluido = incluyeIva ? dividir(importe*tasa,10000n+tasa) : 0n;
        const subtotal = importe-impuestoIncluido;
        const impuesto = dividir(subtotal*tasa,10000n);
        // Igual que Ventas: no ocultar diferencias de centavos en precios con IVA incluido.
        if (incluyeIva && subtotal+impuesto!==importe) {
            throw new RangeError('El precio con IVA incluido no concilia por redondeo. Requiere revisión.');
        }
        return Object.freeze({
            subtotal:precio(cadena(subtotal,2)),
            impuesto:precio(cadena(impuesto,2)),
            total:precio(cadena(subtotal+impuesto,2))
        });
    }

    function fecha(v) {
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || +v.slice(0,4)<1000) {
            throw new TypeError('Fecha inválida.');
        }
        const d = new Date(v+'T00:00:00Z');
        if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10)!==v) throw new TypeError('Fecha inválida.');
        return v;
    }
    function formatoFecha(v) {
        if (ausente(v)) return '—';
        const [a,m,d] = fecha(v).split('-');
        return `${d}/${m}/${a}`;
    }
    function hoy() {
        const partes = new Intl.DateTimeFormat('en-CA',{
            timeZone:zona,year:'numeric',month:'2-digit',day:'2-digit'
        }).formatToParts(new Date());
        const obtener = t => partes.find(p=>p.type===t).value;
        return `${obtener('year')}-${obtener('month')}-${obtener('day')}`;
    }
    function formatoFechaHora(v) {
        if (ausente(v)) return '—';
        // Exigir ISO con zona explícita, sin permitir que Date normalice días u horas inexistentes.
        if (typeof v !== 'string') throw new TypeError('Fecha y hora inválida.');
        const partes = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(v);
        if (!partes) throw new TypeError('Fecha y hora sin zona explícita o formato inválido.');
        fecha(partes[1]);
        if (Number(partes[2])>23 || Number(partes[3])>59 ||
            (partes[4]!==undefined && Number(partes[4])>59) ||
            (partes[5]!=='Z' && (Number(partes[7])>23 || Number(partes[8])>59))) {
            throw new TypeError('Fecha y hora inválida.');
        }
        const d = new Date(v);
        if (!Number.isFinite(d.getTime())) throw new TypeError('Fecha y hora inválida.');
        return new Intl.DateTimeFormat(locale,{timeZone:zona,dateStyle:'short',timeStyle:'short'}).format(d);
    }

    function texto(v,{min=1,max=255,opcional=false,multilinea=false}={}) {
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) ||
            min<0 || max<min || typeof opcional!=='boolean' || typeof multilinea!=='boolean') {
            throw new TypeError('Configuración de texto inválida.');
        }
        if (opcional && ausente(v)) return null;
        if (typeof v !== 'string') throw new TypeError('Se requiere texto.');
        const s=v.trim();
        if (opcional && !s) return null;
        const controles=multilinea ? /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/ : /[\x00-\x1F\x7F]/;
        const longitud=[...s].length;
        if (longitud<min || longitud>max || controles.test(s)) throw new RangeError('Texto inválido.');
        return s;
    }
    const codigo = v => texto(v,{max:80,opcional:true});
    function escribir(elemento,valor) {
        if (!elemento || typeof elemento!=='object' || !('textContent' in elemento)) {
            throw new TypeError('Elemento inválido.');
        }
        elemento.textContent = ausente(valor) ? '—' : String(valor);
    }
    function uuid() {
        if (typeof globalThis.crypto?.randomUUID!=='function') {
            throw new Error('Se requiere un contexto seguro HTTPS o localhost.');
        }
        return globalThis.crypto.randomUUID();
    }
    window.ComercialUtils = Object.freeze({
        decimal,precio,cantidad,porcentaje,moneda,formatoCantidad,formatoPorcentaje,
        calcularLinea,fecha,formatoFecha,formatoFechaHora,hoy,texto,codigo,escribir,uuid
    });
})();