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

/** Quién ve los botones para marcar trabajo afuera del club (nombres como en PERSONAL; "todos" = todos los activos). */
const AFUERA = {
  casa: ["Matías", "Belén", "Romina"],
  tramite: "todos",
};
/** Cómo empieza "Origen" en MARCAS para cada tipo: "home office: adelantos", "trámite: compra en la verdulería". */
const ORIGEN_AFUERA = { casa: "home office", tramite: "trámite" };
/** Lee "Origen": {tipo: "casa" | "tramite" | "", que}. */
function tareaDe(origen) {
  const m = /^(home office|trámite): ([^·]*)/.exec(String(origen || ""));
  return m ? { tipo: m[1] === "trámite" ? "tramite" : "casa", que: m[2].trim() } : { tipo: "", que: "" };
}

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
  for (const m of leerMarcas()) if (!m.salida) abiertos[m.nombre] = { fecha: m.fecha, entrada: m.entrada, pausa: pausaAbierta(m.pausas), tarea: m.tarea.tipo, que: m.tarea.que };
  const olvidos = Object.keys(abiertos).filter(n => esOlvido(abiertos[n].fecha, abiertos[n].entrada));
  return { personas, sinPin, sinCel, abiertos, olvidos, afuera: { casa: AFUERA.casa, tramite: AFUERA.tramite === "todos" ? personas : AFUERA.tramite }, ahora: hora(new Date()), hoy: fecha(new Date()) };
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
    // Home Office o trámite: no se mira la ubicación; queda en "Origen" qué fue a hacer. Solo para los de la lista AFUERA.
    if (tipo === "casa" || tipo === "tramite") {
      if (AFUERA[tipo] !== "todos" && AFUERA[tipo].indexOf(p.nombre) < 0) return { ok: false, texto: p.nombre + ", ese botón no está habilitado para vos." };
      if (abierta) return { ok: false, texto: p.nombre + ", ya tenés una marca abierta desde las " + abierta.entrada + ". Cerrala primero." };
      const que = String(horaOlvido || "").replace(/[·\s]+/g, " ").trim().slice(0, 100);
      if (que.length < 3) return { ok: false, texto: "Escribí en pocas palabras qué vas a hacer." };
      const fila = hoja.getLastRow() + 1;
      hoja.getRange(fila, 1, 1, 4).setValues([["'" + fecha(ahora), p.nombre, "'" + hora(ahora), ""]]);
      hoja.getRange(fila, 5).setFormulaR1C1(FORMULA_HORAS);
      hoja.getRange(fila, 6, 1, 2).setValues([[ORIGEN_AFUERA[tipo] + ": " + que, ahora]]);
      return { ok: true, texto: "¡Listo " + p.nombre + "! Empezaste a las " + hora(ahora) + ". Cuando termines, volvé a la app y tocá Terminé." + nuevoPin(p) };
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
    if (tipo === "termine" || (tipo === "out" && abierta.tarea.tipo)) {
      if (!abierta.tarea.tipo) return { ok: false, texto: p.nombre + ", estás adentro del club desde las " + abierta.entrada + ". Tocá Salí." };
      if (esOlvido(abierta.fecha, abierta.entrada)) return { ok: false, texto: "Primero cargá la salida del " + abierta.fecha.slice(8) + "/" + abierta.fecha.slice(5, 7) + "." };
      hoja.getRange(abierta.fila, 4).setValue("'" + hora(ahora));
      return { ok: true, texto: "¡Listo " + p.nombre + "! Terminaste a las " + hora(ahora) + ". Las horas ya se sumaron a tu semana." };
    }
    if (tipo === "olvido") {
      const mal = horaMal(abierta, horaOlvido, ahora);
      if (mal) return { ok: false, texto: mal };
      cerrarPausaAlSalir(hoja, abierta, horaOlvido);
      hoja.getRange(abierta.fila, 4).setValue("'" + horaOlvido).setBackground("#fff2cc");
      hoja.getRange(abierta.fila, 6).setValue((abierta.tarea.tipo ? abierta.origen + " · " : "") + "olvido: salida cargada por el socio el " + Utilities.formatDate(ahora, ZONA, "dd/MM HH:mm")).setBackground("#fff2cc");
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

/** Hora corregida a mano en la planilla: "9:33" → "09:33" (sin el cero, la app no podía sumar las horas). */
function horaCero(t) { const m = String(t || "").trim().match(/^(\d{1,2}):(\d\d)/); return m ? ("0" + m[1]).slice(-2) + ":" + m[2] : String(t || "").trim(); }
/** Las últimas 600 marcas (alcanza para varias semanas y es mucho más rápido que leer toda la hoja). */
function leerMarcas() {
  const hoja = libro().getSheetByName("MARCAS"), ultima = hoja.getLastRow();
  if (ultima < 2) return [];
  const desdeFila = Math.max(2, ultima - 599);
  const v = hoja.getRange(desdeFila, 1, ultima - desdeFila + 1, 13).getDisplayValues();
  const out = [];
  for (let i = 0; i < v.length; i++) {
    if (!v[i][1]) continue;
    out.push({ fila: desdeFila + i, fecha: v[i][0], nombre: v[i][1], entrada: horaCero(v[i][2]), salida: horaCero(v[i][3]), pausas: String(v[i][12] || ""), origen: v[i][5], tarea: tareaDe(v[i][5]) });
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
    const [f, nombre, , , , origen, , lugarIn, lugarOut] = v[i], entrada = horaCero(v[i][2]), salida = horaCero(v[i][3]);
    if (!nombre) continue;
    if (!salida && esOlvido(f, entrada)) olvidos.push({ nombre, f, entrada });
    if (f === ayer && /\*/.test(v[i][12] || "")) pausas.push({ nombre, f, entrada, salida, detalle: v[i][12] });
    if (f === ayer && !/^(afuera|sin ubicación)/.test(origen) && (/^NO/.test(lugarIn) || /^NO/.test(lugarOut))) afuera.push({ nombre, f, entrada, salida, lugar: /^NO/.test(lugarIn) ? lugarIn : lugarOut });
    if (/^entrada a mano/.test(origen) && origen.indexOf(Utilities.formatDate(new Date(Date.now() - 86400000), ZONA, "dd/MM")) >= 0) entradasMano.push({ nombre, f, entrada, salida });
    if (/^(olvido|afuera|sin ubicación)|· olvido:/.test(origen) && origen.indexOf(Utilities.formatDate(new Date(Date.now() - 86400000), ZONA, "dd/MM")) >= 0) cargadas.push({ nombre, f, entrada, salida, afuera: /^afuera/.test(origen), sinUbic: /^sin ubicación/.test(origen), lugar: lugarOut });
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
  /* Home Office y Trámites y compras: marcar cuando se trabaja afuera del club */
  .fila-af { display: grid; grid-auto-flow: column; grid-auto-columns: auto; gap: 8px; }
  .fila-af[hidden] { display: none; }
  .solo.b-af { background: transparent; color: var(--info); border: 2px solid var(--info); font-size: 15px; padding: 12px 4px; white-space: nowrap; }
  #queHago { width: 100%; box-sizing: border-box; font: inherit; font-size: 17px; text-align: left; letter-spacing: 0; padding: 14px; border-radius: 14px; border: 2px solid var(--info); background: transparent; color: inherit; }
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
/* Trabajo afuera del club: "casa" o "tramite" (el servidor dice quién ve cada botón, en estado.afuera). */
var TAREAS = { casa: "🏠 Home Office", tramite: "🛒 Trámites y compras" };
function tarjeta(n) {
  var a = estado.abiertos[n], olv = olvidada(a);
  var b = el("button", { type: "button", className: "person" + (olv ? " olvido" : a && a.pausa ? " inside pausa" : a ? " inside" : "") },
    el("span", { className: "av", textContent: iniciales(n) }),
    el("span", {}, el("b", { textContent: n }), el("small", { textContent: olv ? "⚠ Falta marcar la salida" : a && a.pausa ? "En pausa desde las " + a.pausa : a && a.tarea ? TAREAS[a.tarea] + " hace " + lleva(a) : a ? "Adentro hace " + lleva(a) : "Afuera" })));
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
  return t.replace("¡Listo " + n + "! ", "").replace(/^Entraste a las /, "Entrada marcada ").replace(/^Saliste a las /, "Salida marcada ").replace(/^Quedó tu salida a las /, "Salida marcada ").replace(/^Empezaste a las /, "Empezaste ").replace(/^Terminaste a las /, "Terminaste ").replace(/[.]$/, "");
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
    : a && a.pausa ? "Estás en pausa desde las " + a.pausa + ". Poné tu PIN y tocá Vuelvo." : a && a.tarea ? TAREAS[a.tarea] + " desde las " + a.entrada + (a.que ? ": " + a.que : "") + ". Cuando termines, poné tu PIN y tocá Terminé." : a ? "Entraste a las " + a.entrada + ". Poné tu PIN y tocá Salí." : "Poné tu PIN y tocá Entré." });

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
    // Home Office / Trámites y compras: no pide ubicación, pide qué va a hacer. Al terminar, un solo botón: Terminé.
    var marcarTarea = function (tipo, texto, btn) {
      if (!pinOk()) return;
      var numero = cel.value.replace(/[^0-9]/g, "");
      if (pideCel && numero.length !== 10) { mostrar("Primero poné tu celular y tocá Guardar celular.", true); return; }
      btn.disabled = true; mostrar("Guardando…", false);
      google.script.run.withSuccessHandler(function (r) {
        if (!r.ok) { msg.hidden = true; fallo(r.texto); btn.disabled = false; return; }
        var partes = r.texto.split(". ");
        exito(tituloMarca(partes[0], n), partes.slice(1).join(". "), n);
      }).withFailureHandler(function (err) { msg.hidden = true; fallo(errTxt(err)); btn.disabled = false; }).marcar(n, pin, tipo, null, texto, pideCel ? numero : "");
    };
    var filaAf = el("div", { className: "fila-af", hidden: true }), tareaElegida = "";
    var queHago = el("input", { type: "text", id: "queHago", maxLength: 100, autocomplete: "off", enterKeyHint: "done" });
    var empezar = el("button", { type: "button", className: "solo b-in", textContent: "Empezar" });
    var cajaAf = el("div", { style: "display:grid;gap:10px", hidden: true }, el("label", { className: "hint", htmlFor: "queHago", textContent: "¿Qué vas a hacer?" }), queHago, empezar);
    empezar.onclick = function () {
      if (queHago.value.trim().length < 3) { mostrar("Escribí en pocas palabras qué vas a hacer.", true); queHago.focus(); return; }
      marcarTarea(tareaElegida, queHago.value.trim(), empezar);
    };
    queHago.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); queHago.blur(); } });
    if (!a) ["casa", "tramite"].forEach(function (t) {
      if (((estado.afuera || {})[t] || []).indexOf(n) < 0) return;
      var b = el("button", { type: "button", className: "solo b-af", textContent: TAREAS[t] });
      b.onclick = function () {
        if (tareaElegida === t && !cajaAf.hidden) { cajaAf.hidden = true; return; }
        tareaElegida = t; cajaAf.hidden = false;
        queHago.placeholder = t === "casa" ? "Ej: adelantos" : "Ej: compra en la verdulería";
        empezar.textContent = "Empezar " + (t === "casa" ? "Home Office" : "trámite o compra"); queHago.focus();
      };
      filaAf.append(b); filaAf.hidden = false;
    });
    acciones = el("div", { style: "display:grid;gap:14px" }, el("div", { className: "big" }, bin, bout), filaAf, cajaAf, bpausa, cajaAfuera, bolvEnt, cajaEnt);
    if (a && a.tarea) {
      var termine = el("button", { type: "button", className: "solo b-out", textContent: "Terminé" });
      termine.onclick = function () { marcarTarea("termine", null, termine); };
      acciones = termine;
    }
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
