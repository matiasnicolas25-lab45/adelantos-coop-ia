/* ---------------- app de cuentas (web): datos, acceso con PIN, mensajes, pagos y facturas ---------------- */

const LIBRO_ID = "1o9hwDQ5Yww8bs38ue48hwM-nSSsrh-vwcL2f0c_32oM";
const RESTOSOFT_ID = "1wO-WdCuwm0PtuFtz_MdcFj-uZwXlMsmZ";   // carpeta donde se suben los Excel de Resto Soft
const ARCHIVO_CUENTAS = "DETALLE DE CONSUMOS DE CUENTAS CORRIENTES";
const ALIAS_PAGO = "caleta.ycr";
const RECARGO = 0.025;
const ZONA = "America/Argentina/Buenos_Aires";
const USUARIOS = [["Matías", "admin"], ["Raquel", "usuario"], ["Yoana", "usuario"], ["Belén", "usuario"], ["Romi", "usuario"], ["Yasmila", "usuario"], ["Ana", "usuario"]];

const HOJAS = {
  ACCESO: ["Nombre", "PIN", "Rol", "PIN equivocados seguidos", "Bloqueado (borrar para desbloquear)"],
  CONFIG: ["Dato", "Valor"],
  CLIENTES: ["Código", "Nombre en Resto Soft", "Saludo", "WhatsApp", "CUIT", "Condición IVA", "Revisado", "Teléfono en Resto Soft"],
  SALDOS: ["Período", "Código", "Nombre", "Teléfono", "Saldo anterior", "Saldo actual", "Desde", "Hasta"],
  MOVIMIENTOS: ["Período", "Código", "Fecha", "Comprobante", "Tipo", "Debe", "Haber", "Saldo", "Detalle"],
  ESTADO: ["Período", "Código", "Mensaje enviado", "Enviado por", "Pagó", "Marcado por", "Recargo sumado"],
  "RECARGOS COBRADOS": ["Fecha del pago", "Período", "Código", "Cliente", "Recargo", "Marcó el pago", "Cargado en Resto Soft el", "Cargado por"],
  FACTURAS: ["Fecha", "Quién", "Tipo", "Punto de venta", "Número", "Código cliente", "Receptor", "Documento", "Condición IVA",
    "Neto", "IVA 21%", "Total", "CAE", "Vence CAE", "Detalle", "PDF", "WhatsApp"],
  REGISTRO: ["Fecha", "Quién", "Acción", "Cliente", "Detalle"],
  CUIT: ["Texto de la lista CUIT CLIENTES", "CUIT", "Estado"],
  NOMBRES: ["Nombre en Resto Soft", "Cómo sale en el mensaje", "Revisar"],
  RECARGOS: ["Código", "Cliente", "Cargado en Resto Soft el", "Monto", "Miércoles incluidos", "Quién"],
  PENDIENTES: ["ID", "Cargado", "Quién", "Fecha", "Mesa", "Comprobante", "Nombre", "Saludo", "WhatsApp", "Total", "Detalle",
    "Mensaje enviado", "Enviado por", "Pagó", "Marcado por"],
};

let LIBRO_ABIERTO = null;   // se abre una sola vez por pedido
function libro() { return LIBRO_ABIERTO || (LIBRO_ABIERTO = SpreadsheetApp.openById(LIBRO_ID)); }
function hoja(nombre) {
  const lib = libro();
  let sh = lib.getSheetByName(nombre);
  if (!sh) {
    sh = lib.insertSheet(nombre);
    sh.getRange(1, 1, 1, HOJAS[nombre].length).setValues([HOJAS[nombre]]).setFontWeight("bold");
    sh.setFrozenRows(1);
  }
  return sh;
}
/** Las fechas que se guardan como texto la planilla las vuelve fecha: acá se leen siempre como "aaaa-mm-dd". */
function fTxt(v) { return v instanceof Date ? Utilities.formatDate(v, ZONA, "yyyy-MM-dd") : String(v == null ? "" : v); }
function hTxt(v) { return v instanceof Date ? Utilities.formatDate(v, ZONA, "dd/MM/yyyy HH:mm") : String(v == null ? "" : v); }
function filas(nombre) { const v = hoja(nombre).getDataRange().getValues(); v.shift(); return v; }
function ahoraTxt() { return Utilities.formatDate(new Date(), ZONA, "dd/MM/yyyy HH:mm"); }
function registrar(quien, accion, cliente, detalle) { hoja("REGISTRO").appendRow([ahoraTxt(), quien, accion, cliente || "", detalle || ""]); }

/** Crea las hojas y los usuarios. Se corre una vez desde el menú. */
function instalarApp() {
  Object.keys(HOJAS).forEach(hoja);
  const acc = hoja("ACCESO");
  if (acc.getLastRow() < 2) acc.getRange(2, 1, USUARIOS.length, 3).setValues(USUARIOS.map(u => [u[0], "", u[1]]));
  acc.getRange("B:B").setNumberFormat("@");
  hoja("CLIENTES").getRange("D:E").setNumberFormat("@");
  const cfg = hoja("CONFIG");
  if (!filas("CONFIG").some(r => String(r[0]) === DATO_INICIO_RECARGO)) cfg.appendRow([DATO_INICIO_RECARGO, ""]);
  if (cfg.getLastRow() < 2) cfg.getRange(2, 1, 3, 2).setValues([["Cuentas de Google que pueden abrir la app (separadas por coma)", Session.getActiveUser().getEmail()],
    ["Ingresos Brutos", ""], ["Inicio de actividades", ""]]);
  cfg.getRange("B:B").setNumberFormat("@");
  const def = libro().getSheetByName("Hoja 1") || libro().getSheetByName("Sheet1");
  if (def && def.getLastRow() === 0 && libro().getSheets().length > 1) libro().deleteSheet(def);
  SpreadsheetApp.getUi().alert("Listo. Agregá en CONFIG la cuenta de La Caleta (separada por coma) y después publicá la app (ver instrucciones).");
}

/* ---------- acceso ---------- */

function cuentasPermitidas() {
  const f = filas("CONFIG").filter(r => String(r[0]).indexOf("Cuentas de Google") === 0)[0];
  return String(f ? f[1] : "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
}
/**
 * La app ya no pide cuenta de Google: vive en la página de La Caleta (WordPress) y corre con la cuenta de Mat.
 * La protege el PIN de cada persona: a los 5 PIN equivocados seguidos ese usuario queda bloqueado
 * hasta que Matías lo desbloquee (desde la app o borrando la columna E de ACCESO).
 */
function cuentaOk() { return true; }
const MAX_ERRORES_PIN = 5;

/** Funciones que la pantalla puede pedir desde la página de La Caleta: {fn, args} → {ok, valor} o {ok:false, error}. */
const API = { nombresAcceso: nombresAcceso, entrar: entrar, datos: datos, importar: importar, marcar: marcar, guardarCliente: guardarCliente,
  listaCuit: listaCuit, sugerirCuit: sugerirCuit, facturar: facturar, ultimasFacturas: ultimasFacturas, pdfParaEnviar: pdfParaEnviar,
  notaCredito: notaCredito, revisarConArca: revisarConArca, leerMesa: leerMesa, guardarMesa: guardarMesa, pendientes: pendientes,
  marcarMesa: marcarMesa, resumenPdf: resumenPdf, desbloquear: desbloquear, guardarRecargo: guardarRecargo, cargarRecargos: cargarRecargos, archivoRecargos: archivoRecargos };

function doGet(e) {
  if (e && e.parameter && e.parameter.pantalla) {   // la página de La Caleta pide la pantalla y la muestra ella misma (así no sale el cartel de Google)
    return ContentService.createTextOutput(PANTALLA).setMimeType(ContentService.MimeType.TEXT);
  }
  return HtmlService.createHtmlOutput(PANTALLA).setTitle("Cuentas La Caleta")
    .addMetaTag("viewport", "width=device-width, initial-scale=1, maximum-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  let r;
  try {
    const q = JSON.parse(e.postData.contents);
    const f = Object.prototype.hasOwnProperty.call(API, q.fn) ? API[q.fn] : null;
    if (!f) throw new Error("Pedido desconocido.");
    r = { ok: true, valor: f.apply(null, Array.isArray(q.args) ? q.args : []) };
  } catch (err) {
    r = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

function nombresAcceso() {
  return filas("ACCESO").filter(r => r[0]).map(r => ({ nombre: String(r[0]), nuevo: false }));
}

/* ---------- recordar este celular ----------
 * Para entrar una vez y pasar de horarios a caja (y de vuelta) sin volver a poner el PIN.
 * Solo si la persona tilda "Recordarme en este celular" al entrar con su PIN de caja.
 * La llave queda en el celular (localStorage, compartido con la página de horarios porque las dos están en
 * lacaleta.ycr.com.ar) y acá en Propiedades del script ("celu_" + llave), con el nombre, una huella del PIN y
 * el vencimiento. Deja de andar sola si: pasan DIAS_RECORDAR días, la persona sale de ACCESO, queda bloqueada,
 * le cambian o borran el PIN, o toca Salir. No cambia quién puede entrar a caja: solo los que están en ACCESO.
 */
const DIAS_RECORDAR = 30;
function huellaPin(pin, llave) { return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, llave + "|" + pin)); }
function llaveValida(llave) { return /^[0-9a-f]{64}$/.test(String(llave || "")); }
function recordarCelu(nombre, pin) {
  const llave = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").toLowerCase();
  const props = PropertiesService.getScriptProperties(), ahora = Date.now();
  // de paso, borra las llaves vencidas
  Object.keys(props.getProperties()).forEach(function (k) {
    if (k.indexOf("celu_") !== 0) return;
    try { if (JSON.parse(props.getProperty(k)).vence < ahora) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
  props.setProperty("celu_" + llave, JSON.stringify({ nombre: nombre, huella: huellaPin(pin, llave), vence: ahora + DIAS_RECORDAR * 864e5 }));
  return llave;
}
function olvidarCelu(llave) {
  if (llaveValida(llave)) PropertiesService.getScriptProperties().deleteProperty("celu_" + llave);
  return null;
}
function entrarConCelu(llave) {
  const NO = "Volvé a poner tu PIN.";
  if (!llaveValida(llave)) throw new Error(NO);
  const props = PropertiesService.getScriptProperties(), guardada = props.getProperty("celu_" + llave);
  if (!guardada) throw new Error(NO);
  let c; try { c = JSON.parse(guardada); } catch (e) { props.deleteProperty("celu_" + llave); throw new Error(NO); }
  if (!(c.vence > Date.now())) { props.deleteProperty("celu_" + llave); throw new Error(NO); }
  const v = hoja("ACCESO").getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) !== c.nombre) continue;
    const pinHoy = String(v[i][1]).trim().replace(/^'/, "");
    if (String(v[i][4] || "").trim() || !pinHoy || huellaPin(pinHoy, llave) !== c.huella) break;
    const rol = String(v[i][2] || "usuario"), token = Utilities.getUuid();
    CacheService.getScriptCache().put("t_" + token, JSON.stringify({ nombre: c.nombre, rol: rol }), 6 * 3600);
    return { token: token, nombre: c.nombre, rol: rol, nuevo: false };
  }
  props.deleteProperty("celu_" + llave);
  throw new Error(NO);
}

/** Entrar con nombre y PIN. Con recordar = true devuelve además "celu", la llave para este celular.
 * Mismo nombre de función para no tocar la página de WordPress: pin "celu:LLAVE" entra con el celular recordado
 * y pin "olvidar:LLAVE" borra esa llave (botón Salir). */
function entrar(nombre, pin, recordar) {
  pin = String(pin || "");
  if (pin.indexOf("celu:") === 0) return entrarConCelu(pin.slice(5));
  if (pin.indexOf("olvidar:") === 0) return olvidarCelu(pin.slice(8));
  if (!/^\d{4}$/.test(pin)) throw new Error("El PIN son 4 números.");
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
  const sh = hoja("ACCESO"), v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) !== nombre) continue;
    const guardado = String(v[i][1]).trim().replace(/^'/, "");
    if (String(v[i][4] || "").trim()) throw new Error("Tu usuario está bloqueado por " + MAX_ERRORES_PIN + " PIN equivocados seguidos. Pedile a Matías que te desbloquee.");
    if (!guardado) throw new Error("Todavía no tenés PIN. Pedile a Matías que te lo cargue.");
    if (guardado !== pin) {
      const errores = (Number(v[i][3]) || 0) + 1;
      sh.getRange(i + 1, 4).setValue(errores);
      if (errores >= MAX_ERRORES_PIN) {
        sh.getRange(i + 1, 5).setValue("Bloqueado el " + ahoraTxt());
        registrar(nombre, "Usuario bloqueado", "", MAX_ERRORES_PIN + " PIN equivocados seguidos");
        throw new Error("PIN equivocado " + MAX_ERRORES_PIN + " veces seguidas: tu usuario quedó bloqueado. Pedile a Matías que te desbloquee.");
      }
      registrar(nombre, "PIN equivocado", "", errores + " de " + MAX_ERRORES_PIN);
      throw new Error("PIN equivocado. Te quedan " + (MAX_ERRORES_PIN - errores) + " intentos antes de que se bloquee.");
    }
    if (Number(v[i][3])) sh.getRange(i + 1, 4).setValue(0);
    const token = Utilities.getUuid();
    CacheService.getScriptCache().put("t_" + token, JSON.stringify({ nombre: nombre, rol: String(v[i][2] || "usuario") }), 6 * 3600);
    const r = { token: token, nombre: nombre, rol: String(v[i][2] || "usuario"), nuevo: false };
    if (recordar === true) r.celu = recordarCelu(nombre, guardado);
    return r;
  }
  throw new Error("Ese nombre no está en la lista de acceso.");
  } finally { lock.releaseLock(); }
}

/** Matías (admin) desbloquea a alguien que se equivocó 5 veces de PIN. */
function desbloquear(token, nombre) {
  const yo = quien(token);
  if (yo.rol !== "admin") throw new Error("Solo Matías puede desbloquear.");
  const sh = hoja("ACCESO"), v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) !== nombre) continue;
    sh.getRange(i + 1, 4, 1, 2).setValues([[0, ""]]);
    registrar(yo.nombre, "Desbloqueó a " + nombre);
    return true;
  }
  throw new Error("No encontré a " + nombre + ".");
}

function quien(token) {
  if (!cuentaOk()) throw new Error("Esta cuenta de Google no tiene permiso.");
  const s = CacheService.getScriptCache().get("t_" + token);
  if (!s) throw new Error("SESION");
  return JSON.parse(s);
}

/* ---------- Resto Soft: leer el Excel de cuentas corrientes ---------- */

function convertirAPlanilla(archivo) {
  const carpeta = DriveApp.getFileById(LIBRO_ID).getParents().next().getId();
  const r = UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + archivo.getId() + "/copy?supportsAllDrives=true", {
    method: "post", contentType: "application/json", muteHttpExceptions: true,
    headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ name: "temporal cuentas (se borra solo)", mimeType: "application/vnd.google-apps.spreadsheet", parents: [carpeta] }),
  });
  if (r.getResponseCode() !== 200) throw new Error("No se pudo leer el Excel de Resto Soft. Exportalo de nuevo desde Resto Soft y subilo a la carpeta RESTOSOFT.");
  return JSON.parse(r.getContentText()).id;
}

function aFecha(x) {
  if (x instanceof Date) return Utilities.formatDate(x, ZONA, "yyyy-MM-dd");
  const m = String(x).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2) : "";
}
function aNum(x) { if (typeof x === "number") return x; const t = String(x || "").replace(/\$/g, "").trim(); if (!t) return 0; return Number(t.indexOf(",") >= 0 ? t.replace(/\./g, "").replace(",", ".") : t) || 0; }

/** Misma lectura que scripts/cuentas_corrientes.py, sobre las filas del Excel convertido. */
function leerCuentas(valores) {
  const clientes = []; let cli = null, desde = "", hasta = "";
  valores.forEach(function (fila) {
    const a = fila[0], b = fila[1], debe = aNum(fila[2]), haber = aNum(fila[3]), saldo = aNum(fila[5]);
    const ta = typeof a === "string" ? a.trim() : a, tb = typeof b === "string" ? b.trim() : String(b || "");
    if (typeof ta === "string" && ta.indexOf("Cliente:") === 0) {
      const m = ta.slice(8).trim().match(/^\((\d+)\)\s*(.*)$/);
      cli = { codigo: m ? Number(m[1]) : 0, nombre: m ? m[2].trim() : ta.slice(8).trim(), tel: "", anterior: 0, actual: 0, movs: [] };
      clientes.push(cli);
    } else if (!cli) {
      return;
    } else if (typeof ta === "string" && ta.indexOf("Domicilio:") === 0) {
      // no se usa
    } else if (typeof ta === "string" && ta.indexOf("Telefono:") === 0) {
      cli.tel = ta.slice(9).trim();
    } else if (tb.indexOf("Saldo Anterior") >= 0) {
      cli.anterior = saldo; desde = aFecha(a) || desde;
    } else if (tb.indexOf("Saldo Actual") >= 0) {
      cli.actual = saldo; hasta = aFecha(a) || hasta;
    } else if (aFecha(a)) {
      cli.movs.push({ fecha: aFecha(a), comp: tb, debe: debe, haber: haber, saldo: saldo, items: [] });
    } else if (typeof a === "number" && tb && cli.movs.length) {
      cli.movs[cli.movs.length - 1].items.push({ cant: a, desc: tb, importe: haber });
    }
  });
  clientes.forEach(function (c) {
    c.movs.forEach(function (m) {
      m.tipo = m.comp.indexOf("RE") === 0 ? "Pago"
        : (m.items.length && m.items.every(i => i.desc === "ACTUALIZACION")) ? "Actualización" : "Consumo";
    });
  });
  return { clientes: clientes, desde: desde, hasta: hasta };
}

function normalizarWa(tel) {
  let d = String(tel || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.indexOf("549") === 0 && d.length === 13) return d;
  if (d.indexOf("54") === 0 && d.length >= 12) d = d.slice(2);
  if (d.indexOf("9") === 0 && d.length === 11) d = d.slice(1);
  if (d.indexOf("0") === 0) d = d.slice(1);
  const m = d.match(/^(\d{2,4})15(\d{6,8})$/);
  if (m && (m[1] + m[2]).length === 10) d = m[1] + m[2];
  if (d.length === 10) return "549" + d;
  if (d.indexOf("15") === 0 && d.length === 9) return "549341" + d.slice(2);
  return "";
}

function adivinarSaludo(nombre) {
  const limpio = String(nombre || "").split("(")[0].replace(/^\d+\s+/, "").trim();
  if (!limpio || /\b(S\.?A\.?|S\.?R\.?L\.?|SAS|COOP|CLUB|ESTUDIO|EMPRESA)\b/i.test(limpio)) return "";
  const p = limpio.split(/\s+/);
  const n = p.length > 1 ? p[p.length - 1] : p[0];
  return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
}

/** Nombre prolijo "de emergencia" para un producto que todavía no está en la hoja NOMBRES. */
function limpiarNombre(t) {
  let s = String(t || "").replace(/^\(EJ\)\s*/i, "").replace(/^\*+\s*/, "").replace(/^yachting\s+/i, "").replace(/\s+/g, " ").trim().toLowerCase();
  s = s.replace(/\bc\/\s*/g, "con ").replace(/\bj\s*y\s*q\b/g, "jamón y queso").replace(/\bgde\b/g, "grande").replace(/\bch\.?(?=\s|$)/g, "chico")
    .replace(/\bmila\b/g, "milanesa").replace(/\bemp\.?(?=\s|$)/g, "empanada").replace(/\bens\.?(?=\s|$)/g, "ensalada").replace(/\bagreg\.?\s*/g, "agregado de ")
    .replace(/\btalla\b/g, "tallarines").replace(/\bnoquis\b/g, "ñoquis").replace(/\bcafe\b/g, "café").replace(/\bpure\b/g, "puré");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function claveNombre(t) { return String(t || "").replace(/\s+/g, " ").trim().toUpperCase(); }
function mapaNombres() { const m = {}; filas("NOMBRES").forEach(r => { if (r[0] && r[1]) m[claveNombre(r[0])] = String(r[1]).trim(); }); return m; }

/** Cambia los renglones de un período por los nuevos, en una sola escritura. colsTexto: columnas (1 = A) que van como texto. */
function reemplazarPeriodo(sh, periodo, nuevas, colsTexto) {
  const v = sh.getDataRange().getValues(), ancho = HOJAS[sh.getName()].length;
  const quedan = v.slice(1).filter(r => r.join("") !== "" && fTxt(r[0]) !== periodo).map(r => r.slice(0, ancho).map(x => (x instanceof Date ? fTxt(x) : x)));
  const todas = quedan.concat(nuevas);
  if (v.length > 1) sh.getRange(2, 1, v.length - 1, Math.max(ancho, v[0].length)).clearContent();
  colsTexto.forEach(c => sh.getRange(2, c, Math.max(todas.length, 1), 1).setNumberFormat("@"));
  if (todas.length) sh.getRange(2, 1, todas.length, ancho).setValues(todas);
}

/** Busca el último Excel de cuentas corrientes en la carpeta RESTOSOFT y lo carga. */
/** Carga el Excel de cuentas corrientes de Resto Soft. Con base64: el archivo que se eligió en la compu (cualquier nombre).
 *  Sin archivo: el Excel más nuevo de la carpeta RESTOSOFT que tenga el formato de cuentas corrientes. */
function importar(token, base64, nombreArchivo) {
  const yo = quien(token);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error("Ya se está cargando un Excel. Esperá un minuto y volvé a tocar Cargar Excel nuevo.");
  try {
    let datos = null, ultimo = { getName: () => String(nombreArchivo || "Excel elegido") };
    if (base64) {
      try { datos = leerCuentas(leerXls(Array.from(Utilities.base64Decode(base64)))); }
      catch (e) { throw new Error("No pude leer ese archivo. Elegí el Excel que exporta Resto Soft (Detalle de consumos de cuentas corrientes)."); }
    } else {
      const archivos = [], it = DriveApp.getFolderById(RESTOSOFT_ID).getFiles();
      while (it.hasNext()) { const f = it.next(); if (/\.xls$/i.test(f.getName())) archivos.push(f); }
      archivos.sort((x, y) => y.getLastUpdated() - x.getLastUpdated());
      for (let i = 0; i < Math.min(archivos.length, 8) && !datos; i++) {
        try { const d = leerCuentas(leerXls(archivos[i].getBlob().getBytes())); if (d.hasta && d.clientes.length) { datos = d; ultimo = archivos[i]; } } catch (e) {}
      }
      if (!datos) throw new Error("No encontré un Excel de cuentas corrientes en la carpeta RESTOSOFT.");
    }
    if (!datos.hasta || !datos.clientes.length) throw new Error("Ese Excel no es el de cuentas corrientes. En Resto Soft exportá Clientes → Cuentas corrientes → Detalle de consumos.");
    const periodo = datos.hasta;
    // Cuentas que no se cargan: colonia (no socios, "27 …") y eventos ("EVENTO" en cualquier lugar del nombre). Se cambia en CONFIG.
    const fuera = listaNoCargar();
    datos.clientes = datos.clientes.filter(c => !cuentaExcluida(c.nombre, fuera));

    // Todo de una vez (borrar renglón por renglón tardaba tanto que Google cortaba la carga).
    const fs = [], fm = [];
    datos.clientes.forEach(function (c) {
      if (!c.movs.length && Math.abs(c.actual) < 1) return;
      fs.push([periodo, c.codigo, c.nombre, c.tel, c.anterior, c.actual, datos.desde, datos.hasta]);
      c.movs.forEach(m => fm.push([periodo, c.codigo, m.fecha, m.comp, m.tipo, m.debe, m.haber, m.saldo,
        m.items.map(i => i.cant + "× " + i.desc + " = " + i.importe).join(" | ")]));
    });
    reemplazarPeriodo(hoja("SALDOS"), periodo, fs, [1, 7, 8]);
    arrastrarEstado(periodo, fs, yo.nombre);
    reemplazarPeriodo(hoja("MOVIMIENTOS"), periodo, fm, [1, 3]);

    const cs = hoja("CLIENTES"), cv = cs.getDataRange().getValues(), ya = {};
    for (let i = 1; i < cv.length; i++) ya[String(cv[i][0])] = i;
    const nuevos = [];
    datos.clientes.forEach(function (c) {
      if (ya[String(c.codigo)]) { const f = cv[ya[String(c.codigo)]]; f[1] = c.nombre; f[7] = c.tel; return; }
      if (!c.movs.length && Math.abs(c.actual) < 1) return;
      nuevos.push([c.codigo, c.nombre, adivinarSaludo(c.nombre), normalizarWa(c.tel), "", "", "", c.tel]);
    });
    if (cv.length > 1) cs.getRange(2, 1, cv.length - 1, cv[0].length).setValues(cv.slice(1));
    if (nuevos.length) cs.getRange(cs.getLastRow() + 1, 1, nuevos.length, nuevos[0].length).setValues(nuevos);
    // productos nuevos: se agregan a NOMBRES con un nombre sugerido, para revisar
    const conocidos = mapaNombres(), nuevosNombres = {};
    datos.clientes.forEach(c => c.movs.forEach(m => m.items.forEach(i => {
      const k = claveNombre(i.desc);
      if (k && k !== "ACTUALIZACION" && !conocidos[k] && !nuevosNombres[k]) nuevosNombres[k] = [i.desc.trim(), limpiarNombre(i.desc), "SÍ"];
    })));
    const filasN = Object.keys(nuevosNombres).map(k => nuevosNombres[k]);
    if (filasN.length) { const sn = hoja("NOMBRES"); sn.getRange(sn.getLastRow() + 1, 1, filasN.length, 3).setValues(filasN); }
    hoja("CONFIG").appendRow(["Último Excel cargado", ultimo.getName() + " · " + ahoraTxt() + " · período " + datos.desde + " al " + datos.hasta]);
    registrar(yo.nombre, "Cargó el Excel de Resto Soft", "", ultimo.getName() + " (" + fs.length + " clientes)");
    CacheService.getScriptCache().remove("datos");
    return { clientes: fs.length, nuevos: nuevos.length, productosNuevos: filasN.length, desde: datos.desde, hasta: datos.hasta };
  } finally { lock.releaseLock(); }
}

/* ---------- recargo semanal calculado por la app (2,5 % cada miércoles sobre todo lo que se debe) ---------- */

const DATO_INICIO_RECARGO = "La app calcula los recargos desde (un miércoles)";

/* Cuentas que NO llevan el recargo del 2,5 % (pedido de Mat, 23/11/2026): las que en el nombre dicen alguna de
   estas palabras. Se cambia en CONFIG sin tocar el programa (separadas por coma, mayúsculas y acentos no importan). */
const DATO_SIN_RECARGO = "Sin recargo 2,5 % (cuentas cuyo nombre diga, separado por coma)";
const SIN_RECARGO_INICIAL = "DOMINE, COMISION, CRISTIA PEDRO";
function normalNombre(t) { return String(t == null ? "" : t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim(); }
function listaSinRecargo() {
  const f = filas("CONFIG").filter(r => String(r[0]) === DATO_SIN_RECARGO)[0];
  if (!f) { try { hoja("CONFIG").appendRow([DATO_SIN_RECARGO, SIN_RECARGO_INICIAL]); } catch (e) {} }
  return String(f ? f[1] : SIN_RECARGO_INICIAL).split(",").map(normalNombre).filter(String);
}
const DATO_NO_CARGAR = "Cuentas que no se cargan (nombre empieza con, separado por coma)";   // (en realidad: el nombre tiene esa palabra en cualquier lugar)
const NO_CARGAR_INICIAL = "27";   // colonia de verano (no socios): sus cuentas se llaman "27 APELLIDO …"
function listaNoCargar() {
  const f = filas("CONFIG").filter(r => String(r[0]) === DATO_NO_CARGAR)[0];
  if (!f) { try { hoja("CONFIG").appendRow([DATO_NO_CARGAR, NO_CARGAR_INICIAL]); } catch (e) {} }
  return String(f ? f[1] : NO_CARGAR_INICIAL).split(",").map(x => normalNombre(x)).filter(String);
}
/** true si el nombre tiene alguna de esas palabras como palabra entera, en cualquier lugar
 *  ("27 PEREZ" y "GOLY EVENTO" sí; "275 X" o "EVENTOS2" no). */
function cuentaExcluida(nombre, palabras) {
  const n = " " + normalNombre(nombre).replace(/[^A-Z0-9]+/g, " ") + " ";
  return palabras.some(p => { const q = normalNombre(p).replace(/[^A-Z0-9]+/g, " ").trim(); return q && n.indexOf(" " + q + " ") >= 0; });
}
function esSinRecargo(nombre, lista) { const n = normalNombre(nombre); return (lista || listaSinRecargo()).some(p => n.indexOf(p) >= 0); }
function fechaDato(nombre) {
  const f = filas("CONFIG").filter(r => String(r[0]) === nombre)[0];
  if (!f || f[1] === "" || f[1] == null) return "";
  if (f[1] instanceof Date) return Utilities.formatDate(f[1], ZONA, "yyyy-MM-dd");
  const t = String(f[1]).trim(), m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? m[3] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[1]).slice(-2) : (/^\d{4}-\d{2}-\d{2}$/.test(t) ? t : "");
}
function masDias(f, n) { const d = new Date(f + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function miercolesDesde(f) { const d = new Date(f + "T12:00:00Z"); return masDias(f, (3 - d.getUTCDay() + 7) % 7); }

/**
 * Recargos de los miércoles que todavía no están en Resto Soft. Cada miércoles: 2,5 % de lo que debe ese día
 * (saldo de Resto Soft a esa fecha + los recargos de la app de las semanas anteriores). Se reinicia cuando
 * alguien marca "Ya lo cargué en Resto Soft".
 */
function recargosApp(inicio, cargadoEl, anterior, movs, hoy) {
  if (!inicio) return { total: 0, semanas: [] };
  let desde = inicio;
  if (cargadoEl && cargadoEl >= desde) desde = masDias(cargadoEl, 1);
  const orden = movs.slice().sort((x, y) => (x.fecha < y.fecha ? -1 : x.fecha > y.fecha ? 1 : 0));
  const saldoAl = w => { let s = anterior; orden.forEach(m => { if (m.fecha <= w) s = m.saldo; }); return s; };
  const semanas = []; let acum = 0;
  for (let w = miercolesDesde(desde); w <= hoy; w = masDias(w, 7)) {
    const base = saldoAl(w) + acum;
    if (base >= 1) { const r = Math.round(base * RECARGO); acum += r; semanas.push([w, r]); }
  }
  return { total: acum, semanas: semanas };
}

function marcarRecargoCargado(token, codigo, nombre, monto, semanas) {
  const yo = quien(token);
  hoja("RECARGOS").appendRow([codigo, nombre, Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd"), Number(monto), Number(semanas), yo.nombre]);
  registrar(yo.nombre, "Cargó el recargo en Resto Soft", nombre, "$" + fmt(monto) + " (" + semanas + " miércoles)");
  return true;
}

/* ---------- datos para la pantalla ---------- */

function datos(token) {
  const yo = quien(token);
  const s = filas("SALDOS");
  if (!s.length) return { yo: yo, periodo: null, clientes: [], bloqueados: [] };
  const periodo = s.map(r => fTxt(r[0])).sort().pop();
  const cli = {}; filas("CLIENTES").forEach(r => cli[String(r[0])] = r);
  const est = {}; filas("ESTADO").forEach(r => { if (fTxt(r[0]) === periodo) est[String(r[1])] = r; });
  const fac = {}; filas("FACTURAS").forEach(r => { const k = String(r[5]); if (k) (fac[k] = fac[k] || []).push({ fecha: r[0], tipo: r[2], numero: r[4], total: r[11] }); });
  // MOVIMIENTOS es la hoja más grande (crece con cada Excel): se lee una sola vez.
  const mv = {}, todos = {};
  filas("MOVIMIENTOS").forEach(r => {
    if (fTxt(r[0]) === periodo) (mv[String(r[1])] = mv[String(r[1])] || []).push(r);
    if (r[4] === "Pago") { const k = String(r[1]), f = fTxt(r[2]); if (!todos[k] || f > todos[k]) todos[k] = f; }
  });
  let desde = "", hasta = periodo;
  const inicioRec = fechaDato(DATO_INICIO_RECARGO), hoy = Utilities.formatDate(new Date(), ZONA, "yyyy-MM-dd");
  const cargados = {}; filas("RECARGOS").forEach(r => { const k = String(r[0]), f = fTxt(r[2]); if (!cargados[k] || f > cargados[k]) cargados[k] = f; });
  const sinRec = listaSinRecargo();
  const lista = s.filter(r => fTxt(r[0]) === periodo).map(function (r) {
    desde = fTxt(r[6]);
    const k = String(r[1]), c = cli[k] || [], e = est[k] || [], m = mv[k] || [];
    const conDetalle = m.map(x => ({ fecha: fTxt(x[2]), tipo: x[4], importe: x[4] === "Pago" ? Number(x[6]) : Number(x[5]), saldo: Number(x[7]), detalle: String(x[8] || "") }));
    const sinRecargo = esSinRecargo(r[2], sinRec);
    const rec = sinRecargo ? { total: 0, semanas: [] } : recargosApp(inicioRec, cargados[k] || "", Number(r[4]), m.map(x => ({ fecha: fTxt(x[2]), saldo: Number(x[7]) })), hoy);
    return {
      codigo: Number(k), nombre: String(r[2]), saludo: String(c[2] || ""), wa: String(c[3] || ""), cuit: String(c[4] || ""),
      cond: String(c[5] || ""), revisado: String(c[6] || "") === "SÍ", tel: String(r[3] || ""),
      anterior: Number(r[4]), actual: Number(r[5]), movs: conDetalle, ultimoPago: todos[k] || "",
      enviado: hTxt(e[2] || ""), enviadoPor: String(e[3] || ""), pago: hTxt(e[4] || ""), pagoPor: String(e[5] || ""),
      facturas: fac[k] || [], recargoApp: rec.total, recargoSemanas: rec.semanas, recargoSumado: sinRecargo ? 0 : Number(e[6]) || 0, sinRecargo: sinRecargo,
    };
  });
  const bloqueados = yo.rol === "admin" ? filas("ACCESO").filter(r => r[0] && String(r[4] || "").trim()).map(r => String(r[0])) : [];
  return { yo: yo, periodo: { desde: desde, hasta: hasta }, clientes: lista, alias: ALIAS_PAGO, recargo: RECARGO, nombres: mapaNombres(), recargosCobrados: recargosSinCargar(), bloqueados: bloqueados };
}

function guardarCliente(token, codigo, d) {
  const yo = quien(token);
  const wa = normalizarWa(d.wa);
  if (d.wa && !wa) throw new Error("Ese número de WhatsApp no parece válido. Ponelo con característica, por ejemplo 341 5123456.");
  const cuit = String(d.cuit || "").replace(/\D/g, "");
  if (cuit && !cuitValido(cuit)) throw new Error("Ese CUIT no es válido. Revisá los 11 números.");
  const cs = hoja("CLIENTES"), v = cs.getDataRange().getValues();
  let fila = 0; for (let i = 1; i < v.length; i++) if (String(v[i][0]) === String(codigo)) fila = i + 1;
  if (!fila) { cs.appendRow([codigo, d.nombre || "", "", "", "", "", "", ""]); fila = cs.getLastRow(); }
  cs.getRange(fila, 3, 1, 5).setValues([[String(d.saludo || "").trim(), wa, cuit, String(d.cond || ""), "SÍ"]]);
  registrar(yo.nombre, "Actualizó datos del cliente", d.nombre || codigo, "saludo: " + (d.saludo || "") + ", WhatsApp: " + (wa || "-") + ", CUIT: " + (cuit || "-"));
  return { wa: wa, cuit: cuit };
}

function marcar(token, codigo, nombre, que, valor) {
  const yo = quien(token), periodo = filas("SALDOS").map(r => fTxt(r[0])).sort().pop() || "";
  if (!periodo) throw new Error("Primero cargá el Excel de Resto Soft.");
  const sh = hoja("ESTADO"), v = sh.getDataRange().getValues();
  let fila = 0; for (let i = 1; i < v.length; i++) if (fTxt(v[i][0]) === periodo && String(v[i][1]) === String(codigo)) fila = i + 1;
  if (!fila) { sh.appendRow([periodo, codigo, "", "", "", ""]); fila = sh.getLastRow(); }
  const col = que === "enviado" ? 3 : 5;
  sh.getRange(fila, col, 1, 2).setValues([[valor ? ahoraTxt() : "", valor ? yo.nombre : ""]]);
  registrar(yo.nombre, que === "enviado" ? "Mandó el WhatsApp" : (valor ? "Marcó que pagó" : "Sacó la marca de pago"), nombre, "período " + periodo);
  if (que === "pago") anotarRecargoCobrado(periodo, codigo, nombre, valor ? Number(sh.getRange(fila, 7).getValue()) || 0 : 0, yo.nombre);
  return true;
}

/* ---------- recargos 2,5 % cobrados: se juntan para cargarlos todos juntos en Resto Soft ---------- */

/** Guarda el recargo que se sumó con el botón (0 = se sacó), para que quede aunque se cierre la app. */
function guardarRecargo(token, codigo, nombre, monto) {
  const yo = quien(token), periodo = filas("SALDOS").map(r => fTxt(r[0])).sort().pop() || "";
  if (!periodo) throw new Error("Primero cargá el Excel de Resto Soft.");
  if (Number(monto) > 0 && esSinRecargo(nombre)) throw new Error(nombre + " no lleva recargo (ver CONFIG: " + DATO_SIN_RECARGO + ").");
  const sh = hoja("ESTADO"), v = sh.getDataRange().getValues();
  if (!String(v[0][6] || "")) sh.getRange(1, 7).setValue("Recargo sumado").setFontWeight("bold");
  let fila = 0; for (let i = 1; i < v.length; i++) if (fTxt(v[i][0]) === periodo && String(v[i][1]) === String(codigo)) fila = i + 1;
  if (!fila) { sh.appendRow([periodo, codigo, "", "", "", "", ""]); fila = sh.getLastRow(); }
  monto = Math.round(Number(monto) || 0);
  sh.getRange(fila, 7).setValue(monto > 0 ? monto : "");
  registrar(yo.nombre, monto > 0 ? "Sumó el recargo " + (RECARGO * 100) + "%" : "Sacó el recargo", nombre, monto > 0 ? "$" + fmt(monto) : "");
  // si ya estaba marcado como pagado, el recargo cobrado se actualiza
  if (String(v[fila - 1] ? v[fila - 1][4] || "" : "")) anotarRecargoCobrado(periodo, codigo, nombre, monto, yo.nombre);
  return true;
}

/** Deja un renglón por cliente y período con el recargo cobrado (o lo saca si ya no corresponde). Los ya cargados en Resto Soft no se tocan. */
function anotarRecargoCobrado(periodo, codigo, nombre, monto, quienNombre) {
  const sh = hoja("RECARGOS COBRADOS"), v = sh.getDataRange().getValues();
  let fila = 0;
  for (let i = 1; i < v.length; i++) if (fTxt(v[i][1]) === periodo && String(v[i][2]) === String(codigo) && !String(v[i][6] || "")) fila = i + 1;
  if (monto > 0) {
    const r = [[ahoraTxt(), periodo, codigo, nombre, monto, quienNombre, "", ""]];
    if (fila) sh.getRange(fila, 1, 1, 8).setValues(r); else sh.getRange(sh.getLastRow() + 1, 1, 1, 8).setValues(r);
  } else if (fila) sh.deleteRow(fila);
}

/**
 * Al cargar un Excel nuevo, lo que se hizo con el anterior no se pierde: si el cliente sigue debiendo,
 * pasan la marca de "mensaje enviado" y el recargo sumado. Si pagó todo con el recargo (en Resto Soft queda
 * a favor justo el recargo), el recargo se anota solo como cobrado.
 */
function arrastrarEstado(periodo, saldos, quienNombre) {
  const sh = hoja("ESTADO"), v = sh.getDataRange().getValues(), ya = {}, ult = {}, cli = {};
  saldos.forEach(r => cli[String(r[1])] = { nombre: String(r[2]), actual: Number(r[5]) });
  for (let i = 1; i < v.length; i++) {
    const p = fTxt(v[i][0]), k = String(v[i][1]);
    if (p === periodo) ya[k] = true;
    else if (p < periodo && (!ult[k] || p >= fTxt(ult[k][0]))) ult[k] = v[i];
  }
  const antes = {}; filas("SALDOS").forEach(r => { const p = fTxt(r[0]); if (p !== periodo) antes[p + "|" + String(r[1])] = Number(r[5]); });
  const nuevas = [];
  Object.keys(ult).forEach(function (k) {
    const e = ult[k], c = cli[k];
    if (ya[k] || !c || String(e[4] || "")) return;          // ya está, no figura más, o ya se marcó que pagó
    const rec = Number(e[6]) || 0;
    if (rec > 0 && c.actual <= -rec + 1) { anotarRecargoCobrado(fTxt(e[0]), k, c.nombre, rec, quienNombre + " (automático: pagó con el recargo)"); return; }
    if (c.actual < 1) return;                                 // pagó sin el recargo, o está al día
    const previo = antes[fTxt(e[0]) + "|" + k];
    if (previo == null || Math.abs(previo - c.actual) >= 1) return;   // la deuda cambió: hay que mandarle el resumen nuevo
    if (!String(e[2] || "") && !rec) return;
    nuevas.push([periodo, Number(k), e[2], e[3], "", "", rec || ""]);
  });
  if (nuevas.length) sh.getRange(sh.getLastRow() + 1, 1, nuevas.length, 7).setValues(nuevas);
}

function recargosSinCargar() {
  const out = [];
  filas("RECARGOS COBRADOS").forEach(r => { if (!String(r[6] || "") && Number(r[4]) > 0) out.push({ fecha: hTxt(r[0]), cliente: String(r[3]), monto: Number(r[4]), quien: String(r[5]) }); });
  return out;
}

/** "Ya los cargué en Resto Soft": marca todos los pendientes como cargados. */
function cargarRecargos(token, lista) {
  // Con lista: arma el archivo de recargos para Resto Soft (pasa por acá porque la página /caja de WordPress
  // solo deja llamar a las funciones de su lista, y esta ya estaba).
  if (Array.isArray(lista)) return archivoRecargos(token, lista);
  const yo = quien(token), sh = hoja("RECARGOS COBRADOS"), v = sh.getDataRange().getValues();
  let n = 0, total = 0;
  for (let i = 1; i < v.length; i++) if (!String(v[i][6] || "") && Number(v[i][4]) > 0) {
    sh.getRange(i + 1, 7, 1, 2).setValues([[ahoraTxt(), yo.nombre]]); n++; total += Number(v[i][4]);
  }
  if (n) registrar(yo.nombre, "Cargó los recargos cobrados en Resto Soft", "", n + " recargos · $" + fmt(total));
  return { n: n, total: total };
}

/* ---------- CUIT ---------- */

function cuitValido(c) {
  c = String(c || "").replace(/\D/g, "");
  if (c.length !== 11) return false;
  const m = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]; let s = 0;
  for (let i = 0; i < 10; i++) s += Number(c[i]) * m[i];
  let v = 11 - (s % 11); v = v === 11 ? 0 : v === 10 ? 9 : v;
  return v === Number(c[10]);
}

function sinTildes(t) { return String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }

/** CUIT de la lista vieja (hoja CUIT) que coinciden con alguna palabra del nombre del cliente. */
function sugerirCuit(token, nombre) {
  quien(token);
  const palabras = sinTildes(nombre).split(/[^a-z]+/).filter(p => p.length >= 4);
  if (!palabras.length) return [];
  return filas("CUIT").filter(r => cuitValido(r[1]) && palabras.some(p => sinTildes(r[0]).indexOf(p) >= 0))
    .map(r => ({ texto: String(r[0]), cuit: String(r[1]).replace(/\D/g, "") })).slice(0, 6);
}

/** Busca en la hoja CUIT por lo que se escribe (nombre, apellido o empresa): tienen que aparecer todas las palabras. */
function buscarCuit(token, texto) {
  quien(token);
  const palabras = sinTildes(texto).split(/[^a-z0-9]+/).filter(p => p.length >= 2);
  if (!palabras.length) return [];
  return filas("CUIT").filter(r => cuitValido(r[1]) && palabras.every(p => sinTildes(r[0] + " " + r[1]).indexOf(p) >= 0))
    .map(filaCuit).slice(0, 8);
}
function filaCuit(r) {
  return { texto: String(r[0]), cuit: String(r[1]).replace(/\D/g, ""), nombre: String(r[0]).replace(/<[^>]*>/g, "").replace(/CUIT/i, "").replace(/[\d-]{9,}/g, "").replace(/[():]/g, " ").replace(/\s+/g, " ").trim() };
}
/** Toda la lista de CUIT de una vez, para buscar en la pantalla sin esperar. */
function listaCuit(token) {
  quien(token);
  return filas("CUIT").filter(r => cuitValido(r[1])).map(filaCuit);
}

/* ---------- facturas A y B ---------- */

const COND_IVA = { "1": "Responsable inscripto", "6": "Monotributista", "4": "Exento", "5": "Consumidor final" };
const DOC = { "80": "CUIT", "96": "DNI", "99": "Sin identificar" };

function dosDec(n) { return Math.round(n * 100) / 100; }
function fmt(n) { return dosDec(n).toFixed(2); }

/**
 * Hace la factura en ARCA. f = {codigo, nombre, tipo: "A"|"B", total, cond, docTipo, docNro, detalle, domicilio}
 * El total ya tiene el IVA incluido (21 %).
 */
function facturar(token, f) {
  const yo = quien(token);
  const tipo = f.tipo === "A" ? 1 : f.tipo === "B" ? 6 : 0;
  if (!tipo) throw new Error("Elegí factura A o B.");
  const total = dosDec(Number(f.total));
  if (!(total > 0)) throw new Error("Poné el importe total.");
  if (total > 50000000) throw new Error("El importe parece muy alto. Revisalo.");
  let cond = String(f.cond || ""), docTipo = String(f.docTipo || ""), docNro = String(f.docNro || "").replace(/\D/g, "");
  if (tipo === 1) {
    if (cond !== "1" && cond !== "6") throw new Error("La factura A es para responsables inscriptos o monotributistas.");
    docTipo = "80";
    if (!cuitValido(docNro)) throw new Error("El CUIT no es válido. Revisá los 11 números.");
  } else {
    if (cond !== "5" && cond !== "4") cond = "5";
    if (docTipo === "80" && !cuitValido(docNro)) throw new Error("El CUIT no es válido.");
    if (docTipo === "96" && !(docNro.length >= 7 && docNro.length <= 8)) throw new Error("El DNI tiene que tener 7 u 8 números.");
    if (docTipo !== "80" && docTipo !== "96") { docTipo = "99"; docNro = "0"; }
  }
  // Condición de venta (como en Comprobantes en línea). Sale impresa en la factura; si no viene, "Otra" como antes.
  const PAGOS = ["Contado", "Tarjeta de Débito", "Tarjeta de Crédito", "Cuenta Corriente", "Cheque", "Transferencia Bancaria", "Otra", "Otros medios de pago electrónico"];
  const venta = PAGOS.indexOf(String(f.venta || "")) >= 0 ? String(f.venta) : "Otra";
  const waFac = String(f.wa || "").trim() ? normalizarWa(f.wa) : "";
  if (String(f.wa || "").trim() && !waFac) throw new Error("Ese WhatsApp no parece válido. Ponelo con característica, por ejemplo 341 5123456, o dejalo vacío.");
  const neto = dosDec(total / 1.21), iva = dosDec(total - neto);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const ult = ultimoAutorizado(tipo);
    recuperarFaltantes(tipo, ult);   // si una factura anterior quedó aprobada en ARCA pero no anotada, la anota antes de seguir
    const n = ult + 1, hoy = Utilities.formatDate(new Date(), ZONA, "yyyyMMdd");
    // Igual que en Comprobantes en línea: "Productos y Servicios" (concepto 3), período facturado y vto. del pago = día de la factura.
    const desde = hoy, hasta = hoy;
    const det = "<ar:FECAEDetRequest><ar:Concepto>3</ar:Concepto><ar:DocTipo>" + docTipo + "</ar:DocTipo><ar:DocNro>" + docNro + "</ar:DocNro>" +
      "<ar:CbteDesde>" + n + "</ar:CbteDesde><ar:CbteHasta>" + n + "</ar:CbteHasta><ar:CbteFch>" + hoy + "</ar:CbteFch>" +
      "<ar:ImpTotal>" + fmt(total) + "</ar:ImpTotal><ar:ImpTotConc>0</ar:ImpTotConc><ar:ImpNeto>" + fmt(neto) + "</ar:ImpNeto>" +
      "<ar:ImpOpEx>0</ar:ImpOpEx><ar:ImpTrib>0</ar:ImpTrib><ar:ImpIVA>" + fmt(iva) + "</ar:ImpIVA>" +
      "<ar:FchServDesde>" + desde + "</ar:FchServDesde><ar:FchServHasta>" + hasta + "</ar:FchServHasta><ar:FchVtoPago>" + hoy + "</ar:FchVtoPago>" +
      "<ar:MonId>PES</ar:MonId><ar:MonCotiz>1</ar:MonCotiz><ar:CondicionIVAReceptorId>" + cond + "</ar:CondicionIVAReceptorId>" +
      "<ar:Iva><ar:AlicIva><ar:Id>5</ar:Id><ar:BaseImp>" + fmt(neto) + "</ar:BaseImp><ar:Importe>" + fmt(iva) + "</ar:Importe></ar:AlicIva></ar:Iva>" +
      "</ar:FECAEDetRequest>";
    const r = wsfe("FECAESolicitar", "<ar:FeCAEReq><ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>" + PUNTO_VENTA + "</ar:PtoVta><ar:CbteTipo>" + tipo +
      "</ar:CbteTipo></ar:FeCabReq><ar:FeDetReq>" + det + "</ar:FeDetReq></ar:FeCAEReq>");
    const resp = xmlTag(r, "FECAEDetResponse");
    if (xmlTag(resp, "Resultado") !== "A") {
      const obs = xmlTag(resp, "Observaciones");
      throw new Error("ARCA rechazó la factura: " + (desescapar(xmlTag(obs, "Msg")) || "sin detalle") + (obs ? " (código " + xmlTag(obs, "Code") + ")" : ""));
    }
    const cae = xmlTag(resp, "CAE"), vto = xmlTag(resp, "CAEFchVto");
    const numero = ("0000" + PUNTO_VENTA).slice(-5) + "-" + ("0000000" + n).slice(-8);
    const receptor = String(f.nombre || "").trim() || "Consumidor final";
    const sh = hoja("FACTURAS");
    sh.appendRow([ahoraTxt(), yo.nombre, "Factura " + f.tipo, PUNTO_VENTA, numero, f.codigo || "", receptor,
      (DOC[docTipo] || "") + (docTipo !== "99" ? " " + docNro : ""), COND_IVA[cond], neto, iva, total, cae,
      vto.slice(6, 8) + "/" + vto.slice(4, 6) + "/" + vto.slice(0, 4), String(f.detalle || "") + (f.domicilio ? " · Domicilio: " + f.domicilio : ""), "", waFac]);
    const filaFac = sh.getLastRow();
    if (docTipo === "80" && !filas("CUIT").some(r => String(r[1]).replace(/\D/g, "") === docNro)) hoja("CUIT").appendRow([receptor + " " + docNro, docNro, "OK (agregado por una factura)"]);
    registrar(yo.nombre, "Hizo la factura " + f.tipo + " " + numero, receptor, "$" + fmt(total) + " · CAE " + cae + " · Pago: " + venta);
    let pdf = "", errPdf = "";
    try {
      pdf = facturaPdf({ tipo: f.tipo, n: n, fecha: new Date(), docTipo: docTipo, docNro: docNro, nombre: receptor, domicilio: f.domicilio || "",
        cond: cond, neto: neto, iva: iva, total: total, cae: cae, vto: vto, detalle: f.detalle, desde: desde, hasta: hasta, vtoPago: hoy,
        venta: venta });
      sh.getRange(filaFac, 16).setValue(pdf);
    } catch (e) { errPdf = "La factura está hecha en ARCA, pero no se pudo armar el PDF: " + e.message; }
    return { numero: numero, cae: cae, vence: vto.slice(6, 8) + "/" + vto.slice(4, 6) + "/" + vto.slice(0, 4), total: total, neto: neto, iva: iva, tipo: f.tipo, pdf: pdf, errPdf: errPdf, wa: waFac };
  } finally { lock.releaseLock(); }
}

/* ---------- comprobantes: último número, recuperar los que no quedaron anotados, nota de crédito ---------- */

const ETIQUETA_CBTE = { 1: "Factura A", 6: "Factura B", 3: "Nota de crédito A", 8: "Nota de crédito B" };
function numeroCbte(n) { return ("0000" + PUNTO_VENTA).slice(-5) + "-" + ("0000000" + n).slice(-8); }
function ultimoAutorizado(tipo) {
  return Number(xmlTag(wsfe("FECompUltimoAutorizado", "<ar:PtoVta>" + PUNTO_VENTA + "</ar:PtoVta><ar:CbteTipo>" + tipo + "</ar:CbteTipo>"), "CbteNro"));
}
function aaaammdd(t) { t = String(t || ""); return t.slice(6, 8) + "/" + t.slice(4, 6) + "/" + t.slice(0, 4); }

/**
 * Compara los últimos 10 números que ARCA aprobó con la hoja FACTURAS. Si alguno no está anotado
 * (por ejemplo, se cortó internet justo después de que ARCA lo aprobó), lo trae de ARCA y lo anota.
 * Devuelve los números que agregó.
 */
function recuperarFaltantes(tipo, ult) {
  const etiqueta = ETIQUETA_CBTE[tipo], anotados = {};
  filas("FACTURAS").forEach(r => { if (String(r[2]) === etiqueta) anotados[String(r[4]).trim()] = true; });
  const agregados = [];
  for (let n = Math.max(1, ult - 9); n <= ult; n++) {
    const numero = numeroCbte(n);
    if (anotados[numero]) continue;
    const r = xmlTag(wsfe("FECompConsultar", "<ar:FeCompConsReq><ar:CbteTipo>" + tipo + "</ar:CbteTipo><ar:CbteNro>" + n + "</ar:CbteNro><ar:PtoVta>" + PUNTO_VENTA + "</ar:PtoVta></ar:FeCompConsReq>"), "ResultGet");
    if (!r) continue;
    const docTipo = xmlTag(r, "DocTipo"), docNro = xmlTag(r, "DocNro"), cond = xmlTag(r, "CondicionIVAReceptorId");
    const conCuit = docTipo === "80" ? filas("CUIT").filter(x => String(x[1]).replace(/\D/g, "") === docNro)[0] : null;
    const receptor = conCuit ? String(conCuit[0]).replace(/[\d-]{9,}/g, "").trim() : docTipo === "99" ? "Consumidor final" : "(recuperada de ARCA)";
    hoja("FACTURAS").appendRow([aaaammdd(xmlTag(r, "CbteFch")), "ARCA (recuperada)", etiqueta, PUNTO_VENTA, numero, "", receptor,
      (DOC[docTipo] || "") + (docTipo !== "99" ? " " + docNro : ""), COND_IVA[cond] || "", Number(xmlTag(r, "ImpNeto")), Number(xmlTag(r, "ImpIVA")),
      Number(xmlTag(r, "ImpTotal")), xmlTag(r, "CodAutorizacion"), aaaammdd(xmlTag(r, "FchVto")),
      "Recuperada de ARCA: estaba aprobada pero no había quedado anotada", "", ""]);
    registrar("App", "Recuperó de ARCA " + etiqueta + " " + numero, receptor, "$" + fmt(Number(xmlTag(r, "ImpTotal"))) + " · CAE " + xmlTag(r, "CodAutorizacion"));
    agregados.push(etiqueta + " " + numero);
  }
  return agregados;
}

/** Botón "Revisar con ARCA": busca en los cuatro tipos de comprobante si quedó alguno sin anotar. */
function revisarConArca(token) {
  quien(token);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    let todos = [];
    [1, 6, 3, 8].forEach(t => { todos = todos.concat(recuperarFaltantes(t, ultimoAutorizado(t))); });
    return todos;
  } finally { lock.releaseLock(); }
}

/** Fecha de la hoja ("11/11/2026 19:28" o fecha de Sheets) → "20261111". */
function fechaArca(v) {
  if (v instanceof Date) return Utilities.formatDate(v, ZONA, "yyyyMMdd");
  const m = String(v || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!m) throw new Error("No entiendo la fecha de la factura: " + v);
  return m[3] + ("0" + m[2]).slice(-2) + ("0" + m[1]).slice(-2);
}

/**
 * Nota de crédito sobre una factura de la hoja FACTURAS (total o parcial).
 * f = {numero: "00005-00000001", tipo: "A"|"B", monto, motivo, wa}
 */
function notaCredito(token, f) {
  const yo = quien(token);
  const tipoFac = f.tipo === "A" ? "A" : f.tipo === "B" ? "B" : "";
  if (!tipoFac) throw new Error("No sé de qué factura es la nota de crédito.");
  const v = filas("FACTURAS");
  const fac = v.filter(r => String(r[2]) === "Factura " + tipoFac && String(r[4]).trim() === String(f.numero).trim())[0];
  if (!fac) throw new Error("No encontré la factura " + tipoFac + " " + f.numero + " en la hoja FACTURAS.");
  const totalFac = dosDec(Number(fac[11]));
  const asoc = "Factura " + tipoFac + " " + String(fac[4]).trim();
  const ya = v.filter(r => /^Nota de crédito/.test(String(r[2])) && String(r[14]).indexOf(asoc) >= 0).reduce((a, r) => a + Number(r[11]), 0);
  const queda = dosDec(totalFac - ya);
  if (queda < 0.01) throw new Error("Esa factura ya está anulada entera con notas de crédito.");
  const monto = dosDec(Number(f.monto || queda));
  if (!(monto > 0)) throw new Error("Poné el importe de la nota de crédito.");
  if (monto > queda + 0.001) throw new Error("La nota de crédito no puede ser mayor que lo que queda de la factura (" + fmt(queda) + ").");
  const waNc = String(f.wa || "").trim() ? normalizarWa(f.wa) : String(fac[16] || "");
  if (String(f.wa || "").trim() && !waNc) throw new Error("Ese WhatsApp no parece válido. Ponelo con característica, por ejemplo 341 5123456, o dejalo vacío.");
  const docTxt = String(fac[7] || "");
  const docTipo = /^CUIT/i.test(docTxt) ? "80" : /^DNI/i.test(docTxt) ? "96" : "99";
  const docNro = docTipo === "99" ? "0" : docTxt.replace(/\D/g, "");
  const cond = Object.keys(COND_IVA).filter(k => COND_IVA[k] === String(fac[8]))[0] || (tipoFac === "A" ? "1" : "5");
  const tipo = tipoFac === "A" ? 3 : 8, tipoAsoc = tipoFac === "A" ? 1 : 6;
  const nAsoc = Number(String(fac[4]).split("-")[1]), fchAsoc = fechaArca(fac[0]);
  const neto = dosDec(monto / 1.21), iva = dosDec(monto - neto);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const ult = ultimoAutorizado(tipo);
    recuperarFaltantes(tipo, ult);
    const n = ult + 1, hoy = Utilities.formatDate(new Date(), ZONA, "yyyyMMdd");
    const det = "<ar:FECAEDetRequest><ar:Concepto>3</ar:Concepto><ar:DocTipo>" + docTipo + "</ar:DocTipo><ar:DocNro>" + docNro + "</ar:DocNro>" +
      "<ar:CbteDesde>" + n + "</ar:CbteDesde><ar:CbteHasta>" + n + "</ar:CbteHasta><ar:CbteFch>" + hoy + "</ar:CbteFch>" +
      "<ar:ImpTotal>" + fmt(monto) + "</ar:ImpTotal><ar:ImpTotConc>0</ar:ImpTotConc><ar:ImpNeto>" + fmt(neto) + "</ar:ImpNeto>" +
      "<ar:ImpOpEx>0</ar:ImpOpEx><ar:ImpTrib>0</ar:ImpTrib><ar:ImpIVA>" + fmt(iva) + "</ar:ImpIVA>" +
      "<ar:FchServDesde>" + fchAsoc + "</ar:FchServDesde><ar:FchServHasta>" + fchAsoc + "</ar:FchServHasta><ar:FchVtoPago>" + hoy + "</ar:FchVtoPago>" +
      "<ar:MonId>PES</ar:MonId><ar:MonCotiz>1</ar:MonCotiz><ar:CondicionIVAReceptorId>" + cond + "</ar:CondicionIVAReceptorId>" +
      "<ar:CbtesAsoc><ar:CbteAsoc><ar:Tipo>" + tipoAsoc + "</ar:Tipo><ar:PtoVta>" + PUNTO_VENTA + "</ar:PtoVta><ar:Nro>" + nAsoc + "</ar:Nro>" +
      "<ar:Cuit>" + CUIT + "</ar:Cuit><ar:CbteFch>" + fchAsoc + "</ar:CbteFch></ar:CbteAsoc></ar:CbtesAsoc>" +
      "<ar:Iva><ar:AlicIva><ar:Id>5</ar:Id><ar:BaseImp>" + fmt(neto) + "</ar:BaseImp><ar:Importe>" + fmt(iva) + "</ar:Importe></ar:AlicIva></ar:Iva>" +
      "</ar:FECAEDetRequest>";
    const r = wsfe("FECAESolicitar", "<ar:FeCAEReq><ar:FeCabReq><ar:CantReg>1</ar:CantReg><ar:PtoVta>" + PUNTO_VENTA + "</ar:PtoVta><ar:CbteTipo>" + tipo +
      "</ar:CbteTipo></ar:FeCabReq><ar:FeDetReq>" + det + "</ar:FeDetReq></ar:FeCAEReq>");
    const resp = xmlTag(r, "FECAEDetResponse");
    if (xmlTag(resp, "Resultado") !== "A") {
      const obs = xmlTag(resp, "Observaciones");
      throw new Error("ARCA rechazó la nota de crédito: " + (desescapar(xmlTag(obs, "Msg")) || "sin detalle") + (obs ? " (código " + xmlTag(obs, "Code") + ")" : ""));
    }
    const cae = xmlTag(resp, "CAE"), vto = xmlTag(resp, "CAEFchVto"), numero = numeroCbte(n);
    const receptor = String(fac[6] || "Consumidor final");
    const motivo = String(f.motivo || "").trim();
    const sh = hoja("FACTURAS");
    sh.appendRow([ahoraTxt(), yo.nombre, "Nota de crédito " + tipoFac, PUNTO_VENTA, numero, fac[5] || "", receptor, docTxt, String(fac[8] || ""),
      neto, iva, monto, cae, aaaammdd(vto), "Sobre " + asoc + (motivo ? " · " + motivo : ""), "", waNc]);
    const filaNc = sh.getLastRow();
    registrar(yo.nombre, "Hizo la nota de crédito " + tipoFac + " " + numero, receptor, "$" + fmt(monto) + " sobre " + asoc + " · CAE " + cae);
    let pdf = "", errPdf = "";
    try {
      pdf = facturaPdf({ tipo: tipoFac, nc: true, asociado: asoc, n: n, fecha: new Date(), docTipo: docTipo, docNro: docNro, nombre: receptor, domicilio: "",
        cond: cond, neto: neto, iva: iva, total: monto, cae: cae, vto: vto, detalle: "Nota de crédito sobre " + asoc + (motivo ? " (" + motivo + ")" : ""),
        desde: fchAsoc, hasta: fchAsoc, vtoPago: hoy, venta: "Otra" });
      sh.getRange(filaNc, 16).setValue(pdf);
    } catch (e) { errPdf = "La nota de crédito está hecha en ARCA, pero no se pudo armar el PDF: " + e.message; }
    return { numero: numero, cae: cae, vence: aaaammdd(vto), total: monto, neto: neto, iva: iva, tipo: tipoFac, etiqueta: "nota de crédito " + tipoFac,
      pdf: pdf, errPdf: errPdf, wa: waNc, asociado: asoc };
  } finally { lock.releaseLock(); }
}

function ultimasFacturas(token) {
  quien(token);
  return filas("FACTURAS").slice(-15).reverse().map(r => ({ fecha: hTxt(r[0]), quien: String(r[1]), tipo: String(r[2]), numero: String(r[4]), receptor: String(r[6]), total: Number(r[11]), cae: String(r[12]), pdf: String(r[15] || ""), wa: String(r[16] || "") }));
}

/** El PDF de una factura, para bajarlo en la compu y adjuntarlo en WhatsApp. */
function pdfParaEnviar(token, url) {
  quien(token);
  const m = String(url || "").match(/\/d\/([^/?#]+)/);
  if (!m) throw new Error("No encontré el PDF de esa factura.");
  const f = DriveApp.getFileById(m[1]);
  return { nombre: f.getName(), b64: Utilities.base64Encode(f.getBlob().getBytes()) };
}


/* ---------- mesas que se fueron sin pagar (Excel de un comprobante de Resto Soft) ---------- */

/** Lee la "Consulta de Comprobantes" de Resto Soft: encabezado de cada comprobante y sus productos. */
function leerComprobantes(valores) {
  const comps = []; let c = null;
  valores.forEach(function (f) {
    const comp = String(f[5] || "").trim();
    if (String(f[0]) === " " && /^[A-Z]-\d{4}-\d+$/.test(comp)) {
      c = { fecha: aFecha(f[2]), hora: String(f[3] || "").trim(), comp: comp, cliente: String(f[6] || "").trim(), subtotal: aNum(f[7]),
        descuento: aNum(f[8]), total: aNum(f[9]), mesa: aNum(f[10]), mozo: String(f[11] || "").trim(), pago: String(f[17] || "").trim(), items: [] };
      comps.push(c);
    } else if (c && typeof f[4] === "number" && String(f[6] || "").trim()) {
      c.items.push({ cant: f[4], desc: String(f[6]).trim(), importe: aNum(f[7]) });
    } else if (!String(f.join("")).trim()) { c = null; }
  });
  return comps;
}

/** Recibe el Excel (en base64) y devuelve lo que se va a mandar, sin guardar nada todavía. */
function leerMesa(token, base64, mesa) {
  quien(token);
  let comps = leerComprobantes(leerXls(Array.from(Utilities.base64Decode(base64))));
  if (!comps.length) throw new Error("Ese Excel no tiene comprobantes de Resto Soft. Exportá la Consulta de Comprobantes.");
  const nro = Number(String(mesa || "").replace(/\D/g, ""));
  if (nro) {
    comps = comps.filter(c => c.mesa === nro);
    if (!comps.length) throw new Error("En ese Excel no hay tickets de la mesa " + nro + ". Revisá el número.");
    // los más nuevos primero; cada ticket es una opción para elegir
    comps.sort((a, b) => (b.fecha + b.hora + b.comp) < (a.fecha + a.hora + a.comp) ? -1 : 1);
    const nombres = registrarNombres(comps.slice(0, 20));
    return { opciones: comps.slice(0, 20).map(c => armarMesa([c])), nombres: nombres };
  }
  if (comps.length > 5) throw new Error("Ese Excel tiene " + comps.length + " tickets. Poné el número de mesa para buscarla.");
  const m = armarMesa(comps); m.nombres = registrarNombres(comps); return m;
}
function registrarNombres(comps) {
  const conocidos = mapaNombres(), nuevos = {};
  comps.forEach(c => c.items.forEach(i => { const k = claveNombre(i.desc); if (k && !conocidos[k] && !nuevos[k]) nuevos[k] = [i.desc, limpiarNombre(i.desc), "SÍ"]; }));
  const fn = Object.keys(nuevos).map(k => nuevos[k]);
  if (fn.length) { const sn = hoja("NOMBRES"); sn.getRange(sn.getLastRow() + 1, 1, fn.length, 3).setValues(fn); }
  return fn.length ? mapaNombres() : conocidos;
}
function armarMesa(comps) {
  const items = [];
  comps.forEach(c => c.items.forEach(i => items.push(i.cant + "× " + i.desc + " = " + i.importe)));
  const tot = comps.reduce((s, c) => s + c.total, 0);
  return { fecha: comps[0].fecha, hora: comps[0].hora, mozo: comps[0].mozo, mesa: comps[0].mesa, comp: comps.map(c => c.comp).join(", "), cliente: comps[0].cliente,
    total: tot, detalle: items.join(" | ") };
}

function guardarMesa(token, m) {
  const yo = quien(token);
  const wa = normalizarWa(m.wa);   // opcional: sin número, WhatsApp deja elegir el contacto
  if (String(m.wa || "").trim() && !wa) throw new Error("Ese WhatsApp no parece válido. Ponelo con característica, por ejemplo 341 5123456, o dejalo vacío.");
  if (!String(m.nombre || "").trim()) m.nombre = "Mesa " + (m.mesa || "") + " del " + String(m.fecha || "").split("-").reverse().slice(0, 2).join("/");   // sin nombre: se guarda con la mesa
  const id = Utilities.getUuid().slice(0, 8);
  hoja("PENDIENTES").appendRow([id, ahoraTxt(), yo.nombre, m.fecha, m.mesa, m.comp, String(m.nombre).trim(), String(m.saludo || "").trim(), wa,
    Number(m.total), m.detalle, "", "", "", ""]);
  registrar(yo.nombre, "Cargó una mesa sin pagar", m.nombre, "comprobante " + m.comp + " · $" + fmt(m.total));
  return id;
}

function pendientes(token) {
  quien(token);
  return filas("PENDIENTES").filter(r => r[0]).map(r => ({ id: String(r[0]), cargado: hTxt(r[1]), quien: String(r[2]), fecha: fTxt(r[3]), mesa: r[4],
    comp: String(r[5]), nombre: String(r[6]), saludo: String(r[7]), wa: String(r[8]), total: Number(r[9]), detalle: String(r[10]),
    enviado: hTxt(r[11]), enviadoPor: String(r[12]), pago: hTxt(r[13]), pagoPor: String(r[14]) })).reverse();
}

function marcarMesa(token, id, que, valor) {
  const yo = quien(token), sh = hoja("PENDIENTES"), v = sh.getDataRange().getValues();
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) !== String(id)) continue;
    sh.getRange(i + 1, que === "enviado" ? 12 : 14, 1, 2).setValues([[valor ? ahoraTxt() : "", valor ? yo.nombre : ""]]);
    registrar(yo.nombre, que === "enviado" ? "Mandó el WhatsApp de una mesa sin pagar" : (valor ? "Marcó que pagó una mesa" : "Sacó la marca de pago de una mesa"), String(v[i][6]), String(v[i][5]));
    return true;
  }
  throw new Error("No encontré esa mesa.");
}

/* ---------- recargos 2,5 % → archivo para importar en Resto Soft (todos de una vez) ---------- */
// Cada recargo va como una factura X a cuenta corriente con el producto ACTUALIZACION (idPlato 1986, $1) y
// cantidad = monto: igual que como se cargaba a mano. Numeración aparte X-0099-DDDDCCCC (DDDD = días desde el
// 1/1/2026, CCCC = código del cliente), así nunca pisa la numeración real (X-0001-...) y, si se importa dos veces
// el mismo día, no se duplica. Solo hace falta el Excel de cuentas corrientes ya cargado en la app.
// Caja (idCierre): no tiene que ser la abierta; la prueba del 20/11/2026 usó la 5517 ya cerrada y el recargo apareció
// en la cuenta corriente. Si en RESTOSOFT hay alguna exportación de ventas (.exp/.zip), se toma la última caja de ahí;
// si no, la 5517.
const RS_ID_ACTUALIZACION = "1986";
const RS_CAJA_CONOCIDA = 5517;
const RS_ENC = "<##TABLA>\r\n<##ENC>\r\nNombre=FacEnc\r\n</##ENC>\r\n<?xml version=\"1.0\" standalone=\"yes\"?>  <DATAPACKET Version=\"2.0\"><METADATA><FIELDS><FIELD attrname=\"Fecha\" fieldtype=\"dateTime\"/><FIELD attrname=\"Hora\" fieldtype=\"string\" WIDTH=\"5\"/><FIELD attrname=\"Tipo\" fieldtype=\"string\" WIDTH=\"2\"/><FIELD attrname=\"Nro\" fieldtype=\"string\" WIDTH=\"15\"/><FIELD attrname=\"Mesa\" fieldtype=\"i4\"/><FIELD attrname=\"idMozo\" fieldtype=\"i4\"/><FIELD attrname=\"Neto\" fieldtype=\"r8\"/><FIELD attrname=\"IVAI\" fieldtype=\"r8\"/><FIELD attrname=\"IVANI\" fieldtype=\"r8\"/><FIELD attrname=\"Descuento\" fieldtype=\"r8\"/><FIELD attrname=\"Total\" fieldtype=\"r8\"/><FIELD attrname=\"idCierre\" fieldtype=\"i4\"/><FIELD attrname=\"Anul\" fieldtype=\"string\" SUBTYPE=\"FixedChar\" WIDTH=\"1\"/><FIELD attrname=\"NombreClie\" fieldtype=\"string\" WIDTH=\"30\"/><FIELD attrname=\"idCondIvaClie\" fieldtype=\"string\" SUBTYPE=\"FixedChar\" WIDTH=\"1\"/><FIELD attrname=\"CUITClie\" fieldtype=\"string\" WIDTH=\"13\"/><FIELD attrname=\"idCliente\" fieldtype=\"i4\"/><FIELD attrname=\"Pagos\" fieldtype=\"r8\"/><FIELD attrname=\"FormaDePago\" fieldtype=\"string\" SUBTYPE=\"FixedChar\" WIDTH=\"2\"/><FIELD attrname=\"CantPersonas\" fieldtype=\"i4\"/><FIELD attrname=\"FechaEstad\" fieldtype=\"dateTime\"/><FIELD attrname=\"Puntos\" fieldtype=\"r8\"/><FIELD attrname=\"idUsrAutorizaDesc\" fieldtype=\"i4\"/><FIELD attrname=\"idPedido\" fieldtype=\"i4\"/><FIELD attrname=\"idRepartidor\" fieldtype=\"i4\"/><FIELD attrname=\"PerIB\" fieldtype=\"r8\"/><FIELD attrname=\"NroCompAsoc\" fieldtype=\"string\" WIDTH=\"15\"/><FIELD attrname=\"AperturaMesa\" fieldtype=\"dateTime\"/><FIELD attrname=\"Cobrada\" fieldtype=\"boolean\"/><FIELD attrname=\"idObsDesc\" fieldtype=\"i4\"/><FIELD attrname=\"PagosEnMesa\" fieldtype=\"r8\"/><FIELD attrname=\"ImpInt\" fieldtype=\"r8\"/><FIELD attrname=\"idUsuario\" fieldtype=\"i4\"/><FIELD attrname=\"IdOrigen\" fieldtype=\"i4\"/><FIELD attrname=\"Propina\" fieldtype=\"r8\"/><FIELD attrname=\"Cae_Nro\" fieldtype=\"string\" WIDTH=\"50\"/><FIELD attrname=\"Cae_Vto\" fieldtype=\"dateTime\"/></FIELDS><PARAMS LCID=\"1033\"/></METADATA><ROWDATA>";
const RS_DET = "<##TABLA>\r\n<##ENC>\r\nNombre=FacDet\r\n</##ENC>\r\n<?xml version=\"1.0\" standalone=\"yes\"?>  <DATAPACKET Version=\"2.0\"><METADATA><FIELDS><FIELD attrname=\"Tipo\" fieldtype=\"string\" WIDTH=\"2\"/><FIELD attrname=\"Nro\" fieldtype=\"string\" WIDTH=\"15\"/><FIELD attrname=\"idDetalle\" fieldtype=\"i4\"/><FIELD attrname=\"idProducto\" fieldtype=\"i4\"/><FIELD attrname=\"Descripcion\" fieldtype=\"string\" WIDTH=\"50\"/><FIELD attrname=\"Cant\" fieldtype=\"r8\"/><FIELD attrname=\"PUnit\" fieldtype=\"r8\"/><FIELD attrname=\"idMozo\" fieldtype=\"i4\"/><FIELD attrname=\"idTamanio\" fieldtype=\"i4\"/><FIELD attrname=\"ImpInt\" fieldtype=\"r8\"/><FIELD attrname=\"idDetalleCombinaDe\" fieldtype=\"i4\"/><FIELD attrname=\"Obs\" fieldtype=\"string\" WIDTH=\"70\"/><FIELD attrname=\"idUsuario\" fieldtype=\"i4\"/><FIELD attrname=\"EsEntrada\" fieldtype=\"boolean\"/><FIELD attrname=\"FechaHora\" fieldtype=\"dateTime\"/></FIELDS><PARAMS LCID=\"1033\"/></METADATA><ROWDATA>";

/** Última exportación de ventas de RESTOSOFT (si hay). Es opcional: solo se usa para el número de caja. */
function rsUltimaVenta() {
  try {
    const it = DriveApp.getFolderById(RESTOSOFT_ID).getFiles(); let mejor = null;
    while (it.hasNext()) {
      const f = it.next(), n = f.getName().toLowerCase();
      if (n.indexOf("venta") < 0 || !/\.(exp|zip)$/.test(n)) continue;
      if (!mejor || f.getLastUpdated() > mejor.getLastUpdated()) mejor = f;
    }
    if (!mejor) return "";
    let blob = mejor.getBlob();
    if (/\.zip$/i.test(mejor.getName())) blob = Utilities.unzip(blob).filter(b => /\.exp$/i.test(b.getName()))[0];
    return blob ? blob.getDataAsString("ISO-8859-1") : "";
  } catch (e) { return ""; }
}
function rsTabla(texto, nombre) {
  const i = texto.indexOf("Nombre=" + nombre + "\r");
  if (i < 0) throw new Error("La exportación no tiene la tabla " + nombre + ". Tiene que ser la de Exportar Datos de Ventas.");
  return texto.substring(i, texto.indexOf("</##TABLA>", i));
}
function rsAttr(row, k) { const m = row.match(new RegExp(" " + k + '="([^"]*)"')); return m ? m[1] : ""; }
function rsEsc(t) { return t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
function rsNum(x) { x = Math.round(x * 100) / 100; return x % 1 === 0 ? String(x) : x.toFixed(2); }

/** lista = [{codigo, nombre, rec}] (la lista "Recargos 2,5 % para cargar"). Devuelve el .exp para bajar y deja una copia en RESTOSOFT. */
function archivoRecargos(token, lista) {
  const yo = quien(token);
  if (!Array.isArray(lista) || !lista.length) throw new Error("No hay recargos para cargar.");
  const ventas = rsUltimaVenta();
  let idCierre = RS_CAJA_CONOCIDA;
  const clientes = {};
  if (ventas) {
    try {
      const cierres = (rsTabla(ventas, "FacEnc").match(/ idCierre="\d+"/g) || []).map(s => Number(s.match(/\d+/)[0]));
      if (cierres.length) idCierre = Math.max.apply(null, cierres);
      (rsTabla(ventas, "CLIENTES").match(/<ROW [^>]*\/>/g) || []).forEach(r => { clientes[rsAttr(r, "idCliente")] = r; });
    } catch (e) {}
  }
  const ahora = new Date(), fecha = Utilities.formatDate(ahora, ZONA, "yyyyMMdd"), hora = Utilities.formatDate(ahora, ZONA, "HH:mm");
  const fh = Utilities.formatDate(ahora, ZONA, "yyyyMMdd'T'HH:mm:ss") + "000", dias = Math.floor((ahora - new Date(2026, 0, 1)) / 864e5);
  const enc = [], det = [], salteados = []; let total = 0;
  const sinRec = listaSinRecargo();
  lista.forEach(function (x) {
    const cod = String(Number(x.codigo)), monto = Math.round(Number(x.rec));
    if (!(monto >= 1)) return;
    if (esSinRecargo(x.nombre, sinRec)) return salteados.push(String(x.nombre) + " (no lleva recargo)");
    const cli = clientes[cod] || "";   // datos de Resto Soft si hay una exportación; si no, los del Excel de cuentas
    if (cli && rsAttr(cli, "ACtaCte") !== "TRUE") return salteados.push(rsAttr(cli, "Nombre").trim() + " (sin cuenta corriente en Resto Soft)");
    const nombreCli = (cli ? rsAttr(cli, "Nombre") : rsEsc(String(x.nombre || ""))).trim().substring(0, 30);
    const nro = "X-0099-" + ("0000" + dias).slice(-4) + ("0000" + cod).slice(-4), neto = monto / 1.21;
    total += monto;
    enc.push('<ROW Fecha="' + fecha + '" Hora="' + hora + '" Tipo="FA" Nro="' + nro + '" Mesa="0" idMozo="0" Neto="' + rsNum(neto) + '" IVAI="' + rsNum(monto - neto) +
      '" IVANI="0" Descuento="0" Total="' + monto + '" idCierre="' + idCierre + '" Anul="" NombreClie="' + nombreCli +
      '" idCondIvaClie="' + (rsAttr(cli, "idCondIVA") || "C") + '" CUITClie="' + (rsAttr(cli, "CUIT") || "00-00000000-0") + '" idCliente="' + cod +
      '" Pagos="0" FormaDePago="CC" CantPersonas="0" FechaEstad="' + fecha + '" Puntos="0" PerIB="0" AperturaMesa="' + fh +
      '" Cobrada="TRUE" PagosEnMesa="0" ImpInt="0" idUsuario="1" IdOrigen="0" Propina="0" Cae_Nro="" Cae_Vto="' + fecha + '"/>');
    det.push('<ROW Tipo="FA" Nro="' + nro + '" idDetalle="1" idProducto="' + RS_ID_ACTUALIZACION + '" Descripcion="ACTUALIZACION" Cant="' + monto +
      '" PUnit="1" idTamanio="0" ImpInt="0" idUsuario="1" EsEntrada="FALSE" FechaHora="' + fh + '"/>');
  });
  if (!enc.length) throw new Error("Ningún recargo se pudo armar. " + salteados.join("; "));
  const fin = "</ROWDATA></DATAPACKET>\r\n</##TABLA>\r\n", texto = RS_ENC + enc.join("") + fin + RS_DET + det.join("") + fin;
  const bytes = []; for (let i = 0; i < texto.length; i++) { let c = texto.charCodeAt(i); if (c > 255) c = 63; bytes.push(c > 127 ? c - 256 : c); }
  const nombre = "RECARGOS RESTO SOFT " + Utilities.formatDate(ahora, ZONA, "dd-MM HH.mm") + ".exp";
  const blob = Utilities.newBlob(bytes, "application/octet-stream", nombre);
  DriveApp.getFolderById(RESTOSOFT_ID).createFile(blob);
  registrar(yo.nombre, "Armó el archivo de recargos para Resto Soft", "", nombre + " (" + enc.length + " clientes, $" + fmt(total) + ", caja " + idCierre + ")");
  return { nombre: nombre, b64: Utilities.base64Encode(bytes), cantidad: enc.length, total: total, caja: idCierre, salteados: salteados };
}
