/**
 * La Caleta · Avisos al celular (OneSignal).
 *
 * Programa aparte de la app de horarios, para que la app de marcar no dependa de él.
 * Cada 10 minutos mira la hoja MARCAS de "Horarios La Caleta" y le manda una notificación a la persona:
 *   - si lleva muchas horas adentro sin marcar la salida (CONFIG "Avisar salida después de (horas)", 9 si está vacío),
 *   - si tiene una pausa abierta hace rato (CONFIG "Avisar pausa después de (minutos)", 30 si está vacío),
 *   - si quedó una salida olvidada de un día anterior.
 * Y a todos cuando la semana nueva de adelantos ya está cargada en todas las pestañas (con "Mostrar adelantos" en SÍ),
 * cuando en CONFIG se pone "Mostrar adelantos" o "Mostrar retiros" en SÍ (estaba en NO),
 * o cuando se escribe un mensaje en CONFIG "Mandar aviso a todos (escribí el mensaje)".
 * Y a cada persona cuando Matías sube su comprobante de transferencia (hoja COMPROBANTES de Horarios).
 * Cada aviso sale una sola vez por turno (o por pausa).
 *
 * Instalar (una sola vez):
 *   1. Configuración del proyecto (engranaje) → Propiedades de la secuencia de comandos → Agregar:
 *      ONESIGNAL_API_KEY = la "REST API Key" de OneSignal (Settings → Keys & IDs). Nunca se pega en otro lado.
 *   2. Arriba elegir la función activarAvisosCelular → Ejecutar → dar permiso.
 * Cada persona activa los avisos en su celular con el botón "🔔 Activar avisos en este celular" de la app.
 */

const ONESIGNAL_APP = "f1b2419d-b18e-4012-b545-1a452a29bbb3";
const HORARIOS_ID = "1xzxVI1RdvovdZLKhxGl-mNRSmlAm67fOvDPQGQgweu4";
const ADELANTOS_AV = "1p9VNq6C5nrnmRZyosf9MEbMDYUmOQnypyrLVVa31oB8";   // planilla de adelantos (una pestaña por socio)
const ZONA_AV = "America/Argentina/Buenos_Aires";
const HORA_CORTE_AV = 6;            // igual que en la app: una entrada de un día anterior abierta después de las 6 es un olvido
const LINK_APP = "https://lacaleta.ycr.com.ar/app";

/** Correr una vez: deja el reloj cada 10 minutos, completa CONFIG y manda una prueba al registro. */
function activarAvisosCelular() {
  if (!claveOneSignal()) throw new Error("Falta ONESIGNAL_API_KEY en Propiedades de la secuencia de comandos.");
  const cfg = SpreadsheetApp.openById(HORARIOS_ID).getSheetByName("CONFIG");
  const v = cfg.getRange("A1:A30").getDisplayValues().map(r => r[0]);
  const poner = (txt, val) => { if (v.indexOf(txt) < 0) { const f = cfg.getLastRow() + 1; cfg.getRange(f, 1, 1, 2).setValues([[txt, val]]); v.push(txt); } };
  poner("Avisar salida después de (horas)", 9);
  poner("Avisar pausa después de (minutos)", 30);
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "avisosCelular").forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("avisosCelular").timeBased().everyMinutes(10).create();
  avisosCelular();
  return "Avisos activados: cada 10 minutos.";
}

/** Lo corre el reloj cada 10 minutos. Deja en CONFIG C10 cuándo corrió y si hubo un error, para poder revisarlo sin abrir Apps Script. */
function avisosCelular() {
  const marca = t => { try { SpreadsheetApp.openById(HORARIOS_ID).getSheetByName("CONFIG").getRange("C10").setValue("Reloj de avisos: " + Utilities.formatDate(new Date(), ZONA_AV, "dd/MM HH:mm") + " · " + t); } catch (e) {} };
  try { avisosCelularAdentro(); marca("ok"); }
  catch (e) { marca("ERROR: " + e.message); throw e; }
}
function avisosCelularAdentro() {
  const libro = SpreadsheetApp.openById(HORARIOS_ID);
  const cfg = leerConfigAv(libro.getSheetByName("CONFIG").getRange("A1:B30").getDisplayValues());
  const hoja = libro.getSheetByName("MARCAS"), ultima = hoja.getLastRow();
  if (ultima < 2) return;
  const desde = Math.max(2, ultima - 599);
  const filas = hoja.getRange(desde, 1, ultima - desde + 1, 13).getDisplayValues().map((r, i) => ({ fila: desde + i, fecha: r[0], nombre: r[1], entrada: r[2], salida: r[3], pausas: r[12] }));
  const props = PropertiesService.getScriptProperties(), ya = props.getProperties();
  const avisos = queAvisar(filas, new Date(), cfg, ya);
  avisos.forEach(a => {
    try { mandarPush(a.nombre, a.titulo, a.texto); props.setProperty(a.clave, String(Date.now())); }
    catch (e) { console.log("No salió el aviso a " + a.nombre + " (se reintenta en 10 minutos): " + e.message); }
  });
  // adelantos / retiros: cuando en CONFIG pasan de NO a SÍ, aviso a todos (una sola vez)
  try {
    const conf = libro.getSheetByName("CONFIG").getRange("A1:B30").getDisplayValues();
    const pub = cambiosPublicacion(conf, ya);
    if (pub.avisos.length) {
      const todos = libro.getSheetByName("PERSONAL").getDataRange().getDisplayValues().slice(1)
        .filter(r => String(r[0]).trim() && String(r[3]).trim().toUpperCase() !== "NO").map(r => String(r[0]).trim());
      pub.avisos.forEach(a => { try { mandarPush(todos, a.titulo, a.texto); } catch (e) { console.log("No salió el aviso de " + a.titulo + ": " + e.message); } });
    }
    Object.keys(pub.estado).forEach(k => props.setProperty(k, pub.estado[k]));
    // adelantos, automático: cuando la semana nueva ("SEMANA DEL …") ya está en todas las pestañas de la planilla de
    // adelantos y "Mostrar adelantos" está en SÍ, aviso a todos una sola vez por semana (no hace falta tocar CONFIG).
    const verAdel = conf.find(x => String(x[0]).trim().indexOf("Mostrar adelantos") === 0);
    if (verAdel && /^s/i.test(String(verAdel[1]).trim())) try {
      const sem = semanaLista(ultimasSemanas(), new Date());
      if (sem && props.getProperty("adel:semana") !== sem) {
        const yaAvisado = pub.avisos.some(x => /adelantos/.test(x.titulo));   // si recién pasó de NO a SÍ, ya salió el aviso
        if (props.getProperty("adel:semana") && !yaAvisado) {
          const todos = libro.getSheetByName("PERSONAL").getDataRange().getDisplayValues().slice(1)
            .filter(r => String(r[0]).trim() && String(r[3]).trim().toUpperCase() !== "NO").map(r => String(r[0]).trim());
          mandarPush(todos, "Ya están tus adelantos 💵", "Ya están tus adelantos de la semana. Entrá a la app, tocá tu nombre y Mis adelantos.");
        }
        props.setProperty("adel:semana", sem);   // la primera vez solo se anota la semana actual, sin avisar
      }
    } catch (e) { console.log("No se pudo revisar la semana de adelantos: " + e.message); }   // que no frene la prueba ni el aviso a todos
    // prueba: si en CONFIG "Mandar prueba de adelantos a" hay un nombre, le manda los dos avisos solo a esa persona y borra el nombre
    const fp = conf.findIndex(x => String(x[0]).trim() === "Mandar prueba de adelantos a");
    if (fp >= 0 && String(conf[fp][1]).trim()) {
      const quien = String(conf[fp][1]).trim();
      libro.getSheetByName("CONFIG").getRange(fp + 1, 2).setValue("");
      cambiosPublicacion([["Mostrar adelantos", "SÍ"], ["Mostrar retiros", "SÍ"]], { "pub:adelantos": "NO", "pub:retiros": "NO" })
        .avisos.forEach(a => mandarPush(quien, a.titulo, a.texto));
      console.log("Prueba de adelantos mandada a " + quien);
    }
    // aviso libre: si en CONFIG "Mandar aviso a todos (escribí el mensaje)" hay texto, les llega a todos los activos y se borra.
    // En la columna C queda cuándo y qué se mandó la última vez.
    const fa = conf.findIndex(x => String(x[0]).trim().indexOf("Mandar aviso a todos") === 0);
    if (fa >= 0 && String(conf[fa][1]).trim()) {
      const texto = String(conf[fa][1]).trim(), hojaCfg = libro.getSheetByName("CONFIG");
      hojaCfg.getRange(fa + 1, 2).setValue("");
      const todos = libro.getSheetByName("PERSONAL").getDataRange().getDisplayValues().slice(1)
        .filter(r => String(r[0]).trim() && String(r[3]).trim().toUpperCase() !== "NO").map(r => String(r[0]).trim());
      try {
        mandarPush(todos, "La Caleta", texto);
        hojaCfg.getRange(fa + 1, 3).setValue("Último enviado el " + Utilities.formatDate(new Date(), ZONA_AV, "dd/MM HH:mm") + ": " + texto);
      } catch (e) {
        hojaCfg.getRange(fa + 1, 2).setValue(texto);
        hojaCfg.getRange(fa + 1, 3).setValue("No salió (se reintenta en 10 minutos): " + e.message);
      }
    }
  } catch (e) { console.log("No se pudo revisar adelantos/retiros: " + e.message); }
  // comprobantes de transferencia nuevos (hoja COMPROBANTES de Horarios): un aviso a cada persona y se anota la fecha en "Avisado"
  try {
    const hc = libro.getSheetByName("COMPROBANTES");
    if (hc && hc.getLastRow() > 1) {
      const v = hc.getRange(2, 1, hc.getLastRow() - 1, 5).getDisplayValues(), porPersona = {};
      v.forEach((r, i) => { if (String(r[1]).trim() && String(r[1]).trim() !== "¿?" && !String(r[4]).trim()) (porPersona[String(r[1]).trim()] = porPersona[String(r[1]).trim()] || []).push(i + 2); });
      const cuando = Utilities.formatDate(new Date(), ZONA_AV, "dd/MM HH:mm");
      Object.keys(porPersona).forEach(n => {
        try {
          mandarPush(n, "Comprobante de transferencia 🧾", "Hola " + n.split(" ")[0] + " 👋 ya está tu comprobante de transferencia. Entrá a la app, tocá tu nombre y Mi retiro de la semana.");
          porPersona[n].forEach(f => hc.getRange(f, 5).setValue(cuando));
        } catch (e) { console.log("No salió el aviso de comprobante a " + n + " (se reintenta en 10 minutos): " + e.message); }
      });
    }
  } catch (e) { console.log("No se pudieron revisar los comprobantes: " + e.message); }
  // una vez por día, desde las 8, actualiza la pestaña AVISOS ACTIVADOS
  const hoyQ = "quien:" + fechaAv(new Date());
  if (!ya[hoyQ] && Number(Utilities.formatDate(new Date(), ZONA_AV, "H")) >= 8) {
    try { quienActivoAvisos(); Object.keys(ya).filter(k => /^quien:/.test(k)).forEach(k => props.deleteProperty(k)); props.setProperty(hoyQ, "1"); }
    catch (e) { console.log("No se pudo revisar quién activó los avisos: " + e.message); }
  }
  // limpia las marcas de "ya avisado" de turnos que ya se cerraron
  const abiertas = {}; filas.forEach(m => { if (m.nombre && !m.salida) abiertas[m.fila] = true; });
  Object.keys(ya).filter(k => /^av:/.test(k) && !abiertas[k.split(":")[1]]).forEach(k => props.deleteProperty(k));
}

/**
 * Qué avisos corresponden ahora. `ya` = avisos ya mandados ({clave: …}). Devuelve [{clave, nombre, titulo, texto}].
 * No toca nada de Google: así se puede probar sola.
 */
function queAvisar(filas, ahora, cfg, ya) {
  const out = [], hoy = fechaAv(ahora), horaAhora = Number(Utilities.formatDate(ahora, ZONA_AV, "H"));
  filas.forEach(m => {
    if (!m.nombre || m.salida || !/^\d\d:\d\d$/.test(m.entrada)) return;
    const inicio = new Date(m.fecha + "T" + m.entrada + ":00-03:00").getTime();
    const min = (ahora.getTime() - inicio) / 60000;
    const pila = (tipo, extra) => "av:" + m.fila + ":" + tipo + (extra ? ":" + extra : "");
    const nombre = m.nombre.split(" ")[0];
    const olvido = (m.fecha < hoy && horaAhora >= HORA_CORTE_AV) || min > 20 * 60;
    if (olvido) {
      const k = pila("olvido");
      if (!ya[k]) out.push({ clave: k, nombre: m.nombre, titulo: "Falta marcar la salida",
        texto: "Hola " + nombre + " 👋 el " + m.fecha.slice(8) + "/" + m.fecha.slice(5, 7) + " entraste a las " + m.entrada + " y no marcaste la salida. Entrá a la app y cargá a qué hora saliste." });
      return;
    }
    const ab = /(\d\d:\d\d)-\s*$/.exec(String(m.pausas || ""));
    if (ab) {
      const desdePausa = minutosEntre(ab[1], Utilities.formatDate(ahora, ZONA_AV, "HH:mm"));
      const k = pila("pausa", ab[1].replace(":", ""));
      if (desdePausa >= cfg.pausaMin && !ya[k]) out.push({ clave: k, nombre: m.nombre, titulo: "Pausa abierta",
        texto: "Hola " + nombre + " 👋 tenés una pausa abierta desde las " + ab[1] + ". Cuando vuelvas, tocá Vuelvo de la pausa en la app." });
    }
    const k = pila("largo");
    if (min >= cfg.salidaHoras * 60 && !ya[k]) out.push({ clave: k, nombre: m.nombre, titulo: "¿Marcaste la salida?",
      texto: "Hola " + nombre + " 👋 llevás " + Math.floor(min / 60) + " h adentro desde las " + m.entrada + ". Si ya te fuiste, marcá la salida en la app." });
  });
  return out;
}

function leerConfigAv(v) {
  const buscar = (txt, def) => { const r = v.find(x => String(x[0]).trim() === txt); const n = r ? Number(String(r[1]).replace(",", ".")) : NaN; return n > 0 ? n : def; };
  return { salidaHoras: buscar("Avisar salida después de (horas)", 9), pausaMin: buscar("Avisar pausa después de (minutos)", 30) };
}

/** El mismo código que arma la app con el botón "Activar avisos": "lc-" + nombre sin tildes. */
function idAvisos(n) {
  const A = "áàäâéèëêíìïîóòöôúùüûñ", B = "aaaaeeeeiiiioooouuuun", t = String(n).toLowerCase();
  let out = "";
  for (let i = 0; i < t.length; i++) { const k = A.indexOf(t[i]); out += k >= 0 ? B[k] : t[i]; }
  return "lc-" + out.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** `nombre` puede ser una persona o una lista de personas. */
function mandarPush(nombre, titulo, texto) {
  const key = claveOneSignal();
  if (!key) throw new Error("Falta ONESIGNAL_API_KEY.");
  const pedido = {
    method: "post", contentType: "application/json", muteHttpExceptions: true,
    headers: { Authorization: "Key " + key },
    payload: JSON.stringify({ app_id: ONESIGNAL_APP, target_channel: "push", include_aliases: { external_id: [].concat(nombre).map(idAvisos) },
      headings: { en: titulo, es: titulo }, contents: { en: texto, es: texto }, url: LINK_APP }),
  };
  // A veces Google no llega a api.onesignal.com ("Dirección no disponible"): se prueba la dirección clásica de OneSignal.
  const direcciones = ["https://api.onesignal.com/notifications", "https://onesignal.com/api/v1/notifications"];
  let r = null, ultimoError = null;
  for (const url of direcciones) {
    try { r = UrlFetchApp.fetch(url, pedido); break; } catch (e) { ultimoError = e; }
  }
  if (!r) throw ultimoError;
  if (r.getResponseCode() >= 300) throw new Error("OneSignal respondió " + r.getResponseCode() + ": " + r.getContentText().slice(0, 200));
  return r.getContentText();
}

/** La REST API Key de OneSignal, guardada en Propiedades de la secuencia de comandos (ONESIGNAL_API_KEY). */
function claveOneSignal() {
  const p = PropertiesService.getScriptProperties();
  return p.getProperty("ONESIGNAL_API_KEY") || p.getProperty("ONESIGNAL_KEY") || "";
}

function fechaAv(d) { return Utilities.formatDate(d, ZONA_AV, "yyyy-MM-dd"); }
function minutosEntre(a, b) {
  const m = s => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  let x = m(b) - m(a); if (x < 0) x += 1440; return x;
}

/**
 * Le pregunta a OneSignal, persona por persona del PERSONAL (las activas), si tiene los avisos activados en algún celular,
 * y lo escribe en la pestaña "AVISOS ACTIVADOS" de Horarios (primero los que faltan).
 * Se actualiza sola una vez por día (desde las 8); para verlo en el momento, ejecutar esta función.
 */
function quienActivoAvisos() {
  const libro = SpreadsheetApp.openById(HORARIOS_ID);
  const per = libro.getSheetByName("PERSONAL").getDataRange().getDisplayValues().slice(1)
    .filter(r => String(r[0]).trim() && String(r[3]).trim().toUpperCase() !== "NO").map(r => String(r[0]).trim());
  const key = claveOneSignal();
  if (!key) throw new Error("Falta ONESIGNAL_API_KEY.");
  const filas = per.map(n => {
    const url = "https://api.onesignal.com/apps/" + ONESIGNAL_APP + "/users/by/external_id/" + encodeURIComponent(idAvisos(n));
    let celus = 0, nota = "";
    try {
      const r = UrlFetchApp.fetch(url, { headers: { Authorization: "Key " + key }, muteHttpExceptions: true });
      if (r.getResponseCode() === 200) celus = celusActivos(JSON.parse(r.getContentText()));
      else if (r.getResponseCode() !== 404) nota = "OneSignal respondió " + r.getResponseCode();
    } catch (e) { nota = "No se pudo consultar: " + e.message; }
    return [n, nota ? "?" : celus ? "SÍ" : "NO", celus || "", nota];
  }).sort((a, b) => (a[1] === "NO" ? 0 : 1) - (b[1] === "NO" ? 0 : 1) || a[0].localeCompare(b[0]));
  let hoja = libro.getSheetByName("AVISOS ACTIVADOS");
  if (!hoja) hoja = libro.insertSheet("AVISOS ACTIVADOS");
  hoja.clear();
  hoja.getRange(1, 1, 1, 4).setValues([["Nombre", "Avisos activados", "Celulares", "Revisado el " + Utilities.formatDate(new Date(), ZONA_AV, "dd/MM HH:mm")]]).setFontWeight("bold");
  if (filas.length) hoja.getRange(2, 1, filas.length, 4).setValues(filas);
  filas.forEach((f, i) => hoja.getRange(i + 2, 2).setBackground(f[1] === "SÍ" ? "#d9ead3" : f[1] === "NO" ? "#f4c7c3" : "#fff2cc"));
  hoja.autoResizeColumns(1, 4);
  const faltan = filas.filter(f => f[1] === "NO").length;
  return faltan + " de " + filas.length + " todavía no activaron los avisos.";
}

/**
 * Mira en CONFIG "Mostrar adelantos" y "Mostrar retiros". Si alguno pasó de NO a SÍ desde la última vez, devuelve el aviso para todos.
 * La primera vez solo guarda cómo están (no avisa). Devuelve { avisos: [{titulo, texto}], estado: {clave: "SI"|"NO"} }.
 */
function cambiosPublicacion(conf, ya) {
  const QUE = [
    { clave: "pub:adelantos", dato: "Mostrar adelantos", titulo: "Ya están tus adelantos 💵", texto: "Ya están tus adelantos de la semana. Entrá a la app, tocá tu nombre y Mis adelantos." },
    { clave: "pub:retiros", dato: "Mostrar retiros", titulo: "Ya está tu retiro 💰", texto: "Ya está tu retiro de la semana. Entrá a la app, tocá tu nombre y Mi retiro de la semana." },
  ];
  const out = { avisos: [], estado: {} };
  QUE.forEach(q => {
    const r = conf.find(x => String(x[0]).trim().indexOf(q.dato) === 0);
    if (!r) return;
    const ahora = /^s/i.test(String(r[1]).trim()) ? "SI" : "NO";
    if (ya[q.clave] === "NO" && ahora === "SI") out.avisos.push({ titulo: q.titulo, texto: q.texto });
    if (ya[q.clave] !== ahora) out.estado[q.clave] = ahora;
  });
  return out;
}

/** La última "SEMANA DEL …" de cada pestaña de la planilla de adelantos (últimas 150 filas, columna A). */
function ultimasSemanas() {
  return SpreadsheetApp.openById(ADELANTOS_AV).getSheets().map(h => {
    const ult = h.getLastRow(); if (ult < 1) return "";
    const desde = Math.max(1, ult - 149), v = h.getRange(desde, 1, ult - desde + 1, 1).getDisplayValues();
    for (let i = v.length - 1; i >= 0; i--) { const t = String(v[i][0]).trim().replace(/\s+/g, " ").toUpperCase(); if (/^SEMANA DEL/.test(t)) return t; }
    return "";
  });
}
/**
 * Devuelve la semana nueva si ya está cargada en todas las pestañas que venían al día, o "" si todavía no.
 * Las pestañas viejas (de alguien que ya no está) no frenan: solo cuentan las que tenían la semana anterior.
 */
function semanaLista(etiquetas, hoy) {
  const fecha = t => { const m = /SEMANA DEL (\d{1,2})\/(\d{1,2})/.exec(t); if (!m) return null;
    let d = new Date(hoy.getFullYear(), Number(m[2]) - 1, Number(m[1])); if (d - hoy > 30 * 86400000) d = new Date(hoy.getFullYear() - 1, Number(m[2]) - 1, Number(m[1])); return d; };
  const distintas = etiquetas.filter(t => fecha(t)).filter((t, i, l) => l.indexOf(t) === i).sort((a, b) => fecha(b) - fecha(a));
  if (!distintas.length) return "";
  const nueva = distintas[0], anterior = distintas[1] || "";
  // si todavía hay pestañas con la semana inmediatamente anterior (hasta 10 días antes), se está cargando
  if (anterior && fecha(nueva) - fecha(anterior) <= 10 * 86400000) return "";
  return nueva;
}

/** Cuántos celulares con avisos prendidos tiene una persona, según la respuesta de OneSignal. */
function celusActivos(usuario) {
  return ((usuario && usuario.subscriptions) || []).filter(s => /Push$/.test(String(s.type || "")) && s.enabled !== false).length;
}

/** Para probar a mano: manda un aviso de prueba a una persona (cambiar el nombre y ejecutar). */
function probarAviso() { console.log(mandarPush("Matías", "Prueba de La Caleta", "Si ves esto, los avisos andan 👍")); }

/** Para probar a mano: le manda a Matías los avisos de adelantos y de retiro, tal cual les van a llegar a todos. */
function probarAvisoAdelantos() {
  cambiosPublicacion([["Mostrar adelantos", "SÍ"], ["Mostrar retiros", "SÍ"]], { "pub:adelantos": "NO", "pub:retiros": "NO" })
    .avisos.forEach(a => console.log(mandarPush("Matías", a.titulo, a.texto)));
}
