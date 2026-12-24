// Pruebas que corre GitHub ANTES de publicar las apps. Si alguna falla, no se publica nada.
// Se corre con: node deploy/probar.js
const fs = require("fs");
const path = require("path");
const raiz = path.join(__dirname, "..");
let fallas = 0, ok = 0;
function prueba(nombre, fn) {
  try { fn(); ok++; console.log("  ✔ " + nombre); }
  catch (e) { fallas++; console.log("  ✘ " + nombre + "\n      " + (e && e.message || e)); }
}
function igual(a, b, txt) { if (a !== b) throw new Error((txt || "") + " esperaba " + JSON.stringify(b) + " y dio " + JSON.stringify(a)); }
function si(c, txt) { if (!c) throw new Error(txt || "no se cumple"); }

// Servicios de Google simulados (lo justo para cargar el programa)
const Utilities = {
  formatDate(d, z, f) {
    const x = new Date(d.getTime() - 3 * 3600000).toISOString(); // hora de Argentina
    const m = { yyyy: x.slice(0, 4), MM: x.slice(5, 7), dd: x.slice(8, 10), HH: x.slice(11, 13), mm: x.slice(14, 16) };
    if (f === "H") return String(Number(m.HH));
    if (f === "u") { const dw = new Date(d.getTime() - 3 * 3600000).getUTCDay(); return String(dw === 0 ? 7 : dw); }
    return f.replace("yyyy", m.yyyy).replace("MM", m.MM).replace("dd", m.dd).replace("HH", m.HH).replace("mm", m.mm);
  },
  base64Encode: s => Buffer.from(String(s)).toString("base64"),
  getUuid: () => "00000000-0000-0000-0000-000000000000",
};
const LockService = { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) };
function cargar(archivo, extra) {
  const src = fs.readFileSync(path.join(raiz, archivo), "utf8");
  return new Function("Utilities", "LockService", src + "\n;" + (extra || "") + "\nreturn this;").call({}, Utilities, LockService);
}

console.log("Horarios");
let H;
prueba("el programa no tiene errores de escritura", () => { new Function(fs.readFileSync(path.join(raiz, "apps/horarios-google/Codigo.gs"), "utf8")); });
prueba("se puede cargar", () => {
  const src = fs.readFileSync(path.join(raiz, "apps/horarios-google/Codigo.gs"), "utf8");
  H = new Function("Utilities", "LockService", src + "\nreturn { horaMal, minutosAntes, MIN_AFUERA_BLOQUEO, MIN_AFUERA_AVISO, duracion: typeof duracion === 'function' ? duracion : null, pausaAbierta, minutosPausa, cerrarPausaAlSalir, FORMULA_HORAS, socioDelArchivo, entradaManual };")(Utilities, LockService);
});
prueba("cartel verde: la hora sale entera, con o sin punto final", () => {
  // Se prueba la pantalla tal como la recibe el celular (PANTALLA ya armada), no el archivo suelto.
  const src = fs.readFileSync(path.join(raiz, "apps/horarios-google/Codigo.gs"), "utf8");
  const pantalla = new Function(src.slice(src.indexOf("const PANTALLA = `")) + "\nreturn PANTALLA;")();
  const titulo = new Function(pantalla.match(/function tituloMarca[^]*?\n}/)[0] + "\nreturn tituloMarca;")();
  igual(titulo("¡Listo Ana! Entraste a las 14:05", "Ana"), "Entrada marcada 14:05");
  igual(titulo("¡Listo Ana! Entraste a las 14:05.", "Ana"), "Entrada marcada 14:05");
  igual(titulo("¡Listo Ana! Saliste a las 18:30", "Ana"), "Salida marcada 18:30");
});
prueba("hora corregida a mano sin el cero (9:33): Mis horas suma igual", () => {
  const src = fs.readFileSync(path.join(raiz, "apps/horarios-google/Codigo.gs"), "utf8");
  const filas = [["2026-12-23", "Ana", "17:12", "02:17", "", "", "", "", "", "", "", "7", "18:49-18:56"], ["2026-12-24", "Ana", "9:33", "10:14", "", "", "", "", "", "", "", "", ""]];
  const hoja = { getLastRow: () => 3, getRange: () => ({ getDisplayValues: () => filas }) };
  const f = new Function("Utilities", "LockService", "HOJA", src + "\nlibro = () => ({ getSheetByName: () => HOJA }); return { leerMarcas, horasSemana };")(Utilities, LockService, hoja);
  const m = f.leerMarcas(); igual(m[1].entrada, "09:33");
  igual(Math.round(f.horasSemana({ nombre: "Ana" }, new Date("2026-12-19T12:00:00-03:00"), m).total * 60), 538 + 41);
});
prueba("entrada a mano: de hoy, de ayer si cruzó la medianoche, nunca de hace más de 14 h", () => {
  const ahora = new Date("2026-12-19T18:00:00-03:00");
  const a = H.entradaManual("17:00", ahora); igual(a.fecha, "2026-12-19"); igual(a.hora, "17:00");
  const b = H.entradaManual("23:30", new Date("2026-12-20T01:00:00-03:00")); igual(b.fecha, "2026-12-19", "turno que cruzó la medianoche");
  si(H.entradaManual("19:00", ahora).fecha === "2026-12-18" ? false : true, "una hora que todavía no pasó no es de hoy");
  si(H.entradaManual("03:00", ahora).error, "más de 14 h: error");
  si(H.entradaManual("1700", ahora).error, "formato malo: error");
});
prueba("Home Office y trámites: empieza, termina, y solo para los de la lista", () => {
  const src = fs.readFileSync(path.join(raiz, "apps/horarios-google/Codigo.gs"), "utf8"), filas = [];
  const cel = (f, c, v) => { while (filas.length < f - 1) filas.push(Array(13).fill("")); filas[f - 2][c - 1] = String(v).replace(/^'/, ""); };
  const rango = (f, c) => ({ setValue(v) { cel(f, c, v); return this; }, setValues(v) { v.forEach((r, i) => r.forEach((x, j) => cel(f + i, c + j, x))); return this; }, setFormulaR1C1() { return this; }, setBackground() { return this; }, getDisplayValues: () => filas });
  const hoja = { getLastRow: () => filas.length + 1, getRange: rango };
  const f = new Function("Utilities", "LockService", "HOJA", src + "\nlibro = () => ({ getSheetByName: () => HOJA }); olvidarEstado = () => {}; donde = () => ({ texto: 'sin dato', coord: '' }); validar = n => ({ nombre: n, cel: '1' }); leerPersonal = () => [{ nombre: 'Raquel', activo: true, pin: '1', cel: '1' }]; return { marcar, calcularEstado, tareaDe };")(Utilities, LockService, hoja);
  si(!f.marcar("Silvia", "1", "casa", null, "adelantos").ok, "Silvia no tiene Home Office");
  igual(f.calcularEstado().afuera.tramite.join(), "Raquel", "Trámites y compras: todos los activos"); igual(f.calcularEstado().afuera.casa.join(), "Matías,Belén,Romina");
  si(!f.marcar("Raquel", "1", "casa", null, "adelantos").ok, "Raquel no tiene Home Office");
  si(!f.marcar("Raquel", "1", "tramite", null, " ").ok, "falta qué va a hacer");
  igual(filas.length, 0);
  si(f.marcar("Raquel", "1", "tramite", null, "compra en la verdulería").ok);
  igual(filas[0][5], "trámite: compra en la verdulería");
  const e = f.calcularEstado(); igual(e.abiertos.Raquel.tarea, "tramite"); igual(e.abiertos.Raquel.que, "compra en la verdulería");
  si(!f.marcar("Raquel", "1", "casa", null, "x").ok); si(!f.marcar("Raquel", "1", "tramite", null, "otra cosa").ok, "ya hay una abierta");
  si(f.marcar("Raquel", "1", "termine", null, null).ok); si(/^\d\d:\d\d$/.test(filas[0][3])); igual(filas[0][5], "trámite: compra en la verdulería");
  si(!f.marcar("Raquel", "1", "termine", null, null).ok, "ya no hay nada abierto");
  si(f.marcar("Matías", "1", "casa", null, "adelantos").ok); si(f.marcar("Matías", "1", "out", null, null).ok, "pantalla vieja: Salí también la cierra"); igual(filas[1][5], "home office: adelantos");
  filas.push(["2026-12-24", "Ana", "09:00", "", "", "app"].concat(Array(7).fill("")));
  si(!f.marcar("Ana", "1", "termine", null, null).ok, "Terminé no cierra un turno del club");
  si(f.marcar("Silvia", "1", "tramite", null, "comprar pan").ok, "Trámites y compras es para todos");
  igual(f.tareaDe("app").tipo, ""); igual(f.tareaDe("trámite: banco · olvido: salida cargada").que, "banco");
});
prueba("comprobantes: de quién es cada archivo por el nombre", () => {
  const N = ["Alejandra", "Ana Julia", "Julia", "Luis", "Matías", "Mónica", "Luna"];
  igual(H.socioDelArchivo("ALEJANDRA 05-12.pdf", N), "Alejandra");
  igual(H.socioDelArchivo("Ana Julia transferencia.jpg", N), "Ana Julia");
  igual(H.socioDelArchivo("julia_05-12.pdf", N), "Julia");
  igual(H.socioDelArchivo("Comprobante Matias.pdf", N), "Matías");
  igual(H.socioDelArchivo("LUISA.pdf", N), "", "no confunde Luisa con Luis");
  igual(H.socioDelArchivo("MONICA y LUNA.pdf", N), "", "dos personas: no se sabe");
  const O = { MATI: "Matías", BRIAN: "Braian", ANA: "Ana Julia" };
  igual(H.socioDelArchivo("MATI.pdf", N, O), "Matías");
  igual(H.socioDelArchivo("ANA.pdf", N, O), "Ana Julia");
  igual(H.socioDelArchivo("ANA JULIA.pdf", N, O), "Ana Julia");
  igual(H.socioDelArchivo("JULIA.pdf", N, O), "Julia");
});
if (H) {
  const ahora = h => new Date(h + ":00-03:00");
  const entrada = (f, e) => ({ fecha: f, entrada: e });
  prueba("salida a una hora que ya pasó: vale", () => igual(H.horaMal(entrada("2026-11-15", "09:00"), "17:00", ahora("2026-11-15T18:30")), ""));
  prueba("salida a una hora que todavía no pasó: no vale", () => si(/todavía no pasó/.test(H.horaMal(entrada("2026-11-15", "09:00"), "19:00", ahora("2026-11-15T18:30")))));
  prueba("salida antes de la entrada: no vale", () => si(H.horaMal(entrada("2026-11-15", "09:00"), "08:00", ahora("2026-11-15T18:30")) !== ""));
  prueba("turno de noche (entra 17, sale 01): vale", () => igual(H.horaMal(entrada("2026-11-15", "17:00"), "01:00", ahora("2026-11-16T02:00")), ""));
  prueba("salida olvidada del día anterior: vale", () => igual(H.horaMal(entrada("2026-11-14", "09:00"), "16:00", ahora("2026-11-15T10:00")), ""));
  prueba("hora mal escrita: no vale", () => { si(H.horaMal(entrada("2026-11-15", "09:00"), "25:00", ahora("2026-11-15T18:30")) !== ""); si(H.horaMal(entrada("2026-11-15", "09:00"), "1600", ahora("2026-11-15T18:30")) !== ""); });
  prueba("afuera del club: los márgenes son 15 y 30 minutos", () => { igual(H.MIN_AFUERA_BLOQUEO, 15); igual(H.MIN_AFUERA_AVISO, 30); });
  prueba("afuera: salida 30 min antes de ahora = 30", () => igual(H.minutosAntes(entrada("2026-11-15", "17:00"), "23:00", ahora("2026-11-15T23:30")), 30));
  prueba("afuera: salida 10 min antes (se bloquea)", () => si(H.minutosAntes(entrada("2026-11-15", "17:00"), "23:20", ahora("2026-11-15T23:30")) < 15));
  prueba("afuera: salida 20 min antes (pasa con mail)", () => { const m = H.minutosAntes(entrada("2026-11-15", "17:00"), "23:10", ahora("2026-11-15T23:30")); si(m >= 15 && m < 30); });
  prueba("afuera: turno de noche, salida 00:30 marcada a la 01:00 = 30", () => igual(H.minutosAntes(entrada("2026-11-15", "17:00"), "00:30", ahora("2026-11-16T01:00")), 30));
  prueba("pausa: ve la pausa abierta", () => { igual(H.pausaAbierta("18:10-"), "18:10"); igual(H.pausaAbierta("18:10-18:25, 20:00-"), "20:00"); igual(H.pausaAbierta("18:10-18:25"), ""); igual(H.pausaAbierta(""), ""); });
  prueba("pausa: suma los minutos de las pausas cerradas", () => { igual(H.minutosPausa("18:10-18:25, 20:00-20:05"), 20); igual(H.minutosPausa("18:10-18:25, 20:00-"), 15); igual(H.minutosPausa("23:50-00:10*"), 20); igual(H.minutosPausa(""), 0); });
  prueba("pausa: las horas del turno restan la pausa (columna L)", () => si(/-N\(R\[0\]C\[7\]\)\/60/.test(H.FORMULA_HORAS)));
  const hojaFalsa = () => { const celdas = {}; const r = (f, c) => ({ setValue(v) { celdas[f + "," + c] = v; return this; }, setValues(v) { return this; }, setFontWeight() { return this; },
    setBackground(b) { celdas[f + "," + c + ",fondo"] = b; return this; }, setFormulaR1C1(x) { celdas[f + "," + c + ",formula"] = x; return this; }, getDisplayValue() { return "Pausa (min)"; } });
    return { celdas, getRange(a, b) { return typeof a === "string" ? r(a, 0) : r(a, b); } }; };
  prueba("pausa abierta al salir: se cierra a la hora de salida y queda en amarillo", () => {
    const h = hojaFalsa(); H.cerrarPausaAlSalir(h, { fila: 5, entrada: "17:00", pausas: "20:00-" }, "23:00");
    igual(h.celdas["5,13"], "20:00-23:00*"); igual(h.celdas["5,12"], 180); igual(h.celdas["5,13,fondo"], "#fff2cc"); });
  prueba("pausa abierta y salida olvidada anterior a la pausa: la pausa queda en 0", () => {
    const h = hojaFalsa(); H.cerrarPausaAlSalir(h, { fila: 5, entrada: "17:00", pausas: "20:00-" }, "19:00");
    igual(h.celdas["5,13"], "20:00-20:00*"); igual(h.celdas["5,12"], ""); });
  prueba("sin pausa abierta, al salir no se toca nada", () => { const h = hojaFalsa(); H.cerrarPausaAlSalir(h, { fila: 5, entrada: "17:00", pausas: "18:00-18:10" }, "23:00"); igual(Object.keys(h.celdas).length, 0); });
  prueba("la pantalla de horarios no tiene errores de escritura", () => {
    const s = fs.readFileSync(path.join(raiz, "apps/horarios-google/Index.html"), "utf8"), re = /<script>([\s\S]*?)<\/script>/g; let m, n = 0;
    while ((m = re.exec(s))) { new Function(m[1]); n++; }
    si(n > 0); si(fs.readFileSync(path.join(raiz, "apps/horarios-google/Codigo.gs"), "utf8").indexOf(s.trim()) > 0, "la copia de la pantalla en Codigo.gs no es igual a Index.html");
  });
}

console.log("Avisos al celular");
let AV;
prueba("el programa no tiene errores de escritura", () => {
  AV = new Function("Utilities", fs.readFileSync(path.join(raiz, "apps/avisos/Codigo.gs"), "utf8") + ";return {queAvisar, idAvisos, leerConfigAv, celusActivos, cambiosPublicacion, semanaLista};")(Utilities);
});
if (AV) {
  const cfg = { salidaHoras: 9, pausaMin: 30 }, t = h => new Date(h + ":00-03:00");
  const fila = (o) => Object.assign({ fila: 10, fecha: "2026-12-02", nombre: "Romina", entrada: "09:00", salida: "", pausas: "" }, o);
  prueba("el código de cada persona es igual en la app y en los avisos", () => {
    const s = fs.readFileSync(path.join(raiz, "apps/horarios-google/Index.html"), "utf8");
    const f = new Function(s.match(/function idAvisos\(n\) \{[\s\S]*?\n\}/)[0] + ";return idAvisos;")();
    ["Matías", "Ana Julia", "Belén", "Mónica", "Yasmila"].forEach(n => igual(f(n), AV.idAvisos(n), n));
    igual(AV.idAvisos("Ana Julia"), "lc-ana-julia"); igual(AV.idAvisos("Matías"), "lc-matias");
  });
  prueba("quién activó: cuenta solo los celulares con avisos prendidos", () => {
    igual(AV.celusActivos({ subscriptions: [{ type: "ChromePush", enabled: true }, { type: "Email", enabled: true }, { type: "SafariPush", enabled: false }] }), 1);
    igual(AV.celusActivos({}), 0);
  });
  prueba("adelantos/retiros: avisa solo al pasar de NO a SÍ, y la primera vez no", () => {
    const conf = (a, r) => [["Mostrar adelantos (SÍ/NO)", a], ["Mostrar retiros (SÍ/NO)", r]];
    let x = AV.cambiosPublicacion(conf("SÍ", "si"), {}); igual(x.avisos.length, 0); igual(x.estado["pub:adelantos"], "SI");
    x = AV.cambiosPublicacion(conf("SÍ", "NO"), { "pub:adelantos": "NO", "pub:retiros": "SI" }); igual(x.avisos.length, 1); si(/adelantos/.test(x.avisos[0].titulo));
    x = AV.cambiosPublicacion(conf("SÍ", "si"), { "pub:adelantos": "SI", "pub:retiros": "NO" }); igual(x.avisos.length, 1); si(/retiro/.test(x.avisos[0].titulo));
    x = AV.cambiosPublicacion(conf("SÍ", "si"), { "pub:adelantos": "SI", "pub:retiros": "SI" }); igual(x.avisos.length, 0); igual(Object.keys(x.estado).length, 0);
  });
  prueba("adelantos: avisa recién cuando la semana nueva está en todas las pestañas", () => {
    const hoy = new Date(2026, 11, 10), V = "SEMANA DEL 26/11 AL 03/12", N = "SEMANA DEL 03/12 AL 10/12", VIEJA = "SEMANA DEL 01/10 AL 08/10";
    igual(AV.semanaLista([V, V, V], hoy), V);
    igual(AV.semanaLista([N, V, N], hoy), "", "a medio cargar");
    igual(AV.semanaLista([N, N, N, VIEJA, ""], hoy), N, "una pestaña vieja no frena");
    igual(AV.semanaLista(["", ""], hoy), "");
    igual(AV.semanaLista(["SEMANA DEL 31/12 AL 07/01", "SEMANA DEL 31/12 AL 07/01"], new Date(2027, 0, 3)), "SEMANA DEL 31/12 AL 07/01", "cambio de año");
  });
  prueba("8 h adentro: no avisa", () => igual(AV.queAvisar([fila()], t("2026-12-02T17:00"), cfg, {}).length, 0));
  prueba("9 h adentro: avisa una vez que marque la salida", () => {
    const a = AV.queAvisar([fila()], t("2026-12-02T18:05"), cfg, {}); igual(a.length, 1); igual(a[0].clave, "av:10:largo"); si(/9 h adentro/.test(a[0].texto));
    igual(AV.queAvisar([fila()], t("2026-12-02T18:30"), cfg, { "av:10:largo": "1" }).length, 0, "no repite");
  });
  prueba("turno cerrado: no avisa nada", () => igual(AV.queAvisar([fila({ salida: "16:00" })], t("2026-12-02T20:00"), cfg, {}).length, 0));
  prueba("pausa abierta hace 20 min: no avisa; hace 35: avisa", () => {
    igual(AV.queAvisar([fila({ pausas: "11:40-" })], t("2026-12-02T12:00"), cfg, {}).length, 0);
    const a = AV.queAvisar([fila({ pausas: "11:40-" })], t("2026-12-02T12:15"), cfg, {}); igual(a.length, 1); igual(a[0].clave, "av:10:pausa:1140");
  });
  prueba("pausa cerrada: no avisa", () => igual(AV.queAvisar([fila({ pausas: "11:40-11:50" })], t("2026-12-02T13:00"), cfg, {}).length, 0));
  prueba("salida olvidada de ayer: avisa olvido (y nada más)", () => {
    const a = AV.queAvisar([fila({ fecha: "2026-12-01" })], t("2026-12-02T10:00"), cfg, {}); igual(a.length, 1); igual(a[0].clave, "av:10:olvido");
  });
  prueba("turno de noche (entra 17, son las 01): no es olvido ni lleva 9 h", () => igual(AV.queAvisar([fila({ entrada: "17:00" })], t("2026-12-03T01:00"), cfg, {}).length, 0));
  prueba("lee CONFIG y usa 9 h / 30 min si está vacío", () => {
    const c = AV.leerConfigAv([["Avisar salida después de (horas)", "10"], ["Avisar pausa después de (minutos)", ""]]); igual(c.salidaHoras, 10); igual(c.pausaMin, 30);
  });
}

console.log("Proporcionales (botón Nueva semana)");
let P;
prueba("el programa no tiene errores de escritura", () => { P = new Function(fs.readFileSync(path.join(raiz, "apps/proporcionales/Codigo.gs"), "utf8") + ";return {leerHoras, leerDetalle, nombreHoras, nombreDetalle, sabadoDe};")(); });
if (P) {
  const d = (y, m, dd) => new Date(y, m - 1, dd), f = x => x && (x.getFullYear() + "-" + (x.getMonth() + 1) + "-" + x.getDate());
  prueba("lee los nombres de Belén", () => { igual(f(P.leerHoras("7 al 13-11-26").inicio), "2026-11-7"); igual(f(P.leerHoras("31-10 AL 6-11-26").inicio), "2026-10-31"); igual(P.leerHoras("EXTRA FER. 9.11.26"), null); });
  prueba("arma los nombres como ella", () => { igual(P.nombreHoras(d(2026, 11, 21)), "21 al 27-11-26"); igual(P.nombreHoras(d(2026, 11, 28)), "28-11 al 4-12-26"); igual(P.nombreDetalle(d(2026, 11, 28)), "detalle 28-11"); });
  prueba("la semana va de sábado a viernes", () => { igual(f(P.sabadoDe(d(2026, 11, 17))), "2026-11-14"); igual(f(P.sabadoDe(d(2026, 11, 21))), "2026-11-21"); igual(f(P.sabadoDe(d(2026, 11, 20))), "2026-11-14"); });
  prueba("detalle de enero queda en el año que viene", () => igual(f(P.leerDetalle("detalle 2-1", d(2026, 12, 28))), "2027-1-2"));
}

console.log("Cuentas");
prueba("el programa no tiene errores de escritura", () => { new Function(fs.readFileSync(path.join(raiz, "apps/cuentas/Codigo.gs"), "utf8")); });
prueba("la pantalla no tiene errores de escritura", () => {
  const s = fs.readFileSync(path.join(raiz, "apps/cuentas/Pantalla.html"), "utf8"), re = /<script>([\s\S]*?)<\/script>/g; let m, n = 0;
  while ((m = re.exec(s))) { new Function(m[1]); n++; }
  si(n > 0, "no encontré el programa de la pantalla");
});

// Planilla y ARCA simuladas
function armarCuentas(planilla, arca) {
  const enviados = [];
  const src = fs.readFileSync(path.join(raiz, "apps/cuentas/Codigo.gs"), "utf8");
  const C = new Function("Utilities", "LockService", "PLANILLA", "ARCA", "ENVIADOS", "var CacheService;" + src + `
    ;hoja = function (n) { const t = PLANILLA[n] = PLANILLA[n] || [["encabezado"]]; return { appendRow: r => t.push(r), getLastRow: () => t.length, getDataRange: () => ({ getValues: () => t.map(r => r.slice()) }),
      getRange: (f, c, nf, nc) => ({ setValue: v => { t[f - 1][c - 1] = v; }, setValues: vs => { vs[0].forEach((v, k) => { t[f - 1][c - 1 + k] = v; }); } }) }; };
    filas = function (n) { return (PLANILLA[n] || [["encabezado"]]).slice(1); };
    quien = function () { return { nombre: "Prueba", rol: "admin" }; };
    facturaPdf = function () { return "https://drive.google.com/file/d/prueba/view"; };
    wsfe = function (metodo, cuerpo) { ENVIADOS.push([metodo, cuerpo]); return ARCA(metodo, cuerpo); };
    CacheService = { getScriptCache: () => ({ put() {}, get() { return null; } }) };
    return { facturar, notaCredito, recuperarFaltantes, revisarConArca, fechaArca, entrar, esSinRecargo, cuentaExcluida, guardarRecargo, datos, cargarRecargos, arrastrarEstado, PLANILLA };`)(Utilities, LockService, planilla, arca, enviados);
  C.enviados = enviados;
  return C;
}
const tag = (t, v) => "<" + t + ">" + v + "</" + t + ">";
function arcaFalsa(ultimos, consultas) {
  return function (metodo, cuerpo) {
    const tipo = Number((cuerpo.match(/<ar:CbteTipo>(\d+)</) || [])[1]);
    if (metodo === "FECompUltimoAutorizado") return tag("CbteNro", ultimos[tipo] || 0);
    if (metodo === "FECompConsultar") { const n = Number(cuerpo.match(/<ar:CbteNro>(\d+)</)[1]); const c = (consultas || {})[tipo + "-" + n]; return c ? tag("ResultGet", c) : ""; }
    if (metodo === "FECAESolicitar") return tag("FECAEDetResponse", tag("Resultado", "A") + tag("CAE", "12345678901234") + tag("CAEFchVto", "20261130"));
    throw new Error("método inesperado " + metodo);
  };
}
const filaFactura = (tipo, nro, total, doc, cond, fecha) => [fecha || "11/11/2026 19:28", "Matías", "Factura " + tipo, 5, nro, "", "Cliente prueba", doc, cond, +(total / 1.21).toFixed(2), +(total - total / 1.21).toFixed(2), total, "86452255057513", "21/11/2026", "Servicio gastronómico", "", ""];

prueba("factura B: el IVA y el neto suman el total", () => {
  const C = armarCuentas({ FACTURAS: [["enc"]], CUIT: [["enc"]], REGISTRO: [["enc"]] }, arcaFalsa({ 6: 3 }));
  const r = C.facturar("t", { tipo: "B", total: 118100, docTipo: "99", detalle: "cena" });
  igual(r.numero, "00005-00000004");
  igual(Math.round((r.neto + r.iva) * 100), 11810000, "neto + IVA");
});
prueba("factura A: pide CUIT válido", () => {
  const C = armarCuentas({ FACTURAS: [["enc"]], CUIT: [["enc"]], REGISTRO: [["enc"]] }, arcaFalsa({ 1: 0 }));
  let error = ""; try { C.facturar("t", { tipo: "A", total: 1000, cond: "1", docNro: "123" }); } catch (e) { error = e.message; }
  si(/CUIT no es válido/.test(error), "dejó pasar un CUIT malo");
});
prueba("recupera una factura que ARCA aprobó pero no quedó anotada", () => {
  const consulta = tag("DocTipo", "99") + tag("DocNro", "0") + tag("CbteFch", "20261112") + tag("ImpTotal", "158400") + tag("ImpNeto", "130909.09") +
    tag("ImpIVA", "27490.91") + tag("CodAutorizacion", "86462411774004") + tag("FchVto", "20261122") + tag("CondicionIVAReceptorId", "5");
  const P = { FACTURAS: [["enc"], filaFactura("B", "00005-00000003", 118100, "Sin identificar", "Consumidor final")], CUIT: [["enc"]], REGISTRO: [["enc"]] };
  const C = armarCuentas(P, arcaFalsa({ 6: 4 }, { "6-4": consulta }));
  const r = C.recuperarFaltantes(6, 4);
  igual(r.join(), "Factura B 00005-00000004");
  igual(P.FACTURAS.length, 3, "filas en FACTURAS");
  igual(P.FACTURAS[2][11], 158400, "total recuperado");
  igual(P.FACTURAS[2][12], "86462411774004", "CAE recuperado");
});
prueba("no duplica las que ya están anotadas", () => {
  const P = { FACTURAS: [["enc"], filaFactura("B", "00005-00000001", 1000, "Sin identificar", "Consumidor final")], CUIT: [["enc"]], REGISTRO: [["enc"]] };
  const C = armarCuentas(P, arcaFalsa({ 6: 1 }));
  igual(C.recuperarFaltantes(6, 1).length, 0);
  igual(P.FACTURAS.length, 2);
});
prueba("nota de crédito A: va asociada a la factura y en el orden que pide ARCA", () => {
  const P = { FACTURAS: [["enc"], filaFactura("A", "00005-00000002", 951311, "CUIT 33715764119", "Responsable inscripto", "12/11/2026 19:30")], CUIT: [["enc"]], REGISTRO: [["enc"]] };
  const C = armarCuentas(P, arcaFalsa({ 3: 0, 1: 2 }));
  const r = C.notaCredito("t", { numero: "00005-00000002", tipo: "A", motivo: "error" });
  igual(r.numero, "00005-00000001");
  igual(r.total, 951311);
  const xml = C.enviados.filter(e => e[0] === "FECAESolicitar")[0][1];
  si(/<ar:CbteTipo>3<\/ar:CbteTipo>/.test(xml), "no es tipo 3 (nota de crédito A)");
  si(/<ar:CbteAsoc><ar:Tipo>1<\/ar:Tipo><ar:PtoVta>5<\/ar:PtoVta><ar:Nro>2<\/ar:Nro><ar:Cuit>33712205569<\/ar:Cuit><ar:CbteFch>20261112<\/ar:CbteFch>/.test(xml), "comprobante asociado mal armado");
  si(xml.indexOf("CondicionIVAReceptorId") < xml.indexOf("CbtesAsoc") && xml.indexOf("CbtesAsoc") < xml.indexOf("<ar:Iva>"), "orden de los campos");
  si(/<ar:DocTipo>80<\/ar:DocTipo><ar:DocNro>33715764119<\/ar:DocNro>/.test(xml), "documento del cliente");
  igual(P.FACTURAS[2][2], "Nota de crédito A");
});
prueba("nota de crédito: no deja anular más que la factura", () => {
  const P = { FACTURAS: [["enc"], filaFactura("B", "00005-00000001", 16000, "Sin identificar", "Consumidor final"),
    ["12/11/2026 10:00", "Matías", "Nota de crédito B", 5, "00005-00000001", "", "x", "Sin identificar", "Consumidor final", 0, 0, 10000, "1", "", "Sobre Factura B 00005-00000001", "", ""]],
    CUIT: [["enc"]], REGISTRO: [["enc"]] };
  const C = armarCuentas(P, arcaFalsa({ 8: 1, 6: 1 }));
  let error = ""; try { C.notaCredito("t", { numero: "00005-00000001", tipo: "B", monto: 7000 }); } catch (e) { error = e.message; }
  si(/no puede ser mayor/.test(error), "dejó anular de más: " + error);
  const r = C.notaCredito("t", { numero: "00005-00000001", tipo: "B" });
  igual(r.total, 6000, "lo que quedaba");
});
prueba("PIN: bloquea al quinto error y no deja entrar ni con el PIN bueno", () => {
  const P = { ACCESO: [["Nombre", "PIN", "Rol", "Errores", "Bloqueado"], ["Raquel", "0201", "usuario", 0, ""]], REGISTRO: [["enc"]] };
  const C = armarCuentas(P, arcaFalsa({}));
  for (let k = 1; k <= 4; k++) { let e = ""; try { C.entrar("Raquel", "1111"); } catch (x) { e = x.message; } si(/Te quedan/.test(e), "intento " + k + ": " + e); }
  let e = ""; try { C.entrar("Raquel", "1111"); } catch (x) { e = x.message; } si(/bloqueado/.test(e), "no bloqueó: " + e);
  e = ""; try { C.entrar("Raquel", "0201"); } catch (x) { e = x.message; } si(/bloqueado/.test(e), "entró estando bloqueada");
});
prueba("PIN: el bueno entra y reinicia los errores", () => {
  const P = { ACCESO: [["Nombre", "PIN", "Rol", "Errores", "Bloqueado"], ["Yoana", "2210", "usuario", 3, ""]], REGISTRO: [["enc"]] };
  const C = armarCuentas(P, arcaFalsa({}));
  igual(C.entrar("Yoana", "2210").nombre, "Yoana");
  igual(P.ACCESO[1][3], 0, "errores");
});
prueba("PIN: sin PIN cargado no puede elegir uno (lo carga Matías)", () => {
  const P = { ACCESO: [["Nombre", "PIN", "Rol"], ["Nueva", "", "usuario"]], REGISTRO: [["enc"]] };
  const C = armarCuentas(P, arcaFalsa({}));
  let e = ""; try { C.entrar("Nueva", "1234"); } catch (x) { e = x.message; } si(/Pedile a Matías/.test(e), e);
  igual(P.ACCESO[1][1], "", "se guardó un PIN");
});
prueba("fecha de la factura para ARCA", () => {
  const C = armarCuentas({}, arcaFalsa({}));
  igual(C.fechaArca("11/11/2026 19:28"), "20261111");
  igual(C.fechaArca("3/1/2027 9:05"), "20270103");
});

prueba("resumen en PDF: el total y el saludo del final no se cortan entre páginas", () => {
  const s = fs.readFileSync(path.join(raiz, "apps/cuentas/Pantalla.html"), "utf8");
  si(/\.rpdf \.fin\{page-break-inside:avoid/.test(s), "falta el estilo que deja juntos el total y el saludo");
  si(/<div class="fin"><div class="tot">Total|<div class="fin"><div class="tot"><span>Total a pagar/.test(s), "el total no está adentro del bloque que no se corta");
  si(/scale: escala/.test(s) && /9000000/.test(s), "falta el límite de tamaño para celulares (si no, se corta abajo en resúmenes largos)");
  si(/scrollX: 0, scrollY: 0/.test(s), "falta scrollX/scrollY en 0: si la pantalla está bajada, el PDF sale cortado abajo");
  const g = fs.readFileSync(path.join(raiz, "apps/cuentas/pdf.gs"), "utf8");
  si(/<div style='page-break-inside:avoid'><table class='tot'>/.test(g), "el PDF que arma Google también tiene que dejar juntos total y saludo");
});

prueba("sin recargo 2,5 %: Domine, Domine Evento, las Comisión y Cristiá Pedro; el resto sí", () => {
  const C = armarCuentas({ CONFIG: [["enc"]] }, arcaFalsa({}));
  ["DOMINE", "DOMINE EVENTO", "COMISION DIRECTIVA", "COMISION YACHTING", "Comisión nueva", "CRISTIA PEDRO", "Cristiá  Pedro"].forEach(n => si(C.esSinRecargo(n), n + " debería ir sin recargo"));
  ["CRISTIA PADRE", "CRISTIA  MARIA JOSE", "SANTI S. ORDOÑEZ", "PETERSEN", "GALLI AKU"].forEach(n => si(!C.esSinRecargo(n), n + " debería llevar recargo"));
  ["27 PEREZ JUAN", "27  GOMEZ", "27"].forEach(n => si(C.cuentaExcluida(n, ["27"]), n + " es de la colonia: no se carga"));
  ["275 X", "DIETRICH HUGUITO (HIJO)", "25 TORRES SIMON", "PELLEJERO GONZALO"].forEach(n => si(!C.cuentaExcluida(n, ["27", "EVENTO"]), n + " sí se carga"));
  ["DOMINE EVENTO", "EVENTO BRIZUELA", "GOLY EVENTO", "Evento Camarco Luf"].forEach(n => si(C.cuentaExcluida(n, ["27", "EVENTO"]), n + " es un evento: no se carga"));
});
prueba("sin recargo 2,5 %: la pantalla no lo calcula y no deja sumarlo", () => {
  const P = { CONFIG: [["enc"], ["La app calcula los recargos desde (un miércoles)", "2026-11-04"]],
    SALDOS: [["enc"], ["2026-11-20", 132, "DOMINE", "", 100000, 100000, "2026-11-01"], ["2026-11-20", 104, "SANTI S. ORDOÑEZ", "", 100000, 100000, "2026-11-01"]],
    ESTADO: [["Período", "Código", "Mensaje enviado", "Enviado por", "Pagó", "Marcado por", "Recargo sumado"], ["2026-11-20", 132, "", "", "", "", 2500]] };
  const C = armarCuentas(P, arcaFalsa({}));
  const d = C.datos("t"), dom = d.clientes.filter(c => c.codigo === 132)[0], san = d.clientes.filter(c => c.codigo === 104)[0];
  si(dom.sinRecargo && dom.recargoApp === 0 && dom.recargoSumado === 0, "Domine quedó con recargo");
  si(!san.sinRecargo && san.recargoApp > 0, "Santi debería tener recargo");
  let e = ""; try { C.guardarRecargo("t", 132, "DOMINE", 2500); } catch (x) { e = x.message; } si(/no lleva recargo/.test(e), "dejó sumar recargo a Domine");
  si(P.CONFIG.some(r => /^Sin recargo/.test(r[0]) && /COMISION/.test(r[1])), "no se agregó la fila de CONFIG");
});
prueba("recargos del miércoles: el renglón de la pantalla marca el paso que toca", () => {
  const hoy = Utilities.formatDate(new Date(), "", "yyyy-MM-dd"), dma = hoy.split("-").reverse().join("/");
  const mas = n => { const d = new Date(hoy + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const mie = mas(-((new Date(hoy + "T12:00:00Z").getUTCDay() + 4) % 7));
  const html = fs.readFileSync(path.join(raiz, "apps/cuentas/Pantalla.html"), "utf8");
  const i = html.indexOf("function recargoEstaSemana("), j = html.indexOf("function botonRecargosSemana(");
  const paso = d => { d.clientes.forEach(c => { c.restoSoft = c.actual; }); const r = new Function("D", html.slice(i, j) + ";return pasoRecargos();")(d); return r.n + (r.noVino ? " no vino" : ""); };
  const reg = a => P.REGISTRO.push([dma + " 10:00", "Raquel", a, "", ""]);
  const EXCEL = "Cargó el Excel de Resto Soft", ARCH = "Armó el archivo de recargos para Resto Soft";
  const P = { REGISTRO: [["enc"]], CONFIG: [["enc"]], MOVIMIENTOS: [["enc"]], SALDOS: [["enc"], [mas(-8), 1, "ANA", "", 10000, 10000, mas(-60)]] };
  const C = armarCuentas(P, arcaFalsa({})), ver = (p, m) => igual(paso(C.datos("t")), p, m);
  ver("1", "sin Excel de la semana");
  P.SALDOS.push([hoy, 1, "ANA", "", 10000, 10000, mas(-60)]); reg(EXCEL); ver("2", "Excel subido");
  reg(ARCH); ver("3", "archivo bajado");
  reg(EXCEL); ver("3 no vino", "subió el Excel sin cargar los recargos");
  C.cargarRecargos("t", "importado"); ver("4", "tocó Ya lo cargué");
  P.MOVIMIENTOS.push([hoy, 1, hoy, "FA", "Actualización", 250, 0, 10250, ""]); reg(EXCEL); ver("5", "los recargos vinieron");
  P.SALDOS.push([hoy, 2, "BETO", "", 0, 5000, mas(-60)]); P.MOVIMIENTOS.push([hoy, 2, mie, "FA", "Consumo", 5000, 0, 5000, ""]);
  ver("5", "un consumo nuevo espera al otro miércoles");
  P.SALDOS.push([hoy, 3, "CARO", "", 8000, 8000, mas(-60)]); ver("2", "falta el recargo de alguien que ya debía");
});
prueba("dos Excel el mismo día: si la deuda cambió, el cliente vuelve a Deben", () => {
  const D = "2026-12-23", fila = (k, env, pago) => [D, k, env, env ? "Raquel" : "", pago || "", "", ""];
  const P = { ESTADO: [["enc"], fila(1, "16/12/2026"), fila(2, "16/12/2026"), fila(3, "16/12/2026", "23/12/2026")] };
  const C = armarCuentas(P, arcaFalsa({})), s = (k, a) => [D, k, "CLIENTE " + k, "", 0, a];
  C.arrastrarEstado(D, [s(1, 10250), s(2, 5000), s(3, 0)], "Raquel", { 1: 10000, 2: 5000, 3: 4000 });
  igual(P.ESTADO[1][2], "", "cambió la deuda: tiene que volver a Deben");
  igual(P.ESTADO[2][2], "16/12/2026", "no cambió: sigue en Enviados");
  igual(P.ESTADO[3][4], "23/12/2026", "no se toca la marca de pago");
  igual(P.ESTADO.length, 4);
});

console.log("Permisos de Google (lista fija)");
{
  // Si un programa con lista fija usa un servicio de Google que no está en la lista, no se publica:
  // si se publicara, esa parte fallaría con "No tienes permiso para llamar a ...".
  const SERVICIOS = [
    [/\bSpreadsheetApp\./, "https://www.googleapis.com/auth/spreadsheets", "planillas"],
    [/\bSpreadsheetApp\.getUi\b/, "https://www.googleapis.com/auth/script.container.ui", "menús y avisos en la planilla"],
    [/\bDriveApp\./, "https://www.googleapis.com/auth/drive", "Drive"],
    [/\bMailApp\./, "https://www.googleapis.com/auth/script.send_mail", "mandar mails"],
    [/\bGmailApp\./, "https://mail.google.com/", "Gmail"],
    [/\bSession\.get(Effective|Active)User\b/, "https://www.googleapis.com/auth/userinfo.email", "mail de la cuenta"],
    [/\bScriptApp\.(newTrigger|getProjectTriggers|deleteTrigger)\b/, "https://www.googleapis.com/auth/script.scriptapp", "relojes (disparadores)"],
    [/\bUrlFetchApp\./, "https://www.googleapis.com/auth/script.external_request", "pedidos a internet"],
    [/\bDocumentApp\./, "https://www.googleapis.com/auth/documents", "documentos"],
    [/\bCalendarApp\./, "https://www.googleapis.com/auth/calendar", "calendario"],
  ];
  const proyectos = JSON.parse(fs.readFileSync(path.join(raiz, "deploy/proyectos.json"), "utf8"));
  Object.keys(proyectos).filter(k => k[0] !== "_" && proyectos[k].scopes).forEach(k => {
    prueba(k + ": la lista de permisos cubre todo lo que usa el programa", () => {
      const codigo = fs.readFileSync(path.join(raiz, proyectos[k].codigo), "utf8").split("const PANTALLA = `")[0];
      const faltan = SERVICIOS.filter(s => s[0].test(codigo) && proyectos[k].scopes.indexOf(s[1]) < 0).map(s => s[2] + " (" + s[1] + ")");
      si(!faltan.length, "agregar en deploy/proyectos.json → " + k + ".scopes: " + faltan.join(", ") + ". Después de publicar, Matías tiene que ejecutar 'autorizar'.");
    });
  });
  prueba("horarios: tiene el control de permisos (mail a Matías y mensaje claro al socio)", () => {
    const codigo = fs.readFileSync(path.join(raiz, "apps/horarios-google/Codigo.gs"), "utf8");
    si(/function revisarPermisos\(/.test(codigo) && /function autorizar\(/.test(codigo) && /permisos: permisos/.test(codigo), "falta revisarPermisos / autorizar / permisos en la API");
    si(/revisarPermisos\(\); if \(faltan\.length\) avisarPermisos/.test(codigo), "mantenerDespierta tiene que revisar los permisos cada 10 minutos");
    const H = new Function(codigo.split("const PANTALLA = `")[0].replace(/^const /gm, "var ") + "\nreturn { esErrorDePermiso };")();
    si(H.esErrorDePermiso("No tienes permiso para llamar a SpreadsheetApp.openById. Permisos necesarios: https://www.googleapis.com/auth/spreadsheets"), "no reconoce el error de tu captura");
    si(H.esErrorDePermiso("You do not have permission to call SpreadsheetApp.openById. Required permissions: ..."), "no reconoce el error en inglés");
    si(!H.esErrorDePermiso("PIN incorrecto."), "confunde un PIN mal puesto con un problema de permisos");
  });
}

console.log("\n" + ok + " pruebas bien, " + fallas + " mal.");
if (fallas) { console.log("NO SE PUBLICA: hay que arreglar lo que falló."); process.exit(1); }
