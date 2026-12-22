'use strict';
const crypto = require('node:crypto');
const { isIP } = require('node:net');
const db = require('../../DB');
const { conTransaccion } = require('../compartidos/backend/transacciones');
const FINALIDADES = new Set(['PEDIDO', 'CONSULTA_PEDIDO', 'CANCELACION', 'COTIZACION']);
function error(message, status = 400) { return Object.assign(new Error(message), { status }); }
function normalizarCorreo(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw error('Correo no válido');
  const correo = value.trim().toLowerCase();
  if (correo.length > 254 || !/^[^\s@,;<>"()\\:\[\]]+@[^\s@,;<>"()\\:\[\]]+\.[^\s@,;<>"()\\:\[\]]+$/.test(correo)) throw error('Correo no válido');
  const [local, dominio] = correo.split('@');
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
      dominio.split('.').some(etiqueta => !etiqueta || etiqueta.startsWith('-') ||
        etiqueta.endsWith('-') || /[^\p{L}\p{N}\p{M}-]/u.test(etiqueta) || etiqueta.length > 63)) throw error('Correo no válido');
  return correo;
}
function secreto() {
  const s = process.env.TIENDA_OTP_SECRET;
  if (!s || Buffer.byteLength(s) < 32) throw error('Verificación no configurada', 503);
  return s;
}
function contextoHash(contexto) {
  if (typeof contexto !== 'string' || !contexto.length || contexto.length > 100000) throw error('Contexto inválido');
  return crypto.createHash('sha256').update(contexto).digest();
}
function hashCodigo(id, correo, finalidad, contexto, codigo) {
  return crypto.createHmac('sha256', secreto()).update(JSON.stringify([id, correo, finalidad, contexto.toString('hex'), codigo])).digest();
}
function iguales(a, b) { return Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && crypto.timingSafeEqual(a, b); }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function validar(datos) {
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) throw error('Datos inválidos');
  const correo = normalizarCorreo(datos.correo);
  if (!FINALIDADES.has(datos.finalidad)) throw error('Finalidad inválida');
  return { correo, finalidad: datos.finalidad, contexto: contextoHash(datos.contexto) };
}
function commitIncierto(causa) {
  const e = new Error('No se pudo confirmar el resultado de la transacción.', { cause: causa });
  e.code = 'COMERCIAL_COMMIT_INCIERTO';
  return e;
}
// La limpieza no debe ocultar el resultado de la transacción.
function descartarConexion(conn) {
  try { conn.destroy(); }
  catch (e) { console.error('[Tienda] Falló descarte de conexión OTP:', e?.code || e?.name || 'ERROR_DESCONOCIDO'); }
}
async function emitirCodigo(datos, enviarCodigo = ({ correo, codigo, expiraMinutos, finalidad }) => require('./correo').enviarCodigoVerificacion(correo, codigo, expiraMinutos, finalidad)) {
  const { correo, finalidad, contexto } = validar(datos);
  if (typeof enviarCodigo !== 'function') throw error('Servicio de correo no disponible', 503);
  // La IP debe proceder del servidor, no de un campo controlado por el cliente.
  let ip = typeof datos.ip === 'string' ? datos.ip : '';
  if (ip.toLowerCase().startsWith('::ffff:') && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  if (!isIP(ip)) throw error('Origen inválido');
  const id = crypto.randomUUID(), codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const hash = hashCodigo(id, correo, finalidad, contexto, codigo);
  const conn = await db.getConnection();
  let lock = false, destruida = false, iniciada = false, confirmando = false;
  try {
    const [[l]] = await conn.query("SELECT GET_LOCK('erp_tienda_otp_emision_v1',5) AS adquirido");
    lock = Number(l.adquirido) === 1;
    if (!lock) throw error('Intenta nuevamente', 503);
    await conn.beginTransaction();
    iniciada = true;
    const [[c]] = await conn.execute('SELECT COUNT(*) AS n FROM tienda_verificaciones WHERE correo=? AND created_at>=NOW()-INTERVAL 15 MINUTE', [correo]);
    const [[i]] = await conn.execute('SELECT COUNT(*) AS n FROM tienda_verificaciones WHERE ip_usuario=? AND created_at>=NOW()-INTERVAL 15 MINUTE', [ip]);
    if (Number(c.n) >= 3 || Number(i.n) >= 15) throw error('Demasiadas solicitudes. Intenta más tarde', 429);
    await conn.execute("UPDATE tienda_verificaciones SET estado='ANULADA' WHERE correo=? AND finalidad=? AND contexto_hash=? AND estado IN ('PENDIENTE','VERIFICADA')", [correo, finalidad, contexto]);
    await conn.execute('INSERT INTO tienda_verificaciones (correo,finalidad,solicitud_id,contexto_hash,codigo_hash,ip_usuario,expira_at) VALUES (?,?,?,?,?,?,NOW()+INTERVAL 5 MINUTE)', [correo, finalidad, id, contexto, hash, ip]);
    confirmando = true;
    await conn.commit();
    iniciada = false;
  } catch (e) {
    if (confirmando) {
      destruida = true;
      descartarConexion(conn);
      throw commitIncierto(e);
    }
    let revertida = false;
    if (iniciada) {
      try { await conn.rollback(); revertida = true; }
      catch (falloRollback) { console.error('[Tienda] Falló rollback OTP:', falloRollback?.code || falloRollback?.name || 'ERROR_DESCONOCIDO'); }
    }
    if (!revertida || e?.fatal) { destruida = true; descartarConexion(conn); }
    throw e;
  } finally {
    if (!destruida) {
      try {
        if (lock) {
          const [[r]] = await conn.query("SELECT RELEASE_LOCK('erp_tienda_otp_emision_v1') AS liberado");
          if (Number(r.liberado) !== 1) throw new Error('Bloqueo no liberado');
        }
      } catch (e) {
        destruida = true;
        descartarConexion(conn);
        console.error('[Tienda] No se pudo liberar el bloqueo OTP:', e?.code || e?.name || 'ERROR_DESCONOCIDO');
      } finally {
        if (!destruida) {
          try { conn.release(); }
          catch (e) {
            console.error('[Tienda] Falló liberación de conexión OTP:', e?.code || e?.name || 'ERROR_DESCONOCIDO');
            descartarConexion(conn);
          }
        }
      }
    }
  }
  try { await enviarCodigo({ correo, codigo, finalidad, expiraMinutos: 5 }); }
  catch {
    try { await db.execute("UPDATE tienda_verificaciones SET estado='ANULADA' WHERE solicitud_id=? AND estado IN ('PENDIENTE','VERIFICADA')", [id]); }
    catch { console.error('[Tienda] No se pudo anular una verificación tras fallo de correo'); }
    throw error('No fue posible enviar el código', 503);
  }
  const [[r]] = await db.execute("SELECT GREATEST(0,TIMESTAMPDIFF(SECOND,NOW(),expira_at)) AS segundos FROM tienda_verificaciones WHERE solicitud_id=? AND estado='PENDIENTE'", [id]);
  const segundos = Number(r?.segundos);
  if (!Number.isSafeInteger(segundos) || segundos <= 0) throw error('Código vencido o sustituido. Solicita uno nuevo', 409);
  return { solicitudId: id, expiraEnSegundos: segundos };
}
async function verificarCodigo(datos) {
  const { correo, finalidad, contexto } = validar(datos);
  const id = typeof datos.solicitudId === 'string' ? datos.solicitudId : '';
  const codigo = typeof datos.codigo === 'string' ? datos.codigo : '';
  if (!UUID.test(id) || !/^\d{6}$/.test(codigo)) throw error('Código inválido');
  const hash = hashCodigo(id, correo, finalidad, contexto, codigo);
  return conTransaccion(db, async conn => {
    const [[r]] = await conn.execute('SELECT *, expira_at>NOW() AS vigente FROM tienda_verificaciones WHERE solicitud_id=? FOR UPDATE', [id]);
    let ok = false;
    if (r && r.correo === correo && r.finalidad === finalidad && iguales(r.contexto_hash, contexto) && ['PENDIENTE', 'VERIFICADA'].includes(r.estado)) {
      const intentos = Number(r.intentos), max = Number(r.max_intentos);
      if (Number(r.vigente) !== 1) await conn.execute("UPDATE tienda_verificaciones SET estado='EXPIRADA' WHERE id=?", [r.id]);
      else if (Number.isSafeInteger(intentos) && intentos >= 0 && Number.isSafeInteger(max) && max > 0 && intentos < max) {
        ok = iguales(r.codigo_hash, hash);
        if (ok && r.estado === 'PENDIENTE') await conn.execute("UPDATE tienda_verificaciones SET estado='VERIFICADA',verificada_at=NOW() WHERE id=?", [r.id]);
        else if (!ok) await conn.execute('UPDATE tienda_verificaciones SET estado=?,intentos=? WHERE id=?', [intentos + 1 >= max ? 'BLOQUEADA' : r.estado, intentos + 1, r.id]);
      }
    }
    return { verificado: ok };
  });
}
// Consumir exclusivamente dentro de la transacción de la operación autorizada.
async function consumirVerificacion(conn, datos) {
  const { correo, finalidad, contexto } = validar(datos);
  const id = typeof datos.solicitudId === 'string' ? datos.solicitudId : '';
  const codigo = typeof datos.codigo === 'string' ? datos.codigo : '';
  if (!/^\d{6}$/.test(codigo) || !UUID.test(id)) throw error('Verificación inválida', 403);
  const hash = hashCodigo(id, correo, finalidad, contexto, codigo);
  const [r] = await conn.execute("UPDATE tienda_verificaciones SET estado='CONSUMIDA',consumida_at=NOW() WHERE solicitud_id=? AND correo=? AND finalidad=? AND contexto_hash=? AND codigo_hash=? AND estado='VERIFICADA' AND intentos<max_intentos AND expira_at>NOW()", [id, correo, finalidad, contexto, hash]);
  if (r.affectedRows !== 1) throw error('Verificación inválida o vencida', 403);
  const [[fila]] = await conn.execute('SELECT id FROM tienda_verificaciones WHERE solicitud_id=?', [id]);
  return fila.id;
}
module.exports = { normalizarCorreo, emitirCodigo, verificarCodigo, consumirVerificacion };