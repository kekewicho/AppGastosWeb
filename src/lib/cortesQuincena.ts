import { Timestamp } from "firebase/firestore";
import type { QuincenaRange } from "./dateUtils";

/**
 * Vínculo entre un movimiento de quincena y un préstamo del fondo.
 *
 * - "origen": el egreso es el gasto que CREA el préstamo (el fondo pagó algo
 *   y el préstamo registra esa deuda). Al guardar se crea el préstamo.
 * - "pago_programado": el egreso es el pago que DEVUELVE el préstamo
 *   (planeado para el cierre de la quincena). No crea abono al guardar.
 * - "abono": el ingreso es dinero que entra y se abona de inmediato al
 *   préstamo (alguien le paga a Luis). Comportamiento histórico.
 *
 * El vínculo es el ÚNICO acoplamiento entre quincena y fondo. Ninguna
 * lógica depende del nombre de un agrupador (las categorías son etiquetas
 * libres del usuario).
 */
export type PrestamoVinculo = "origen" | "pago_programado" | "abono";

/** Origen de un registro en `prestamo_pagos`. */
export type OrigenPrestamoPago = "cierre_quincena" | "manual" | "ingreso";

/**
 * Corte de quincena: registro de que una quincena se cerró (bloqueo suave).
 * Reabrir cambia `estado` a "reabierta" SIN borrar los abonos aplicados;
 * un re-cierre es idempotente gracias a `movimientosProcesados`.
 */
export interface CorteQuincena {
  id: string;
  userId: string;
  /** Inicio del rango de la quincena (Timestamp.fromDate(range.start)). */
  inicio: Timestamp;
  /** Fin del rango de la quincena (Timestamp.fromDate(range.end)). */
  fin: Timestamp;
  /** Momento en que se cerró. */
  fechaCierre: Timestamp;
  estado: "cerrada" | "reabierta";
  /** Cantidad de abonos aplicados en todos los cierres de este rango. */
  abonosAplicados: number;
  /** Suma de los abonos aplicados en todos los cierres de este rango. */
  montoAplicado: number;
  /** Ids de movimientos cuyos pagos ya se aplicaron (idempotencia). */
  movimientosProcesados: string[];
}

function fechaLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Clave estable de un rango de quincena (fechas locales, sin zona horaria). */
export function quincenaKey(range: QuincenaRange): string {
  return `${fechaLocal(range.start)}_${fechaLocal(range.end)}`;
}

/** Clave estable de un corte, para compararla con la de un rango. */
export function corteKey(corte: CorteQuincena): string {
  return quincenaKey({
    start: corte.inicio.toDate(),
    end: corte.fin.toDate(),
    label: "",
  });
}

/** El corte (si existe) que corresponde a este rango de quincena. */
export function corteDeRango(
  cortes: CorteQuincena[],
  range: QuincenaRange
): CorteQuincena | null {
  const key = quincenaKey(range);
  return cortes.find((c) => corteKey(c) === key) ?? null;
}

/** ¿La quincena ya terminó? (su fecha de fin ya pasó). */
export function esQuincenaTerminada(
  range: QuincenaRange,
  ahora: Date = new Date()
): boolean {
  return ahora.getTime() > range.end.getTime();
}

/** Monto que se aplica de un pago programado: nunca más que lo pendiente. */
export function montoAAplicar(montoPlaneado: number, pendiente: number): number {
  return Math.max(0, Math.min(montoPlaneado, pendiente));
}

/** Nuevo estado de un préstamo tras sumar un abono a lo ya pagado. */
export function nuevoEstadoPrestamo(
  montoOriginal: number,
  montoPagado: number
): "pagado" | "parcial" {
  return montoPagado >= montoOriginal ? "pagado" : "parcial";
}
