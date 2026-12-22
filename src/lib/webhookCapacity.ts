/**
 * Utilidades puras (sin dependencias de Firebase) para decidir la fecha de
 * registro de un movimiento recibido por `/api/webhook` cuando el usuario
 * activa el ajuste automático de quincena por capacidad.
 *
 * Trabaja siempre con la zona horaria IANA del usuario (por defecto
 * `America/Mexico_City`) para evitar desfases cuando el servidor corre en UTC.
 */

export const DEFAULT_WEBHOOK_TIME_ZONE = "America/Mexico_City";
export const MAX_QUINCENAS_LOOKAHEAD = 24;

export interface LocalDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

export interface ZonedQuincenaRange {
  /** Instante UTC correspondiente a las 00:00:00.000 locales del primer día. */
  start: Date;
  /** Instante UTC correspondiente a las 23:59:59.999 locales del último día. */
  end: Date;
  /** Clave estable `YYYY-MM-DD_YYYY-MM-DD`, compatible con `quincenaKey`. */
  key: string;
  /** Etiqueta legible en español (ej. "1ª Quincena enero 2027"). */
  label: string;
  /** Fecha calendario local del inicio de la quincena. */
  startDateParts: LocalDateParts;
}

export interface MovimientoResumen {
  monto: number;
  tipo: "ingreso" | "egreso";
  /** Timestamp en milisegundos desde epoch. */
  fechaMs: number;
  recurrente?: boolean;
}

export interface RecurrenteResumen {
  monto: number;
  tipo: "ingreso" | "egreso";
}

export interface CorteResumen {
  inicioMs: number;
  finMs: number;
  estado: "cerrada" | "reabierta";
}

export type QuincenaMotivo =
  | "actual"
  | "capacidad"
  | "cerrada"
  | "sin_capacidad_en_horizonte"
  | "desactivado"
  | "error_fallback";

export interface ResolveWebhookDateInput {
  now: Date;
  timeZone?: string;
  tipo: "ingreso" | "egreso";
  monto: number;
  movimientos: MovimientoResumen[];
  cortes: CorteResumen[];
  recurrentes: RecurrenteResumen[];
  maxLookahead?: number;
}

export interface ResolveWebhookDateResult {
  fecha: Date;
  adjusted: boolean;
  range: ZonedQuincenaRange;
  motivo: QuincenaMotivo;
  usedRecurringEstimate: boolean;
}

const MESES_ES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateParts(parts: LocalDateParts): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

export function normalizeTimeZone(timeZone?: string | null): string {
  if (!timeZone || typeof timeZone !== "string") {
    return DEFAULT_WEBHOOK_TIME_ZONE;
  }
  const trimmed = timeZone.trim();
  if (!trimmed) return DEFAULT_WEBHOOK_TIME_ZONE;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    return DEFAULT_WEBHOOK_TIME_ZONE;
  }
}

export function getDatePartsInTimeZone(
  date: Date,
  timeZone: string
): LocalDateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  return { year, month, day };
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second")
  );
  // Comparar contra segundos enteros evita arrastrar milisegundos del instante base.
  const roundedUtc = Math.floor(date.getTime() / 1000) * 1000;
  return asUtc - roundedUtc;
}

/** Convierte una fecha/hora calendario en `timeZone` al instante UTC exacto. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timeZone: string
): Date {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const firstOffset = getTimeZoneOffsetMs(new Date(utcGuess), timeZone);
  const firstPass = utcGuess - firstOffset;
  const secondOffset = getTimeZoneOffsetMs(new Date(firstPass), timeZone);
  return new Date(utcGuess - secondOffset);
}

function getLastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Replica la regla de `src/lib/dateUtils.ts`: si el día 15 cae fin de semana, recorre al viernes. */
function getAdjustedMidDay(year: number, month: number): number {
  const weekday = new Date(Date.UTC(year, month - 1, 15)).getUTCDay();
  if (weekday === 0) return 13; // Domingo -> Viernes
  if (weekday === 6) return 14; // Sábado -> Viernes
  return 15;
}

function buildZonedQuincenaRange(
  year: number,
  month: number,
  isFirstHalf: boolean,
  timeZone: string
): ZonedQuincenaRange {
  const adjustedMidDay = getAdjustedMidDay(year, month);
  const startDay = isFirstHalf ? 1 : adjustedMidDay + 1;
  const endDay = isFirstHalf ? adjustedMidDay : getLastDayOfMonth(year, month);

  const startDateParts: LocalDateParts = { year, month, day: startDay };
  const endDateParts: LocalDateParts = { year, month, day: endDay };

  return {
    start: zonedTimeToUtc(year, month, startDay, 0, 0, 0, 0, timeZone),
    end: zonedTimeToUtc(year, month, endDay, 23, 59, 59, 999, timeZone),
    key: `${formatDateParts(startDateParts)}_${formatDateParts(endDateParts)}`,
    label: `${isFirstHalf ? "1ª" : "2ª"} Quincena ${MESES_ES[month - 1]} ${year}`,
    startDateParts,
  };
}

export function getQuincenaRangeInTimeZone(
  referenceDate: Date,
  timeZone: string
): ZonedQuincenaRange {
  const { year, month, day } = getDatePartsInTimeZone(referenceDate, timeZone);
  const adjustedMidDay = getAdjustedMidDay(year, month);
  return buildZonedQuincenaRange(year, month, day <= adjustedMidDay, timeZone);
}

export function getNextZonedQuincena(
  current: ZonedQuincenaRange,
  timeZone: string
): ZonedQuincenaRange {
  const { year, month, day } = current.startDateParts;
  if (day === 1) {
    return buildZonedQuincenaRange(year, month, false, timeZone);
  }
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  return buildZonedQuincenaRange(nextYear, nextMonth, true, timeZone);
}

export function getZonedQuincenaRanges(
  referenceDate: Date,
  count: number,
  timeZone: string
): ZonedQuincenaRange[] {
  const total = Math.max(1, count);
  const first = getQuincenaRangeInTimeZone(referenceDate, timeZone);
  const ranges: ZonedQuincenaRange[] = [first];
  let current = first;
  for (let i = 1; i < total; i++) {
    current = getNextZonedQuincena(current, timeZone);
    ranges.push(current);
  }
  return ranges;
}

/**
 * Mediodía local del primer día de la quincena destino: evita que una
 * diferencia menor de zona horaria o cambio de horario empuje el movimiento
 * a la quincena anterior en el cliente.
 */
function getTargetDateForQuincena(
  range: ZonedQuincenaRange,
  timeZone: string
): Date {
  const { year, month, day } = range.startDateParts;
  return zonedTimeToUtc(year, month, day, 12, 0, 0, 0, timeZone);
}

function buildClosedKeys(cortes: CorteResumen[], timeZone: string): Set<string> {
  const keys = new Set<string>();
  for (const corte of cortes) {
    if (corte.estado !== "cerrada") continue;
    const inicioParts = getDatePartsInTimeZone(new Date(corte.inicioMs), timeZone);
    const finParts = getDatePartsInTimeZone(new Date(corte.finMs), timeZone);
    keys.add(`${formatDateParts(inicioParts)}_${formatDateParts(finParts)}`);
  }
  return keys;
}

/**
 * Resuelve la quincena y fecha final para un movimiento entrante del webhook.
 *
 * Reglas:
 * 1. Salta cualquier quincena marcada como `"cerrada"` en `cortes`.
 * 2. Para `ingreso`, toma la primera quincena abierta (no requiere validar capacidad).
 * 3. Para `egreso` con `monto > 0`, exige `balanceDisponible - monto >= 0`, donde
 *    `balanceDisponible = ingresos - egresos`.
 * 4. Si una quincena aún no tiene ingresos registrados ni recurrentes cargados,
 *    estima su capacidad sumando los `movimientos_recurrentes` del usuario a los
 *    egresos reales ya programados en esa quincena.
 * 5. Si ninguna quincena del horizonte alcanza, usa la primera abierta (o la
 *    actual si todas están cerradas) para nunca descartar el movimiento.
 */
export function resolveWebhookDate(
  input: ResolveWebhookDateInput
): ResolveWebhookDateResult {
  const timeZone = normalizeTimeZone(input.timeZone);
  const maxLookahead = input.maxLookahead ?? MAX_QUINCENAS_LOOKAHEAD;
  const ranges = getZonedQuincenaRanges(input.now, maxLookahead, timeZone);
  const closedKeys = buildClosedKeys(input.cortes, timeZone);

  const recurringIngresos = input.recurrentes
    .filter((r) => r.tipo === "ingreso")
    .reduce((acc, r) => acc + r.monto, 0);
  const recurringEgresos = input.recurrentes
    .filter((r) => r.tipo === "egreso")
    .reduce((acc, r) => acc + r.monto, 0);
  const hasRecurringIngresos = recurringIngresos > 0;

  let firstOpenRange: ZonedQuincenaRange | null = null;
  let skippedClosed = false;
  let skippedCapacity = false;
  let sawAnyIncomeBaseline = false;

  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];

    if (closedKeys.has(range.key)) {
      skippedClosed = true;
      continue;
    }

    if (!firstOpenRange) {
      firstOpenRange = range;
    }

    // Ingresos o egresos sin impacto positivo en gasto: solo respetan cierres.
    if (input.tipo === "ingreso" || input.monto <= 0) {
      return {
        fecha: i === 0 ? input.now : getTargetDateForQuincena(range, timeZone),
        adjusted: i > 0,
        range,
        motivo: i === 0 ? "actual" : "cerrada",
        usedRecurringEstimate: false,
      };
    }

    const startMs = range.start.getTime();
    const endMs = range.end.getTime();
    const movsInRange = input.movimientos.filter(
      (m) => m.fechaMs >= startMs && m.fechaMs <= endMs
    );

    const hasRealIngresos = movsInRange.some((m) => m.tipo === "ingreso");
    const hasLoadedRecurrentes = movsInRange.some((m) => m.recurrente === true);

    const realIngresos = movsInRange
      .filter((m) => m.tipo === "ingreso")
      .reduce((acc, m) => acc + m.monto, 0);
    const realEgresos = movsInRange
      .filter((m) => m.tipo === "egreso")
      .reduce((acc, m) => acc + m.monto, 0);

    // Si aún no se han cargado ingresos/recurrentes en la quincena y el usuario
    // tiene ingresos recurrentes configurados, estimamos la capacidad con ellos.
    const shouldEstimate =
      !hasRealIngresos && !hasLoadedRecurrentes && hasRecurringIngresos;

    if (hasRealIngresos || shouldEstimate) {
      sawAnyIncomeBaseline = true;
    }

    const ingresos = shouldEstimate ? recurringIngresos : realIngresos;
    const egresos = shouldEstimate
      ? realEgresos + recurringEgresos
      : realEgresos;

    // Redondeo a centavos para evitar falsos negativos por coma flotante.
    const remainingCents = Math.round((ingresos - egresos - input.monto) * 100);
    const hasCapacity = remainingCents >= 0;

    if (hasCapacity) {
      const motivo: QuincenaMotivo =
        i === 0 ? "actual" : skippedCapacity ? "capacidad" : "cerrada";
      return {
        fecha: i === 0 ? input.now : getTargetDateForQuincena(range, timeZone),
        adjusted: i > 0,
        range,
        motivo,
        usedRecurringEstimate: shouldEstimate,
      };
    }

    skippedCapacity = true;
  }

  const fallbackRange = firstOpenRange ?? ranges[0];
  const isFallbackCurrent = fallbackRange.key === ranges[0].key;
  const fallbackMotivo: QuincenaMotivo =
    sawAnyIncomeBaseline && skippedCapacity
      ? "sin_capacidad_en_horizonte"
      : skippedClosed
        ? "cerrada"
        : "actual";

  return {
    fecha: isFallbackCurrent
      ? input.now
      : getTargetDateForQuincena(fallbackRange, timeZone),
    adjusted: !isFallbackCurrent,
    range: fallbackRange,
    motivo: fallbackMotivo,
    usedRecurringEstimate: false,
  };
}
