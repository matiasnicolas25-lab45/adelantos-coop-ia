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
  .navidad .nv-carpincho { display: block; grid-column: 2 / 4; grid-row: 2; justify-self: center; width: min(100%, 274px); height: auto; margin-bottom: -20px; isolation: isolate; background: var(--paper); line-height: 0; }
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
