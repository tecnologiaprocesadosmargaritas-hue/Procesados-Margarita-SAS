'use strict';
// Motor tributario puro. No escribe en MySQL ni autoriza pagos.
const CONCEPTOS = Object.freeze({IVA:'SUMA', RETEFUENTE:'RESTA', RETEICA:'RESTA'});
const MAX = 999999999999999n;
function error(m) { throw new Error(m); }
function decimal(v, escala, enteros) {
  if (typeof v !== 'string' && !Number.isSafeInteger(v)) error('Use valores decimales exactos en texto.');
  const s=String(v);
  if (!new RegExp(`^\\d{1,${enteros}}(?:\\.\\d{1,${escala}})?$`).test(s)) error('Valor decimal invalido: '+s);
  const [a,b='']=s.split('.');
  return BigInt(a)*10n**BigInt(escala)+BigInt(b.padEnd(escala,'0'));
}
function dinero(v) { return decimal(v,2,13); }
function formato(n) {
  if(n<0n || n>MAX) error('Monto fuera del rango DECIMAL(15,2).');
  return `${n/100n}.${String(n%100n).padStart(2,'0')}`;
}
function texto(v,max) { if(typeof v!=='string'||!v.trim()||v.trim().length>max) error('Alcance o justificacion invalida.'); return v.trim(); }
function id(v) {
  if(typeof v!=='number'&&typeof v!=='string') error('Identificador invalido.');
  if(typeof v==='string'&&!/^[1-9]\d*$/.test(v)) error('Identificador invalido.');
  const n=Number(v);
  if(!Number.isSafeInteger(n)||n<1||n>2147483647) error('Identificador invalido.');
  return n;
}
function fecha(v) {
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v.slice(0,4)<'1000') error('Fecha invalida.');
  const d=new Date(v+'T00:00:00Z'); if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v) error('Fecha invalida.'); return v;
}
function vigente(inicio,fin,hoy) { return fecha(inicio)<=hoy && (fin==null||fecha(fin)>=hoy); }
function calcularMonto(base,tarifa,escala) {
  const b=dinero(base), t=decimal(tarifa,6,3);
  if(!['PORCENTAJE','POR_MIL'].includes(escala)) error('Escala invalida.');
  const limite=escala==='PORCENTAJE'?100000000n:1000000000n;
  if(t>limite) error('Tarifa fuera de rango.');
  const divisor=limite;
  return formato((b*t+divisor/2n)/divisor);
}
// Cada concepto debe estar explicitamente resuelto. Las bases son determinadas
// por el backend autorizado, nunca por el comprador. Alcances multiples permitidos.
function liquidar({subtotal,descuento='0',costo_envio,conceptos}) {
  const s=dinero(subtotal), d=dinero(descuento), e=dinero(costo_envio);
  if(d>s) error('Descuento superior al subtotal.');
  if(!Array.isArray(conceptos)||conceptos.length>500) error('Conceptos invalidos.');
  const vistos=new Set(), claves=new Set(), filas=[]; let iva=0n, rf=0n, ri=0n;
  for(const c of conceptos) {
    if(!c||typeof c!=='object'||typeof c.codigo!=='string'||!Object.hasOwn(CONCEPTOS,c.codigo)||c.efecto!==CONCEPTOS[c.codigo]) error('Concepto o efecto invalido.');
    if(!['APLICA','NO_APLICA'].includes(c.decision)) error('Condicion tributaria pendiente.');
    const alcance=texto(c.alcance,500), justificacion=texto(c.justificacion,1000);
    const clave=c.codigo+'\0'+alcance; if(claves.has(clave)) error('Alcance tributario duplicado.'); claves.add(clave); vistos.add(c.codigo);
    const aplica=c.decision==='APLICA';
    const escala=aplica?c.escala:(c.codigo==='RETEICA'?'POR_MIL':'PORCENTAJE');
    if(escala!==(c.codigo==='RETEICA'?'POR_MIL':'PORCENTAJE')) error('Escala incompatible con concepto.');
    const base=aplica?formato(dinero(c.base_calculo)):'0.00';
    // Validar el tipo y la precision antes de convertir la tarifa a texto.
    const tarifa=aplica?c.tarifa:'0';
    if(aplica && dinero(base)>s-d+e) error('Base superior al valor antes de IVA; requiere revision.');
    const monto=calcularMonto(base,tarifa,escala), n=dinero(monto);
    if(c.codigo==='IVA') iva+=n; else if(c.codigo==='RETEFUENTE') rf+=n; else ri+=n;
    filas.push({impuesto_id:id(c.impuesto_id),tarifa_id:aplica?id(c.tarifa_id):null,codigo:c.codigo,efecto:c.efecto,decision:c.decision,base_calculo:base,tarifa:String(tarifa),escala,monto,alcance,justificacion});
  }
  for(const codigo of Object.keys(CONCEPTOS)) if(!vistos.has(codigo)) error('Falta resolver '+codigo);
  const total=s-d+e+iva, retenciones=rf+ri, neto=total-retenciones;
  if(neto<0n) error('Retenciones superiores al total de venta; requiere revision.');
  return {subtotal:formato(s),descuento:formato(d),costo_envio:formato(e),impuesto:formato(iva),total:formato(total),retefuente:formato(rf),reteica:formato(ri),retenciones:formato(retenciones),neto_recibir:formato(neto),conceptos:filas};
}
// Consulta de solo lectura. El llamador debe usar la conexion de su transaccion
// y comprobar identidad, alcance, jurisdiccion y bases antes de autorizar compra.
async function consultarCondiciones(conexion,clienteId,fechaOperacion) {
  const cliente=id(clienteId), hoy=fecha(fechaOperacion);
  const [rows]=await conexion.execute(`SELECT c.id AS condicion_id,c.cliente_id,c.impuesto_id,c.tarifa_id,c.decision,c.alcance,c.justificacion,c.validado_por,c.validado_at,
    i.codigo,i.efecto,i.activo AS impuesto_activo,t.impuesto_id AS tarifa_impuesto_id,t.tarifa,t.escala,t.base_minima,t.jurisdiccion,t.condiciones,t.activo AS tarifa_activa,
    DATE_FORMAT(t.vigencia_inicio,'%Y-%m-%d') AS tarifa_inicio,DATE_FORMAT(t.vigencia_fin,'%Y-%m-%d') AS tarifa_fin
    FROM tienda_clientes_impuestos c JOIN tienda_impuestos i ON i.id=c.impuesto_id
    JOIN tienda_clientes cl ON cl.id=c.cliente_id AND cl.activo=1
    LEFT JOIN tienda_impuestos_tarifas t ON t.id=c.tarifa_id
    WHERE c.cliente_id=? AND c.vigente_desde<=? AND (c.vigente_hasta IS NULL OR c.vigente_hasta>=?) ORDER BY c.impuesto_id,c.id`,[cliente,hoy,hoy]);
  const motivos=[];
  for(const codigo of Object.keys(CONCEPTOS)) {
    const r=rows.filter(x=>x.codigo===codigo);
    if(r.length!==1) { motivos.push(codigo+': condicion ausente o multiple; requiere revision.'); continue; }
    const x=r[0];
    if(Number(x.impuesto_activo)!==1||x.efecto!==CONCEPTOS[codigo]||!['APLICA','NO_APLICA'].includes(x.decision)||!x.validado_por||!x.validado_at||typeof x.justificacion!=='string'||!x.justificacion.trim()||typeof x.alcance!=='string'||!x.alcance.trim()) { motivos.push(codigo+': condicion no validada.'); continue; }
    if(x.decision==='APLICA') {
      try {
        if(Number(x.tarifa_activa)!==1||Number(x.tarifa_impuesto_id)!==Number(x.impuesto_id)||!vigente(x.tarifa_inicio,x.tarifa_fin,hoy)||x.escala!==(codigo==='RETEICA'?'POR_MIL':'PORCENTAJE')) error('Tarifa incompatible.');
        // Reutilizar la validacion decimal y de rango sin calcular sobre una venta.
        calcularMonto('0.00',x.tarifa,x.escala);
      } catch {
        motivos.push(codigo+': tarifa no vigente o incompatible.');
      }
    }
  }
  return {condiciones:rows,requiere_revision:motivos.length>0,motivos,compra_directa_autorizada:false};
}
module.exports=Object.freeze({calcularMonto,liquidar,consultarCondiciones});