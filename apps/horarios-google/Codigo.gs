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
<script>/* Adornos de Navidad: se sacan solos después del 6 de enero de 2027. */ if (Date.now() < new Date(2027, 0, 7).getTime()) document.documentElement.classList.add("navidad");</script>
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
  $("saludo").textContent = document.documentElement.classList.contains("navidad") ? "¡Felices fiestas!" : h < 6 ? "Buenas noches" : h < 13 ? "Buen día" : h < 20 ? "Buenas tardes" : "Buenas noches";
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
