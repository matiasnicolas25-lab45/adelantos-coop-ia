/**
 * Horarios La Caleta — app de entrada y salida montada en Google Sheets.
 *
 * Cada asociado abre el link, toca su nombre, pone su PIN y marca Entré / Salí.
 * Las marcas caen en la hoja MARCAS; la hoja SEMANA arma la semana de sábado
 * a viernes con horas, valor hora, feriados y propina proporcional a las horas.
 *
 * Instalación (una sola vez): ver LEEME.md en esta misma carpeta.
 * La pantalla (Index.html) va adentro de este archivo, en PANTALLA, al final: no hace falta otro archivo.
 */

const ZONA = "America/Argentina/Buenos_Aires";
const MIN_AFUERA_BLOQUEO = 15;  // salida cargada desde afuera del club: no puede ser de los últimos 15 minutos
const MIN_AFUERA_AVISO = 30;    // entre 15 y 30 minutos antes de la hora real se guarda, pero le llega un mail a Matías en el momento
const HORA_CORTE = 6;   // ningún turno termina después de esta hora: una entrada de un día anterior todavía abierta es un olvido
const PROPORCIONALES_ID = "1zvvw5Nfr1jyOYcvaqT1MgBnWlBmb8r3eaTL865E5ddE";   // planilla "Proporcionales" de la tesorera (pestaña MENSAJES)
const ADELANTOS_ID = "1p9VNq6C5nrnmRZyosf9MEbMDYUmOQnypyrLVVa31oB8";   // planilla "ADELANTOS DEL …" (una pestaña por socio)
const PRECIOS_ID = "1TG-ayAZoRvvg5-3rPSDjTfEaC5qzA-IubckD3AwAB9M";     // "Precios La Caleta (lista completa)", la que ven los socios
const ICONO = "https://drive.google.com/uc?export=view&id=1CsDX9Co-9A2gbOiBk54I8uIMxCdlTJV-&ext=.png";  // icono-la-caleta.png (Drive, público)
const LISTAS_PDF = "https://drive.google.com/drive/folders/1quRYus4l1p-_RjsQ2Hebry6i5yeYnWDZ";

/** Nombre en la app → pestaña en la planilla de adelantos (se compara sin espacios ni mayúsculas). */
const PESTANAS = {
  "Alejandra": "alejandra", "Ana Julia": "ana", "Belén": "belen", "Braian": "brian", "Franco": "franco",
  "Jesús": "jesús", "Julia": "julia", "Laura": "laura", "Leticia": "leticia", "Luis": "luis", "Luna": "luna",
  "Matías": "matias", "Mónica": "moni", "Natalia": "nati", "Raquel": "raquel", "Romina": "romi",
  "Silvia": "silvia", "Yasmila": "yas", "Yoana": "yoa",
};

const PERSONAL_INICIAL = [
  ["Alejandra", 8807], ["Ana Julia", 9069], ["Belén", 9243], ["Braian", 8894], ["Franco", 8894],
  ["Julia", 9941], ["Laura", 9941], ["Leticia", 7499], ["Luis", 9330], ["Luna", 8894],
  ["Matías", 9069], ["Mónica", 9766], ["Natalia", 9069], ["Raquel", 9941], ["Romina", 9156],
  ["Silvia", 9069], ["Yasmila", 8894], ["Yoana", 9069],
];

/* ---------------- web app ---------------- */

/** Funciones que la pantalla puede pedir desde afuera de Google (página de La Caleta). Son las mismas que usa google.script.run. */
const API = { estado: estado, marcar: marcar, guardarCelular: guardarCelular, misHoras: misHoras, misAdelantos: misAdelantos, precios: precios, permisos: permisos };

function doGet(e) {
  if (e && e.parameter && e.parameter.pantalla) {   // la página de La Caleta pide la pantalla y la muestra ella misma
    return ContentService.createTextOutput(PANTALLA).setMimeType(ContentService.MimeType.TEXT);
  }
  const pagina = HtmlService.createHtmlOutput(PANTALLA)
    .setTitle("La Caleta")
    .addMetaTag("viewport", "width=device-width, initial-scale=1, maximum-scale=1")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  try { pagina.setFaviconUrl(ICONO); } catch (e) {}   // el ícono del celular; si falla, la app anda igual
  return pagina;
}

/** La pantalla, cuando vive en la página de La Caleta, manda acá cada pedido: {fn, args} → {ok, valor} o {ok:false, error}. */
function doPost(e) {
  let r;
  try {
    const q = JSON.parse(e.postData.contents);
    const f = Object.prototype.hasOwnProperty.call(API, q.fn) ? API[q.fn] : null;
    if (!f) throw new Error("Pedido desconocido.");
    r = { ok: true, valor: f.apply(null, Array.isArray(q.args) ? q.args : []) };
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (esErrorDePermiso(msg)) { try { avisarPermisos([msg]); } catch (e) {} }
    r = { ok: false, error: esErrorDePermiso(msg) ? TEXTO_PERMISOS : msg };
  }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- permisos de Google ----------------
 * Google a veces deja la app sin algún permiso (por ejemplo, si al autorizar quedó una casilla sin tildar).
 * Entonces la app falla con "No tienes permiso para llamar a ...". Para que no agarre de sorpresa:
 *  - revisarPermisos() prueba de verdad cada permiso que usa la app;
 *  - cada 10 minutos (mantenerDespierta) se revisa y, si falta alguno, le llega un mail a Matías con los pasos;
 *  - el socio ve un mensaje claro en vez del error de Google;
 *  - después de cada publicación automática, GitHub pide "permisos" y avisa si hay que autorizar.
 */
const TEXTO_PERMISOS = "La app tiene un problema con los permisos de Google y no pudo hacer esto. Ya le avisamos a Matías. Probá de nuevo más tarde.";
function esErrorDePermiso(msg) { return /no tienes permiso|you do not have permission|permisos necesarios|required permissions|autorizaci|authoriz/i.test(String(msg || "")); }

/** Prueba cada permiso que usa la app. Devuelve la lista de lo que falta (vacía = todo bien). */
function revisarPermisos() {
  const faltan = [];
  const probar = (nombre, fn) => { try { fn(); } catch (e) { faltan.push(nombre + " (" + String((e && e.message) || e).slice(0, 160) + ")"); } };
  probar("Planillas", () => SpreadsheetApp.openById(PRECIOS_ID).getName());
  probar("Drive", () => DriveApp.getFileById(PRECIOS_ID).getName());
  probar("Mail", () => MailApp.getRemainingDailyQuota());
  probar("Relojes de la app", () => ScriptApp.getProjectTriggers());
  probar("Cuenta de mail", () => Session.getEffectiveUser().getEmail());
  try {
    if (ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL).getAuthorizationStatus() === ScriptApp.AuthorizationStatus.REQUIRED && !faltan.length)
      faltan.push("Google pide volver a autorizar la app");
  } catch (e) {}
  return faltan;
}

/** Lo que pide GitHub después de publicar: solo dice si está todo bien y qué falta (sin datos de nadie). */
function permisos() {
  const faltan = revisarPermisos();
  return { ok: !faltan.length, faltan: faltan.map(f => f.split(" (")[0]) };
}

/** Mail a Matías con los pasos para autorizar. Como mucho uno cada 6 horas. */
function avisarPermisos(faltan) {
  const props = PropertiesService.getScriptProperties(), ultimo = Number(props.getProperty("aviso_permisos") || 0);
  if (Date.now() - ultimo < 6 * 3600000) return;
  props.setProperty("aviso_permisos", String(Date.now()));
  const link = "https://script.google.com/home/projects/" + ScriptApp.getScriptId() + "/edit";
  const html = "<p><b>A la app de horarios le falta un permiso de Google.</b> Mientras no se arregle, los socios pueden no poder marcar.</p>" +
    "<p>Qué falla: " + faltan.map(f => String(f).replace(/</g, "&lt;")).join("<br>") + "</p>" +
    "<p><b>Cómo arreglarlo (2 minutos, desde la compu):</b></p><ol>" +
    "<li>Abrí <a href=\"" + link + "\">el programa de la app</a>.</li>" +
    "<li>Arriba, en la lista de funciones, elegí <b>autorizar</b> y tocá <b>Ejecutar</b>.</li>" +
    "<li>Revisar permisos → tu cuenta → Configuración avanzada → Ir a Horarios La Caleta.</li>" +
    "<li>Tocá <b>Seleccionar todo</b> (que no quede ninguna casilla sin tildar) y Continuar.</li>" +
    "<li>Abajo tiene que decir <b>Todos los permisos OK</b>.</li></ol>";
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "⚠ La Caleta · la app de horarios necesita que la autorices", "Abrí este mail en un programa que muestre HTML.", { htmlBody: html, name: "La Caleta" });
}

/** Correr desde el editor (Ejecutar → autorizar) cuando Google pide permisos. Hay que tildar TODAS las casillas. */
function autorizar() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const faltan = revisarPermisos();
  if (faltan.length) throw new Error("Todavía falta: " + faltan.join(" · ") + ". Volvé a ejecutar y tocá Seleccionar todo.");
  PropertiesService.getScriptProperties().deleteProperty("aviso_permisos");
  console.log("Todos los permisos OK ✓");
  return "Todos los permisos OK";
}

/** Nombres y quién está adentro ahora (sin PIN ni valores). Se guarda 60 s; marcar lo borra. */
function estado() {
  try { asegurarRelojes(); } catch (e) { console.log("Relojes: " + e.message); }
  const cache = CacheService.getScriptCache(), guardado = cache.get("estado");
  if (guardado) return JSON.parse(guardado);
  const out = calcularEstado();
  try { cache.put("estado", JSON.stringify(out), 60); } catch (e) {}
  return out;
}
function olvidarEstado() { try { CacheService.getScriptCache().remove("estado"); } catch (e) {} }

function calcularEstado() {
  const activos = leerPersonal().filter(p => p.activo);
  const personas = activos.map(p => p.nombre), sinPin = activos.filter(p => !p.pin).map(p => p.nombre);
  const sinCel = activos.filter(p => !p.cel).map(p => p.nombre);
  const abiertos = {};
  for (const m of leerMarcas()) if (!m.salida) abiertos[m.nombre] = { fecha: m.fecha, entrada: m.entrada, pausa: pausaAbierta(m.pausas) };
  const olvidos = Object.keys(abiertos).filter(n => esOlvido(abiertos[n].fecha, abiertos[n].entrada));
  return { personas, sinPin, sinCel, abiertos, olvidos, ahora: hora(new Date()), hoy: fecha(new Date()) };
}

/** Marca entrada ("in"), salida ("out") o una salida olvidada ("olvido", con `horaOlvido` = "HH:MM").
 * `pos` = {lat, lon, acc} del celular o null. */
function marcar(nombre, pin, tipo, pos, horaOlvido, cel) {
  olvidarEstado();
  const p = validar(nombre, pin);
  if (cel && !p.cel) {
    const n = String(cel).replace(/\D/g, "");
    if (n.length === 10) libro().getSheetByName("PERSONAL").getRange(p.fila, 5).setValue("'" + n);
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const hoja = libro().getSheetByName("MARCAS");
    const marcas = leerMarcas();
    const abierta = marcas.filter(m => m.nombre === p.nombre && !m.salida).pop();
    const ahora = new Date();
    const lugar = donde(pos);
    // Se olvidó de marcar la entrada: la pone a mano, queda en amarillo para revisar (se cruza con la puerta del club) y le llega un mail a Matías.
    if (tipo === "entradaManual") {
      if (abierta) return { ok: false, texto: p.nombre + ", ya tenés una entrada a las " + abierta.entrada + ". Marcá la salida primero." };
      const em = entradaManual(horaOlvido, ahora);
      if (em.error) return { ok: false, pideHora: true, texto: em.error };
      const fila = hoja.getLastRow() + 1, cuando = Utilities.formatDate(ahora, ZONA, "dd/MM HH:mm");
      hoja.getRange(fila, 1, 1, 4).setValues([["'" + em.fecha, p.nombre, "'" + em.hora, ""]]);
      hoja.getRange(fila, 5).setFormulaR1C1(FORMULA_HORAS);
      hoja.getRange(fila, 6, 1, 2).setValues([["entrada a mano: cargada por el socio el " + cuando, ahora]]);
      hoja.getRange(fila, 3).setBackground("#fff2cc"); hoja.getRange(fila, 6).setBackground("#fff2cc");
      hoja.getRange(fila, 8).setValue(lugar.texto);
      hoja.getRange(fila, 10).setValue(lugar.coord);
      try { avisoEntradaManual(p, em, ahora, lugar); } catch (e) { console.log("Mail entrada a mano: " + e.message); }
      return { ok: true, texto: "¡Listo " + p.nombre + "! Quedó tu entrada a las " + em.hora + ". Como la cargaste a mano, Matías la va a revisar." + nuevoPin(p) };
    }
    if (tipo === "in") {
      if (abierta) return { ok: false, texto: p.nombre + ", ya marcaste entrada a las " + abierta.entrada + ". Marcá la salida primero." };
      // La entrada solo se marca en el club. Sin ubicación (permiso negado) se deja, pero queda en amarillo para revisar.
      if (lugar.afuera) return { ok: false, texto: "No estás en el club (" + lugar.dist + "). La entrada se marca cuando llegás al club." };
      const fila = hoja.getLastRow() + 1;
      hoja.getRange(fila, 1, 1, 4).setValues([["'" + fecha(ahora), p.nombre, "'" + hora(ahora), ""]]);
      hoja.getRange(fila, 5).setFormulaR1C1(FORMULA_HORAS);
      hoja.getRange(fila, 6, 1, 2).setValues([["app", ahora]]);
      hoja.getRange(fila, 8).setValue(lugar.texto);
      if (lugar.texto === "sin dato") hoja.getRange(fila, 8).setBackground("#fff2cc");
      hoja.getRange(fila, 10).setValue(lugar.coord);
      return { ok: true, texto: "¡Listo " + p.nombre + "! Entraste a las " + hora(ahora) + "." + lugar.aviso + nuevoPin(p) };
    }
    if (!abierta) return { ok: false, texto: p.nombre + ", no tenés una entrada abierta. Marcá la entrada primero." };
    if (tipo === "pausa" || tipo === "vuelvo") {
      if (esOlvido(abierta.fecha, abierta.entrada)) return { ok: false, texto: "Primero cargá la salida del " + abierta.fecha.slice(8) + "/" + abierta.fecha.slice(5, 7) + "." };
      const ab = pausaAbierta(abierta.pausas);
      if (tipo === "pausa") {
        if (ab) return { ok: false, texto: p.nombre + ", ya estás en pausa desde las " + ab + ". Cuando vuelvas, tocá Vuelvo." };
        escribirPausas(hoja, abierta.fila, (abierta.pausas ? abierta.pausas + ", " : "") + hora(ahora) + "-", false);
        return { ok: true, texto: "¡Listo " + p.nombre + "! Pausa desde las " + hora(ahora) + ". Cuando vuelvas, tocá Vuelvo." };
      }
      if (!ab) return { ok: false, texto: p.nombre + ", no estás en pausa." };
      const txt = abierta.pausas + hora(ahora);
      escribirPausas(hoja, abierta.fila, txt, false);
      return { ok: true, texto: "¡Listo " + p.nombre + "! Volviste a las " + hora(ahora) + ". Pausa de " + Math.round(duracion(ab, hora(ahora)) * 60) + " min." };
    }
    if (tipo === "olvido") {
      const mal = horaMal(abierta, horaOlvido, ahora);
      if (mal) return { ok: false, texto: mal };
      cerrarPausaAlSalir(hoja, abierta, horaOlvido);
      hoja.getRange(abierta.fila, 4).setValue("'" + horaOlvido).setBackground("#fff2cc");
      hoja.getRange(abierta.fila, 6).setValue("olvido: salida cargada por el socio el " + Utilities.formatDate(ahora, ZONA, "dd/MM HH:mm")).setBackground("#fff2cc");
      return { ok: true, texto: "¡Listo " + p.nombre + "! Quedó tu salida a las " + horaOlvido + ". Matías la va a revisar." };
    }
    // Fuera del club: no se toma la hora del momento, el socio pone la hora en que salió (nunca más tarde que ahora).
    // Sin ubicación (permiso negado, compu sin GPS) se trata igual: no se puede saber si está en el club.
    const sinDato = lugar.texto === "sin dato";
    // Sin ubicación al tocar Salí (el GPS no contestó): se guarda la hora del momento, sin revisar ni mail,
    // y en "Origen" queda "falta precisión GPS" para ir registrando cuántas veces pasa.
    if (lugar.afuera || (sinDato && horaOlvido)) {
      if (!horaOlvido) return { ok: false, pideHora: true, texto: (sinDato ? "No pudimos ver tu ubicación" : "No estás en el club (" + lugar.dist + ")") + ". Poné la hora en que saliste." };
      const mal = horaMal(abierta, horaOlvido, ahora);
      if (mal) return { ok: false, pideHora: true, texto: mal };
      // Afuera (el GPS lo confirma): la salida no puede ser de los últimos 15 minutos; entre 15 y 30 minutos se guarda y le llega un mail a Matías.
      // Sin ubicación (puede estar en el club con el GPS fallando): puede poner hasta la hora actual; queda en amarillo y, si es de los últimos 30 minutos, mail.
      const min = minutosAntes(abierta, horaOlvido, ahora);
      if (!sinDato && min < MIN_AFUERA_BLOQUEO) return { ok: false, pideHora: true, texto: "Desde afuera del club no se puede poner una hora después de las " + hora(new Date(ahora.getTime() - MIN_AFUERA_BLOQUEO * 60000)) + ". Poné la hora real en que saliste del club." };
      cerrarPausaAlSalir(hoja, abierta, horaOlvido);
      hoja.getRange(abierta.fila, 4).setValue("'" + horaOlvido).setBackground("#fff2cc");
      hoja.getRange(abierta.fila, 6).setValue((sinDato ? "sin ubicación" : "afuera") + ": salida cargada por el socio el " + Utilities.formatDate(ahora, ZONA, "dd/MM HH:mm")).setBackground("#fff2cc");
      hoja.getRange(abierta.fila, 9).setValue(lugar.texto);
      hoja.getRange(abierta.fila, 11).setValue(lugar.coord);
      if (min < MIN_AFUERA_AVISO) try { avisoSalidaAfuera(p, abierta, horaOlvido, ahora, lugar, sinDato, min); } catch (e) {}
      return { ok: true, texto: "¡Listo " + p.nombre + "! Quedó tu salida a las " + horaOlvido + ". Como la cargaste " + (sinDato ? "sin ubicación" : "desde afuera del club") + ", Matías la va a revisar." + nuevoPin(p) };
    }
    cerrarPausaAlSalir(hoja, abierta, hora(ahora));
    hoja.getRange(abierta.fila, 4).setValue("'" + hora(ahora));
    if (sinDato) hoja.getRange(abierta.fila, 6).setValue("falta precisión GPS");
    hoja.getRange(abierta.fila, 9).setValue(lugar.texto);
    hoja.getRange(abierta.fila, 11).setValue(lugar.coord);
    return { ok: true, texto: "¡Listo " + p.nombre + "! Saliste a las " + hora(ahora) + "." + lugar.aviso + nuevoPin(p) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Revisa una hora de salida escrita a mano ("HH:MM") contra la entrada abierta. Devuelve el texto del error, o "" si está bien.
 * La salida no puede ser más tarde que ahora. Si es "menor" que la entrada, se toma como del día siguiente (turno de noche).
 */
function horaMal(abierta, hhmm, ahora) {
  hhmm = String(hhmm || "");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return "Poné la hora en que saliste, por ejemplo 16:00.";
  const entrada = new Date(abierta.fecha + "T" + abierta.entrada + ":00-03:00").getTime();
  let salida = new Date(abierta.fecha + "T" + hhmm + ":00-03:00").getTime();
  if (salida < entrada) salida += 86400000;
  if (salida > ahora.getTime() && hhmm < abierta.entrada) return "Esa hora es anterior a tu entrada (" + abierta.entrada + "). Revisá la hora.";
  if (salida > ahora.getTime()) return "Esa hora todavía no pasó: ahora son las " + hora(ahora) + ". Poné la hora en que saliste.";
  if (salida - entrada > 20 * 3600000) return "Entre la entrada (" + abierta.entrada + ") y esa salida hay más de 20 horas. Revisá la hora.";
  return "";
}

/** Cuántos minutos antes de ahora es la salida escrita ("HH:MM"), con el mismo criterio de turno de noche que horaMal. */
function minutosAntes(abierta, hhmm, ahora) {
  const entrada = new Date(abierta.fecha + "T" + abierta.entrada + ":00-03:00").getTime();
  let salida = new Date(abierta.fecha + "T" + hhmm + ":00-03:00").getTime();
  if (salida < entrada) salida += 86400000;
  return (ahora.getTime() - salida) / 60000;
}

/** Mail a Matías en el momento: alguien cargó desde afuera del club una salida de hace menos de 30 minutos. */
/**
 * Entrada cargada a mano ("HH:MM"): de hoy, o de ayer si esa hora todavía no pasó hoy (turno que cruzó la medianoche).
 * No puede ser de hace más de 14 horas. Devuelve {fecha, hora} o {error}.
 */
function entradaManual(hhmm, ahora) {
  hhmm = String(hhmm || "").trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return { error: "Poné la hora en que entraste, con 4 números (ej. 17:00)." };
  const hoy = Utilities.formatDate(ahora, ZONA, "yyyy-MM-dd");
  let t = new Date(hoy + "T" + hhmm + ":00-03:00");
  if (t > ahora) t = new Date(t.getTime() - 86400000);
  if (ahora - t > 14 * 3600000) return { error: "Esa hora es de hace más de 14 horas. Si entraste otro día, avisale a Matías." };
  return { fecha: Utilities.formatDate(t, ZONA, "yyyy-MM-dd"), hora: hhmm };
}

/** Mail a Matías en el momento: alguien cargó la entrada a mano porque se olvidó de marcarla. */
function avisoEntradaManual(p, em, ahora, lugar) {
  const cuando = Utilities.formatDate(ahora, ZONA, "dd/MM HH:mm"), dia = em.fecha.slice(8) + "/" + em.fecha.slice(5, 7);
  const html = "<div style='font-family:Arial,sans-serif;font-size:15px'><h2 style='font-weight:normal'>La Caleta · Horarios</h2>" +
    "<p><b>" + p.nombre + "</b> se olvidó de marcar la entrada y la cargó a mano a las " + Utilities.formatDate(ahora, ZONA, "HH:mm") +
    ": puso que entró el " + dia + " a las <b>" + em.hora + "</b>.</p>" +
    "<p>Ubicación al cargarla: " + (lugar.texto || "sin dato") + ". Quedó en amarillo en MARCAS para cruzarla con la puerta del club.</p>" +
    "<p style='color:#888;font-size:13px'>Planilla: " + libro().getUrl() + "</p></div>";
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "La Caleta · " + p.nombre + " cargó la entrada a mano (" + cuando + ")", "Abrí este mail en un programa que muestre HTML.", { htmlBody: html, name: "La Caleta" });
}

function avisoSalidaAfuera(p, abierta, hhmm, ahora, lugar, sinDato, min) {
  const cuando = Utilities.formatDate(ahora, ZONA, "dd/MM HH:mm");
  const dia = abierta.fecha.slice(8) + "/" + abierta.fecha.slice(5, 7);
  const texto = "Hola " + p.nombre + " 👋 vimos que la salida del " + dia + " la cargaste desde afuera del club: pusiste que saliste a las " + hhmm +
    ". ¿Nos confirmás que fue a esa hora? Acordate de marcar la salida en la app antes de irte del club 🙏";
  const boton = p.cel ? ' <a href="https://wa.me/549' + p.cel + '?text=' + encodeURIComponent(texto) + '" style="background:#25d366;color:#fff;padding:4px 10px;border-radius:6px;text-decoration:none">Avisar por WhatsApp</a>' : "";
  const html = "<div style='font-family:Arial,sans-serif;font-size:15px'><h2 style='font-weight:normal'>La Caleta · Horarios</h2>" +
    "<p><b>" + p.nombre + "</b> cargó su salida desde " + (sinDato ? "un celular sin ubicación" : "afuera del club (" + lugar.dist + ")") + " a las " + Utilities.formatDate(ahora, ZONA, "HH:mm") +
    " y puso que salió a las <b>" + hhmm + "</b>, " + Math.round(min) + " minutos antes.</p>" +
    "<p>Turno: " + dia + " de " + abierta.entrada + " a " + hhmm + ". Quedó guardado en amarillo en MARCAS." + boton + "</p>" +
    "<p style='color:#888;font-size:13px'>Planilla: " + libro().getUrl() + "</p></div>";
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "La Caleta · " + p.nombre + " cargó la salida desde afuera (" + cuando + ")", "Abrí este mail en un programa que muestre HTML.", { htmlBody: html, name: "La Caleta" });
}

/** Guarda el celular de la persona (10 números: código de área sin 0 y número sin 15). */
function guardarCelular(nombre, pin, cel) {
  olvidarEstado();
  const p = validar(nombre, pin);
  const n = String(cel).replace(/\D/g, "");
  if (n.length !== 10) return { ok: false, texto: "Tienen que ser 10 números: código de área sin 0 y el número sin 15 (ej. 341 5123456)." };
  libro().getSheetByName("PERSONAL").getRange(p.fila, 5).setValue("'" + n);
  return { ok: true, texto: "¡Listo! Guardamos tu celular." + nuevoPin(p) };
}

/** Horas de la persona en la semana actual (sábado a viernes). */
function misHoras(nombre, pin) {
  const p = validar(nombre, pin), marcas = leerMarcas();
  const inicio = sabado(new Date());
  const esta = horasSemana(p, inicio, marcas);
  // la semana que ya cerró (el viernes a la noche) queda a la vista con su total
  const iniAnt = new Date(inicio.getTime() - 7 * 86400000), ant = horasSemana(p, iniAnt, marcas);
  return { nombre: p.nombre, dias: esta.dias, total: esta.total,
    anterior: { desde: fecha(iniAnt), hasta: fecha(new Date(inicio.getTime() - 86400000)), total: ant.total } };
}
/** Horas de una persona en la semana de sábado a viernes que empieza en `inicio`. */
function horasSemana(p, inicio, marcas) {
  const dias = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(inicio.getTime() + i * 86400000);
    dias.push({ fecha: fecha(d), turnos: [], horas: 0 });
  }
  for (const m of marcas) {
    if (m.nombre !== p.nombre) continue;
    const dia = dias.find(d => d.fecha === m.fecha);
    if (!dia) continue;
    const pm = m.salida ? minutosPausa(m.pausas) : 0;
    dia.turnos.push(m.entrada + " a " + (m.salida || "…") + (pm ? " (pausa " + pm + " min)" : ""));
    dia.horas += Math.max(0, duracion(m.entrada, m.salida) - pm / 60);
  }
  return { dias, total: dias.reduce((a, d) => a + d.horas, 0) };
}

function nuevoPin(p) { return p.nuevo ? " Tu PIN quedó guardado: " + p.pin + ". Anotalo, lo vas a usar siempre." : ""; }

/* ---------------- adelantos y precios ---------------- */

/** Adelantos de la última semana de la persona, solo si en CONFIG "Mostrar adelantos" dice SÍ. */
function misAdelantos(nombre, pin, que) {
  if (que === "retiro") return miRetiro(nombre, pin);   // mismo nombre de función para no tocar la página de WordPress
  if (que === "comprobantes") return misComprobantes(nombre, pin);
  if (/^comprobante:/.test(String(que))) return unComprobante(nombre, pin, String(que).slice(12));
  const p = validar(nombre, pin);
  const ver = String(libro().getSheetByName("CONFIG").getRange("B5").getDisplayValue()).trim().toUpperCase();
  if (ver !== "SÍ" && ver !== "SI") return { visible: false };
  const cache = CacheService.getScriptCache(), clave = "adel_" + p.fila, guardado = cache.get(clave);
  if (guardado) return JSON.parse(guardado);
  const out = calcularAdelantos(p, SpreadsheetApp.openById(ADELANTOS_ID).getSheets());
  try { cache.put(clave, JSON.stringify(out), 600); } catch (e) {}
  return out;
}

/** Deja calculados los adelantos de todos (lo corre el reloj de 10 minutos), así la app los muestra al instante. */
function prepararAdelantos() {
  const ver = String(libro().getSheetByName("CONFIG").getRange("B5").getDisplayValue()).trim().toUpperCase();
  if (ver !== "SÍ" && ver !== "SI") return;
  const hojas = SpreadsheetApp.openById(ADELANTOS_ID).getSheets(), cache = CacheService.getScriptCache(), todo = {};
  leerPersonal().filter(p => p.activo).forEach(p => {
    try { todo["adel_" + p.fila] = JSON.stringify(calcularAdelantos(p, hojas)); } catch (e) { console.log("Adelantos de " + p.nombre + ": " + e.message); }
  });
  try { cache.putAll(todo, 1200); } catch (e) {}
}

/** Los adelantos de la semana de una persona, leídos de su pestaña (`hojas` = pestañas de la planilla de adelantos). */
function calcularAdelantos(p, hojas) {
  const buscada = PESTANAS[p.nombre] || p.nombre.toLowerCase();
  const hoja = hojas.find(h => h.getName().trim().toLowerCase() === buscada);
  if (!hoja) return { visible: true, error: "No encuentro tu pestaña en la planilla de adelantos." };
  // Solo las últimas 120 filas: la semana actual siempre está al final y leer toda la pestaña tarda.
  const ultima = hoja.getLastRow(), desdeFila = Math.max(1, ultima - 119);
  const rango = hoja.getRange(desdeFila, 1, ultima - desdeFila + 1, 5);   // E = saldo acumulado (si la pestaña lo tiene)
  const v = rango.getValues(), d = rango.getDisplayValues();
  let ini = -1;
  for (let i = 0; i < v.length; i++) if (/^semana del/i.test(String(d[i][0]).trim() || String(d[i][1]).trim())) ini = i;
  if (ini < 0) return { visible: true, error: "Todavía no hay una semana cargada." };
  const t = (String(d[ini][0]).trim() || String(d[ini][1]).trim()).toLowerCase().replace(/\s+/g, " ");
  const semana = t.charAt(0).toUpperCase() + t.slice(1);
  const efectivo = [], consumos = [], aFavor = [];
  for (let i = ini + 1; i < v.length; i++) {
    const concepto = String(d[i][1]).trim();
    if (!concepto || /^semana del/i.test(concepto) || /devoluci|devuelve/i.test(concepto)) continue;
    const fecha = String(d[i][0]).trim().slice(0, 5), debe = num(v[i][2]), haber = num(v[i][3]);
    if (debe) (/adelanto|efectivo/i.test(concepto) ? efectivo : consumos).push({ fecha, concepto, monto: debe });
    else if (haber) aFavor.push({ fecha, concepto, monto: haber });
  }
  let total = [...efectivo, ...consumos].reduce((a, x) => a + x.monto, 0) - aFavor.reduce((a, x) => a + x.monto, 0);
  // Si la devolución de la semana no tapó todo lo de antes, queda un saldo que también se descuenta:
  // sale de la columna E (saldo acumulado). Ej.: Moni 05/12, consumos $27.380 + saldo anterior $9.716 = $37.097.
  let saldoFinal = null;
  for (let i = ini; i < v.length; i++) if (String(d[i][4]).trim() !== "") saldoFinal = num(v[i][4]);
  if (saldoFinal !== null) {
    const saldoAnterior = Math.round((saldoFinal - total) * 100) / 100;
    if (saldoAnterior >= 1) consumos.unshift({ fecha: "", concepto: "Saldo de la semana anterior", monto: saldoAnterior });
    else if (saldoAnterior <= -1) aFavor.unshift({ fecha: "", concepto: "Saldo a favor de la semana anterior", monto: -saldoAnterior });
    if (Math.abs(saldoAnterior) >= 1) total = saldoFinal;
  }
  return { visible: true, semana, efectivo, consumos, aFavor, total, listas: LISTAS_PDF };
}

/**
 * Retiro de la semana de la persona: sale de la pestaña MENSAJES de "Proporcionales" (la arma la tesorera).
 * Solo se muestra si en CONFIG "Mostrar retiros" (B7) dice SÍ. Cada uno ve solo el suyo, con su PIN.
 */
function miRetiro(nombre, pin) {
  const p = validar(nombre, pin);
  const ver = String(libro().getSheetByName("CONFIG").getRange("B7").getDisplayValue()).trim().toUpperCase();
  if (ver !== "SÍ" && ver !== "SI") return { visible: false };
  const cache = CacheService.getScriptCache(), clave = "ret_" + p.fila, guardado = cache.get(clave);
  if (guardado) return JSON.parse(guardado);
  // el nombre como lo escribe la tesorera (hoja PARA PROPORCIONALES: columna A = Proporcionales, B = app)
  let buscado = p.nombre;
  const mapa = libro().getSheetByName("PARA PROPORCIONALES");
  if (mapa) mapa.getRange(4, 1, Math.max(1, mapa.getLastRow() - 3), 2).getDisplayValues().forEach(r => { if (String(r[1]).trim() === p.nombre) buscado = String(r[0]).trim(); });
  const clav = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase();
  const hoja = SpreadsheetApp.openById(PROPORCIONALES_ID).getSheetByName("MENSAJES");
  if (!hoja) return { visible: true, error: "No encuentro la pestaña MENSAJES en la planilla de retiros." };
  const v = hoja.getRange(4, 1, Math.max(1, hoja.getLastRow() - 3), 2).getDisplayValues();
  const fila = v.find(r => clav(r[0]) === clav(buscado));
  const texto = fila ? String(fila[1]).trim() : "";
  if (!texto || texto.charAt(0) === "#") return { visible: true, error: "Todavía no está cargado tu retiro de esta semana." };
  const lineas = texto.split("\n").map(l => l.trim()).filter(Boolean).slice(1).map(l => {
    const total = /^\*.*\*$/.test(l); l = l.replace(/\*/g, "");
    const k = l.lastIndexOf(": ");
    return k > 0 ? { concepto: l.slice(0, k), monto: l.slice(k + 2), total: total } : { concepto: l, monto: "", total: total };
  });
  const out = { visible: true, lineas: lineas };
  try { cache.put(clave, JSON.stringify(out), 300); } catch (e) {}
  return out;
}

/* ---------- comprobantes de transferencia ----------
 * Una carpeta de Drive "Comprobantes de retiros" (la creó Matías; su id va en CONFIG). Belén o Matías suben ahí los comprobantes; cada archivo tiene en el nombre
 * a quién es (ej. "ALEJANDRA.pdf"; apodos como "MATI" van en CONFIG "Otros nombres en los comprobantes"). Cada 10 minutos se anotan en la hoja COMPROBANTES: de ahí lee la app, y el
 * programa de avisos le manda la notificación a esa persona y pone la fecha en "Avisado".
 * Si el nombre del archivo no dice de quién es (o nombra a dos), queda "¿?" en Socio hasta que se lo renombre.
 */
const DATO_CARPETA_COMP = "Carpeta de comprobantes (no tocar)";
const ENC_COMP = ["Subido", "Socio", "Archivo", "Id", "Avisado"];
const DATO_OTROS_COMP = "Otros nombres en los comprobantes (ARCHIVO=Socio, separados por coma)";

/** Correr desde el editor (Ejecutar): pide todos los permisos que falten y prepara la hoja COMPROBANTES. Se puede volver a correr. */
function prepararComprobantes() {
  // Google ahora deja tildar permisos sueltos: esto vuelve a pedir TODOS los que usa la app (planillas, Drive, mail…).
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  // prueba real de cada permiso que usa la app (si alguno falta, el error lo dice acá)
  console.log("Planillas: " + SpreadsheetApp.openById(PROPORCIONALES_ID).getName() + " / " + SpreadsheetApp.openById(ADELANTOS_ID).getName() + " ✓");
  const carpeta = carpetaComprobantes(true);
  console.log("Drive: " + carpeta.getName() + " ✓");
  hojaComprobantes();
  revisarComprobantes();
  return "Listo: " + carpeta.getUrl();
}
function carpetaComprobantes(crear) {
  const cfg = libro().getSheetByName("CONFIG"), v = cfg.getRange("A1:B40").getDisplayValues();
  const i = v.findIndex(r => String(r[0]).trim() === DATO_CARPETA_COMP);
  if (i >= 0 && String(v[i][1]).trim()) { try { return DriveApp.getFolderById(String(v[i][1]).trim()); } catch (e) {} }
  if (!crear) return null;
  const padres = DriveApp.getFileById(libro().getId()).getParents();
  const nueva = (padres.hasNext() ? padres.next() : DriveApp.getRootFolder()).createFolder("Comprobantes de retiro");
  const fila = i >= 0 ? i + 1 : cfg.getLastRow() + 1;
  cfg.getRange(fila, 1, 1, 2).setValues([[DATO_CARPETA_COMP, nueva.getId()]]);
  return nueva;
}
function hojaComprobantes() {
  let h = libro().getSheetByName("COMPROBANTES");
  if (!h) { h = libro().insertSheet("COMPROBANTES"); h.getRange(1, 1, 1, ENC_COMP.length).setValues([ENC_COMP]).setFontWeight("bold"); h.setFrozenRows(1); }
  return h;
}
/** De quién es un archivo según su nombre: el nombre de PERSONAL (u otro nombre de CONFIG) que aparezca como palabra.
 *  "Ana Julia" tapa a "Julia"; si quedan dos personas distintas, no se sabe. `otros` = {"MATI": "Matías", …}. */
function socioDelArchivo(archivo, nombres, otros) {
  const limpio = t => " " + String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
  const a = limpio(archivo), cand = nombres.map(n => ({ k: limpio(n), s: n }));
  Object.keys(otros || {}).forEach(k => cand.push({ k: limpio(k), s: otros[k] }));
  const hay = cand.filter(x => x.k.trim() && a.indexOf(x.k) >= 0);
  const quedan = hay.filter(x => !hay.some(y => y !== x && y.k.length > x.k.length && y.k.indexOf(x.k) >= 0));
  const socios = quedan.map(x => x.s).filter((s, i, l) => l.indexOf(s) === i);
  return socios.length === 1 ? socios[0] : "";
}
/** CONFIG "Otros nombres en los comprobantes": "MATI=Matías, BRIAN=Braian" → {MATI: "Matías", BRIAN: "Braian"}. */
function otrosNombresComp() {
  const v = libro().getSheetByName("CONFIG").getRange("A1:B40").getDisplayValues().find(r => String(r[0]).trim() === DATO_OTROS_COMP);
  const out = {};
  String(v ? v[1] : "").split(",").forEach(par => { const k = par.split("="); if (k.length === 2 && k[0].trim() && k[1].trim()) out[k[0].trim()] = k[1].trim(); });
  return out;
}
/** Anota los archivos nuevos de la carpeta y vuelve a probar los "¿?" (por si se renombraron). Lo corre el reloj de 10 minutos. */
function revisarComprobantes() {
  const carpeta = carpetaComprobantes(false);
  if (!carpeta) return;
  const nombres = leerPersonal().map(p => p.nombre), otros = otrosNombresComp();
  const h = hojaComprobantes(), ya = {};
  if (h.getLastRow() > 1) h.getRange(2, 1, h.getLastRow() - 1, 4).getValues().forEach((r, k) => {
    ya[String(r[3])] = true;
    if (String(r[1]).trim() === "¿?") {
      try { const nom = DriveApp.getFileById(String(r[3])).getName(), s = socioDelArchivo(nom, nombres, otros); if (s) h.getRange(k + 2, 2, 1, 2).setValues([[s, nom]]); } catch (e) {}
    }
  });
  const nuevos = [], fs = carpeta.getFiles();
  while (fs.hasNext()) { const f = fs.next(); if (!ya[f.getId()]) nuevos.push([f.getDateCreated(), socioDelArchivo(f.getName(), nombres, otros) || "¿?", f.getName(), f.getId(), ""]); }
  nuevos.sort((a, b) => a[0] - b[0]);
  if (nuevos.length) h.getRange(h.getLastRow() + 1, 1, nuevos.length, ENC_COMP.length).setValues(nuevos);
}
/** El último comprobante de la persona (cuando se sube el de la semana nueva, el anterior deja de verse). */
function misComprobantes(nombre, pin) {
  const p = validar(nombre, pin), cache = CacheService.getScriptCache();
  // si el reloj no anotó los nuevos todavía, se revisa la carpeta acá (como mucho cada 5 minutos)
  if (!cache.get("comp_revisado")) { try { revisarComprobantes(); cache.put("comp_revisado", "1", 300); } catch (e) { console.log("Comprobantes: " + e.message); } }
  const h = libro().getSheetByName("COMPROBANTES");
  if (!h || h.getLastRow() < 2) return [];
  return h.getRange(2, 1, h.getLastRow() - 1, 4).getValues().filter(r => String(r[1]).trim() === p.nombre)
    .sort((a, b) => new Date(b[0]) - new Date(a[0])).slice(0, 1)   // solo el último: el de la semana anterior deja de verse
    .map(r => ({ id: String(r[3]), archivo: String(r[2]), fecha: Utilities.formatDate(new Date(r[0]), ZONA, "dd/MM") }));
}
/** Un comprobante (solo si es de esa persona), en base64 para mostrarlo en la app. */
function unComprobante(nombre, pin, id) {
  const p = validar(nombre, pin), h = libro().getSheetByName("COMPROBANTES");
  const r = h && h.getLastRow() > 1 ? h.getRange(2, 1, h.getLastRow() - 1, 4).getValues().find(x => String(x[3]) === id) : null;
  if (!r || String(r[1]).trim() !== p.nombre) throw new Error("No encuentro ese comprobante.");
  const b = DriveApp.getFileById(id).getBlob();
  if (b.getBytes().length > 8 * 1024 * 1024) throw new Error("El comprobante es muy grande para mostrarlo acá. Pedíselo a Matías.");
  return { nombre: b.getName(), mime: b.getContentType() || "application/pdf", datos: Utilities.base64Encode(b.getBytes()) };
}

function num(x) {
  if (typeof x === "number") return x;
  const s = String(x).replace(/[^\d,.-]/g, "");
  if (!s || s === "-") return 0;
  return Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s) || 0;
}

/** Listas de precios para socios (mercadería al costo y platos con el 25%). Se guarda 5 minutos. */
function precios() {
  const cache = CacheService.getScriptCache(), guardado = cache.get("precios2");
  if (guardado) return JSON.parse(guardado);
  const ss = SpreadsheetApp.openById(PRECIOS_ID);
  const leer = nombre => {
    const sh = ss.getSheetByName(nombre), d = sh.getDataRange().getDisplayValues();
    return { nota: String(d[1] && d[1][0] || ""), filas: d.slice(4).filter(r => r[1] && r[2]).map(r => [r[0], r[1], r[2]]) };
  };
  const out = { mercaderia: leer("Mercadería"), platos: leer("Platos"), listas: LISTAS_PDF };
  try { cache.put("precios2", JSON.stringify(out), 300); } catch (e) {}
  return out;
}

/* ---------------- ubicación ---------------- */

/** Compara la posición del celular con la del club (hoja CONFIG). Nunca bloquea la marca. */
function donde(pos) {
  if (!pos || pos.lat == null) return { texto: "sin dato", coord: "", aviso: "", afuera: false, dist: "" };
  const c = libro().getSheetByName("CONFIG").getRange("B2:B4").getValues().map(r => Number(r[0]));
  const [lat, lon, radio] = c;
  const m = metros(lat, lon, pos.lat, pos.lon);
  const dist = m < 1000 ? Math.round(m) + " m" : (m / 1000).toFixed(1).replace(".", ",") + " km";
  const adentro = m <= radio + Math.min(pos.acc || 0, 50);
  return { afuera: !adentro, dist: dist, texto: (adentro ? "SÍ" : "NO") + " (" + dist + ")", coord: pos.lat.toFixed(6) + ", " + pos.lon.toFixed(6),
    aviso: adentro ? "" : " Ojo: no parece que estés en el club (" + dist + "). La marca quedó guardada para que Matías la revise." };
}

function metros(a1, o1, a2, o2) {
  const r = Math.PI / 180, x = Math.sin((a2 - a1) * r / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin((o2 - o1) * r / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(x));
}

/* ---------------- datos ---------------- */

function libro() { return SpreadsheetApp.getActiveSpreadsheet(); }

function leerPersonal() {
  const v = libro().getSheetByName("PERSONAL").getDataRange().getDisplayValues().slice(1);
  return v.map((r, i) => ({ fila: i + 2, nombre: r[0].trim(), pin: String(r[1]).trim(), activo: r[3].trim().toUpperCase() !== "NO",
    cel: String(r[4] || "").replace(/\D/g, "") }))
    .filter(p => p.nombre);
}

/** Las últimas 600 marcas (alcanza para varias semanas y es mucho más rápido que leer toda la hoja). */
function leerMarcas() {
  const hoja = libro().getSheetByName("MARCAS"), ultima = hoja.getLastRow();
  if (ultima < 2) return [];
  const desdeFila = Math.max(2, ultima - 599);
  const v = hoja.getRange(desdeFila, 1, ultima - desdeFila + 1, 13).getDisplayValues();
  const out = [];
  for (let i = 0; i < v.length; i++) {
    if (!v[i][1]) continue;
    out.push({ fila: desdeFila + i, fecha: v[i][0], nombre: v[i][1], entrada: v[i][2], salida: v[i][3], pausas: String(v[i][12] || "") });
  }
  return out;
}

/** Revisa el PIN. Si la persona todavía no tiene, el que pone la primera vez queda como su PIN. */
function validar(nombre, pin) {
  const p = leerPersonal().find(x => x.nombre === nombre && x.activo);
  if (!p) throw new Error("No encuentro a " + nombre + " en la lista.");
  pin = String(pin).trim();
  if (!/^\d{4}$/.test(pin)) throw new Error("El PIN tiene que ser de 4 números.");
  if (!p.pin) {
    libro().getSheetByName("PERSONAL").getRange(p.fila, 2).setValue("'" + pin);
    p.pin = pin; p.nuevo = true;
  }
  if (p.pin !== pin) throw new Error("PIN incorrecto.");
  return p;
}

function fecha(d) { return Utilities.formatDate(d, ZONA, "yyyy-MM-dd"); }
function hora(d) { return Utilities.formatDate(d, ZONA, "HH:mm"); }
function sabado(d) {
  const dow = Number(Utilities.formatDate(d, ZONA, "u")); // 1 = lunes … 7 = domingo
  return new Date(d.getTime() - ((dow + 1) % 7) * 86400000);
}
/* ---------------- pausas ---------------- */
// En MARCAS: L = minutos de pausa (número, se resta en Horas), M = detalle ("18:10-18:25, 20:00-" = la última sigue abierta).
// Una pausa que se cerró sola al marcar la salida lleva * al final y queda en amarillo para revisar.
const FORMULA_HORAS = '=IF(R[0]C[-1]="","",MOD(TIMEVALUE(R[0]C[-1])-TIMEVALUE(R[0]C[-2]),1)*24-N(R[0]C[7])/60)';

/** Hora de inicio de la pausa abierta ("18:10"), o "" si no hay. */
function pausaAbierta(txt) {
  const m = /(\d\d:\d\d)-\s*$/.exec(String(txt || ""));
  return m ? m[1] : "";
}
/** Minutos de las pausas cerradas. */
function minutosPausa(txt) {
  let t = 0; const re = /(\d\d:\d\d)-(\d\d:\d\d)/g; let m;
  while ((m = re.exec(String(txt || "")))) t += Math.round(duracion(m[1], m[2]) * 60);
  return t;
}
/** Guarda el detalle y los minutos de pausa del turno, y deja la fórmula de Horas que los resta. */
function escribirPausas(hoja, fila, txt, revisar) {
  prepararPausas(hoja);
  hoja.getRange(fila, 13).setValue(txt);
  hoja.getRange(fila, 12).setValue(minutosPausa(txt) || "");
  hoja.getRange(fila, 5).setFormulaR1C1(FORMULA_HORAS);
  if (revisar) hoja.getRange(fila, 13).setBackground("#fff2cc");
}
/** Si quedó una pausa abierta al marcar la salida, se cierra a esa hora (nunca antes de que empiece) y queda para revisar. */
function cerrarPausaAlSalir(hoja, abierta, salida) {
  const ab = pausaAbierta(abierta.pausas);
  if (!ab) return;
  const fin = duracion(abierta.entrada, salida) >= duracion(abierta.entrada, ab) ? salida : ab;
  escribirPausas(hoja, abierta.fila, abierta.pausas + fin + "*", true);
}
/** Títulos de las columnas de pausa (la primera vez). */
function prepararPausas(hoja) {
  if (hoja.getRange("L1").getDisplayValue() === "Pausa (min)") return;
  const nota = hoja.getRange("M1").getDisplayValue();
  hoja.getRange("L1:M1").setValues([["Pausa (min)", "Pausas"]]).setFontWeight("bold");
  if (nota) hoja.getRange("N1").setValue(nota);
}

function duracion(a, b) {
  if (!a || !b) return 0;
  const m = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  let x = m(b) - m(a);
  if (x < 0) x += 1440;
  return x / 60;
}

/* ---------------- aviso diario por mail ---------------- */

/** Correr una vez, y de nuevo si se cambia la hora en CONFIG B6 (Ejecutar → activarAvisos). */
function activarAvisos() {
  const cfg = libro().getSheetByName("CONFIG");
  if (!cfg.getRange("B6").getValue()) cfg.getRange("A6:B6").setValues([["Hora del mail de avisos (0 a 23)", 7]]);
  const horaMail = Math.min(23, Math.max(0, Math.round(Number(cfg.getRange("B6").getValue()) || 7)));
  ScriptApp.getProjectTriggers().filter(t => ["avisoDiario", "mantenerDespierta"].indexOf(t.getHandlerFunction()) >= 0).forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("avisoDiario").timeBased().everyDays(1).atHour(horaMail).inTimezone(ZONA).create();
  ScriptApp.newTrigger("mantenerDespierta").timeBased().everyMinutes(10).create();
  avisoDiario(true);
}

/**
 * Si el reloj de 10 minutos o el mail diario se borraron (pasa cuando Google pide autorizar de nuevo), los vuelve a crear.
 * Lo llama la app cuando alguien la abre (como mucho una vez por hora), así no hace falta que nadie entre a Apps Script.
 */
function asegurarRelojes() {
  const cache = CacheService.getScriptCache();
  if (cache.get("relojes_ok")) return;
  cache.put("relojes_ok", "1", 3600);   // antes de crear nada, para no entrar dos veces
  const hay = ScriptApp.getProjectTriggers().map(t => t.getHandlerFunction());
  if (hay.indexOf("mantenerDespierta") < 0) ScriptApp.newTrigger("mantenerDespierta").timeBased().everyMinutes(10).create();
  if (hay.indexOf("avisoDiario") < 0) {
    const horaMail = Math.min(23, Math.max(0, Math.round(Number(libro().getSheetByName("CONFIG").getRange("B6").getValue()) || 7)));
    ScriptApp.newTrigger("avisoDiario").timeBased().everyDays(1).atHour(horaMail).inTimezone(ZONA).create();
  }
}

/** Cada 10 minutos: deja calientes la app y sus memorias, así abre más rápido. */
function mantenerDespierta() {
  const errores = [];
  try { CacheService.getScriptCache().remove("estado"); estado(); precios(); } catch (e) { errores.push("estado: " + e.message); }
  try { revisarComprobantes(); } catch (e) { errores.push("comprobantes: " + e.message); }
  try { prepararAdelantos(); } catch (e) { errores.push("adelantos: " + e.message); }
  try { const faltan = revisarPermisos(); if (faltan.length) avisarPermisos(faltan); } catch (e) { errores.push("permisos: " + e.message); }
  // en CONFIG queda cuándo corrió este reloj y si algo falló, para revisarlo sin abrir Apps Script
  try {
    const cfg = libro().getSheetByName("CONFIG"), v = cfg.getRange("A1:A40").getDisplayValues().map(r => r[0]);
    let f = v.indexOf(DATO_RELOJ) + 1; if (!f) { f = cfg.getLastRow() + 1; cfg.getRange(f, 1).setValue(DATO_RELOJ); }
    cfg.getRange(f, 2).setValue(Utilities.formatDate(new Date(), ZONA, "dd/MM HH:mm") + " · " + (errores.length ? "ERROR: " + errores.join(" | ").slice(0, 300) : "ok"));
  } catch (e) {}
}
const DATO_RELOJ = "Reloj de la app (no tocar)";

/** Una entrada sin salida es un olvido si es de un día anterior y ya pasó la hora de corte, o si lleva más de 20 horas. */
function esOlvido(f, entrada) {
  const ahora = new Date(), hoy = fecha(ahora), horaAhora = Number(Utilities.formatDate(ahora, ZONA, "H"));
  const inicio = new Date(f + "T" + entrada + ":00-03:00").getTime();
  return (f < hoy && horaAhora >= HORA_CORTE) || ahora.getTime() - inicio > 20 * 3600000;
}

/** Mail a Matías con olvidos de salida y marcas de afuera del club, con botones de WhatsApp para avisar a cada socio. */
function avisoDiario(prueba) {
  const personal = {};
  leerPersonal().forEach(p => personal[p.nombre] = p);
  const v = libro().getSheetByName("MARCAS").getDataRange().getDisplayValues();
  const ayer = fecha(new Date(Date.now() - 86400000));
  const olvidos = [], afuera = [], cargadas = [], pausas = [], entradasMano = [];
  for (let i = 1; i < v.length; i++) {
    const [f, nombre, entrada, salida, , origen, , lugarIn, lugarOut] = v[i];
    if (!nombre) continue;
    if (!salida && esOlvido(f, entrada)) olvidos.push({ nombre, f, entrada });
    if (f === ayer && /\*/.test(v[i][12] || "")) pausas.push({ nombre, f, entrada, salida, detalle: v[i][12] });
    if (f === ayer && !/^(afuera|sin ubicación)/.test(origen) && (/^NO/.test(lugarIn) || /^NO/.test(lugarOut))) afuera.push({ nombre, f, entrada, salida, lugar: /^NO/.test(lugarIn) ? lugarIn : lugarOut });
    if (/^entrada a mano/.test(origen) && origen.indexOf(Utilities.formatDate(new Date(Date.now() - 86400000), ZONA, "dd/MM")) >= 0) entradasMano.push({ nombre, f, entrada, salida });
    if (/^(olvido|afuera|sin ubicación)/.test(origen) && origen.indexOf(Utilities.formatDate(new Date(Date.now() - 86400000), ZONA, "dd/MM")) >= 0) cargadas.push({ nombre, f, entrada, salida, afuera: /^afuera/.test(origen), sinUbic: /^sin ubicación/.test(origen), lugar: lugarOut });
  }
  if (!olvidos.length && !afuera.length && !cargadas.length && !pausas.length && !entradasMano.length && !prueba) return;
  const dia = f => f.slice(8) + "/" + f.slice(5, 7);
  const wa = (nombre, texto) => {
    const c = (personal[nombre] || {}).cel;
    return c ? ' <a href="https://wa.me/549' + c + '?text=' + encodeURIComponent(texto) + '" style="background:#25d366;color:#fff;padding:4px 10px;border-radius:6px;text-decoration:none">Avisar por WhatsApp</a>'
             : ' <span style="color:#888">(sin celular cargado)</span>';
  };
  let html = "<div style='font-family:Arial,sans-serif;font-size:15px'><h2 style='font-weight:normal'>La Caleta · Horarios</h2>";
  if (olvidos.length) {
    html += "<h3>Se olvidaron de marcar la salida</h3><ul>";
    olvidos.forEach(o => html += "<li style='margin:8px 0'><b>" + o.nombre + "</b>: entró el " + dia(o.f) + " a las " + o.entrada + "." +
      wa(o.nombre, "Hola " + o.nombre + " 👋 el " + dia(o.f) + " te olvidaste de marcar la salida en la app de La Caleta. Entrá a lacaleta.ycr.com.ar/app, tocá tu nombre y cargá a qué hora saliste 🙏") + "</li>");
    html += "</ul>";
  }
  if (entradasMano.length) {
    html += "<h3>Entradas que cargaron a mano porque se olvidaron (cruzar con la puerta del club)</h3><ul>";
    entradasMano.forEach(o => html += "<li style='margin:8px 0'><b>" + o.nombre + "</b>: " + dia(o.f) + ", entrada a mano a las " + o.entrada + (o.salida ? ", salió a las " + o.salida : "") + ".</li>");
    html += "</ul>";
  }
  if (cargadas.length) {
    html += "<h3>Salidas que cargaron ellos a mano (revisar)</h3><ul>";
    cargadas.forEach(o => html += "<li style='margin:8px 0'><b>" + o.nombre + "</b>: " + dia(o.f) + " de " + o.entrada + " a " + o.salida +
      (o.afuera ? " · cargada desde afuera del club · " + o.lugar : o.sinUbic ? " · cargada sin ubicación" : " · salida olvidada") + "." +
      wa(o.nombre, "Hola " + o.nombre + " 👋 vimos que la salida del " + dia(o.f) + " la cargaste a mano" + (o.afuera ? " desde afuera del club" : o.sinUbic ? " sin la ubicación activada" : "") + ": pusiste que saliste a las " + o.salida +
        ". ¿Nos confirmás que fue a esa hora? Acordate de marcar la salida en la app antes de irte del club 🙏") + "</li>");
    html += "</ul>";
  }
  if (afuera.length) {
    html += "<h3>Marcaron desde afuera del club (ayer)</h3><ul>";
    afuera.forEach(o => html += "<li style='margin:8px 0'><b>" + o.nombre + "</b>: " + o.entrada + " a " + (o.salida || "…") + " · " + o.lugar + "." +
      wa(o.nombre, "Hola " + o.nombre + " 👋 el " + dia(o.f) + " marcaste en la app de La Caleta desde afuera del club (" + o.entrada + " a " + (o.salida || "…") +
        "). Acordate de marcar la entrada y la salida estando en el club 🙏") + "</li>");
    html += "</ul>";
  }
  if (pausas.length) {
    html += "<h3>Pausas sin \"Vuelvo\" (se cerraron solas al salir, revisar)</h3><ul>";
    pausas.forEach(o => html += "<li style='margin:8px 0'><b>" + o.nombre + "</b>: " + dia(o.f) + " de " + o.entrada + " a " + o.salida + " · pausas " + o.detalle.replace(/\*/g, "") + "." +
      wa(o.nombre, "Hola " + o.nombre + " 👋 el " + dia(o.f) + " tocaste Pausa en la app y no tocaste Vuelvo: la pausa se cerró sola cuando marcaste la salida. ¿Nos confirmás a qué hora volviste? 🙏") + "</li>");
    html += "</ul>";
  }
  if (!olvidos.length && !afuera.length && !cargadas.length && !pausas.length && !entradasMano.length) html += "<p>Prueba: los avisos quedaron activados. Todos los días a las " + (Number(libro().getSheetByName("CONFIG").getRange("B6").getValue()) || 12) + " h te llega este mail si hay algo para revisar.</p>";
  html += "<p style='color:#888;font-size:13px'>Planilla: " + libro().getUrl() + "</p></div>";
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), (prueba ? "Prueba · " : "") + "La Caleta · avisos de horarios", "Abrí este mail en un programa que muestre HTML.", { htmlBody: html, name: "La Caleta" });
}

/* ---------------- liquidación ---------------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu("La Caleta")
    .addItem("Armar mensajes de cobro", "armarMensajes")
    .addItem("Guardar liquidación de la semana", "guardarLiquidacion")
    .addToUi();
}

function plata(n) {
  const s = Math.abs(n).toFixed(2).split(".");
  return (n < 0 ? "-$" : "$") + s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + s[1];
}
function horasTxt(h) { return (Math.round(h * 100) / 100).toString().replace(".", ",") + " hs"; }

/** Escribe en la columna Mensaje el texto para WhatsApp de cada uno que trabajó. */
function armarMensajes() {
  const sh = libro().getSheetByName("SEMANA");
  const inicio = sh.getRange("C1").getValue();
  const fin = new Date(inicio.getTime() + 6 * 86400000);
  const periodo = Utilities.formatDate(inicio, ZONA, "dd") + " al " + Utilities.formatDate(fin, ZONA, "dd/MM");
  const v = sh.getRange(4, 1, 40, 19).getValues();
  const out = v.map(r => {
    const [nombre, , , , , , , , , hs, pago, propina, extra, detalle, prestamo, adelantos, total, efectivo, transf] = r;
    if (!nombre || !(hs > 0 || extra || prestamo || adelantos)) return [""];
    const l = ["*" + String(nombre).toUpperCase() + "*", "Horas trabajadas: " + horasTxt(hs || 0),
      "Hs " + periodo + ": " + plata(pago || 0)];
    if (propina) l.push("Propina: " + plata(propina));
    if (extra) l.push((detalle ? "Extra " + detalle : "Extra") + ": " + plata(extra));
    if (prestamo) l.push("Cuota préstamo: " + plata(-prestamo));
    if (adelantos) l.push("Adelantos: " + plata(-adelantos));
    l.push("*TOTAL: " + plata(total || 0) + "*");
    if (efectivo) l.push("Efectivo: " + plata(efectivo));
    if (transf) l.push("Transferencia: " + plata(transf));
    return [l.join("\n")];
  });
  sh.getRange(4, 20, 40, 1).setValues(out).setWrap(true).setVerticalAlignment("top");
}

/** Copia la semana (valores, no fórmulas) a una hoja "Liq dd-mm" y limpia lo cargado a mano. */
function guardarLiquidacion() {
  armarMensajes();
  const ss = libro(), sh = ss.getSheetByName("SEMANA");
  const nombre = "Liq " + Utilities.formatDate(sh.getRange("C1").getValue(), ZONA, "dd-MM-yyyy");
  if (ss.getSheetByName(nombre)) { SpreadsheetApp.getUi().alert("Ya existe la hoja " + nombre + ". Borrala si querés guardarla de nuevo."); return; }
  const copia = sh.copyTo(ss).setName(nombre);
  const rango = copia.getDataRange();
  rango.setValues(rango.getValues());
  copia.getRange("C1").setValue(sh.getRange("C1").getValue());
  sh.getRange("M4:P43").clearContent();
  sh.getRange("R4:R43").clearContent();
  sh.getRange("T4:T43").clearContent();
  sh.getRange("R1").setValue(0);
  SpreadsheetApp.getUi().alert("Guardado en la hoja " + nombre + ".");
}

/* ---------------- instalación ---------------- */

/** Arma las hojas. Correr una sola vez desde el editor (Ejecutar → instalar). */
function instalar() {
  const ss = libro();
  ss.setSpreadsheetTimeZone(ZONA);
  const hoja = (nombre) => ss.getSheetByName(nombre) || ss.insertSheet(nombre);

  const per = hoja("PERSONAL");
  if (per.getLastRow() < 2) {
    per.getRange(1, 1, 1, 5).setValues([["Nombre", "PIN", "Valor hora", "Activo", "Celular"]]);
    per.getRange(2, 1, PERSONAL_INICIAL.length, 4).setValues(PERSONAL_INICIAL.map(([n, v]) => [n, "", v, "SÍ"]));
    per.getRange("F1").setValue("Valores de la hora: básica + antigüedad 09/26. Para dar de baja a alguien, poné NO en Activo. PIN vacío = la persona lo elige la primera vez que usa la app; para que elija uno nuevo, borrá su PIN.");
  }

  const mar = hoja("MARCAS");
  mar.getRange(1, 1, 1, 11).setValues([["Fecha", "Nombre", "Entrada", "Salida", "Horas", "Origen", "Marcado",
    "En el club al entrar", "En el club al salir", "Ubicación entrada", "Ubicación salida"]]);
  mar.getRange("M1").setValue("Para corregir: cambiá Entrada o Salida (HH:MM) y poné 'a mano' en Origen. Para cargar un turno olvidado, copiá una fila y cambiala.");
  const rojo = SpreadsheetApp.newConditionalFormatRule().whenTextStartsWith("NO").setBackground("#f4c7c3")
    .setRanges([mar.getRange("H2:I")]).build();
  mar.setConditionalFormatRules([rojo]);

  const cfg = hoja("CONFIG");
  if (cfg.getLastRow() < 1) {
    cfg.getRange(1, 1, 6, 2).setValues([["Dato", "Valor"], ["Latitud del club", -32.900235], ["Longitud del club", -60.681259], ["Radio en metros", 150], ["Mostrar adelantos (SÍ/NO)", "NO"], ["Hora del mail de avisos (0 a 23)", 7]]);
    cfg.getRange("D1").setValue("Ubicación tomada por Matías desde adentro del restaurante (08/11/2026), Av. Carlos Colombres 1296. Para cambiarla, poner acá otra latitud y longitud.");
  }

  const fer = hoja("FERIADOS");
  if (fer.getLastRow() < 1) {
    fer.getRange(1, 1, 1, 3).setValues([["Fecha", "Motivo", "Multiplica la hora por"]]);
    fer.getRange("A:A").setNumberFormat("@");
    fer.getRange(2, 1, 3, 3).setValues([
      ["2026-12-08", "Inmaculada Concepción", ""],
      ["2026-12-25", "Navidad", ""],
      ["2027-01-01", "Año Nuevo", ""],
    ]);
    fer.getRange("E1").setValue("Fechas como AAAA-MM-DD. Falta que la tesorera confirme cuánto se paga la hora en feriado (ej. 2 = doble). Vacío = hora normal.");
  }

  armarSemana(hoja("SEMANA"));
  ["SEMANA", "PERSONAL", "MARCAS", "FERIADOS", "CONFIG"].forEach((n, i) => { ss.setActiveSheet(ss.getSheetByName(n)); ss.moveActiveSheet(i + 1); });
  const sobra = ss.getSheetByName("Hoja 1") || ss.getSheetByName("Sheet1");
  if (sobra && sobra.getLastRow() === 0) ss.deleteSheet(sobra);
}

function armarSemana(sh) {
  sh.clear();
  sh.getRange("A1").setValue("Semana que empieza el sábado:");
  sh.getRange("C1").setFormula("=TODAY()-MOD(WEEKDAY(TODAY()),7)").setNumberFormat("dd/mm/yyyy").setBackground("#fff2cc");
  sh.getRange("E1").setValue("Cambiá la fecha amarilla (un sábado) para ver otra semana.");
  sh.getRange("A2").setValue("Multiplicador feriado →");
  sh.getRange("A3:B3").setValues([["Nombre", "Valor hora"]]);
  const dias = ["Sáb", "Dom", "Lun", "Mar", "Mié", "Jue", "Vie"];
  for (let i = 0; i < 7; i++) {
    const col = 3 + i;
    sh.getRange(3, col).setFormula('=TEXT($C$1+' + i + ',"ddd dd/mm")');
    sh.getRange(2, col).setFormula('=IFERROR(IF(VLOOKUP(TEXT($C$1+' + i + ',"yyyy-mm-dd"),FERIADOS!$A:$C,3,FALSE)="",1,VLOOKUP(TEXT($C$1+' + i + ',"yyyy-mm-dd"),FERIADOS!$A:$C,3,FALSE)),1)');
    for (let f = 4; f < 4 + 40; f++) {
      sh.getRange(f, col).setFormula('=IF($A' + f + '="","",SUMIFS(MARCAS!$E:$E,MARCAS!$B:$B,$A' + f + ',MARCAS!$A:$A,TEXT($C$1+' + i + ',"yyyy-mm-dd")))');
    }
  }
  sh.getRange("J3:T3").setValues([["HS", "Pago horas", "Propina", "Extra", "Detalle del extra", "Cuota préstamo",
    "Adelantos", "TOTAL", "Efectivo", "Transferencia", "Mensaje"]]);
  sh.getRange("O1").setValue("Propina de la semana a repartir:");
  sh.getRange("R1").setValue(0).setBackground("#fff2cc").setNumberFormat("$ #,##0.00");
  sh.getRange("O2").setValue("Amarillo = se carga a mano. La propina se reparte proporcional a las horas.");
  for (let f = 4; f < 4 + 40; f++) {
    sh.getRange(f, 1).setFormula('=IFERROR(INDEX(FILTER(PERSONAL!$A$2:$A,PERSONAL!$D$2:$D<>"NO",PERSONAL!$A$2:$A<>""),' + (f - 3) + '),"")');
    sh.getRange(f, 2).setFormula('=IF($A' + f + '="","",IFERROR(VLOOKUP($A' + f + ',PERSONAL!$A:$C,3,FALSE),""))');
    sh.getRange(f, 10).setFormula('=IF($A' + f + '="","",SUM(C' + f + ':I' + f + '))');
    sh.getRange(f, 11).setFormula('=IF($A' + f + '="","",ROUND(SUMPRODUCT(C' + f + ':I' + f + ',$C$2:$I$2)*B' + f + ',2))');
    sh.getRange(f, 12).setFormula('=IF($A' + f + '="","",IF(SUM($J$4:$J$43)=0,0,ROUND($R$1*J' + f + '/SUM($J$4:$J$43),2)))');
    sh.getRange(f, 17).setFormula('=IF($A' + f + '="","",K' + f + '+L' + f + '+N(M' + f + ')-N(O' + f + ')-N(P' + f + '))');
    sh.getRange(f, 19).setFormula('=IF($A' + f + '="","",Q' + f + '-N(R' + f + '))');
  }
  sh.getRange("M4:P43").setBackground("#fff2cc");
  sh.getRange("R4:R43").setBackground("#fff2cc");
  sh.getRange("A44").setValue("TOTAL");
  ["C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "O", "P", "Q", "R", "S"].forEach(c => sh.getRange(c + "44").setFormula("=SUM(" + c + "4:" + c + "43)"));
  sh.getRange("C4:J44").setNumberFormat("0.00");
  sh.getRange("B4:B43").setNumberFormat("$ #,##0");
  sh.getRange("K4:M44").setNumberFormat("$ #,##0.00");
  sh.getRange("O4:S44").setNumberFormat("$ #,##0.00");
  sh.getRange("A3:T3").setFontWeight("bold").setBackground("#1d3a66").setFontColor("#ffffff");
  sh.getRange("A44:T44").setFontWeight("bold");
  sh.setColumnWidth(20, 320);
  sh.setFrozenRows(3);
  sh.setFrozenColumns(1);
}

/* ---------------- pantalla (copia de Index.html) ---------------- */

const PANTALLA = `<!DOCTYPE html>
<html lang="es">
<head>
<base target="_top">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>La Caleta</title>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Marcellus&family=Figtree:wght@400;500;600;700&display=swap" media="print" onload="this.media='all'">
<script>/* Adornos de Navidad: se sacan solos después del 6 de enero de 2027. */ if (Date.now() < new Date(2027, 0, 7).getTime()) { document.documentElement.classList.add("navidad"); var nvL = document.createElement("link"); nvL.rel = "stylesheet"; nvL.href = "https://fonts.googleapis.com/css2?family=Great+Vibes&display=swap"; document.head.appendChild(nvL); }</script>
<style>
  :root {
    --paper: #f6f4ef; --card: #ffffff; --ink: #161616; --muted: #6b6760; --line: #e3dfd6;
    --in: #2f6b4f; --in-bg: #e7f0ea; --out: #9b3b2e; --warn: #a8661b; --warn-bg: #fbf1e3; --info: #2c4a73; --info-ink: #ffffff;
    --f-display: "Marcellus", "Optima", "Candara", Georgia, serif;
    --f-body: "Figtree", -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
  }
  @media (prefers-color-scheme: dark) { :root {
    --paper: #121211; --card: #1c1c1a; --ink: #f2efe8; --muted: #a39f96; --line: #2e2d2a;
    --in: #7cc59f; --in-bg: #1b2b22; --out: #ec8f80; --warn: #e6a659; --warn-bg: #2c2216; --info: #9dbbe3; --info-ink: #121211; color-scheme: dark; }
    .logo { filter: invert(1); } }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: var(--paper); color: var(--ink); font: 16px/1.45 var(--f-body); }
  .wrap { max-width: 560px; margin: 0 auto; padding: 18px 16px 48px; display: grid; gap: 20px; }
  .vista { display: grid; gap: 20px; }
  header { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 14px; }
  .logo { width: 54px; height: auto; }
  .brand { font: 24px/1.1 var(--f-display); letter-spacing: .12em; }
  .brand small { display: block; font: 600 11px var(--f-body); letter-spacing: .14em; color: var(--muted); text-transform: uppercase; margin-top: 4px; }
  .clock { font: 30px var(--f-display); font-variant-numeric: tabular-nums; }
  nav { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 4px; }
  nav button { font: 600 15px var(--f-body); padding: 10px; border: 0; border-radius: 10px; background: transparent; color: var(--muted); cursor: pointer; }
  nav button.on { background: var(--ink); color: var(--paper); }
  h2 { margin: 0; font: 600 12px var(--f-body); letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
  section { display: grid; gap: 10px; }
  .list { display: grid; gap: 8px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
  .person { display: grid; grid-template-columns: 40px 1fr; align-items: center; gap: 10px; text-align: left; width: 100%;
    font: inherit; color: var(--ink); background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 10px 12px; cursor: pointer; min-height: 62px; }
  .person b { font-weight: 600; display: block; }
  .person small { color: var(--muted); font-size: 13px; }
  .av { width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; font: 17px var(--f-display); background: var(--paper); border: 1px solid var(--line); }
  .person.inside { border-color: var(--in); }
  .person.inside .av { background: var(--in); color: var(--card); border-color: var(--in); }
  .person.inside small { color: var(--in); font-weight: 600; }
  .person.olvido { border-color: var(--warn); background: var(--warn-bg); }
  .person.pausa { border-color: var(--warn); }
  .person.pausa .av { background: var(--warn); border-color: var(--warn); }
  .person.pausa small { color: var(--warn); }
  .b-pausa { background: var(--warn); color: var(--card); }
  .b-olvido { background: var(--in-bg) !important; color: var(--in) !important; border: 2px solid var(--in) !important; }
  .person.olvido small { color: var(--warn); font-weight: 600; }
  :focus-visible { outline: 3px solid var(--warn); outline-offset: 2px; }
  .empty, .hint { margin: 0; color: var(--muted); font-size: 15px; }
  .sheet { position: fixed; inset: 0; background: rgba(10,10,10,.45); display: grid; place-items: end center; z-index: 5; }
  .box { background: var(--card); width: min(520px, 100%); max-height: 94vh; overflow: auto; border-radius: 22px 22px 0 0; display: grid; gap: 14px; padding: 22px 18px 26px; }
  @media (min-width: 640px) { .sheet { place-items: center; } .box { border-radius: 22px; } }
  .box h3 { margin: 0; font: 26px var(--f-display); }
  .pin { display: flex; justify-content: center; gap: 12px; }
  .pin span { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--ink); }
  .pin span.on { background: var(--ink); }
  .pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .pad button { font: 24px var(--f-display); padding: 12px 0; border-radius: 14px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); cursor: pointer; }
  .big { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .big button, .solo { font: 700 19px var(--f-body); padding: 18px 10px; border: 0; border-radius: 16px; cursor: pointer; color: #fff; }
  .b-in { background: var(--in); } .b-out { background: var(--out); }
  .big button:disabled, .solo:disabled, .ghost:disabled { opacity: .3; cursor: default; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .consultas { display: grid; gap: 8px; margin-top: 10px; padding-top: 14px; border-top: 1px dashed var(--line); }
  .consultas button { font: 600 15px var(--f-body); padding: 14px 8px; border: 0; border-radius: 14px; background: var(--info); color: var(--info-ink); cursor: pointer; }
  .consultas button:disabled { opacity: .4; }
  .b-comp { font: 600 15px var(--f-body); padding: 14px 8px; border: 0; border-radius: 14px; background: var(--info); color: var(--info-ink); cursor: pointer; width: 100%; }
  .b-comp:disabled { opacity: .4; }
  .ghost { font: 600 14px var(--f-body); padding: 12px 8px; border-radius: 14px; border: 1px solid var(--line); background: transparent; color: var(--ink); cursor: pointer; }
  .close { font: 600 15px var(--f-body); background: none; border: 0; color: var(--muted); cursor: pointer; padding: 6px; }
  .msg { padding: 12px; border-radius: 12px; background: var(--in-bg); font-weight: 600; }
  .msg.err { background: var(--warn-bg); color: var(--ink); border: 1px solid var(--warn); }
  .warn { padding: 12px; border-radius: 12px; border: 1px solid var(--warn); background: var(--warn-bg); margin: 0; }
  input.hora { font: 34px var(--f-display); letter-spacing: .08em; text-align: center; padding: 12px; border: 2px solid var(--ink); border-radius: 14px; width: 100%; background: var(--paper); color: var(--ink); }
  input[type=time], input[type=search], input[type=tel] { font: 500 18px var(--f-body); padding: 12px; border: 1px solid var(--line); border-radius: 12px; width: 100%; background: var(--paper); color: var(--ink); }
  .ok { display: grid; justify-items: center; gap: 10px; padding: 18px 0 6px; text-align: center; }
  .ok .tick { width: 84px; height: 84px; border-radius: 50%; background: var(--in); color: #fff; display: grid; place-items: center; font-size: 46px; }
  .ok p { margin: 0; font: 21px var(--f-display); }
  .ok small { color: var(--muted); font-size: 14px; }
  @media (prefers-reduced-motion: no-preference) { .ok .tick { animation: pop .35s ease-out; } @keyframes pop { from { transform: scale(.4); opacity: 0; } } }
  .panel { display: grid; gap: 10px; border-top: 1px solid var(--line); padding-top: 14px; }
  .panel h4 { margin: 0; font: 600 12px var(--f-body); letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; font-size: 15px; }
  td { padding: 6px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
  td.f { color: var(--muted); width: 50px; }
  td.m { text-align: right; white-space: nowrap; padding-left: 8px; }
  tr.tot td { font-weight: 700; border-bottom: 0; }
  .total { display: flex; justify-content: space-between; align-items: baseline; border-top: 2px solid var(--ink); padding-top: 10px; }
  .total b { font: 24px var(--f-display); }
  a { color: var(--ink); }
  .busca { position: sticky; top: 0; z-index: 2; background: var(--paper); padding: 6px 0 8px; display: grid; gap: 8px; }
  .campo { position: relative; }
  .campo input { padding-right: 46px; font-size: 18px; border-radius: 14px; border-color: var(--ink); }
  .campo button { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 36px; height: 36px; border-radius: 50%; border: 0; background: var(--line); color: var(--ink); font-size: 16px; cursor: pointer; }
  .chips { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: none; }
  .chips::-webkit-scrollbar { display: none; }
  .chip { flex: none; font: 600 13px var(--f-body); padding: 7px 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--card); color: var(--muted); cursor: pointer; white-space: nowrap; }
  .chip.on { background: var(--ink); color: var(--paper); border-color: var(--ink); }
  .cuenta { margin: 0; font-size: 13px; color: var(--muted); }
  .rubro { margin: 14px 0 2px; font: 600 12px var(--f-body); letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
  .precio { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 4px 12px; padding: 10px 0; border-bottom: 1px solid var(--line); }
  .precio .nom { font-weight: 500; }
  .precio .nom b { background: var(--warn-bg); color: var(--ink); border-radius: 3px; }
  .precio .tag { grid-column: 1; font-size: 12px; color: var(--muted); }
  .precio { cursor: pointer; border-radius: 10px; }
  .precio.elegido { box-shadow: inset 4px 0 0 var(--ink); background: var(--card); padding-left: 10px; }
  .busca.escribiendo #rubros { display: none; }
  .busca.compacta #tipos, .busca.compacta #rubros, .busca.compacta .cuenta { display: none; }
  #listaPrecios { scroll-margin-top: 80px; }
  .precio .val { grid-row: 1 / span 2; grid-column: 2; white-space: nowrap; font: 600 17px var(--f-body); font-variant-numeric: tabular-nums; }

  /* ---------- Aviso al marcar (estilo "Halo Toast"): panel de vidrio con borde de color que brilla ---------- */
  :root { --glass: rgba(255,255,255,.74); }
  @media (prefers-color-scheme: dark) { :root { --glass: rgba(34,34,31,.74); } }
  .avisos { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); width: min(440px, calc(100% - 24px)); z-index: 20; display: grid; gap: 8px; pointer-events: none; }
  .aviso { --halo: #2fa36b; --halo-a: rgba(47,163,107,.20); --halo-b: rgba(47,163,107,.55);
    pointer-events: auto; position: relative; overflow: hidden; display: grid; grid-template-columns: 36px 1fr 32px; gap: 12px; align-items: start;
    padding: 14px 12px 17px 14px; border-radius: 18px; background: var(--glass); -webkit-backdrop-filter: blur(16px) saturate(1.5); backdrop-filter: blur(16px) saturate(1.5);
    border: 1.5px solid var(--halo); box-shadow: 0 0 0 4px var(--halo-a), 0 0 30px -4px var(--halo-b), 0 14px 34px -14px rgba(0,0,0,.45);
    animation: avisoEntra .55s cubic-bezier(.2,1.35,.4,1) both; }
  .aviso.mal { --halo: #d6453a; --halo-a: rgba(214,69,58,.20); --halo-b: rgba(214,69,58,.55); }
  .aviso .ico { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: var(--halo); color: #fff; font: 700 19px var(--f-body); box-shadow: 0 0 0 5px var(--halo-a); }
  .aviso .tit { margin: 0; font: 20px/1.2 var(--f-display); padding-top: 6px; }
  .aviso .det { margin: 4px 0 0; font-size: 14px; color: var(--muted); }
  .aviso .x { width: 32px; height: 32px; border-radius: 50%; border: 0; background: transparent; color: var(--muted); font-size: 16px; cursor: pointer; }
  .aviso .x:hover { background: var(--line); color: var(--ink); }
  .aviso .barra { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: var(--halo); transform-origin: left; animation: avisoBarra linear forwards; }
  .aviso.sale { animation: avisoSale .3s ease-in forwards; }
  @keyframes avisoEntra { from { transform: translateY(-130%) scale(.94); opacity: 0; } }
  @keyframes avisoSale { to { transform: translateY(-40%) scale(.96); opacity: 0; } }
  @keyframes avisoBarra { to { transform: scaleX(0); } }

  /* ---------- Total de horas que rueda (estilo "Rolling Number", cuentakilómetros) ---------- */
  .horas-hero { display: grid; gap: 2px; padding: 16px 18px; border-radius: 18px; background: var(--in-bg); border: 1px solid var(--line); }
  .horas-hero small { font: 600 12px var(--f-body); letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
  .horas-hero .sub { font-size: 14px; color: var(--muted); }
  .odo { display: inline-flex; align-items: flex-end; font: 52px/1.1 var(--f-display); color: var(--in); font-variant-numeric: tabular-nums; }
  .odo .col { display: inline-block; width: .58em; height: 1.1em; overflow: hidden;
    -webkit-mask-image: linear-gradient(transparent, #000 22%, #000 78%, transparent); mask-image: linear-gradient(transparent, #000 22%, #000 78%, transparent); }
  .odo .tira { display: flex; flex-direction: column; transition: transform 1.7s cubic-bezier(.22,1.28,.36,1); }
  .odo .tira span { height: 1.1em; text-align: center; }
  .odo .fijo { display: inline-block; }
  .odo .unidad { font-size: .5em; margin: 0 0 .32em .18em; color: var(--muted); }

  /* ---------- Tarjetas de adelantos y retiro (estilo "Shift Card") ---------- */
  .shift { --tono: var(--info); border: 1px solid var(--line); border-radius: 22px; background: var(--card); overflow: hidden;
    transition: box-shadow .4s, transform .4s cubic-bezier(.2,1.2,.4,1), border-color .4s; }
  .shift.retiro { --tono: var(--in); }
  .shift-cab { background: var(--card); display: grid; gap: 10px; width: 100%; text-align: left; font: inherit; color: var(--ink); border: 0; cursor: pointer; padding: 16px 16px 14px;
    background: linear-gradient(160deg, color-mix(in srgb, var(--tono) 14%, var(--card)), var(--card) 70%); }
  .shift-fila { display: grid; grid-template-columns: 40px 1fr auto; gap: 10px; align-items: center; }
  .shift-fila .av { background: var(--tono); color: var(--card); border-color: var(--tono); }
  .shift-fila b { display: block; font-weight: 600; }
  .shift-fila small { display: block; font-size: 13px; color: var(--muted); }
  .shift-ver { font: 700 15px var(--f-body); padding: 9px 14px; border-radius: 999px; border: 0; background: var(--info); color: var(--info-ink); white-space: nowrap; }
  .shift-ver i { display: inline-block; font-style: normal; transition: transform .4s cubic-bezier(.2,1.3,.4,1); }
  .shift-monto { display: grid; gap: 0; transform-origin: left center; transition: transform .45s cubic-bezier(.2,1.25,.4,1); }
  .shift-monto span { font: 600 12px var(--f-body); letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
  .shift-monto b { font: 40px/1.1 var(--f-display); font-variant-numeric: tabular-nums; }
  .shift-mas { display: grid; grid-template-rows: 0fr; transition: grid-template-rows .5s cubic-bezier(.2,.9,.3,1); }
  .shift-mas > div { min-height: 0; overflow: hidden; }
  .shift-det { display: grid; gap: 10px; padding: 4px 16px 16px; }
  .shift-det > * { opacity: 0; transform: translateY(10px); transition: opacity .35s, transform .45s cubic-bezier(.2,1.2,.4,1); }
  .shift.abierta { box-shadow: 0 18px 40px -22px rgba(0,0,0,.45); transform: translateY(-2px); border-color: var(--tono); }
  .shift.abierta .shift-mas { grid-template-rows: 1fr; }
  .shift.abierta .shift-monto { transform: scale(.82); }
  .shift.abierta .shift-ver i { transform: rotate(180deg); }
  .shift.abierta .shift-det > * { opacity: 1; transform: none; transition-delay: calc(var(--i, 0) * 60ms + 120ms); }
  .shift-det h4 { margin: 0; font: 600 12px var(--f-body); letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }

  @media (prefers-reduced-motion: reduce) {
    .aviso, .aviso.sale { animation: none; } .aviso.sale { opacity: 0; }
    .odo .tira, .shift, .shift-monto, .shift-mas, .shift-det > *, .shift-ver i { transition: none !important; }
  }

  /* ---------- Navidad: solo se ve con la clase "navidad" en <html> ---------- */
  .nv-guirnalda, .nv-estrella { display: none; }
  .navidad .nv-guirnalda { display: block; width: calc(100% + 32px); margin: -18px -16px -8px; }
  .navidad .nv-luz { animation: nvLuz 2.8s ease-in-out var(--d) infinite; }
  @keyframes nvLuz { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
  .navidad header { margin-top: 20px; }
  .nv-fiestas { display: none; }
  .navidad header { position: relative; }
  .navidad .nv-fiestas { display: block; position: absolute; left: 50%; top: -24px; transform: translateX(-50%); width: 236px; height: 58px; margin: 0; text-align: center; white-space: nowrap; font: 37px/58px "Great Vibes", "Snell Roundhand", cursive; color: #b02a22; }
  .nv-fiestas svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  @media (prefers-color-scheme: dark) { .navidad .nv-fiestas { color: #f3d48a; } }
  .nv-carpincho { display: none; }
  .navidad header { margin-top: 0; padding-top: 74px; row-gap: 6px; }
  .navidad .nv-fiestas { top: -12px; }
  .nv-fiestas small { position: absolute; left: 0; right: 0; top: 51px; font: 600 12px/1.2 var(--f-body); letter-spacing: .14em; text-transform: uppercase; color: var(--muted); }
  .navidad .nv-marca { grid-row: 1 / span 2; align-self: end; }
  .navidad .nv-carpincho { display: block; grid-column: 2 / 4; grid-row: 2; justify-self: center; width: min(100%, 250px); height: auto; margin-bottom: -20px; isolation: isolate; background: var(--paper); line-height: 0; }
  .nv-carpincho img { width: 100%; height: auto; mix-blend-mode: multiply; }
  @media (prefers-color-scheme: dark) { .nv-carpincho img { mix-blend-mode: lighten; } }
  .nv-marca { position: relative; display: block; line-height: 0; }
  .navidad .nv-estrella { display: block; position: absolute; left: 10px; top: -29px; width: 57px; height: 47.5px; transform: rotate(-6deg); }
  .navidad .person.inside .av { position: relative; }
  .navidad .person.inside .av::before { content: ""; position: absolute; left: -5px; top: -15px; width: 38px; height: 28px; transform: rotate(-12deg); background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 30'%3E%3Cpath d='M6 22C8 9 18 2 27 5c6 2 9 7 8 14-3-5-6-6-8-5 2 3 3 6 3 9z' fill='%23b8342b'/%3E%3Cpath d='M27 14c-3-3-7-4-10-3 4 1 8 5 9 11h4c0-3-1-6-3-8z' fill='%238f251e'/%3E%3Crect x='3' y='20' width='30' height='8' rx='4' fill='%23fff' stroke='%23d9d3c6'/%3E%3Ccircle cx='35' cy='20' r='4' fill='%23fff' stroke='%23d9d3c6'/%3E%3C/svg%3E") center/contain no-repeat; }
  @media (prefers-reduced-motion: reduce) { .navidad .nv-luz { animation: none; } }
</style>
</head>
<body>
<div class="wrap">
  <svg class="nv-guirnalda" viewBox="0 0 560 78" aria-hidden="true"><g fill="none" stroke-width="1.7" stroke-linecap="round"><path d="M180 13l-3 11M513 33l5 -4M466 42l3 -9M24 22l8 1M171 19l4 -6M533 25l-9 -6M383 14l4 10M-2 9l3 8M222 28l4 5M345 25l-1 -7M486 41l6 5M282 41l6 -9M556 12l2 -11M513 35l-4 10M548 18l6 2M195 15l10 2M75 40l-4 7M372 9l6 4M492 40l3 -6M361 18l12 -1M225 31l6 9M518 33l1 8M21 23l6 -5M27 24l-1 8M257 42l-8 4M180 12l-3 -8M422 35l1 9M25 25l8 -4M421 32l-8 7M513 32l7 7M63 37l-8 4M395 24l8 -3M383 16l-3 -8M161 26l12 -1M144 31l4 -7M307 38l5 -4M137 36l-8 10M394 22l3 5M52 36l3 8M295 40l9 -5M391 21l2 6M34 27l-2 11M513 35l1 9M14 16l-2 9M42 31l1 -12M16 19l-6 4M305 38l1 -12M51 35l-1 7M502 38l2 -10M163 22l7 2M106 42l6 -7M533 24l1 -8M513 33l3 -10M108 42l-3 12M357 20l-3 -11M452 42l-12 3M41 32l1 6M90 44l10 -4M152 28l12 1M200 19l1 12M184 11l-2 11M140 34l6 5M81 43l-10 3M231 31l-0 -8M293 41l10 6M15 16l8 1M90 41l7 -7M417 32l7 -3M407 30l7 -5M143 31l5 -6M168 19l-10 -3M217 28l9 1M328 34l2 -9M52 37l7 8M368 12l3 -12M287 43l8 9M219 27l8 -6M116 40l-1 11M163 24l-1 -11M468 42l-3 6M325 34l7 -8M311 37l-6 -5M99 43l-8 9M443 42l2 8M395 24l-1 6M483 42l7 -4M112 39l-8 -9M250 37l-7 3M336 29l4 5M47 35l5 6M94 44l-3 -9M166 20l-7 -5M421 32l-1 8M548 15l8 6M28 25l-2 -11M84 40l6 9M248 38l8 8M37 30l1 12M453 40l7 -2M138 35l8 -7M22 20l10 -3M465 44l5 9M527 27l-1 -6M528 28l-0 -12M147 29l5 3M344 26l-6 -5M547 17l11 -2M275 42l-2 -6M541 20l-3 -12M317 36l6 -8M5 12l10 1M298 42l3 -6M451 40l4 -5M15 18l5 -4M138 36l5 -5M217 28l10 -3M46 33l-12 4M311 39l7 2M434 39l6 4M280 43l6 3M61 37l-4 5M274 42l11 -4M-1 9l7 8M158 25l-9 -6M205 21l-1 6M552 14l-8 -2M32 26l10 -6M325 33l-8 -3M546 16l-1 12M414 31l8 -8M91 41l2 6M287 42l-5 -8M562 8l-5 -7M546 17l10 2M156 28l-1 -10M416 31l8 -3M382 14l5 10M557 8l2 -11M364 14l9 3M438 40l0 7M22 20l6 11M552 12l-0 10M59 37l-0 6M356 22l2 -12M481 40l3 -7M21 22l8 -2M559 10l1 10M265 42l7 10M418 33l-6 -11M33 27l3 11M179 12l6 4M142 35l5 -11M400 25l-7 -9M219 28l3 10M259 38l4 12M19 19l2 11M89 43l4 -7M79 39l5 -5M314 39l6 -8M306 39l-5 5M155 26l6 3M503 35l3 -9M420 34l6 -6M49 34l9 -1M68 38l5 -6M26 24l-9 6M14 18l-0 -10M120 38l4 -10M112 42l2 -6M17 20l-2 10M476 43l8 3M45 32l2 9M339 27l-1 -9M306 38l6 -8M150 30l7 3M209 22l7 -2M483 40l-7 9M374 9l8 -6M16 17l-2 -12M447 40l-2 -11M390 19l3 7M154 27l7 5M403 27l2 10M19 19l3 7M308 38l7 10M480 43l5 -8M551 15l4 -6M549 15l-5 10M245 38l7 -8M313 39l3 -8M389 17l-2 9M83 43l-5 -6M180 15l7 2M279 42l-11 -5M444 42l4 -5M365 14l-0 -10M381 13l10 -5M347 24l7 2M350 22l-9 -1M544 20l-5 9M143 30l2 -10M286 41l4 11M469 41l5 -5M0 8l6 -4M543 18l9 -1M208 22l-0 -12M172 17l11 1M457 42l5 7M313 38l10 2M212 23l0 -7M380 13l-10 2M5 10l-1 6M356 18l-1 -9M508 34l-1 -12M175 16l6 -1M202 18l1 7M234 32l4 10M410 29l1 6M191 13l0 12M258 42l4 -5M258 39l-11 -6M289 41l9 4M422 36l12 -3M93 41l2 -11M92 43l5 -4M62 38l7 -6M115 41l-5 4M405 29l8 -9M399 22l6 -3M270 40l2 -7M532 25l-1 -7M239 34l7 -1M532 26l8 6M338 29l5 -10M249 38l12 -2M262 39l7 -10M459 43l5 -6M74 41l5 8M76 39l1 9M385 14l8 -7M560 9l9 -9M150 28l2 -6M172 16l1 -9M24 21l5 -5M184 11l-3 11M250 39l12 -3M241 36l-7 1M348 24l2 -10M209 22l3 6M383 14l-2 9M368 12l-4 -10M489 41l-5 -7M415 30l-8 -9M188 11l-2 8M100 40l-8 7M102 40l-3 7M403 25l10 1M482 39l7 -6M181 12l-1 7M330 32l8 6M402 26l2 -8M438 38l5 10M12 17l7 -5M439 40l6 -6M490 38l7 7M150 29l4 -5M85 44l-9 8M367 13l2 -6M168 21l1 -10M266 43l9 -7M556 12l3 8M41 31l-0 6M335 29l-7 -0M470 42l6 -10M456 40l5 3M42 34l6 -3M369 12l6 2M330 32l8 6M20 22l7 -7M315 39l8 4M544 20l8 8M46 34l8 -4M552 15l5 4M272 41l-4 8M249 37l-9 8M253 38l5 -8M363 15l4 -12M349 24l2 -6M556 12l10 -2M178 13l2 12M89 41l9 -8M79 43l7 6M501 37l-3 11M87 44l7 -3M254 38l-3 -8M316 35l2 -6M355 21l-11 -1M243 37l-9 6M412 31l12 -4M190 10l4 12M183 9l4 -10M538 23l-2 8M545 20l12 0M436 39l-9 8M274 43l9 -5M32 27l6 -3M273 40l-9 -8M502 37l0 6M493 39l3 -10M5 10l7 -6M62 39l7 -9M556 12l7 5M249 39l2 11M0 7l5 10M358 19l6 5M248 39l-8 8M551 16l7 3M433 37l7 5M116 39l6 5M193 10l9 -4M344 27l7 4M488 39l6 2M46 34l3 10M311 40l3 -6M521 31l8 3M350 24l1 6M268 42l7 3M325 34l11 6M132 36l-5 6M357 18l-2 -9M533 26l11 2M9 14l8 -2M-3 6l7 -10M213 24l-1 8M449 40l8 8M330 31l-10 -2M245 37l8 -4M244 36l12 -3M267 40l5 9M17 20l6 11M294 42l6 10M174 18l8 5M408 30l-5 4M374 10l4 5M322 35l4 5M461 42l7 3M469 42l-7 -5M140 33l7 1M360 17l2 -11M297 40l7 7M283 42l6 -4M264 42l8 9M56 36l-4 -11M55 38l4 6M325 34l-5 -6M67 40l-1 -9M-1 10l5 -4M53 37l-5 4M306 39l-10 -7M474 42l-11 -4M279 40l-2 -6M488 42l5 7M508 37l-10 -3M47 32l-2 -7M156 29l9 -0M13 17l1 9M153 28l7 2M270 41l-7 7M480 41l7 6M18 21l-10 5M357 20l3 -9M540 21l11 6M44 34l-5 -11M246 36l7 -10M468 41l-4 10M526 27l3 -7M96 43l3 11M119 38l7 -7M389 19l6 -2M496 39l4 -6M117 38l11 5M371 10l0 10M346 25l-4 10M18 20l-1 12M35 29l-5 -9M17 20l-11 0M-0 8l9 -2M93 40l7 4M391 21l1 8M467 42l6 -9M263 41l5 7M70 41l4 11M0 7l4 7M443 38l2 10M57 37l2 10M157 27l1 -6M5 12l-2 6M453 39l7 -9M447 42l-4 -8M276 42l6 5M428 36l0 11M370 12l3 -8M424 37l-0 -9M138 33l5 -4M519 31l4 -6M17 18l7 -2M256 41l-1 -9M13 17l1 -10M45 35l6 -6M373 10l0 10M165 21l6 -7M306 39l-3 11M551 14l-3 -10M345 27l-2 -11M400 26l-3 -11M429 36l3 9M187 8l-4 -6M551 15l2 -10M345 26l3 -8M440 38l4 5M478 43l9 -6M272 41l-4 5M107 43l3 8M122 37l4 -8M376 12l11 3M552 15l-9 -4M313 36l3 -5M311 40l4 -4M499 39l4 -7M519 32l-10 -0M15 19l1 8M5 10l11 -3M11 17l0 8M176 15l4 -9M59 39l2 6M157 26l-10 0M37 28l9 0M499 39l-1 12M416 30l8 8M122 40l8 7M397 24l8 -5M428 37l-2 -9M-2 9l1 6M338 29l-7 -8M39 32l2 12M346 26l-8 -2M86 43l-5 5M168 20l7 2M56 35l7 -3M225 32l8 -9M103 40l-9 5M9 15l1 -7M533 25l-0 -6M283 44l2 -10M208 21l-9 2M236 34l-1 -8M292 40l3 -9M391 21l6 -5M507 36l-9 -5M245 36l7 -8M457 43l3 -6M404 26l4 11M172 17l3 -8M467 40l11 -4M418 32l7 7M218 27l10 1M429 38l6 10M289 40l4 5M283 42l-8 -6M261 40l6 -9M386 16l-10 0M31 29l8 -3M216 27l4 6M129 38l10 7M542 20l0 -9M165 23l-6 -7M369 10l11 0M336 28l10 3M79 43l-7 8M428 35l6 -6M293 40l-8 -4M270 43l8 -2M125 39l6 -6M101 40l4 -8M233 35l8 -0M244 35l7 -2M357 19l2 11M289 43l8 -6M129 36l5 -9M176 16l-2 -8M203 20l11 1M60 37l1 6M469 44l4 11M190 12l5 11M425 34l-4 -6M345 24l4 -6M205 20l7 -2M196 13l-6 2M269 40l6 3M240 37l-2 -9M215 26l5 9M407 26l7 -7M337 31l11 3M46 33l-5 5M217 26l9 0M353 22l-0 -7" stroke="#1d4a36"/><path d="M317 38l5 -10M201 18l6 -4M493 40l6 3M82 43l4 5M461 43l5 9M487 39l6 8M43 31l-9 2M88 44l-5 -8M203 18l12 1M78 40l4 10M537 25l6 -0M538 22l-9 1M314 36l-5 5M504 37l4 -8M520 29l0 7M353 19l3 -7M138 33l9 -8M118 39l7 -8M329 33l8 0M78 41l2 6M127 37l10 -7M140 35l-7 -5M53 35l7 -6M47 35l1 -11M425 34l-10 3M412 32l-2 -11M320 35l1 -9M445 40l8 -2M17 21l-3 9M499 38l-9 -2M463 42l6 3M465 41l8 -9M389 20l7 -3M41 31l-8 3M83 41l10 -7M515 34l0 6M32 28l5 -5M218 28l-6 -10M227 31l-2 -6M122 37l-7 -6M19 22l8 -4M438 39l-5 -7M256 39l4 -5M283 41l-7 -6M182 12l7 -1M354 19l7 5M233 32l0 -7M-3 7l5 8M545 18l0 -8M528 27l6 1M131 35l-0 10M417 31l5 6M502 38l7 7M301 41l6 10M320 34l7 7M20 20l6 -3M460 41l4 -10M111 42l10 -6M355 19l-11 -3M178 14l5 4M50 34l0 9M87 43l-7 7M31 26l10 -3M368 11l10 2M390 18l10 -6M282 40l3 7M519 32l0 -10M75 40l4 7M391 22l-2 -8M553 14l6 3M490 41l5 -8M2 9l8 -6M91 42l8 -6M441 38l2 11M128 36l5 7M105 43l3 -9M443 38l-7 4M514 33l4 -5M409 29l5 7M74 42l-5 5M105 42l-10 -5M27 23l5 11M513 36l8 1M213 22l-11 2M26 26l-3 -8M453 43l2 6M4 9l6 -5M334 31l12 0M254 40l-7 8M340 29l-8 -3M58 38l6 -11M76 42l8 -8M233 33l-0 8M407 26l4 9M290 43l8 6M380 13l9 1M85 40l-4 -11M443 38l4 11M57 36l9 -1M7 13l10 -7M61 40l7 10M190 11l-7 -0M311 39l4 6M531 25l11 6M286 41l-3 9M391 19l7 -1M10 14l3 8M391 19l-2 7M547 17l-1 6M110 42l9 3M60 36l4 7M262 39l10 7M274 40l5 6M519 30l6 7M166 21l-4 6M248 38l4 9M380 11l1 8M297 42l-5 -7M284 43l5 -8M131 35l12 1M452 42l7 -2M311 37l6 10M492 41l8 -6M119 39l-3 6M324 33l5 7M137 33l2 -7M314 37l1 -10M104 43l4 -7M427 37l-4 -5M157 25l7 -10M456 40l-3 -7M179 13l4 -10M83 40l9 7M426 34l4 -6M519 33l3 -10M8 13l3 8M148 32l-0 -8M59 39l9 -2M227 31l1 10M465 41l4 -6M512 36l6 7M463 44l10 6M54 35l2 8M81 41l6 -4M212 23l-7 3M305 39l8 4M46 32l9 -4M247 38l10 7M40 29l-11 1M383 15l-2 -10M563 6l-0 8M558 9l-8 -2M220 28l1 8M302 40l-9 -4M121 39l10 5M72 39l4 -6M374 7l-8 3M106 40l-4 7M200 16l12 -1M89 41l5 -5M248 38l6 8M212 25l0 7M58 35l6 9M219 28l-5 -11M376 10l3 6M444 42l10 -3M152 30l0 -9M172 19l10 5M37 30l6 9M538 22l7 5M267 40l9 -7M551 15l1 -8M529 28l1 -12M214 25l-4 -6M1 7l-12 2M213 25l12 0M366 11l-1 -12M549 14l3 -6M443 41l-1 -11M281 43l5 -9M314 36l9 -7M39 32l6 -4M180 12l-5 11M499 36l8 1M88 42l4 -9M198 16l8 1M62 40l4 8M513 34l-6 -3M528 29l-7 8M396 22l-1 -6M530 25l-8 1M152 30l-9 -1M75 41l8 -8M62 38l9 -6M28 25l6 10M548 17l-11 -2M16 19l8 -7M141 32l3 -11M10 15l5 -5M49 33l-2 -7M82 42l-5 4M227 29l9 -1M70 41l5 -10M12 15l-2 12M461 41l2 10M258 42l6 6M56 35l10 -6M202 18l-3 11M531 25l6 0M538 23l5 5M237 33l-2 -7M436 37l-1 -11M463 43l4 -6M247 37l5 -8M88 42l6 5M332 30l4 6M187 6l7 9M442 39l7 9M331 31l5 -8M7 14l-0 8M3 8l4 11M243 37l11 -1M8 15l-7 -1M547 17l8 -1M498 38l5 -9M491 39l3 6M16 21l3 7M548 15l0 -12M515 34l6 5M542 18l10 -0M238 37l3 5M239 37l7 7M236 36l-7 10M286 41l-6 5M261 40l-6 7M203 20l7 -1M213 24l-6 -11M32 25l-5 -7M552 13l-10 1M314 36l6 11M291 44l-5 -7M6 13l9 -1M94 40l-8 8M34 30l-9 1M194 12l3 -9M485 41l9 -8M152 31l2 -11M360 19l3 -8M201 17l4 6M143 33l1 -11M395 23l7 -4M412 31l10 -1M276 40l3 -6M5 13l10 -2M159 27l10 -0M162 24l-1 -11M362 15l-7 -1M109 42l1 -7M61 38l-6 9M9 16l-11 -0M24 25l7 -2M112 40l4 5M63 37l5 7M546 17l8 2M329 34l6 -6M181 12l6 3M205 20l2 10M503 37l6 5M142 31l6 -11M366 14l-8 -4M173 16l5 5M535 22l-4 11M541 20l-3 9M375 11l12 0M500 39l2 -10M105 41l7 9M144 33l5 7M75 40l-6 6M3 10l10 -6M208 21l6 -3M279 43l3 6M465 42l5 -4M560 7l3 -10M77 42l8 -4M95 44l-2 -7M-0 9l8 8M251 38l-8 5M143 31l6 -8M-1 8l0 8M407 27l5 -6M249 39l7 8M349 25l-2 -11M230 34l5 -4M528 27l7 3M559 11l9 -0M118 38l6 8M34 26l-1 -6M414 30l3 7M33 26l-2 9M195 16l1 12M2 9l10 -3M222 28l11 -0M358 18l-8 1M169 19l4 -10M400 26l9 0M407 27l-3 -6M351 20l8 2M327 34l4 -11M525 29l-9 -2M63 39l-9 6M532 25l-2 -10M426 36l9 -1M201 18l4 7M180 12l2 -10M545 18l2 -6M300 39l1 -8M440 40l7 -3M200 19l1 7M288 40l8 4M208 23l7 1M69 38l3 12M503 37l3 -7M98 43l7 6M176 16l-1 -7M390 19l6 8M441 40l9 -5M479 42l10 -5M12 15l-4 -5M231 31l2 12M415 33l11 -3M533 25l5 3M5 10l-10 3M402 25l5 -3M315 36l10 2M344 26l10 4M208 23l12 -1M191 10l-3 9M6 11l5 -4M467 43l-8 7M348 25l1 -8M189 8l3 -7M168 21l2 -10M560 8l0 7M200 18l4 7M65 40l-3 -7M353 23l7 3M541 23l7 -10M383 15l5 -5M127 38l9 3M408 30l-0 10M274 42l-8 3M545 19l7 0M291 40l5 -10M540 21l-2 -9M388 19l1 -12M393 20l6 -3M158 25l-1 -6M292 40l-4 9M145 31l7 1M553 11l-4 8M29 24l3 9M382 13l0 8M359 17l9 8M471 41l-11 5M211 22l-3 -11M306 39l10 2M143 33l-0 6M189 11l6 1M135 37l5 -9M269 40l10 -3M560 8l7 7M22 23l5 -4M242 37l-5 -11M184 10l2 -11M425 36l6 -7M223 28l6 -6M115 42l6 -4M346 24l7 2M65 38l3 7M75 40l3 -8M217 26l7 -1M266 39l9 -4M384 14l3 9M331 32l7 -8M114 40l7 -9M113 42l-1 7M451 43l11 -6M59 38l11 -3M206 19l5 8M86 42l4 8M525 27l11 5M46 34l-5 -10M135 34l11 3M422 36l1 8M481 43l9 -6M538 22l6 -9M354 21l7 -9M490 40l7 -7M143 31l-12 -3M173 19l12 -1M453 41l4 9M-0 9l10 -3M479 40l5 -4M342 29l-4 9M147 33l5 6M375 11l10 -7M9 14l-10 8M132 37l-4 5M449 39l-7 7M142 34l6 2M364 15l-9 1M246 39l0 8M402 26l6 -2M336 30l-9 -5M82 42l6 4M252 40l4 5M404 25l1 12M150 28l9 6M369 9l8 2M259 42l6 -4M396 21l7 -7M295 40l-3 -5M507 34l5 -8M306 39l1 -7M361 17l-4 11M430 35l5 -7M360 17l7 4M547 16l10 4M471 41l3 9M490 39l9 -6M58 38l7 -1M155 28l8 6M296 41l5 5M552 12l7 4M528 28l2 -6M63 40l5 -10M403 27l10 0M53 37l4 -7M425 34l-5 -5M259 42l12 -4M405 29l6 -6M115 39l2 -6M535 23l7 7M386 19l11 -4M56 35l5 9M238 36l0 6M50 34l-8 9M22 21l9 -6M52 36l6 -2M134 37l9 4M558 10l-0 -11M492 38l9 5M374 10l2 11M272 41l8 -8M302 40l10 3M536 22l-8 -8M3 9l3 6M515 31l6 -8M336 31l10 3M87 42l5 9M465 42l-6 -7M55 36l5 11M482 41l10 3M318 36l7 -7M24 23l-2 10M-3 6l9 -0M57 36l8 -5M240 35l7 -9M429 36l-0 7M340 30l9 1M259 40l-7 -6M412 30l3 11M127 38l9 5M307 40l9 3M412 30l-12 5M391 18l-7 -9M403 28l10 -3M332 32l6 3M447 42l-6 -7M211 23l-4 4M221 28l-1 10M152 31l-2 -11M320 37l6 10M188 10l-1 10M32 25l0 12M306 40l-5 10M423 36l-8 2M52 34l5 7M329 33l7 6M257 41l7 -6M8 15l-6 2M186 10l11 3M459 41l-5 -5M123 38l-8 7M274 44l10 6" stroke="#2f6b4f"/><path d="M91 42l-5 6M517 33l10 1M536 24l3 -12M329 34l6 3M64 37l9 -4M253 41l-5 -8M133 38l4 -5M222 31l4 6M301 40l-4 -5M37 28l6 -4M486 41l9 2M193 12l-8 6M266 40l6 -3M470 43l4 -11M147 29l5 -7M-3 10l-0 -12M457 40l2 9M308 41l4 -7M114 40l6 6M188 9l8 -2M173 19l6 -9M274 44l9 -7M2 8l-3 7M428 36l7 7M77 40l-5 7M180 11l11 -2M202 18l-2 7M455 43l-1 -9M21 23l7 9M228 32l4 6M318 37l-10 -5M88 44l-3 9M529 28l-3 7M98 43l4 -6M501 37l-8 -8M92 41l-3 7M187 8l6 5M435 39l-5 -8M322 37l-7 -1M168 19l6 6M258 41l6 -4M361 17l2 -11M164 24l5 -7M240 36l1 10M123 38l4 6M405 27l11 -3M386 16l-0 11M524 28l12 -0M300 39l4 -10M129 38l4 -8M136 35l2 -6M49 35l2 6M188 8l2 9M190 10l0 8M392 18l9 -0M241 36l10 -6M520 29l9 8M337 29l10 6M328 34l5 -9M479 40l-8 -5M422 36l-8 3M329 34l0 -7M25 22l-2 12M269 41l9 -8M255 40l5 4M145 30l1 8M501 38l-5 -5M358 19l6 2M498 37l-1 10M499 37l8 7M418 32l6 8M420 33l4 8M210 24l8 0M297 41l10 -8M59 37l3 12M210 24l7 -1M223 31l4 10M71 42l9 7M125 37l6 6M-3 10l-0 10M383 13l-10 6M535 24l8 8M253 40l-7 8M330 31l5 -8M375 7l-2 7M272 42l7 -3M442 39l2 7M469 44l-6 -3M300 39l1 -10M487 39l-2 11M305 38l3 -6M8 12l-3 -6M388 18l6 -4M116 42l5 -6M117 38l4 6M371 8l4 -7M316 35l6 9M496 40l7 2M88 43l-9 -6M260 42l10 7M334 29l5 4M367 13l12 4M223 31l2 7M453 42l11 -6M161 25l8 5M222 28l9 -4M25 22l-8 -9M527 26l-7 -1M74 41l3 -5M123 40l6 6M161 23l12 -1M418 32l11 -1M51 36l6 -3M336 29l7 -8M14 19l7 0M378 12l6 11M469 41l8 -8M542 21l7 -9M25 23l-1 12M459 42l9 8M317 38l9 9M380 14l1 6M64 40l6 10M133 36l5 -9M292 41l5 11M522 28l6 3M407 27l9 -8M507 36l-6 -8M189 9l-1 -10M346 25l2 -7M472 43l6 10M32 27l10 -3M519 30l8 7M21 20l-3 -6M168 18l12 -0M521 32l-1 -11M403 24l-10 6M525 30l-2 11M241 37l-4 8M420 32l4 5M34 29l-10 -0M187 9l-2 6M364 13l-1 -8M71 38l-3 -7M10 15l0 -10M75 42l10 7M205 20l-8 4M479 42l-6 -5M231 31l6 -4M28 25l-11 3M25 23l4 -5M141 34l3 -7M185 10l8 1M112 40l3 -7M391 19l-12 -0M147 32l2 -8M190 11l6 11M473 43l6 5M50 33l11 -2M126 38l7 -7M259 40l3 12M271 43l3 8M69 40l-4 -10M190 8l11 1M513 34l3 -8M134 35l9 -8M125 39l3 -8M531 27l-2 -10M135 34l-1 -11M369 12l7 1M509 34l-4 5M324 35l5 6M559 9l1 -6M211 25l10 -0M201 20l-9 0M77 42l7 5M165 23l2 8M442 40l5 3M195 14l12 -2M524 31l4 -7M444 39l3 -7M343 28l2 -12M275 42l9 -4M176 14l-9 -8M123 39l5 -5M112 42l1 -8M391 20l-2 9M2 10l7 0M331 30l-5 5M525 28l11 6M141 32l-4 5M523 31l3 -10M445 41l3 6M101 41l2 -6M122 38l7 4M511 32l-6 -6M20 22l6 8M202 17l8 1M424 36l-0 8M451 41l-7 2M526 28l4 -6M111 39l-6 -6M445 41l3 5M494 41l-8 -5M270 43l4 7M537 22l1 7M553 11l1 10M473 41l-6 4M100 43l6 -5M219 28l4 11M328 32l11 3M86 43l-6 5M407 30l1 10M131 36l-4 8M533 23l4 -6M402 26l6 -5M523 31l-7 -3M176 16l0 7M26 24l2 10M412 31l10 -8M84 43l2 -6M257 39l5 -4M171 17l4 -6M245 37l0 -7M-0 8l-7 -7M416 33l7 -3M168 19l-2 -9M10 15l2 7M204 20l7 -0M34 27l10 -7M429 38l-2 -10M186 8l1 -6M-4 9l4 6M351 25l3 -7M231 33l-1 11M141 32l-7 9M136 34l-2 9M74 41l-4 6M283 42l7 -9M73 40l7 5M66 40l-7 -6M334 32l11 1M503 37l6 -10M191 11l6 10M89 41l-3 -10M222 31l0 11M7 14l11 2M419 34l8 -3M311 39l-5 -3M83 41l11 -5M453 41l-2 -12M144 34l8 6M167 22l10 4M441 41l-4 -6M527 27l7 8M313 36l7 -6M383 16l10 1M394 20l3 9M102 40l-8 -5M439 37l5 -10M374 8l6 -2M350 24l-11 0M422 34l8 -2M113 41l5 6M272 43l4 -6M442 38l4 9M365 15l-2 -7M165 23l4 -6M92 41l8 -5M372 9l3 -5M209 21l2 12M250 38l3 6M81 40l7 7M57 36l2 7M74 40l-6 -4M142 33l8 -9M494 41l7 -7M45 31l11 -6M397 22l9 -1M494 41l4 -10M400 25l5 -5M528 29l7 9M411 30l9 -4M50 35l4 -5M366 12l11 1M3 10l-3 -11M429 37l-0 12M504 37l9 3M206 22l7 -7M353 20l2 9M182 13l10 -2M45 34l9 -5M129 38l1 -9M553 13l1 -6M193 14l-3 10M276 43l2 -8M473 42l3 8M310 37l4 -8M123 40l10 6M180 11l10 -1M267 41l-4 11M88 41l3 11M311 40l0 -11M254 38l11 -2M48 33l5 5M149 30l-11 -3M5 11l-2 11M520 29l-7 9M285 40l4 10M454 42l-4 7M430 35l-10 3M219 28l11 -5M70 41l9 -6M522 32l9 3M224 30l4 6M234 34l6 -4M31 27l7 -8M428 37l-5 -6M70 38l10 8M32 28l8 -5M252 39l1 11M443 39l4 -5M219 27l5 8M275 44l-7 7M204 21l4 7M382 13l3 8M21 22l-3 -11M120 39l9 6M272 41l2 -7M335 30l8 2M454 40l6 6M558 11l-9 -7M122 41l5 -11M54 38l4 5M54 35l-5 -9M538 21l1 -9M313 38l0 -10M334 31l7 9M62 37l-6 -6M75 39l7 10M109 42l-6 -7M378 10l10 -1M102 43l8 3M430 38l5 -6M147 31l5 4M119 41l-0 6M57 39l10 -5M545 20l8 1M213 25l-1 6M223 28l-1 6M249 38l-7 5M129 36l8 3M382 14l12 -2M90 43l9 8M22 20l7 -6M223 29l3 7M55 34l8 -5M378 10l0 -9M440 40l5 5M207 21l-5 -8M72 40l6 8M392 20l4 8M242 37l11 -6M369 10l-1 -12M206 22l12 0M516 33l-5 7M261 40l10 -2M491 38l6 9M329 31l-1 -6M162 26l6 3M516 33l7 2M452 43l-5 -5M543 19l9 4M305 41l10 5M206 22l9 -2M164 23l-5 -5M397 23l0 9M86 40l4 8" stroke="#3f8562"/><path d="M224 31l11 -1M264 43l5 -7M12 17l2 -11M246 36l7 -4M150 29l-0 -10M250 38l4 11M284 40l3 12M548 18l-8 -2M60 39l4 -6M153 27l1 -11M240 35l4 4M222 28l3 7M389 20l9 -0M72 39l3 6M217 28l12 -3M-2 8l8 8M540 20l-10 -5M270 40l6 -8M316 35l5 7M358 20l-7 9M105 41l6 2M352 20l7 -1M353 22l7 2M157 27l3 -6M142 33l-11 -0M116 40l-6 -9M17 21l1 8M180 14l-1 7M55 36l1 9M505 36l5 8M496 38l8 6M255 38l4 8M168 20l9 5M78 40l9 7M73 42l7 -7M559 7l12 4M180 12l11 3M113 41l9 6M78 39l8 7M437 39l4 5M313 37l3 -8M274 42l6 -5M18 20l7 11M456 43l-4 -7M132 38l8 6M517 32l2 10M125 36l1 -8M452 42l9 -8M392 19l6 -2M173 17l-7 0M366 15l4 -7M59 36l-6 9M487 42l7 -5M320 35l0 -8M428 35l11 -6M178 13l7 4M433 39l5 -4M27 26l5 -5M380 13l11 -6M388 19l10 -3M202 20l8 -3M549 17l8 -1M201 16l8 -1M470 44l5 4M153 28l6 5M509 35l11 6M405 29l8 -0M78 40l8 9M448 39l6 -2M342 28l9 0M247 38l9 -4M397 25l8 0M413 29l2 10M172 18l3 -11M279 41l8 -4M186 8l-2 -8M553 12l-1 -9M274 43l5 6M480 39l6 3M229 32l-10 1M264 40l2 6M519 32l2 -6M291 40l2 -12M553 13l-4 -11M225 29l6 7M188 10l12 0M326 34l-10 -0M276 41l3 -9M106 41l8 2M255 41l-4 6M27 25l-11 5M255 39l4 10M137 36l5 -10M322 35l8 6M347 25l7 3M7 12l9 2M332 30l-1 11M472 43l-3 -8M213 23l-10 1M524 31l5 -5M98 43l3 11M462 40l-8 -6M290 40l6 -8M412 30l5 10M121 40l6 -9M468 41l6 7M212 22l6 8M364 15l0 -7M518 34l3 -6M493 38l-8 8M161 24l-1 -8M91 42l-5 8M294 43l-5 7M305 39l3 -8M423 36l-0 9M418 34l1 -9M375 8l-3 -10M380 15l-1 8M264 43l3 11M117 40l11 6M109 43l10 7" stroke="#78ad8a"/></g><g class="nv-luz" style="--d:0.0s;color:#ffd27a"><circle cx="26" cy="38" r="8.5" fill="currentColor" opacity=".26"/><path d="M24 30h4v4h-4z" fill="#26392f"/><ellipse cx="26" cy="38" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:0.7s;color:#e4564a"><circle cx="56" cy="51" r="8.5" fill="currentColor" opacity=".26"/><path d="M54 43h4v4h-4z" fill="#26392f"/><ellipse cx="56" cy="51" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:1.4s;color:#ffd27a"><circle cx="131" cy="51" r="8.5" fill="currentColor" opacity=".26"/><path d="M129 43h4v4h-4z" fill="#26392f"/><ellipse cx="131" cy="51" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:2.1s;color:#8fc7e8"><circle cx="161" cy="38" r="8.5" fill="currentColor" opacity=".26"/><path d="M159 30h4v4h-4z" fill="#26392f"/><ellipse cx="161" cy="38" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:0.0s;color:#ffd27a"><circle cx="213" cy="38" r="8.5" fill="currentColor" opacity=".26"/><path d="M211 30h4v4h-4z" fill="#26392f"/><ellipse cx="213" cy="38" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:0.7s;color:#e4564a"><circle cx="243" cy="51" r="8.5" fill="currentColor" opacity=".26"/><path d="M241 43h4v4h-4z" fill="#26392f"/><ellipse cx="243" cy="51" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:1.4s;color:#ffd27a"><circle cx="317" cy="51" r="8.5" fill="currentColor" opacity=".26"/><path d="M315 43h4v4h-4z" fill="#26392f"/><ellipse cx="317" cy="51" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:2.1s;color:#8fc7e8"><circle cx="347" cy="38" r="8.5" fill="currentColor" opacity=".26"/><path d="M345 30h4v4h-4z" fill="#26392f"/><ellipse cx="347" cy="38" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:0.0s;color:#ffd27a"><circle cx="399" cy="38" r="8.5" fill="currentColor" opacity=".26"/><path d="M397 30h4v4h-4z" fill="#26392f"/><ellipse cx="399" cy="38" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:0.7s;color:#e4564a"><circle cx="429" cy="51" r="8.5" fill="currentColor" opacity=".26"/><path d="M427 43h4v4h-4z" fill="#26392f"/><ellipse cx="429" cy="51" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:1.4s;color:#ffd27a"><circle cx="504" cy="51" r="8.5" fill="currentColor" opacity=".26"/><path d="M502 43h4v4h-4z" fill="#26392f"/><ellipse cx="504" cy="51" rx="3.4" ry="4.8" fill="currentColor"/></g><g class="nv-luz" style="--d:2.1s;color:#8fc7e8"><circle cx="534" cy="38" r="8.5" fill="currentColor" opacity=".26"/><path d="M532 30h4v4h-4z" fill="#26392f"/><ellipse cx="534" cy="38" rx="3.4" ry="4.8" fill="currentColor"/></g><path d="M93 46v7" stroke="#c9973f" stroke-width="1.2"/><circle cx="93" cy="62" r="10" fill="#b8342b"/><path d="M87 61a6 6 0 0 1 5 -4" stroke="#e27a6c" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M280 46v7" stroke="#c9973f" stroke-width="1.2"/><circle cx="280" cy="62" r="10" fill="#c9973f"/><path d="M274 61a6 6 0 0 1 5 -4" stroke="#f0d08d" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M467 46v7" stroke="#c9973f" stroke-width="1.2"/><circle cx="467" cy="62" r="10" fill="#b8342b"/><path d="M461 61a6 6 0 0 1 5 -4" stroke="#e27a6c" stroke-width="2" fill="none" stroke-linecap="round"/><g transform="translate(187 9)"><path d="M0 0C-5 8 -9 14 -13 19l6 0 3 4C-1 16 1 8 0 0zM0 0C5 8 9 14 13 19l-6 0 -3 4C1 16 -1 8 0 0z" fill="#8f251e"/><path d="M0 0C-7 -9 -17 -8 -16 0S-6 7 0 0zM0 0C7 -9 17 -8 16 0S6 7 0 0z" fill="#b8342b"/><circle r="3.6" fill="#8f251e"/></g><g transform="translate(373 9)"><path d="M0 0C-5 8 -9 14 -13 19l6 0 3 4C-1 16 1 8 0 0zM0 0C5 8 9 14 13 19l-6 0 -3 4C1 16 -1 8 0 0z" fill="#8f251e"/><path d="M0 0C-7 -9 -17 -8 -16 0S-6 7 0 0zM0 0C7 -9 17 -8 16 0S6 7 0 0z" fill="#b8342b"/><circle r="3.6" fill="#8f251e"/></g></svg>
  <header>
    <p class="nv-fiestas">Felices fiestas<svg viewBox="0 0 236 58" aria-hidden="true"><path class="nv-luz" style="--d:0.0s" d="M14.0 25.0L15.7 29.6L20.7 29.8L16.8 32.9L18.1 37.7L14.0 34.9L9.9 37.7L11.2 32.9L7.3 29.8L12.3 29.6z" fill="#d9a030" stroke="#d9a030" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:0.9s" d="M28.0 9.5L28.8 13.2L32.5 14.0L28.8 14.8L28.0 18.5L27.2 14.8L23.5 14.0L27.2 13.2z" fill="#efc766" stroke="#efc766" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:1.6s" d="M4.0 11.0L4.6 13.4L7.0 14.0L4.6 14.6L4.0 17.0L3.4 14.6L1.0 14.0L3.4 13.4z" fill="#d9a030" stroke="#d9a030" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:2.1s" d="M26.0 43.6L26.6 46.4L29.4 47.0L26.6 47.6L26.0 50.4L25.4 47.6L22.6 47.0L25.4 46.4z" fill="#efc766" stroke="#efc766" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:1.2s" d="M222.0 23.0L223.7 27.6L228.7 27.8L224.8 30.9L226.1 35.7L222.0 32.9L217.9 35.7L219.2 30.9L215.3 27.8L220.3 27.6z" fill="#d9a030" stroke="#d9a030" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:0.3s" d="M208.0 8.5L208.8 12.2L212.5 13.0L208.8 13.8L208.0 17.5L207.2 13.8L203.5 13.0L207.2 12.2z" fill="#efc766" stroke="#efc766" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:2.3s" d="M232.0 9.0L232.6 11.4L235.0 12.0L232.6 12.6L232.0 15.0L231.4 12.6L229.0 12.0L231.4 11.4z" fill="#d9a030" stroke="#d9a030" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:0.6s" d="M211.0 43.6L211.6 46.4L214.4 47.0L211.6 47.6L211.0 50.4L210.4 47.6L207.6 47.0L210.4 46.4z" fill="#efc766" stroke="#efc766" stroke-width=".8" stroke-linejoin="round"/><path class="nv-luz" style="--d:1.8s" d="M118.0 0.0L118.7 3.3L122.0 4.0L118.7 4.7L118.0 8.0L117.3 4.7L114.0 4.0L117.3 3.3z" fill="#d9a030" stroke="#d9a030" stroke-width=".8" stroke-linejoin="round"/></svg><small>y próspero año nuevo</small></p>
    <picture class="nv-carpincho"><source media="(prefers-color-scheme: dark)" srcset="data:image/webp;base64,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"><img alt="" src="data:image/webp;base64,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"></picture>
    <span class="nv-marca"><img class="logo" alt="La Caleta" src="data:image/png;base64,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"><svg class="nv-estrella" viewBox="0 0 60 50" aria-hidden="true"><path d="M8 31C9 17 17 6 29 5C41 4 50 13 51 28L46 29C43 22 40 19 36 18C38 22 38 27 37 32Z" fill="#c2352b"/><path d="M29 5C41 4 50 13 51 28L46 29C43 22 40 19 36 18C35 13 33 9 26 9C24 9 26 5 29 5Z" fill="#982720"/><path d="M13 27C15 19 19 13 24 11" fill="none" stroke="#e0685c" stroke-width="2" stroke-linecap="round"/><rect x="4" y="27" width="36" height="10" rx="5" fill="#fff" stroke="#d5cec0" stroke-width=".9"/><circle cx="49" cy="33" r="5.600" fill="#fff" stroke="#d5cec0" stroke-width=".9"/></svg></span>
    <div class="brand">LA CALETA<small id="saludo">Cooperativa gastronómica</small></div>
    <div class="clock" id="clock">--:--</div>
  </header>

  <nav>
    <button type="button" id="tabMarcar" class="on">Horarios</button>
    <button type="button" id="tabPrecios">Precios</button>
  </nav>

  <div id="vistaMarcar" class="vista">
    <p class="hint" id="hint">Cargando…</p>
    <section>
      <h2>Trabajando ahora</h2>
      <div class="list" id="adentro"></div>
    </section>
    <section>
      <h2>Tocá tu nombre</h2>
      <div class="grid" id="todos"></div>
    </section>
  </div>

  <div id="vistaPrecios" class="vista" hidden>
    <div class="busca">
      <div class="campo">
        <input type="search" id="buscar" placeholder="¿Qué buscás? Ej: pechuga, mila, yerba" autocomplete="off" enterkeyhint="search">
        <button type="button" id="limpiar" aria-label="Borrar búsqueda" hidden>✕</button>
      </div>
      <div class="chips" id="tipos">
        <button type="button" class="chip on" data-tipo="todo">Todo</button>
        <button type="button" class="chip" data-tipo="platos">Platos</button>
        <button type="button" class="chip" data-tipo="mercaderia">Mercadería</button>
      </div>
      <div class="chips" id="rubros"></div>
      <p class="cuenta" id="cuenta"></p>
    </div>
    <p class="hint" id="notaPrecios">Cargando precios…</p>
    <div id="listaPrecios"></div>
    <p class="hint">Listas completas en PDF (productos y recetas): <a id="linkPdf" href="#" target="_blank" rel="noopener">abrir carpeta</a></p>
  </div>
</div>
<div class="sheet" id="sheet" hidden><div class="box" id="box" role="dialog" aria-modal="true"></div></div>
<div class="avisos" id="avisos" aria-live="polite"></div>

<script>
var DIAS = ["Sáb", "Dom", "Lun", "Mar", "Mié", "Jue", "Vie"];
var estado = { personas: [], abiertos: {}, sinPin: [], sinCel: [] };
var PRECIOS = null, tipoPrecio = "todo", rubroPrecio = "";
function guardarLocal(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function leerLocal(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; } }
function $(id) { return document.getElementById(id); }
/* Si Google dice que a la app le falta un permiso, el socio ve un mensaje claro en vez del error técnico. */
function errTxt(err) { var m = String((err && err.message) || err || ""); return /no tienes permiso|you do not have permission|permisos necesarios|required permissions|autorizaci|authoriz/i.test(m) ? "La app tiene un problema con los permisos de Google y no pudo hacer esto. Ya le avisamos a Matías. Probá de nuevo más tarde." : m; }
function pad2(n) { return String(n).padStart(2, "0"); }
function hhmm(d) { return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); }
function el(t, p) { var e = document.createElement(t); Object.assign(e, p || {}); for (var i = 2; i < arguments.length; i++) e.append(arguments[i]); return e; }
function iniciales(n) { return n.split(" ").map(function (p) { return p.charAt(0); }).join("").slice(0, 2).toUpperCase(); }
function plata(n) { return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function horasTxt(h) { var m = Math.round(h * 60); return Math.floor(m / 60) + ":" + pad2(m % 60); }
function desde(a) { var f = a.fecha.split("-").map(Number), h = a.entrada.split(":").map(Number); return new Date(f[0], f[1] - 1, f[2], h[0], h[1]); }
/* El servidor decide qué entradas son olvidos (día anterior y ya pasaron las 6, o más de 20 horas). */
function olvidada(a) { return !!a && (estado.olvidos || []).some(function (n) { return estado.abiertos[n] === a; }); }
function lleva(a) { var m = Math.max(0, Math.floor((Date.now() - desde(a).getTime()) / 60000)); return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min"; }
function diaTxt(f) { var d = new Date(f + "T12:00:00"); return ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"][d.getDay()] + " " + f.slice(8) + "/" + f.slice(5, 7); }
/* ---------- avisos al celular ---------- */
/* El mismo código que usa el programa de avisos para encontrar a cada persona: "lc-" + nombre sin tildes. */
function idAvisos(n) {
  var A = "áàäâéèëêíìïîóòöôúùüûñ", B = "aaaaeeeeiiiioooouuuun", t = n.toLowerCase(), out = "";
  for (var i = 0; i < t.length; i++) { var k = A.indexOf(t[i]); out += k >= 0 ? B[k] : t[i]; }
  return "lc-" + out.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function activarAvisosCelu(n, listo) {
  var w = null, fin = false;
  function terminar(ok, t) { if (!fin) { fin = true; listo(ok, t); } }
  try { w = window.parent && window.parent.OneSignalDeferred ? window.parent : window.top && window.top.OneSignalDeferred ? window.top : null; } catch (e) { w = null; }
  if (!w) return terminar(false, "Los avisos se activan desde la app de la página: lacaleta.ycr.com.ar/app.");
  setTimeout(function () { terminar(false, "No se pudieron activar los avisos. Probá de nuevo en un rato."); }, 20000);
  w.OneSignalDeferred.push(function (OS) {
    if (OS.Notifications && OS.Notifications.isPushSupported && !OS.Notifications.isPushSupported()) {
      return terminar(false, "Este celular no acepta avisos así. En iPhone: tocá Compartir → Agregar a inicio, abrí la app desde ese ícono y probá de nuevo.");
    }
    Promise.resolve(OS.login(idAvisos(n))).then(function () { return OS.Notifications.requestPermission(); }).then(function () {
      if (OS.Notifications.permission) terminar(true, "¡Listo! Los avisos quedaron activados en este celular.");
      else terminar(false, "El celular no dio permiso para los avisos. Buscá La Caleta en Ajustes → Notificaciones y permitilas.");
    }, function (e) { terminar(false, "No se pudieron activar los avisos: " + ((e && e.message) || e)); });
  });
}
function vibrar() { try { if (navigator.vibrate) navigator.vibrate(60); } catch (e) {} }

function tick() {
  var d = new Date(), h = d.getHours();
  $("clock").textContent = hhmm(d);
  $("saludo").textContent = h < 6 ? "Buenas noches" : h < 13 ? "Buen día" : h < 20 ? "Buenas tardes" : "Buenas noches";
}
tick(); setInterval(tick, 15000);

/* ---------- pestañas ---------- */
function mostrarVista(cual) {
  $("tabMarcar").className = cual === "marcar" ? "on" : "";
  $("tabPrecios").className = cual === "precios" ? "on" : "";
  $("vistaMarcar").hidden = cual !== "marcar";
  $("vistaPrecios").hidden = cual !== "precios";
  if (cual === "precios" && !PRECIOS) cargarPrecios();
}
$("tabMarcar").onclick = function () { mostrarVista("marcar"); };
$("tabPrecios").onclick = function () { mostrarVista("precios"); };

/* ---------- horarios ---------- */
var primeraVez = true;
/* Le avisa a la página de La Caleta (WordPress) que la app cargó bien, para que no muestre el botón de "¿No carga?". */
try { window.top.postMessage("lacaleta-app-ok", "*"); } catch (e) {}
function cargar() {
  google.script.run.withSuccessHandler(function (e) {
    estado = e; dibujar(); guardarLocal("lc_estado", e);
    if (primeraVez) { primeraVez = false; if (!PRECIOS) cargarPrecios(); }
  })
    .withFailureHandler(function (err) { $("hint").hidden = false; $("hint").textContent = "No se pudo cargar: " + errTxt(err); }).estado();
}
function tarjeta(n) {
  var a = estado.abiertos[n], olv = olvidada(a);
  var b = el("button", { type: "button", className: "person" + (olv ? " olvido" : a && a.pausa ? " inside pausa" : a ? " inside" : "") },
    el("span", { className: "av", textContent: iniciales(n) }),
    el("span", {}, el("b", { textContent: n }), el("small", { textContent: olv ? "⚠ Falta marcar la salida" : a && a.pausa ? "En pausa desde las " + a.pausa : a ? "Adentro hace " + lleva(a) : "Afuera" })));
  b.onclick = function () { abrir(n); };
  return b;
}
function dibujar() {
  $("hint").hidden = true;
  var ad = $("adentro"), to = $("todos"); ad.textContent = ""; to.textContent = "";
  var dentro = estado.personas.filter(function (n) { return estado.abiertos[n]; })
    .sort(function (x, y) { return desde(estado.abiertos[x]) - desde(estado.abiertos[y]); });
  if (!dentro.length) ad.append(el("p", { className: "empty", textContent: "Nadie marcó entrada todavía." }));
  dentro.forEach(function (n) { ad.append(tarjeta(n)); });
  estado.personas.filter(function (n) { return !estado.abiertos[n]; }).forEach(function (n) { to.append(tarjeta(n)); });
}
function cerrar() { gpsApagar(); $("sheet").hidden = true; $("box").textContent = ""; cargar(); }
$("sheet").addEventListener("click", function (e) { if (e.target.id === "sheet") cerrar(); });
document.addEventListener("keydown", function (e) { if (e.key === "Escape") cerrar(); });

/* Aviso arriba de la pantalla (estilo Halo Toast). tipo "ok" = verde, "mal" = rojo. ms = 0: queda hasta tocar la X. */
function aviso(tipo, titulo, detalle, ms) {
  var x = el("button", { type: "button", className: "x", textContent: "✕", ariaLabel: "Cerrar aviso" });
  var a = el("div", { className: "aviso" + (tipo === "mal" ? " mal" : "") },
    el("span", { className: "ico", textContent: tipo === "mal" ? "!" : "✓", ariaHidden: "true" }),
    el("div", {}, el("p", { className: "tit", textContent: titulo }), detalle ? el("p", { className: "det", textContent: detalle }) : ""), x);
  a.setAttribute("role", tipo === "mal" ? "alert" : "status");
  if (ms) { var b = el("span", { className: "barra" }); b.style.animationDuration = ms + "ms"; a.append(b); }
  var ido = false, timer = null;
  function irse() {
    if (ido) return; ido = true; clearTimeout(timer); a.classList.add("sale");
    setTimeout(function () { a.remove(); }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300);
  }
  x.onclick = irse;
  if (ms) timer = setTimeout(irse, ms);
  $("avisos").prepend(a);
  return a;
}
/* Marcó bien: aparece el aviso verde y se cierra la ventana. Si el PIN es nuevo, el aviso queda hasta cerrarlo.
   Si este celular no tiene los avisos activados, la ventana queda abierta solo con el cartel para activarlos. */
function exito(texto, detalle, n) {
  vibrar();
  aviso("ok", texto, detalle, /PIN/.test(detalle || "") ? 0 : detalle ? 7000 : 4000);
  if (n && pedirAvisos(n)) { var box = $("box"); box.textContent = ""; box.append(el("h3", { textContent: n }), cartelAvisos(n)); return; }
  cerrar();
}
/* No se pudo marcar: aviso rojo y la ventana queda abierta para probar de nuevo. */
function fallo(texto) { vibrar(); aviso("mal", "No se pudo marcar", texto, 7000); }

/* Número que rueda como un cuentakilómetros (estilo Rolling Number). Cada cifra sube desde 0 con un rebote suave. */
function rodar(valor, decimales, unidad) {
  var txt = Number(valor || 0).toLocaleString("es-AR", { minimumFractionDigits: 0, maximumFractionDigits: decimales });
  var caja = el("span", { className: "odo", ariaLabel: txt + " " + unidad }), tiras = [];
  txt.split("").forEach(function (c) {
    if (!/[0-9]/.test(c)) { caja.append(el("span", { className: "fijo", textContent: c, ariaHidden: "true" })); return; }
    var tira = el("span", { className: "tira" });
    for (var v = 0; v < 2; v++) for (var d = 0; d < 10; d++) tira.append(el("span", { textContent: d }));
    caja.append(el("span", { className: "col", ariaHidden: "true" }, tira));
    tiras.push([tira, 10 + Number(c)]);   // da una vuelta entera antes de quedar en su número
  });
  caja.append(el("span", { className: "unidad", textContent: unidad, ariaHidden: "true" }));
  caja.arrancar = function () {
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      tiras.forEach(function (t, i) { t[0].style.transitionDelay = (i * 90) + "ms"; t[0].style.transform = "translateY(-" + (t[1] * 5) + "%)"; });
    }); });
  };
  return caja;
}

/* Tarjeta que se abre al tocarla (estilo Shift Card): en reposo, nombre y total grande; abierta, el detalle. */
function tarjetaShift(clase, nombre, etiqueta, rotulo, monto, detalle) {
  var det = el("div", { className: "shift-det" });
  detalle.forEach(function (d, i) { d.style.setProperty("--i", i); det.append(d); });
  var ver = el("span", { className: "shift-ver" }, "Ver detalle ", el("i", { textContent: "▾" }));
  var cab = el("button", { type: "button", className: "shift-cab", ariaExpanded: "false" },
    el("span", { className: "shift-fila" }, el("span", { className: "av", textContent: iniciales(nombre) }), el("span", {}, el("b", { textContent: nombre }), el("small", { textContent: etiqueta })), ver),
    el("span", { className: "shift-monto" }, el("span", { textContent: rotulo }), el("b", { textContent: monto })));
  var t = el("div", { className: "shift " + clase }, cab, el("div", { className: "shift-mas" }, el("div", {}, det)));
  cab.onclick = function () {
    var abierta = t.classList.toggle("abierta");
    cab.setAttribute("aria-expanded", abierta ? "true" : "false");
    ver.firstChild.textContent = abierta ? "Ocultar " : "Ver detalle ";
  };
  return t;
}
/* Después de marcar, si este celular no tiene los avisos activados, la app los pide sola (una vez por día si dicen "Ahora no"). */
function pedirAvisos(n) {
  if (leerLocal("avisos-" + idAvisos(n)) === "si") return false;
  if (leerLocal("avisos-no-" + idAvisos(n)) === hhmmDia()) return false;
  try { return !!(window.parent && window.parent.OneSignalDeferred || window.top && window.top.OneSignalDeferred); } catch (e) { return false; }
}
function hhmmDia() { var d = new Date(); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function cartelAvisos(n) {
  var txt = el("p", { textContent: "🔔 Activá los avisos para enterarte cuando estén tus adelantos y tu retiro, y para que te avisemos si te olvidás de marcar la salida." });
  var si = el("button", { type: "button", className: "solo b-in", textContent: "Activar" });
  var no = el("button", { type: "button", className: "close", textContent: "Ahora no" });
  var caja = el("div", { className: "panel", style: "display:grid;gap:10px;margin-top:14px" }, txt, si, no);
  si.onclick = function () {
    si.disabled = true; no.disabled = true; txt.textContent = "Activando avisos…";
    activarAvisosCelu(n, function (ok, t) {
      txt.textContent = t;
      if (ok) { guardarLocal("avisos-" + idAvisos(n), "si"); setTimeout(cerrar, 2500); }
      else { no.disabled = false; no.textContent = "Cerrar"; }
    });
  };
  no.onclick = function () { guardarLocal("avisos-no-" + idAvisos(n), hhmmDia()); cerrar(); };
  return caja;
}

/* Campo de hora simple: se escriben los 4 números y los dos puntos se ponen solos (16:00). */
function campoHora(id) {
  var c = el("input", { type: "text", id: id, className: "hora", inputMode: "numeric", placeholder: "16:00", maxLength: 5, autocomplete: "off", enterKeyHint: "done" });
  c.addEventListener("input", function () {
    var d = c.value.replace(/[^0-9]/g, "").slice(0, 4);
    c.value = d.length > 2 ? d.slice(0, 2) + ":" + d.slice(2) : d;
  });
  return c;
}
/* "¡Listo Ana! Entraste a las 14:05" → "Entrada marcada 14:05" (lo mismo para la salida). */
function tituloMarca(t, n) {
  return t.replace("¡Listo " + n + "! ", "").replace(/^Entraste a las /, "Entrada marcada ").replace(/^Saliste a las /, "Salida marcada ").replace(/^Quedó tu salida a las /, "Salida marcada ").replace(/[.]$/, "");
}
function horaOk(v) { return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v); }

function abrir(n) {
  var a = estado.abiertos[n], olv = olvidada(a), nuevo = (estado.sinPin || []).indexOf(n) >= 0;
  if (!olv) gpsPrender();
  var box = $("box"); box.textContent = "";
  var pin = "";
  var dots = el("div", { className: "pin" }, el("span"), el("span"), el("span"), el("span"));
  function pintar() { Array.prototype.forEach.call(dots.children, function (s, i) { s.className = i < pin.length ? "on" : ""; }); }
  var teclas = el("div", { className: "pad" });
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "←"].forEach(function (k) {
    var b = el("button", { type: "button", textContent: k, disabled: !k });
    if (!k) b.style.visibility = "hidden";
    b.onclick = function () { if (k === "←") pin = pin.slice(0, -1); else if (pin.length < 4) pin += k; pintar(); };
    teclas.append(b);
  });
  var msg = el("div", { className: "msg", hidden: true });
  var zona = el("div");
  function mostrar(t, err) { msg.textContent = t; msg.className = "msg" + (err ? " err" : ""); msg.hidden = false; }
  function pinOk() { if (pin.length !== 4) { mostrar("Poné tus 4 números.", true); return false; } return true; }
  var hint = el("p", { className: "hint", textContent: nuevo
    ? "Primera vez: elegí 4 números que te acuerdes. Ese va a ser tu PIN."
    : a && a.pausa ? "Estás en pausa desde las " + a.pausa + ". Poné tu PIN y tocá Vuelvo." : a ? "Entraste a las " + a.entrada + ". Poné tu PIN y tocá Salí." : "Poné tu PIN y tocá Entré." });

  var acciones;
  if (olv) {
    var hora = campoHora("horaOlvido");
    var guardar = el("button", { type: "button", className: "solo b-out", textContent: "Guardar salida" });
    guardar.onclick = function () {
      if (!pinOk()) return;
      if (!horaOk(hora.value)) { mostrar("Poné la hora en que saliste con 4 números, por ejemplo 16:00.", true); return; }
      guardar.disabled = true;
      google.script.run.withSuccessHandler(function (r) { if (r.ok) exito("Salida marcada " + hora.value, "Matías la va a revisar."); else { msg.hidden = true; fallo(r.texto); guardar.disabled = false; } })
        .withFailureHandler(function (err) { msg.hidden = true; fallo(errTxt(err)); guardar.disabled = false; }).marcar(n, pin, "olvido", null, hora.value);
    };
    hint = el("p", { className: "warn", textContent: "Te olvidaste de marcar la salida del " + diaTxt(a.fecha) + " (entraste a las " + a.entrada + "). Poné tu PIN y la hora en que saliste." });
    acciones = el("div", { style: "display:grid;gap:10px" }, el("label", { className: "hint", htmlFor: "horaOlvido", textContent: "Hora de salida (4 números, ej. 16:00)" }), hora, guardar);
  } else {
    var pideCel = (estado.sinCel || []).indexOf(n) >= 0;
    var cel = el("input", { type: "tel", id: "cel", placeholder: "Ej: 341 5123456", inputMode: "numeric", autocomplete: "tel", enterKeyHint: "done" });
    var guardarCel = el("button", { type: "button", className: "solo", textContent: "Guardar celular", style: "background:var(--info);color:var(--info-ink)" });
    guardarCel.onclick = function () {
      if (!pinOk()) return;
      var numero = cel.value.replace(/[^0-9]/g, "");
      if (numero.length !== 10) { mostrar("Tienen que ser 10 números: código de área sin 0 y el número sin 15 (ej. 341 5123456).", true); return; }
      guardarCel.disabled = true;
      google.script.run.withSuccessHandler(function (r) {
        mostrar(r.texto, !r.ok);
        if (r.ok) { pideCel = false; cajaCel.hidden = true; estado.sinCel = (estado.sinCel || []).filter(function (x) { return x !== n; }); estado.sinPin = (estado.sinPin || []).filter(function (x) { return x !== n; }); }
        else guardarCel.disabled = false;
      }).withFailureHandler(function (err) { mostrar(errTxt(err), true); guardarCel.disabled = false; }).guardarCelular(n, pin, numero);
    };
    cel.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); cel.blur(); guardarCel.click(); } });
    var bin = el("button", { type: "button", className: "b-in", textContent: "Entré", disabled: !!a });
    var bout = el("button", { type: "button", className: "b-out", textContent: "Salí", disabled: !a });
    // Salida desde afuera del club: el servidor pide la hora en que salió
    var horaAfuera = campoHora("horaAfuera"), posAfuera = null;
    var guardarAfuera = el("button", { type: "button", className: "solo b-out", textContent: "Guardar salida a esa hora" });
    var cajaAfuera = el("div", { style: "display:grid;gap:10px", hidden: true },
      el("label", { className: "hint", htmlFor: "horaAfuera", textContent: "Hora en que saliste (4 números, ej. 16:00)" }), horaAfuera, guardarAfuera);
    guardarAfuera.onclick = function () {
      if (!pinOk()) return;
      if (!horaOk(horaAfuera.value)) { mostrar("Poné la hora en que saliste con 4 números, por ejemplo 16:00.", true); return; }
      guardarAfuera.disabled = true;
      google.script.run.withSuccessHandler(function (r) {
        if (!r.ok) { msg.hidden = true; fallo(r.texto); guardarAfuera.disabled = false; return; }
        exito("Salida marcada " + horaAfuera.value, "Como la cargaste a mano, Matías la va a revisar.");
      }).withFailureHandler(function (err) { msg.hidden = true; fallo(errTxt(err)); guardarAfuera.disabled = false; }).marcar(n, pin, "out", posAfuera, horaAfuera.value, "");
    };
    horaAfuera.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); horaAfuera.blur(); guardarAfuera.click(); } });
    var enviar = function (tipo, btn) {
      if (!pinOk()) return;
      var numero = cel.value.replace(/[^0-9]/g, "");
      if (pideCel && numero.length !== 10) { mostrar("Primero poné tu celular y tocá Guardar celular.", true); return; }
      btn.disabled = true; mostrar("Guardando… (buscando tu ubicación)", false);
      ubicacion(function (pos) {
        google.script.run.withSuccessHandler(function (r) {
          if (!r.ok && r.pideHora) { posAfuera = pos; mostrar(r.texto, true); cajaAfuera.hidden = false; horaAfuera.focus(); return; }
          if (!r.ok) { msg.hidden = true; fallo(r.texto); btn.disabled = false; return; }
          var partes = r.texto.split(". ");
          exito(tituloMarca(partes[0], n), partes.slice(1).join(". "), n);
        }).withFailureHandler(function (err) { msg.hidden = true; fallo(errTxt(err)); btn.disabled = false; }).marcar(n, pin, tipo, pos, null, pideCel ? numero : "");
      });
    };
    bin.onclick = function () { enviar("in", bin); };
    bout.onclick = function () { enviar("out", bout); };
    // Pausa por algo personal: ese rato no se cuenta en las horas. No pide ubicación.
    var bpausa = el("button", { type: "button", className: "solo b-pausa", textContent: a && a.pausa ? "Vuelvo de la pausa" : "Pausa", hidden: !a });
    bpausa.onclick = function () {
      if (!pinOk()) return;
      bpausa.disabled = true; mostrar("Guardando…", false);
      google.script.run.withSuccessHandler(function (r) {
        if (!r.ok) { msg.hidden = true; fallo(r.texto); bpausa.disabled = false; return; }
        var partes = r.texto.split(". ");
        exito(tituloMarca(partes[0], n), partes.slice(1).join(". "));
      }).withFailureHandler(function (err) { msg.hidden = true; fallo(errTxt(err)); bpausa.disabled = false; }).marcar(n, pin, a && a.pausa ? "vuelvo" : "pausa", null, null, "");
    };
    // Se olvidó de marcar la entrada: pone la hora a mano. Queda para revisar (se cruza con la puerta del club) y le llega un mail a Matías.
    var bolvEnt = el("button", { type: "button", className: "solo b-olvido", textContent: "Me olvidé de marcar la entrada", hidden: !!a });
    var horaEnt = campoHora("horaEnt");
    var guardarEnt = el("button", { type: "button", className: "solo b-in", textContent: "Guardar entrada a esa hora" });
    var cajaEnt = el("div", { style: "display:grid;gap:10px", hidden: true },
      el("label", { className: "hint", htmlFor: "horaEnt", textContent: "¿A qué hora entraste? (4 números, ej. 17:00). Queda para revisar con la puerta del club." }), horaEnt, guardarEnt);
    bolvEnt.onclick = function () { cajaEnt.hidden = !cajaEnt.hidden; if (!cajaEnt.hidden) horaEnt.focus(); };
    guardarEnt.onclick = function () {
      if (!pinOk()) return;
      if (!horaOk(horaEnt.value)) { mostrar("Poné la hora en que entraste con 4 números, por ejemplo 17:00.", true); return; }
      var numero = cel.value.replace(/[^0-9]/g, "");
      if (pideCel && numero.length !== 10) { mostrar("Primero poné tu celular y tocá Guardar celular.", true); return; }
      guardarEnt.disabled = true; mostrar("Guardando…", false);
      ubicacion(function (pos) {
        google.script.run.withSuccessHandler(function (r) {
          if (!r.ok) { msg.hidden = true; fallo(r.texto); guardarEnt.disabled = false; return; }
          exito("Entrada marcada " + horaEnt.value, "Como la cargaste a mano, Matías la va a revisar.", n);
        }).withFailureHandler(function (err) { msg.hidden = true; fallo(errTxt(err)); guardarEnt.disabled = false; }).marcar(n, pin, "entradaManual", pos, horaEnt.value, pideCel ? numero : "");
      });
    };
    horaEnt.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); horaEnt.blur(); guardarEnt.click(); } });
    acciones = el("div", { style: "display:grid;gap:14px" }, el("div", { className: "big" }, bin, bout), bpausa, cajaAfuera, bolvEnt, cajaEnt);
    var cajaCel = el("div", { style: "display:grid;gap:10px" },
      el("label", { className: "hint", htmlFor: "cel", textContent: "Primero poné tu PIN y tu celular (una sola vez), para avisarte por WhatsApp si te olvidás de marcar:" }), cel, guardarCel);
    if (pideCel) acciones = el("div", { style: "display:grid;gap:14px" }, cajaCel, acciones);
  }

  var verHoras = el("button", { type: "button", textContent: "🕒 Mis horas" });
  var verAdel = el("button", { type: "button", textContent: "💵 Mis adelantos" });
  var verRet = el("button", { type: "button", textContent: "💰 Mi retiro de la semana" });
  verRet.onclick = function () {
    if (!pinOk()) return;
    verRet.disabled = true;
    zona.textContent = ""; zona.append(el("div", { className: "panel" }, el("p", { className: "hint", textContent: "Buscando tu retiro… puede tardar unos segundos." })));
    google.script.run.withSuccessHandler(function (r) {
      verRet.disabled = false; msg.hidden = true; zona.textContent = "";
      var conComp = function () { comprobantes(n, pin, zona); };
      if (!r.visible) { zona.append(el("div", { className: "panel" }, el("h4", { textContent: "Mi retiro de la semana" }), el("p", { className: "hint", textContent: "Los retiros de la semana todavía no están listos. Se publican cuando la tesorera termina de cargarlos." }))); conComp(); return; }
      if (r.error) { zona.append(el("div", { className: "panel" }, el("h4", { textContent: "Mi retiro de la semana" }), el("p", { className: "hint", textContent: r.error }))); conComp(); return; }
      var det = [], t = el("table"), principal = null;
      r.lineas.forEach(function (x) {
        if (x.total) { if (!principal) principal = x; det.push(t, el("div", { className: "total" }, el("span", { textContent: "Total" }), el("b", { textContent: x.monto }))); t = el("table"); return; }
        var tr = t.insertRow(); tr.append(el("td", { textContent: x.concepto }), el("td", { className: "m", textContent: x.monto }));
      });
      det.push(t);
      zona.append(el("div", { className: "panel" }, tarjetaShift("retiro", n, "Mi retiro de la semana", "Total", principal ? principal.monto : "—", det))); conComp();
    }).withFailureHandler(function (err) { verRet.disabled = false; mostrar(errTxt(err), true); }).misAdelantos(n, pin, "retiro");
  };
  verHoras.onclick = function () {
    if (!pinOk()) return;
    verHoras.disabled = true;
    zona.textContent = ""; zona.append(el("div", { className: "panel" }, el("p", { className: "hint", textContent: "Buscando tus horas…" })));
    google.script.run.withSuccessHandler(function (r) {
      verHoras.disabled = false; msg.hidden = true;
      var t = el("table");
      r.dias.forEach(function (d, i) {
        var tr = t.insertRow();
        tr.append(el("td", { className: "f", textContent: DIAS[i] + " " + d.fecha.slice(8) }), el("td", { textContent: d.turnos.join(", ") || "—" }), el("td", { className: "m", textContent: d.horas ? horasTxt(d.horas) : "" }));
      });
      var odo = rodar(r.total, 1, "h");
      zona.textContent = ""; zona.append(el("div", { className: "panel" }, el("h4", { textContent: "Mis horas · semana de sábado a viernes" }),
        el("div", { className: "horas-hero" }, el("small", { textContent: "Total de la semana" }), odo, el("span", { className: "sub", textContent: horasTxt(r.total).replace(":", " h ") + " min" })), t,
        r.anterior ? el("div", { className: "total" }, el("span", { textContent: "Semana pasada (" + r.anterior.desde.slice(8) + "/" + r.anterior.desde.slice(5, 7) + " al " + r.anterior.hasta.slice(8) + "/" + r.anterior.hasta.slice(5, 7) + ")" }), el("b", { textContent: horasTxt(r.anterior.total) + " h" })) : ""));
      odo.arrancar();
    }).withFailureHandler(function (err) { verHoras.disabled = false; mostrar(errTxt(err), true); }).misHoras(n, pin);
  };
  verAdel.onclick = function () {
    if (!pinOk()) return;
    verAdel.disabled = true;
    zona.textContent = ""; zona.append(el("div", { className: "panel" }, el("p", { className: "hint", textContent: "Buscando tus adelantos… puede tardar unos segundos." })));
    google.script.run.withSuccessHandler(function (r) {
      verAdel.disabled = false; msg.hidden = true; zona.textContent = "";
      if (!r.visible) { zona.append(el("div", { className: "panel" }, el("h4", { textContent: "Mis adelantos" }), el("p", { className: "hint", textContent: "Los adelantos de la semana todavía no están listos. Se publican los jueves a la noche." }))); return; }
      if (r.error) { zona.append(el("div", { className: "panel" }, el("p", { className: "hint", textContent: r.error }))); return; }
      var det = [];
      var bloque = function (titulo, filas) {
        if (!filas.length) return;
        det.push(el("h4", { textContent: titulo }));
        var t = el("table");
        filas.forEach(function (x) { var tr = t.insertRow(); tr.append(el("td", { className: "f", textContent: x.fecha }), el("td", { textContent: x.concepto }), el("td", { className: "m", textContent: plata(x.monto) })); });
        det.push(t);
      };
      bloque("Efectivo", r.efectivo);
      bloque("Consumos", r.consumos);
      bloque("A favor", r.aFavor);
      det.push(el("p", { className: "hint" }, "Precios completos en PDF: ", el("a", { href: r.listas, target: "_blank", rel: "noopener", textContent: "abrir carpeta" })));
      zona.append(el("div", { className: "panel" }, tarjetaShift("adelantos", n, r.semana, "Total de la semana", plata(r.total), det)));
    }).withFailureHandler(function (err) { verAdel.disabled = false; mostrar(errTxt(err), true); }).misAdelantos(n, pin);
  };

  var cerrarB = el("button", { type: "button", className: "close", textContent: "Cerrar" }); cerrarB.onclick = cerrar;
  // Avisos al celular (OneSignal, instalado en la página de La Caleta): se anota este celular con el nombre de la persona.
  var verAvisos = el("button", { type: "button", textContent: "🔔 Activar avisos en este celular" });
  verAvisos.onclick = function () {
    if (!pinOk()) return;
    verAvisos.disabled = true; mostrar("Activando avisos…", false);
    google.script.run.withSuccessHandler(function () {
      activarAvisosCelu(n, function (ok, texto) { mostrar(texto, !ok); verAvisos.disabled = false; if (ok) { verAvisos.textContent = "🔔 Avisos activados ✓"; guardarLocal("avisos-" + idAvisos(n), "si"); } });
    }).withFailureHandler(function (err) { verAvisos.disabled = false; mostrar(errTxt(err), true); }).misHoras(n, pin);
  };
  box.append(el("h3", { textContent: n }), hint, dots, teclas, acciones, msg,
    el("div", { className: "consultas" }, el("h2", { textContent: "Consultar (no marca nada)" }), el("div", { className: "two" }, verHoras, verAdel), verRet, verAvisos), zona, cerrarB);
  $("sheet").hidden = false;
}

/* Comprobantes de transferencia: Matías los sube a Drive (una carpeta por socio) y cada uno ve los suyos acá, con su PIN. */
function comprobantes(n, pin, zona) {
  google.script.run.withSuccessHandler(function (lista) {
    if (!lista || !lista.length) return;
    var p = el("div", { className: "panel" }, el("h4", { textContent: "Comprobante de transferencia" }));
    var ver = el("div", { style: "display:grid;gap:10px" });
    lista.forEach(function (c) {
      var b = el("button", { type: "button", className: "b-comp", textContent: "🧾 Descargar comprobante del " + c.fecha });
      b.onclick = function () {
        b.disabled = true; ver.textContent = ""; ver.append(el("p", { className: "hint", textContent: "Descargando el comprobante…" }));
        google.script.run.withSuccessHandler(function (f) {
          b.disabled = false; ver.textContent = "";
          var bin = atob(f.datos), bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          var url = URL.createObjectURL(new Blob([bytes], { type: f.mime }));
          if (f.mime.indexOf("image/") === 0) ver.append(el("img", { src: url, alt: f.nombre, style: "width:100%;border-radius:12px" }));
          var link = el("a", { href: url, download: f.nombre, target: "_blank", rel: "noopener", className: "hint", textContent: "Si no se descargó, tocá acá: " + f.nombre });
          ver.append(link);
          try { link.click(); } catch (e) {}   // se descarga solo al tocar el botón
        }).withFailureHandler(function (err) { b.disabled = false; ver.textContent = ""; ver.append(el("p", { className: "hint", textContent: errTxt(err) })); })
          .misAdelantos(n, pin, "comprobante:" + c.id);
      };
      p.append(b);
    });
    p.append(ver); zona.append(p);
  }).withFailureHandler(function () {}).misAdelantos(n, pin, "comprobantes");
}

/* El GPS se prende apenas se abre la tarjeta de la persona: mientras pone el PIN ya va buscando,
   así al tocar Entré/Salí la ubicación ya está lista y no hay que esperar. Se apaga al cerrar. */
var GPS = { vigia: null, pos: null, cuando: 0 };
function gpsPrender() {
  gpsApagar(); GPS.pos = null; GPS.cuando = 0;
  try {
    GPS.vigia = navigator.geolocation.watchPosition(function (p) {
      var nueva = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy };
      // se queda con la más precisa, salvo que la guardada ya tenga más de 20 segundos
      if (!GPS.pos || nueva.acc <= GPS.pos.acc || Date.now() - GPS.cuando > 20000) { GPS.pos = nueva; GPS.cuando = Date.now(); }
    }, function () {}, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  } catch (e) {}
}
function gpsApagar() { try { if (GPS.vigia !== null) navigator.geolocation.clearWatch(GPS.vigia); } catch (e) {} GPS.vigia = null; }

/* Al marcar: si el GPS ya encontró la ubicación hace menos de 2 minutos, se usa al instante.
   Si no, se pide una (hasta 9 segundos). Si no hay permiso o tarda, marca igual sin ubicación. */
function ubicacion(listo) {
  if (GPS.pos && Date.now() - GPS.cuando < 120000) { listo(GPS.pos); return; }
  var hecho = false;
  function fin(p) { if (!hecho) { hecho = true; listo(p || (GPS.pos && Date.now() - GPS.cuando < 120000 ? GPS.pos : null)); } }
  setTimeout(function () { fin(null); }, 9000);
  try {
    navigator.geolocation.getCurrentPosition(
      function (p) { fin({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }); },
      function () { fin(null); }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 });
  } catch (e) { fin(null); }
}

/* ---------- precios ---------- */
var INDICE = [];
function sinTildes(s) { return String(s).toLowerCase().replace(/[áàä]/g, "a").replace(/[éèë]/g, "e").replace(/[íìï]/g, "i").replace(/[óòö]/g, "o").replace(/[úùü]/g, "u").replace(/ñ/g, "n"); }
function raiz(p) { return p.length > 4 ? p.replace(/(es|s)$/, "") : p; }
function armarIndice() {
  INDICE = [];
  [["platos", "Plato"], ["mercaderia", "Producto"]].forEach(function (t) {
    (PRECIOS[t[0]].filas || []).forEach(function (f) { INDICE.push({ tipo: t[0], etiqueta: t[1], rubro: f[0], nombre: f[1], precio: f[2], texto: sinTildes(f[1] + " " + f[0]), nom: sinTildes(f[1]) }); });
  });
}
function usarPrecios(r) {
  PRECIOS = r; $("linkPdf").href = r.listas; armarIndice(); dibujarRubros(); dibujarPrecios();
}
function cargarPrecios() {
  var guardado = leerLocal("lc_precios2");
  if (guardado && !PRECIOS) usarPrecios(guardado);
  google.script.run.withSuccessHandler(function (r) { guardarLocal("lc_precios2", r); usarPrecios(r); })
    .withFailureHandler(function (err) { if (!PRECIOS) $("notaPrecios").textContent = "No se pudieron cargar los precios: " + errTxt(err); }).precios();
}
function dibujarRubros() {
  var box = $("rubros"); box.textContent = "";
  if (tipoPrecio === "todo") { box.hidden = true; rubroPrecio = ""; return; }
  box.hidden = false;
  var vistos = [];
  INDICE.forEach(function (x) { if (x.tipo === tipoPrecio && vistos.indexOf(x.rubro) < 0) vistos.push(x.rubro); });
  [""].concat(vistos).forEach(function (r) {
    var b = el("button", { type: "button", className: "chip" + (r === rubroPrecio ? " on" : ""), textContent: r || "Todos" });
    b.onclick = function () { rubroPrecio = r; dibujarRubros(); dibujarPrecios(); };
    box.append(b);
  });
}
/* Pinta en negrita las palabras buscadas dentro del nombre, sin usar HTML. */
function resaltar(nombre, palabras) {
  var s = el("span", { className: "nom" }), base = sinTildes(nombre), marcas = [];
  palabras.forEach(function (p) { var k = base.indexOf(p); if (k >= 0) marcas.push([k, k + p.length]); });
  marcas.sort(function (a, b) { return a[0] - b[0]; });
  var pos = 0;
  marcas.forEach(function (m) { if (m[0] < pos) return; s.append(nombre.slice(pos, m[0]), el("b", { textContent: nombre.slice(m[0], m[1]) })); pos = m[1]; });
  s.append(nombre.slice(pos));
  return s;
}
function dibujarPrecios() {
  if (!PRECIOS) return;
  var q = sinTildes($("buscar").value.trim()), palabras = q ? q.split(/[^a-z0-9]+/).filter(Boolean).map(raiz) : [];
  $("limpiar").hidden = !q;
  var notas = [];
  if (tipoPrecio !== "mercaderia") notas.push(PRECIOS.platos.nota);
  if (tipoPrecio !== "platos") notas.push(PRECIOS.mercaderia.nota);
  $("notaPrecios").textContent = notas.join(" · ");
  var lista = INDICE.filter(function (x) {
    if (tipoPrecio !== "todo" && x.tipo !== tipoPrecio) return false;
    if (rubroPrecio && x.rubro !== rubroPrecio) return false;
    return palabras.every(function (p) { return x.texto.indexOf(p) >= 0; });
  });
  if (palabras.length) {
    var puntos = function (x) { var n = 0; if (x.nom.indexOf(palabras[0]) === 0) n += 3; palabras.forEach(function (p) { if ((" " + x.nom).indexOf(" " + p) >= 0) n += 2; else if (x.nom.indexOf(p) >= 0) n += 1; }); return n; };
    lista.sort(function (a, b) { return puntos(b) - puntos(a) || a.nombre.localeCompare(b.nombre); });
  }
  var box = $("listaPrecios"); box.textContent = "";
  $("cuenta").textContent = !q && tipoPrecio === "todo" ? "Escribí lo que buscás o elegí Platos o Mercadería." : lista.length === 1 ? "1 resultado" : lista.length + " resultados";
  if (!q && tipoPrecio === "todo") return;
  var ultimo = null, max = 150;
  lista.slice(0, max).forEach(function (x) {
    if (!palabras.length && x.rubro !== ultimo) { box.append(el("p", { className: "rubro", textContent: x.rubro })); ultimo = x.rubro; }
    var fila = el("div", { className: "precio" }, resaltar(x.nombre, palabras), el("span", { className: "tag", textContent: x.etiqueta + " · " + x.rubro }), el("span", { className: "val", textContent: x.precio }));
    fila.onclick = function () {
      $("buscar").blur();
      Array.prototype.forEach.call(box.querySelectorAll(".elegido"), function (o) { o.classList.remove("elegido"); });
      fila.classList.add("elegido");
      setTimeout(function () { fila.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, 300);
    };
    box.append(fila);
  });
  if (lista.length > max) box.append(el("p", { className: "hint", textContent: "Hay más resultados: escribí una palabra más para achicar la lista." }));
  if (!lista.length) box.append(el("p", { className: "hint", textContent: "No encontré nada. Probá con otra palabra (ej. “mila” en vez de “milanesa napolitana”)." }));
}
var esperaBusqueda = null;
$("buscar").addEventListener("input", function () { clearTimeout(esperaBusqueda); esperaBusqueda = setTimeout(dibujarPrecios, 120); });
/* El teclado del celular tapa los resultados: se esconde al tocar Buscar o al deslizar la lista. */
function caja() { return $("vistaPrecios").querySelector(".busca"); }
function irAResultados() {
  clearTimeout(esperaBusqueda); dibujarPrecios(); $("buscar").blur();
  setTimeout(function () { $("listaPrecios").scrollIntoView({ behavior: "smooth", block: "start" }); }, 300);
}
$("buscar").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); irAResultados(); } });
$("buscar").addEventListener("search", irAResultados);
$("buscar").addEventListener("focus", function () { caja().classList.add("escribiendo"); caja().classList.remove("compacta"); });
$("buscar").addEventListener("blur", function () { caja().classList.remove("escribiendo"); caja().classList.toggle("compacta", !!$("buscar").value.trim()); });
$("listaPrecios").addEventListener("touchstart", function () { if (document.activeElement === $("buscar")) $("buscar").blur(); }, { passive: true });
$("limpiar").onclick = function () { caja().classList.remove("compacta"); $("buscar").value = ""; dibujarPrecios(); $("buscar").focus(); };
Array.prototype.forEach.call($("tipos").children, function (b) {
  b.onclick = function () {
    tipoPrecio = b.getAttribute("data-tipo"); rubroPrecio = "";
    Array.prototype.forEach.call($("tipos").children, function (o) { o.className = "chip" + (o === b ? " on" : ""); });
    dibujarRubros(); dibujarPrecios();
  };
});

/* Arranque: se muestra al instante lo último guardado en este celular y después se actualiza. */
try { localStorage.removeItem("lc_precios"); } catch (e) {}
(function () { var e = leerLocal("lc_estado"); if (e && e.personas) { estado = e; dibujar(); } })();
cargar(); setInterval(cargar, 60000);
</script>
</body>
</html>
`;
