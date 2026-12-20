/**
 * SEMANA sola — Horarios La Caleta.
 *
 * Cada sábado a las 6 de la mañana (hora de Argentina) la fecha amarilla de SEMANA (C1) pasa sola al sábado
 * de la semana que se paga ese día: de sábado a viernes, la que terminó el viernes. Así el retiro del sábado
 * ya encuentra horas, pago y total calculados.
 *
 * - Se puede seguir cambiando C1 a mano para mirar otra semana: esto solo corre el sábado temprano.
 * - Lo cargado a mano (Extra, Detalle, Cuota préstamo, Adelantos, Efectivo, propina R1) no se guarda por semana.
 *   Si hay algo cargado, antes de cambiar la fecha guarda la semana en una hoja "Liq dd-mm-aaaa" (como el menú
 *   "Guardar liquidación de la semana") y recién ahí lo limpia. Si esa hoja ya existe, no toca nada y lo anota.
 * - En CONFIG queda la última vez que corrió y qué hizo ("SEMANA sola (no tocar)").
 *
 * Instalar: pegar este archivo como un archivo nuevo del mismo proyecto de Apps Script, guardar y ejecutar
 * una vez activarSemanaSola.
 */

const DATO_SEMANA_SOLA = "SEMANA sola (no tocar)";
const HORA_SEMANA_SOLA = 6;

/** Correr una sola vez desde el editor: crea el reloj de los sábados a las 6. */
function activarSemanaSola() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "semanaSola").forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("semanaSola").timeBased().onWeekDay(ScriptApp.WeekDay.SATURDAY).atHour(HORA_SEMANA_SOLA)
    .inTimezone("America/Argentina/Buenos_Aires").create();
  anotarSemanaSola("reloj activado; el próximo sábado pone " + ddmm(semanaQueSePaga(new Date())));
}

/** El sábado (como "aaaa-mm-dd") en que empieza la semana que se paga el sábado de hoy o el último sábado. */
function semanaQueSePaga(ahora) {
  const z = "America/Argentina/Buenos_Aires";
  const dow = Number(Utilities.formatDate(ahora, z, "u"));          // 1 = lunes … 6 = sábado, 7 = domingo
  const hastaSabado = (dow + 1) % 7;                                  // días desde el último sábado (0 si hoy es sábado)
  const hoy = Utilities.formatDate(ahora, z, "yyyy-MM-dd");
  const base = new Date(hoy + "T12:00:00-03:00");
  return Utilities.formatDate(new Date(base.getTime() - (hastaSabado + 7) * 86400000), z, "yyyy-MM-dd");
}

function ddmm(ymd) { return ymd.slice(8, 10) + "/" + ymd.slice(5, 7) + "/" + ymd.slice(0, 4); }

/** Lo que corre el reloj del sábado. */
function semanaSola() {
  const z = "America/Argentina/Buenos_Aires";
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName("SEMANA");
  const objetivo = semanaQueSePaga(new Date());
  const c1 = sh.getRange("C1").getValue();
  const actual = c1 instanceof Date ? Utilities.formatDate(c1, z, "yyyy-MM-dd") : "";
  if (actual === objetivo) { anotarSemanaSola("ya estaba en " + ddmm(objetivo)); return; }

  const aMano = [].concat(...sh.getRange("M4:P43").getValues(), ...sh.getRange("R4:R43").getValues())
    .some(v => v !== "" && v !== null && v !== 0);
  const propina = Number(sh.getRange("R1").getValue()) || 0;
  let nota = "";
  if (aMano || propina) {
    if (!actual) { anotarSemanaSola("NO cambié: C1 no tiene fecha y hay datos cargados a mano"); return; }
    const nombre = "Liq " + Utilities.formatDate(c1, z, "dd-MM-yyyy");
    if (ss.getSheetByName(nombre)) { anotarSemanaSola("NO cambié: hay datos a mano y ya existe la hoja " + nombre); return; }
    try { armarMensajes(); } catch (e) {}
    const copia = sh.copyTo(ss).setName(nombre);
    const rango = copia.getDataRange();
    rango.setValues(rango.getValues());
    copia.getRange("C1").setValue(c1);
    sh.getRange("M4:P43").clearContent();
    sh.getRange("R4:R43").clearContent();
    sh.getRange("T4:T43").clearContent();
    sh.getRange("R1").setValue(0);
    nota = "; lo cargado a mano quedó en " + nombre;
  }
  sh.getRange("C1").setValue(new Date(objetivo + "T00:00:00-03:00")).setNumberFormat("dd/mm/yyyy");
  anotarSemanaSola("pasó a " + ddmm(objetivo) + nota);
}

function anotarSemanaSola(texto) {
  try {
    const cfg = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("CONFIG");
    const v = cfg.getRange("A1:A60").getDisplayValues().map(r => r[0]);
    let f = v.indexOf(DATO_SEMANA_SOLA) + 1;
    if (!f) { f = cfg.getLastRow() + 1; cfg.getRange(f, 1).setValue(DATO_SEMANA_SOLA); }
    cfg.getRange(f, 2).setValue(Utilities.formatDate(new Date(), "America/Argentina/Buenos_Aires", "dd/MM HH:mm") + " · " + texto);
  } catch (e) {}
}
