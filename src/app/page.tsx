"use client";

import { useState, useEffect, useMemo } from "react";
import { 
  signOut 
} from "firebase/auth";
import { 
  collection, 
  addDoc, 
  query, 
  onSnapshot, 
  orderBy,
  deleteDoc,
  doc,
  Timestamp,
  where,
  updateDoc,
  writeBatch,
  getDocs,
  getDoc
} from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { useAuth } from "@/context/AuthContext";
import { 
  LogOut, 
  Trash2, 
  Wallet, 
  Loader2, 
  Calendar,
  LayoutDashboard,
  ArrowUpCircle,
  ArrowDownCircle,
  ChevronLeft,
  ChevronRight,
  Plus,
  Zap,
  FileText,
  SlidersHorizontal,
  X,
  Sparkles,
  Brain,
  CheckSquare,
  Check,
  CalendarDays,
  MoveRight,
  Lock,
  LockOpen,
  CheckCircle2
} from "lucide-react";
import Link from "next/link";
import { 
  getQuincenaRange, 
  getNextQuincena, 
  getPreviousQuincena,
  getNextNQuincenas,
  QuincenaRange 
} from "@/lib/dateUtils";
import {
  CorteQuincena,
  PrestamoVinculo,
  corteDeRango,
  esQuincenaTerminada,
  montoAAplicar,
  nuevoEstadoPrestamo,
} from "@/lib/cortesQuincena";
import BottomDrawer from "@/components/BottomDrawer";
import ParcialidadesDrawer from "@/components/ParcialidadesDrawer";
import Navbar from "@/components/Navbar";
import { CreditCard as CardIcon, PiggyBank, HandCoins } from "lucide-react";
import { useUserConfig } from "@/hooks/useUserConfig";
import { useGeminiKey } from "@/hooks/useGeminiKey";
import { suggestSegment } from "@/lib/gemini";

interface Movimiento {
  id: string;
  nombre: string;
  monto: number;
  tipo: "ingreso" | "egreso";
  fecha: Timestamp;
  userId: string;
  agrupadorId?: string;
  segmentoId?: string;
  prestamoId?: string;
  /**
   * Rol del vínculo con el préstamo (ver src/lib/cortesQuincena.ts).
   * "origen": el egreso crea el préstamo. "pago_programado": el egreso es
   * un pago planeado que se vuelve abono al cerrar la quincena.
   * "abono": el ingreso se abona de inmediato al préstamo.
   * El vínculo es el único acoplamiento fondo-quincena: nunca depende del
   * nombre de un agrupador.
   */
  prestamoVinculo?: PrestamoVinculo;
  planId?: string;
}

interface Agrupador {
  id: string;
  nombre: string;
  userId: string;
}

interface PrestamoSimple {
  id: string;
  deudor: string;
  montoOriginal: number;
  montoPagado: number;
}

type NuevoMovimiento = Omit<Movimiento, "id" | "fecha" | "userId" | "monto" | "prestamoVinculo"> & {
  monto: string;
  prestamoVinculo: PrestamoVinculo | "";
};

export default function Home() {
  const { user, loading } = useAuth();
  const [movimientos, setMovimientos] = useState<Movimiento[]>([]);
  const [agrupadores, setAgrupadores] = useState<Agrupador[]>([]);
  const [prestamosActivos, setPrestamosActivos] = useState<PrestamoSimple[]>([]);
  const [nuevoMovimiento, setNuevoMovimiento] = useState<NuevoMovimiento>({ nombre: "", monto: "", tipo: "egreso" as const, agrupadorId: "", segmentoId: "", prestamoId: "", prestamoVinculo: "" });
  const [cortes, setCortes] = useState<CorteQuincena[]>([]);
  const [isClosing, setIsClosing] = useState(false);
  const [isReopening, setIsReopening] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [movimientoAEliminar, setMovimientoAEliminar] = useState<Movimiento | null>(null);
  const [isDeletingMovimiento, setIsDeletingMovimiento] = useState(false);
  const [isParcialidadesOpen, setIsParcialidadesOpen] = useState(false);
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isLoadingRecurrentes, setIsLoadingRecurrentes] = useState(false);

  // Configuración de segmentos y Gemini
  const { config } = useUserConfig();
  const { getKey } = useGeminiKey();
  const [isClassifying, setIsClassifying] = useState(false);
  const [showAiBadge, setShowAiBadge] = useState(false);
  const [lastClassifiedName, setLastClassifiedName] = useState("");

  // Filtros locales
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [filterFechaDesde, setFilterFechaDesde] = useState("");
  const [filterFechaHasta, setFilterFechaHasta] = useState("");
  const [filterAgrupadorId, setFilterAgrupadorId] = useState("");

  // Selección múltiple y acciones por lote
  const [isSelectingMode, setIsSelectingMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isMoveDrawerOpen, setIsMoveDrawerOpen] = useState(false);
  const [isProcessingBulk, setIsProcessingBulk] = useState(false);
  
  // Estado para la quincena actual
  const [currentRange, setCurrentRange] = useState<QuincenaRange>(getQuincenaRange(new Date()));

  useEffect(() => {
    if (!user) return;

    // Consulta filtrada por rango de quincena
    const q = query(
      collection(db, "movimientos"), 
      where("userId", "==", user.uid),
      where("fecha", ">=", Timestamp.fromDate(currentRange.start)),
      where("fecha", "<=", Timestamp.fromDate(currentRange.end)),
      orderBy("fecha", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })) as Movimiento[];
      setMovimientos(data);
    });

    // Suscripción a agrupadores
    const qAgr = query(collection(db, "agrupadores"), where("userId", "==", user.uid));
    const unsubAgr = onSnapshot(qAgr, (snap) => {
      setAgrupadores(snap.docs.map(d => ({ id: d.id, ...d.data() })) as Agrupador[]);
    });

    // Suscripción a préstamos pendientes/parciales
    const qPrest = query(collection(db, "prestamos"), where("userId", "==", user.uid));
    const unsubPrest = onSnapshot(qPrest, (snap) => {
      const data = snap.docs
        .map(d => ({ id: d.id, ...d.data() }) as any)
        .filter(p => p.estado !== "pagado")
        .map(p => ({ id: p.id, deudor: p.deudor, montoOriginal: p.montoOriginal, montoPagado: p.montoPagado }));
      setPrestamosActivos(data);
    });

    // Suscripción a cortes de quincena (cierre con bloqueo suave)
    const qCortes = query(collection(db, "cortes_quincena"), where("userId", "==", user.uid));
    const unsubCortes = onSnapshot(qCortes, (snap) => {
      const data = snap.docs.map(d => ({ id: d.id, ...d.data() })) as CorteQuincena[];
      data.sort((a, b) => b.fechaCierre.toMillis() - a.fechaCierre.toMillis());
      setCortes(data);
    });

    return () => {
      unsubscribe();
      unsubAgr();
      unsubPrest();
      unsubCortes();
    };
  }, [user, currentRange]);

  const handleDescriptionBlur = async () => {
    // Si la descripción está vacía, no es egreso, o es igual a la última clasificada, salimos temprano
    if (!config.segmentsEnabled || !nuevoMovimiento.nombre.trim() || nuevoMovimiento.nombre === lastClassifiedName || nuevoMovimiento.tipo !== "egreso") return;
    const key = getKey();
    if (!key) return;

    setIsClassifying(true);
    try {
      const suggestedId = await suggestSegment(
        nuevoMovimiento.nombre,
        config.segments,
        key
      );
      if (suggestedId) {
        setNuevoMovimiento(prev => ({
          ...prev,
          segmentoId: suggestedId
        }));
        setLastClassifiedName(nuevoMovimiento.nombre);
        setShowAiBadge(true);
      }
    } catch (err) {
      console.error("Error al clasificar con Gemini:", err);
    } finally {
      setIsClassifying(false);
    }
  };

  /** Abono generado por un cierre para este movimiento (si existe). */
  const buscarAbonoAplicado = async (movimientoId: string): Promise<{ id: string; prestamoId: string; monto: number } | null> => {
    if (!user) return null;
    const snap = await getDocs(query(
      collection(db, "prestamo_pagos"),
      where("userId", "==", user.uid),
      where("movimientoId", "==", movimientoId),
      where("origen", "==", "cierre_quincena")
    ));
    if (snap.empty) return null;
    const d = snap.docs[0];
    const data = d.data();
    return { id: d.id, prestamoId: data.prestamoId as string, monto: data.monto as number };
  };

  /**
   * Reversa un abono aplicado por cierre: borra el pago, resta lo pagado
   * del préstamo y saca el movimiento de la lista de procesados del corte,
   * para que un re-cierre pueda volver a aplicarlo si sigue vinculado.
   */
  const reversarAbono = async (pago: { id: string; prestamoId: string; monto: number; movimientoId: string }) => {
    if (!user) return;
    const batch = writeBatch(db);
    batch.delete(doc(db, "prestamo_pagos", pago.id));
    const prestamoSnap = await getDoc(doc(db, "prestamos", pago.prestamoId));
    if (prestamoSnap.exists()) {
      const data = prestamoSnap.data();
      const nuevoPagado = Math.max(0, (data.montoPagado as number) - pago.monto);
      batch.update(doc(db, "prestamos", pago.prestamoId), {
        montoPagado: nuevoPagado,
        estado: nuevoEstadoPrestamo(data.montoOriginal as number, nuevoPagado),
      });
    }
    const corte = cortes.find(c => c.movimientosProcesados.includes(pago.movimientoId));
    if (corte) {
      batch.update(doc(db, "cortes_quincena", corte.id), {
        movimientosProcesados: corte.movimientosProcesados.filter(id => id !== pago.movimientoId),
        abonosAplicados: Math.max(0, corte.abonosAplicados - 1),
        montoAplicado: Math.max(0, corte.montoAplicado - pago.monto),
      });
    }
    await batch.commit();
  };

  const handleSubmitMovimiento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nuevoMovimiento.nombre || !nuevoMovimiento.monto || !user) return;
    setIsAdding(true);
    try {
      const montoNum = parseFloat(nuevoMovimiento.monto);
      const todayRange = getQuincenaRange(new Date());
      const isCurrentQuincena =
        currentRange.start.getTime() === todayRange.start.getTime() &&
        currentRange.end.getTime() === todayRange.end.getTime();

      const fechaMovimiento = isCurrentQuincena
        ? Timestamp.now()
        : Timestamp.fromDate(currentRange.start);

      // Rol del vínculo según el tipo y la selección del formulario.
      // "__nuevo__" = el egreso crea el préstamo (origen).
      const esOrigen = nuevoMovimiento.tipo === "egreso" && nuevoMovimiento.prestamoId === "__nuevo__";
      const esPagoProgramado = nuevoMovimiento.tipo === "egreso" && !!nuevoMovimiento.prestamoId && nuevoMovimiento.prestamoId !== "__nuevo__";
      const esAbonoIngreso = nuevoMovimiento.tipo === "ingreso" && !!nuevoMovimiento.prestamoId;

      if (editingId) {
        const original = movimientos.find(m => m.id === editingId);
        // Si el movimiento ya generó un abono al cerrar la quincena y se
        // cambia su monto, su préstamo o su vínculo, hay que decidir si el
        // abono también se reversa.
        if (original && original.prestamoVinculo === "pago_programado") {
          const cambioRelevante =
            original.monto !== montoNum ||
            original.prestamoId !== (esPagoProgramado ? nuevoMovimiento.prestamoId : undefined) ||
            (!esPagoProgramado && !!original.prestamoId);
          if (cambioRelevante) {
            const aplicado = await buscarAbonoAplicado(editingId);
            if (aplicado) {
              const prestamo = prestamosActivos.find(p => p.id === aplicado.prestamoId);
              if (!confirm(`Este movimiento ya generó un abono de $${aplicado.monto.toLocaleString('es-ES', { minimumFractionDigits: 2 })}${prestamo ? ` a ${prestamo.deudor}` : ""} al cerrar la quincena. Si guardas este cambio sin reversarlo, el abono quedará desfasado.\n\n¿Reversar el abono también? (Aceptar = reversar y guardar, Cancelar = no guardar)`)) {
                return;
              }
              await reversarAbono({ ...aplicado, movimientoId: editingId });
            }
          }
        }
        // Un movimiento "origen" mantiene su vínculo: el préstamo ya existe
        // y no se puede convertir en pago programado desde aquí.
        const esOrigenOriginal = original?.prestamoVinculo === "origen";
        const movementData = {
          nombre: nuevoMovimiento.nombre,
          monto: montoNum,
          tipo: nuevoMovimiento.tipo,
          userId: user.uid,
          agrupadorId: nuevoMovimiento.agrupadorId || null,
          segmentoId: config.segmentsEnabled && nuevoMovimiento.tipo === "egreso" ? (nuevoMovimiento.segmentoId || null) : null,
          prestamoId: esOrigenOriginal ? (original?.prestamoId || null) : (esPagoProgramado || esAbonoIngreso ? (nuevoMovimiento.prestamoId || null) : null),
          prestamoVinculo: esOrigenOriginal ? "origen" as const : (esPagoProgramado ? "pago_programado" as const : esAbonoIngreso ? "abono" as const : null),
        };
        await updateDoc(doc(db, "movimientos", editingId), movementData);
      } else {
        let prestamoIdFinal: string | null = null;
        let vinculoFinal: PrestamoVinculo | null = null;

        // "origen": el gasto crea el préstamo en el fondo.
        if (esOrigen) {
          const prestamoRef = await addDoc(collection(db, "prestamos"), {
            userId: user.uid,
            deudor: nuevoMovimiento.nombre.trim(),
            montoOriginal: montoNum,
            montoPagado: 0,
            estado: "pendiente",
            fechaPrestamo: fechaMovimiento,
            fechaEstimadaPago: null,
            notas: `Creado desde gasto de quincena: ${nuevoMovimiento.nombre.trim()}`,
          });
          prestamoIdFinal = prestamoRef.id;
          vinculoFinal = "origen";
        } else if (esPagoProgramado) {
          // "pago_programado": solo se guarda el vínculo, SIN crear abono.
          // El abono se crea al cerrar la quincena.
          prestamoIdFinal = nuevoMovimiento.prestamoId || null;
          vinculoFinal = "pago_programado";
        } else if (esAbonoIngreso) {
          prestamoIdFinal = nuevoMovimiento.prestamoId || null;
          vinculoFinal = "abono";
        }

        const movRef = await addDoc(collection(db, "movimientos"), {
          nombre: nuevoMovimiento.nombre,
          monto: montoNum,
          tipo: nuevoMovimiento.tipo,
          userId: user.uid,
          agrupadorId: nuevoMovimiento.agrupadorId || null,
          segmentoId: config.segmentsEnabled && nuevoMovimiento.tipo === "egreso" ? (nuevoMovimiento.segmentoId || null) : null,
          prestamoId: prestamoIdFinal,
          prestamoVinculo: vinculoFinal,
          fecha: fechaMovimiento,
        });

        // Si se vinculó a un préstamo al crear un ingreso, el abono es inmediato.
        if (esAbonoIngreso) {
          const targetPrestamo = prestamosActivos.find(p => p.id === nuevoMovimiento.prestamoId);
          if (targetPrestamo) {
            await addDoc(collection(db, "prestamo_pagos"), {
              userId: user.uid,
              prestamoId: targetPrestamo.id,
              monto: montoNum,
              fecha: fechaMovimiento,
              nota: `Abono desde ingreso quincenal: ${nuevoMovimiento.nombre}`,
              movimientoId: movRef.id,
              origen: "ingreso",
            });

            const nuevoMontoPagado = targetPrestamo.montoPagado + montoNum;
            await updateDoc(doc(db, "prestamos", targetPrestamo.id), {
              montoPagado: nuevoMontoPagado,
              estado: nuevoEstadoPrestamo(targetPrestamo.montoOriginal, nuevoMontoPagado),
            });
          }
        }
      }

      resetForm();
      setIsDrawerOpen(false);
    } catch (error) {
      console.error("Error al procesar movimiento", error);
    } finally {
      setIsAdding(false);
    }
  };

  const resetForm = () => {
    setNuevoMovimiento({ nombre: "", monto: "", tipo: "egreso", agrupadorId: "", segmentoId: "", prestamoId: "", prestamoVinculo: "" });
    setEditingId(null);
    setShowAiBadge(false);
    setLastClassifiedName("");
  };

  const handleEditClick = (mov: Movimiento) => {
    if (quincenaCerrada) {
      alert("Esta quincena está cerrada. Reábrela para editar movimientos.");
      return;
    }
    setNuevoMovimiento({
      nombre: mov.nombre,
      monto: mov.monto.toString(),
      tipo: mov.tipo,
      agrupadorId: mov.agrupadorId || "",
      segmentoId: mov.segmentoId || "",
      prestamoId: mov.prestamoVinculo === "origen" ? mov.prestamoId || "" : (mov.prestamoId || ""),
      prestamoVinculo: mov.prestamoVinculo || ""
    });
    setEditingId(mov.id);
    setIsDrawerOpen(true);
    setShowAiBadge(false);
    setLastClassifiedName(mov.nombre);
  };

  const handleDeleteMovimiento = async (mov: Movimiento, deleteEntirePlan = false) => {
    setIsDeletingMovimiento(true);
    try {
      // Si el movimiento ya generó un abono al cerrar la quincena, eliminar
      // sin reversarlo dejaría el abono desfasado: se pregunta primero.
      if (mov.prestamoVinculo === "pago_programado") {
        const aplicado = await buscarAbonoAplicado(mov.id);
        if (aplicado) {
          const prestamo = prestamosActivos.find(p => p.id === aplicado.prestamoId);
          if (!confirm(`Este movimiento ya generó un abono de $${aplicado.monto.toLocaleString('es-ES', { minimumFractionDigits: 2 })}${prestamo ? ` a ${prestamo.deudor}` : ""} al cerrar la quincena.\n\n¿Reversar el abono y eliminar el movimiento? (Cancelar = no eliminar)`)) {
            return;
          }
          await reversarAbono({ ...aplicado, movimientoId: mov.id });
        }
      }
      if (deleteEntirePlan && mov.planId) {
        const { getDocs, query: fsQuery, collection: fsColl, where: fsWhere, writeBatch: fsBatch, doc: fsDoc } = await import("firebase/firestore");
        const snap = await getDocs(fsQuery(fsColl(db, "movimientos"), fsWhere("planId", "==", mov.planId)));
        const batch = fsBatch(db);
        snap.docs.forEach(d => batch.delete(fsDoc(db, "movimientos", d.id)));
        await batch.commit();
      } else {
        await deleteDoc(doc(db, "movimientos", mov.id));
      }
      setMovimientoAEliminar(null);
    } catch (error) {
      console.error("Error al eliminar movimiento", error);
      alert("Hubo un error al eliminar el movimiento.");
    } finally {
      setIsDeletingMovimiento(false);
    }
  };

  /**
   * Cierre de quincena (bloqueo suave):
   * - Convierte los egresos con prestamoVinculo "pago_programado" de este
   *   rango en abonos del fondo (prestamo_pagos con origen "cierre_quincena").
   * - NO crea ningún movimiento nuevo en la quincena: el egreso ya está ahí.
   * - Aplica como máximo lo pendiente de cada préstamo (tope).
   * - Idempotente: los movimientos ya procesados (corte.movimientosProcesados)
   *   se saltan, así que un re-cierre tras reabrir no duplica abonos.
   */
  const handleCerrarQuincena = async () => {
    if (!user) return;
    const ahora = new Date();
    if (!esQuincenaTerminada(currentRange, ahora)) {
      const diasRestantes = Math.ceil((currentRange.end.getTime() - ahora.getTime()) / 86400000);
      if (!confirm(`Esta quincena aún no termina (termina el ${currentRange.end.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })}, faltan ${diasRestantes} ${diasRestantes === 1 ? "día" : "días"}).\n\n¿Seguro que quieres cerrarla ahora?`)) return;
    }

    setIsClosing(true);
    try {
      const yaProcesados = new Set(corteActual?.movimientosProcesados ?? []);
      const candidatos = movimientos.filter(m =>
        m.tipo === "egreso" &&
        m.prestamoVinculo === "pago_programado" &&
        m.prestamoId &&
        !yaProcesados.has(m.id)
      );

      // Todos los préstamos (no solo los activos): un pago programado puede
      // apuntar a un préstamo ya pagado o eliminado.
      const snapPrest = await getDocs(query(collection(db, "prestamos"), where("userId", "==", user.uid)));
      const prestamosMap = new Map<string, { id: string; deudor: string; montoOriginal: number; montoPagado: number; estado: string }>(
        snapPrest.docs.map(d => {
          const data = d.data();
          return [d.id, { id: d.id, deudor: data.deudor as string, montoOriginal: data.montoOriginal as number, montoPagado: data.montoPagado as number, estado: data.estado as string }];
        })
      );

      const aplicar: { mov: Movimiento; prestamo: { id: string; deudor: string; montoOriginal: number; montoPagado: number; estado: string }; montoAplicar: number; parcial: boolean }[] = [];
      const omitidos: { mov: Movimiento; motivo: string }[] = [];
      for (const m of candidatos) {
        const p = prestamosMap.get(m.prestamoId!);
        if (!p) { omitidos.push({ mov: m, motivo: "el préstamo fue eliminado" }); continue; }
        if (p.estado === "pagado") { omitidos.push({ mov: m, motivo: "el préstamo ya está pagado" }); continue; }
        const pendiente = p.montoOriginal - p.montoPagado;
        const montoAplicar = montoAAplicar(m.monto, pendiente);
        if (montoAplicar <= 0) { omitidos.push({ mov: m, motivo: "sin saldo pendiente" }); continue; }
        aplicar.push({ mov: m, prestamo: p, montoAplicar, parcial: montoAplicar < m.monto });
      }

      const total = aplicar.reduce((a, x) => a + x.montoAplicar, 0);
      const lineas = aplicar.map(x =>
        `• ${x.mov.nombre} → ${x.prestamo.deudor}: $${x.montoAplicar.toLocaleString('es-ES', { minimumFractionDigits: 2 })}${x.parcial ? ` (de $${x.mov.monto.toLocaleString('es-ES', { minimumFractionDigits: 2 })} planeados; solo quedaban $${(x.prestamo.montoOriginal - x.prestamo.montoPagado).toLocaleString('es-ES', { minimumFractionDigits: 2 })} pendientes)` : ""}`
      ).join("\n");
      const omit = omitidos.map(o =>
        `• ${o.mov.nombre}: ${o.motivo}`
      ).join("\n");

      if (!confirm(`Vas a cerrar ${currentRange.label}.\n\n${aplicar.length > 0 ? `Se aplicarán ${aplicar.length} ${aplicar.length === 1 ? "abono" : "abonos"} por $${total.toLocaleString('es-ES', { minimumFractionDigits: 2 })}:\n${lineas}` : "No hay pagos programados pendientes en esta quincena."}${omitidos.length > 0 ? `\n\nNo se aplicarán:\n${omit}` : ""}\n\n¿Confirmar cierre?`)) return;

      const fechaCierre = Timestamp.now();
      const batch = writeBatch(db);
      const nuevosProcesados = [...yaProcesados];
      // Acumular por préstamo: dos pagos al mismo préstamo en un cierre
      // deben sumar, no pisarse.
      const porPrestamo = new Map<string, { prestamo: { id: string; deudor: string; montoOriginal: number; montoPagado: number; estado: string }; totalAplicar: number }>();
      for (const x of aplicar) {
        const pagoRef = doc(collection(db, "prestamo_pagos"));
        batch.set(pagoRef, {
          userId: user.uid,
          prestamoId: x.prestamo.id,
          monto: x.montoAplicar,
          fecha: fechaCierre,
          nota: `Abono por cierre de quincena: ${x.mov.nombre}`,
          movimientoId: x.mov.id,
          origen: "cierre_quincena",
        });
        nuevosProcesados.push(x.mov.id);
        const acc = porPrestamo.get(x.prestamo.id) ?? { prestamo: x.prestamo, totalAplicar: 0 };
        acc.totalAplicar += x.montoAplicar;
        porPrestamo.set(x.prestamo.id, acc);
      }
      for (const { prestamo, totalAplicar } of porPrestamo.values()) {
        const nuevoPagado = prestamo.montoPagado + totalAplicar;
        batch.update(doc(db, "prestamos", prestamo.id), {
          montoPagado: nuevoPagado,
          estado: nuevoEstadoPrestamo(prestamo.montoOriginal, nuevoPagado),
        });
      }
      const corteRef = corteActual
        ? doc(db, "cortes_quincena", corteActual.id)
        : doc(collection(db, "cortes_quincena"));
      batch.set(corteRef, {
        userId: user.uid,
        inicio: Timestamp.fromDate(currentRange.start),
        fin: Timestamp.fromDate(currentRange.end),
        fechaCierre,
        estado: "cerrada",
        abonosAplicados: (corteActual?.abonosAplicados ?? 0) + aplicar.length,
        montoAplicado: (corteActual?.montoAplicado ?? 0) + total,
        movimientosProcesados: nuevosProcesados,
      }, { merge: true });
      await batch.commit();
      alert(`✓ Quincena cerrada. ${aplicar.length} ${aplicar.length === 1 ? "abono aplicado" : "abonos aplicados"} por $${total.toLocaleString('es-ES', { minimumFractionDigits: 2 })}.`);
    } catch (err) {
      console.error("Error al cerrar la quincena", err);
      alert("Hubo un error al cerrar la quincena.");
    } finally {
      setIsClosing(false);
    }
  };

  /**
   * Reapertura (bloqueo suave): la quincena vuelve a ser editable.
   * Los abonos ya aplicados NO se deshacen; un re-cierre solo aplica los
   * pagos que aún no están procesados.
   */
  const handleReabrirQuincena = async () => {
    if (!user || !corteActual) return;
    if (!confirm(`Vas a reabrir ${currentRange.label} (cerrada el ${corteActual.fechaCierre.toDate().toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' })}).\n\nLos abonos ya aplicados NO se deshacen; solo podrás volver a editar movimientos. ¿Reabrir?`)) return;
    setIsReopening(true);
    try {
      await updateDoc(doc(db, "cortes_quincena", corteActual.id), { estado: "reabierta" });
    } catch (err) {
      console.error("Error al reabrir la quincena", err);
      alert("Hubo un error al reabrir la quincena.");
    } finally {
      setIsReopening(false);
    }
  };

  const navNext = () => {
    setSelectedIds(new Set());
    setCurrentRange(getNextQuincena(currentRange));
  };
  const navPrev = () => {
    setSelectedIds(new Set());
    setCurrentRange(getPreviousQuincena(currentRange));
  };
  const navToday = () => {
    setSelectedIds(new Set());
    setCurrentRange(getQuincenaRange(new Date()));
  };

  const toggleSelectMode = () => {
    if (!isSelectingMode && quincenaCerrada) {
      alert("Esta quincena está cerrada. Reábrela para editar movimientos.");
      return;
    }
    if (isSelectingMode) {
      setSelectedIds(new Set());
    }
    setIsSelectingMode(!isSelectingMode);
  };

  const toggleSelectItem = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === filteredMovimientos.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredMovimientos.map(m => m.id)));
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0 || !user) return;
    if (!confirm(`¿Estás seguro de eliminar los ${selectedIds.size} movimientos seleccionados?`)) return;

    // Si alguno ya generó un abono al cerrar la quincena, el borrado en lote
    // no puede decidir la reversión: se hace uno por uno.
    const seleccionados = movimientos.filter(m => selectedIds.has(m.id));
    const conPagoProgramado = seleccionados.filter(m => m.prestamoVinculo === "pago_programado");
    if (conPagoProgramado.length > 0) {
      const ids = conPagoProgramado.map(m => m.id);
      let tieneAplicados = false;
      for (let i = 0; i < ids.length; i += 30) {
        const chunk = ids.slice(i, i + 30);
        const snap = await getDocs(query(
          collection(db, "prestamo_pagos"),
          where("userId", "==", user.uid),
          where("movimientoId", "in", chunk),
          where("origen", "==", "cierre_quincena")
        ));
        if (!snap.empty) { tieneAplicados = true; break; }
      }
      if (tieneAplicados) {
        alert("Algunos movimientos seleccionados ya generaron abonos al cerrar la quincena. Elimínalos uno por uno para decidir si reversas el abono.");
        return;
      }
    }

    setIsProcessingBulk(true);
    try {
      const batch = writeBatch(db);
      selectedIds.forEach(id => {
        batch.delete(doc(db, "movimientos", id));
      });
      await batch.commit();
      setSelectedIds(new Set());
      setIsSelectingMode(false);
    } catch (err) {
      console.error("Error al eliminar movimientos en lote", err);
      alert("Hubo un error al eliminar los movimientos.");
    } finally {
      setIsProcessingBulk(false);
    }
  };

  const handleBulkMoveQuincena = async (targetRange: QuincenaRange) => {
    if (selectedIds.size === 0 || !user) return;
    if (quincenaCerrada) {
      alert("Esta quincena está cerrada. Reábrela para mover movimientos.");
      return;
    }
    setIsProcessingBulk(true);
    try {
      const batch = writeBatch(db);
      const targetTimestamp = Timestamp.fromDate(targetRange.start);
      selectedIds.forEach(id => {
        batch.update(doc(db, "movimientos", id), {
          fecha: targetTimestamp
        });
      });
      await batch.commit();
      const count = selectedIds.size;
      setSelectedIds(new Set());
      setIsSelectingMode(false);
      setIsMoveDrawerOpen(false);
      alert(`✓ ${count} ${count === 1 ? "movimiento movido" : "movimientos movidos"} a ${targetRange.label}`);
    } catch (err) {
      console.error("Error al mover movimientos de quincena", err);
      alert("Hubo un error al mover los movimientos.");
    } finally {
      setIsProcessingBulk(false);
    }
  };

  const handleCargarRecurrentes = async () => {
    if (!user) return;
    if (quincenaCerrada) {
      alert("Esta quincena está cerrada. Reábrela para cargar movimientos.");
      return;
    }
    setIsLoadingRecurrentes(true);
    try {
      const { getDocs, query: fsQuery, collection: fsCollection, where: fsWhere } = await import("firebase/firestore");
      const snap = await getDocs(fsQuery(fsCollection(db, "movimientos_recurrentes"), fsWhere("userId", "==", user.uid)));
      if (snap.empty) {
        alert("No tienes movimientos recurrentes configurados. Agrégalos en el Dashboard.");
        return;
      }

      // Determinar la fecha a usar:
      // Si el usuario está posicionado en la quincena actual → Timestamp.now()
      // Si está en otra quincena (planeando con anticipación) → inicio del rango seleccionado
      const todayRange = getQuincenaRange(new Date());
      const isCurrentQuincena =
        currentRange.start.getTime() === todayRange.start.getTime() &&
        currentRange.end.getTime() === todayRange.end.getTime();
      const fechaMovimiento = isCurrentQuincena
        ? Timestamp.now()
        : Timestamp.fromDate(currentRange.start);

      const { writeBatch: wb, doc: fsDoc, collection: fsColl } = await import("firebase/firestore");
      const batch = wb(db);
      snap.docs.forEach(recDoc => {
        const data = recDoc.data();
        const ref = fsDoc(fsColl(db, "movimientos"));
        batch.set(ref, {
          nombre: data.nombre,
          monto: data.monto,
          tipo: data.tipo,
          fecha: fechaMovimiento,
          userId: user.uid,
          recurrente: true,
          agrupadorId: data.agrupadorId || null
        });
      });
      await batch.commit();
      alert(`✓ ${snap.size} movimientos recurrentes cargados en ${isCurrentQuincena ? "esta quincena" : currentRange.label}`);
    } catch (err) {
      console.error(err);
      alert("Error al cargar los movimientos recurrentes");
    } finally {
      setIsLoadingRecurrentes(false);
    }
  };

  const totalIngresos = movimientos.filter(m => m.tipo === "ingreso").reduce((acc, m) => acc + m.monto, 0);
  const totalEgresos = movimientos.filter(m => m.tipo === "egreso").reduce((acc, m) => acc + m.monto, 0);
  const balance = totalIngresos - totalEgresos;

  // Corte de la quincena que se está viendo (bloqueo suave: cerrada o reabierta).
  // Cálculo directo (la lista de cortes es pequeña) en lugar de useMemo:
  // el compilador no puede preservar esa memoización.
  const corteActual = corteDeRango(cortes, currentRange);
  const quincenaCerrada = corteActual?.estado === "cerrada";
  // Movimiento en edición que creó su préstamo (vínculo "origen" bloqueado)
  const movimientoEnEdicion = editingId ? movimientos.find(m => m.id === editingId) : null;
  const editandoOrigen = movimientoEnEdicion?.prestamoVinculo === "origen";
  const deudorOrigen = editandoOrigen
    ? prestamosActivos.find(p => p.id === movimientoEnEdicion?.prestamoId)?.deudor
    : undefined;

  // Cálculos para la selección múltiple
  const selectedMovimientos = useMemo(() => {
    return movimientos.filter(m => selectedIds.has(m.id));
  }, [movimientos, selectedIds]);

  const selectedTotal = useMemo(() => {
    return selectedMovimientos.reduce((acc, m) => acc + m.monto, 0);
  }, [selectedMovimientos]);

  const selectedEgresos = useMemo(() => {
    return selectedMovimientos
      .filter(m => m.tipo === "egreso")
      .reduce((acc, m) => acc + m.monto, 0);
  }, [selectedMovimientos]);

  const selectedIngresos = useMemo(() => {
    return selectedMovimientos
      .filter(m => m.tipo === "ingreso")
      .reduce((acc, m) => acc + m.monto, 0);
  }, [selectedMovimientos]);

  // Si los movimientos seleccionados salieran de esta quincena (al moverlos o eliminarlos)
  const balanceProyectado = balance - selectedIngresos + selectedEgresos;
  const deficitActual = balance < 0 ? Math.abs(balance) : 0;
  const restanteExcedente = deficitActual > 0 ? deficitActual - selectedEgresos : 0;

  const segmentCalculations = useMemo(() => {
    if (!config || !config.segmentsEnabled) return [];

    const baseAmount = totalIngresos > 0 ? totalIngresos : totalEgresos;

    return config.segments.map(s => {
      const actualSpend = movimientos
        .filter(m => m.tipo === "egreso" && m.segmentoId === s.id)
        .reduce((sum, m) => sum + m.monto, 0);

      const metaMonto = baseAmount * (s.porcentaje / 100);
      const progressPercent = metaMonto > 0 ? (actualSpend / metaMonto) * 100 : 0;
      const shareOfTotalSpend = totalEgresos > 0 ? (actualSpend / totalEgresos) * 100 : 0;

      return {
        ...s,
        actualSpend,
        metaMonto,
        progressPercent,
        shareOfTotalSpend
      };
    });
  }, [movimientos, config, totalIngresos, totalEgresos]);

  // Filtrado local sin refetch
  const filteredMovimientos = useMemo(() => {
    return movimientos.filter(m => {
      if (filterFechaDesde) {
        const desde = new Date(filterFechaDesde + "T00:00:00");
        if (m.fecha.toDate() < desde) return false;
      }
      if (filterFechaHasta) {
        const hasta = new Date(filterFechaHasta + "T23:59:59");
        if (m.fecha.toDate() > hasta) return false;
      }
      if (filterAgrupadorId) {
        if (m.agrupadorId !== filterAgrupadorId) return false;
      }
      return true;
    });
  }, [movimientos, filterFechaDesde, filterFechaHasta, filterAgrupadorId]);

  const hasActiveFilters = filterFechaDesde || filterFechaHasta || filterAgrupadorId;

  const clearFilters = () => {
    setFilterFechaDesde("");
    setFilterFechaHasta("");
    setFilterAgrupadorId("");
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <Loader2 className="w-10 h-10 animate-spin text-nu-purple" />
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-background flex flex-col items-center">
      <div className="w-full max-w-[500px] flex flex-col min-h-screen p-6">
        
        <header className="flex justify-between items-center py-6 mb-4">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-nu-purple rounded-xl shadow-lg shadow-nu-purple/20">
              <Wallet className="w-5 h-5 text-white" />
            </div>
            <span className="text-xl font-black text-nu-purple tracking-tighter">MyPocket</span>
          </div>
          {user && (
            <div className="flex items-center gap-3">
              <Link href="/dashboard" className="p-2.5 bg-slate-100 rounded-full text-slate-600 hover:text-nu-purple transition-colors">
                <LayoutDashboard className="w-5 h-5" />
              </Link>
              <button 
                onClick={() => signOut(auth)}
                className="p-2.5 bg-nu-purple-light text-nu-purple rounded-full"
              >
                <LogOut className="w-5 h-5" />
              </button>
            </div>
          )}
        </header>

        {!user ? (
          <section className="flex-1 flex flex-col justify-center items-center text-center space-y-12 py-10">
            <div className="space-y-4">
              <h2 className="text-5xl font-bold leading-tight tracking-tight">
                Controla tus <br/>
                <span className="text-nu-purple">gastos hoy.</span>
              </h2>
              <p className="text-slate-500 font-medium px-4">
                La simplicidad de MyPocket en la palma de tu mano.
              </p>
            </div>
            <Link 
              href="/login"
              className="w-full py-5 bg-nu-purple text-white text-lg font-bold rounded-[2rem] shadow-xl shadow-nu-purple/30 active:scale-95 transition-transform text-center"
            >
              Comenzar ahora
            </Link>
          </section>
        ) : (
          <div className="space-y-8 flex-1">
            
            {/* Navegación de Quincenas */}
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between bg-white border border-slate-100 p-2 rounded-2xl shadow-sm">
                <button onClick={navPrev} className="p-3 hover:bg-slate-50 rounded-xl transition-colors">
                  <ChevronLeft className="w-5 h-5 text-slate-400" />
                </button>
                <button onClick={navToday} className="flex-1 flex flex-col items-center">
                  <span className="text-[10px] font-black uppercase tracking-widest text-nu-purple mb-0.5">Periodo Actual</span>
                  <span className="text-sm font-bold text-slate-800 capitalize">{currentRange.label}</span>
                </button>
                <button onClick={navNext} className="p-3 hover:bg-slate-50 rounded-xl transition-colors">
                  <ChevronRight className="w-5 h-5 text-slate-400" />
                </button>
              </div>

              {/* Estado del cierre de quincena (bloqueo suave) */}
              <div className="flex items-center justify-between bg-white border border-slate-100 px-4 py-3 rounded-2xl shadow-sm">
                {quincenaCerrada ? (
                  <>
                    <div className="flex items-center gap-2">
                      <Lock className="w-4 h-4 text-emerald-600" />
                      <span className="text-xs font-bold text-slate-700">
                        Cerrada el {corteActual?.fechaCierre.toDate().toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' })}
                      </span>
                    </div>
                    <button
                      onClick={handleReabrirQuincena}
                      disabled={isReopening}
                      className="flex items-center gap-1.5 px-3 py-2 bg-amber-50 text-amber-700 rounded-xl text-xs font-black hover:bg-amber-100 transition-colors disabled:opacity-50"
                    >
                      {isReopening ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LockOpen className="w-3.5 h-3.5" />}
                      Reabrir
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      <span className="text-xs font-bold text-slate-500">
                        {corteActual ? "Quincena reabierta" : "Quincena abierta"}
                      </span>
                    </div>
                    <button
                      onClick={handleCerrarQuincena}
                      disabled={isClosing}
                      className="flex items-center gap-1.5 px-3 py-2 bg-nu-purple-light text-nu-purple rounded-xl text-xs font-black hover:bg-nu-purple hover:text-white transition-colors disabled:opacity-50"
                    >
                      {isClosing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      Cerrar quincena
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Balance Card Mejorada */}
            <div className="bg-nu-purple p-8 rounded-[2.5rem] text-white shadow-2xl shadow-nu-purple/20 relative overflow-hidden">
               <div className="relative z-10 text-center">
                 <p className="text-xs font-bold uppercase tracking-widest opacity-70 mb-2">Balance de la Quincena</p>
                 <h3 className="text-4xl font-black">
                   ${balance.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                 </h3>
               </div>
               {/* Decoración abstracta tipo Nu */}
               <div className="absolute top-[-20%] right-[-10%] w-40 h-40 bg-white/10 rounded-full blur-3xl" />
            </div>

            {/* Fila de Botones Utilitarios */}
            <section className="flex justify-center items-center px-2">
              <div className="flex gap-8 pb-2">
                <button 
                  onClick={() => {
                    if (quincenaCerrada) {
                      alert("Esta quincena está cerrada. Reábrela para agregar movimientos.");
                      return;
                    }
                    resetForm();
                    setIsDrawerOpen(true);
                  }}
                  className="flex flex-col items-center gap-2 group"
                >
                  <div className="w-14 h-14 bg-white border border-slate-100 rounded-2xl flex items-center justify-center shadow-sm group-active:scale-90 transition-transform text-nu-purple hover:border-nu-purple/20 transition-all">
                    <Plus className="w-6 h-6" />
                  </div>
                  <span className="text-[10px] font-bold text-slate-500">Añadir</span>
                </button>

                <button 
                  onClick={() => setIsParcialidadesOpen(true)}
                  className="flex flex-col items-center gap-2 group"
                >
                  <div className="w-14 h-14 bg-white border border-slate-100 rounded-2xl flex items-center justify-center shadow-sm group-active:scale-90 transition-transform text-nu-purple hover:border-nu-purple/20 transition-all">
                    <CardIcon className="w-6 h-6" />
                  </div>
                  <span className="text-[10px] font-bold text-slate-500">Parcialidades</span>
                </button>

                <button
                  onClick={handleCargarRecurrentes}
                  disabled={isLoadingRecurrentes}
                  className="flex flex-col items-center gap-2 group"
                >
                  <div className="w-14 h-14 bg-white border border-slate-100 rounded-2xl flex items-center justify-center shadow-sm group-active:scale-90 transition-transform text-nu-purple hover:border-nu-purple/20 transition-all">
                    {isLoadingRecurrentes
                      ? <Loader2 className="w-6 h-6 animate-spin text-nu-purple" />
                      : <Zap className="w-6 h-6" />
                    }
                  </div>
                  <span className="text-[10px] font-bold text-slate-500">Fijos</span>
                </button>

                <button 
                  onClick={() => setIsReportOpen(true)}
                  className="flex flex-col items-center gap-2 group"
                >
                  <div className="w-14 h-14 bg-white border border-slate-100 rounded-2xl flex items-center justify-center shadow-sm group-active:scale-90 transition-transform text-nu-purple hover:border-nu-purple/20 transition-all">
                    <FileText className="w-6 h-6" />
                  </div>
                  <span className="text-[10px] font-bold text-slate-500">Reporte</span>
                </button>
              </div>
            </section>

            {/* Bottom Drawer para Nuevo Movimiento */}
            <BottomDrawer 
              isOpen={isDrawerOpen} 
              onClose={() => {
                setIsDrawerOpen(false);
                resetForm();
              }} 
              title={editingId ? "Editar Movimiento" : "Nuevo Movimiento"}
            >
              <div className="space-y-8">
                <div className="flex bg-slate-100 p-1.5 rounded-2xl">
                  <button 
                    onClick={() => setNuevoMovimiento({...nuevoMovimiento, tipo: "egreso", prestamoId: "", prestamoVinculo: ""})}
                    className={`flex-1 py-3.5 rounded-xl font-black text-sm transition-all ${nuevoMovimiento.tipo === "egreso" ? "bg-white text-nu-purple shadow-md" : "text-slate-500"}`}
                  >
                    Egreso
                  </button>
                  <button 
                    disabled={editandoOrigen}
                    onClick={() => setNuevoMovimiento({...nuevoMovimiento, tipo: "ingreso", prestamoId: "", prestamoVinculo: ""})}
                    className={`flex-1 py-3.5 rounded-xl font-black text-sm transition-all ${nuevoMovimiento.tipo === "ingreso" ? "bg-white text-emerald-600 shadow-md" : "text-slate-500"} ${editandoOrigen ? "opacity-40" : ""}`}
                  >
                    Ingreso
                  </button>
                </div>

                <form onSubmit={handleSubmitMovimiento} className="space-y-6">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-4">Descripción</label>
                    <input 
                      type="text" 
                      placeholder="¿En qué gastaste?"
                      className="w-full bg-slate-50 border-2 border-transparent rounded-[1.5rem] px-6 py-5 focus:border-nu-purple focus:bg-white outline-none transition-all font-bold text-slate-800 text-lg"
                      value={nuevoMovimiento.nombre}
                      onChange={(e) => setNuevoMovimiento({...nuevoMovimiento, nombre: e.target.value})}
                      onBlur={handleDescriptionBlur}
                      required
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-4">Monto</label>
                    <div className="relative">
                      <span className="absolute left-6 top-1/2 -translate-y-1/2 font-black text-slate-300 text-xl">$</span>
                      <input 
                        type="number" 
                        placeholder="0.00"
                        step="0.01"
                        className="w-full bg-slate-50 border-2 border-transparent rounded-[1.5rem] pl-12 pr-6 py-5 focus:border-nu-purple focus:bg-white outline-none transition-all font-black text-slate-800 text-2xl"
                        value={nuevoMovimiento.monto}
                        onChange={(e) => setNuevoMovimiento({...nuevoMovimiento, monto: e.target.value})}
                        required
                      />
                    </div>
                  </div>

                  {nuevoMovimiento.tipo === "egreso" && agrupadores.length > 0 && (
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-4">Agrupador (Opcional)</label>
                      <select 
                        className="w-full bg-slate-50 border-2 border-transparent rounded-[1.5rem] px-6 py-5 focus:border-nu-purple focus:bg-white outline-none transition-all font-bold text-slate-800 text-lg appearance-none"
                        value={nuevoMovimiento.agrupadorId}
                        onChange={(e) => setNuevoMovimiento({...nuevoMovimiento, agrupadorId: e.target.value})}
                      >
                        <option value="">Sin Agrupador</option>
                        {agrupadores.map(a => (
                          <option key={a.id} value={a.id}>{a.nombre}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {editandoOrigen ? (
                    <div className="bg-amber-50 border border-amber-100 p-4 rounded-2xl space-y-1">
                      <p className="text-xs font-black text-amber-800">
                        Este gasto creó el préstamo{deudorOrigen ? `: ${deudorOrigen}` : ""}.
                      </p>
                      <p className="text-[11px] text-amber-700 font-medium">
                        El vínculo no se puede cambiar desde aquí. El préstamo se mantiene aunque elimines este movimiento.
                      </p>
                    </div>
                  ) : (nuevoMovimiento.tipo === "egreso" || prestamosActivos.length > 0) && (
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-4">Vincular a Préstamo (Opcional)</label>
                      <select 
                        className="w-full bg-slate-50 border-2 border-transparent rounded-[1.5rem] px-6 py-5 focus:border-nu-purple focus:bg-white outline-none transition-all font-bold text-slate-800 text-lg appearance-none"
                        value={nuevoMovimiento.prestamoId || ""}
                        onChange={(e) => setNuevoMovimiento({...nuevoMovimiento, prestamoId: e.target.value})}
                      >
                        <option value="">Sin Vincular a Préstamo</option>
                        {nuevoMovimiento.tipo === "egreso" && (
                          <option value="__nuevo__">Crear préstamo desde este gasto</option>
                        )}
                        {prestamosActivos.map(p => (
                          <option key={p.id} value={p.id}>
                            {nuevoMovimiento.tipo === "ingreso"
                              ? `Abonar a: ${p.deudor} (Pend: $${(p.montoOriginal - p.montoPagado).toLocaleString()})`
                              : `Pagar a: ${p.deudor} (Pend: $${(p.montoOriginal - p.montoPagado).toLocaleString()})`}
                          </option>
                        ))}
                      </select>
                      {nuevoMovimiento.tipo === "egreso" && nuevoMovimiento.prestamoId && nuevoMovimiento.prestamoId !== "__nuevo__" && (
                        <p className="text-[11px] text-slate-500 font-medium ml-4">
                          Se programa el pago para el cierre de la quincena. No se crea abono todavía.
                        </p>
                      )}
                      {nuevoMovimiento.tipo === "egreso" && nuevoMovimiento.prestamoId === "__nuevo__" && (
                        <p className="text-[11px] text-slate-500 font-medium ml-4">
                          Al guardar se creará el préstamo con este monto y quedará vinculado como origen.
                        </p>
                      )}
                    </div>
                  )}

                  {nuevoMovimiento.tipo === "egreso" && config && config.segmentsEnabled && (
                    <div className="space-y-2">
                      <div className="flex justify-between items-center ml-4 mr-2">
                        <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                          Segmento de Egreso
                        </label>
                        {isClassifying && (
                          <span className="text-[9px] font-bold text-nu-purple animate-pulse flex items-center gap-1">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Clasificando con IA...
                          </span>
                        )}
                        {showAiBadge && (
                          <span className="text-[9px] font-black uppercase tracking-widest text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full flex items-center gap-1 border border-emerald-100 animate-bounce">
                            <Sparkles className="w-2.5 h-2.5" /> Sugerido por IA ✨
                          </span>
                        )}
                      </div>
                      <select 
                        className="w-full bg-slate-50 border-2 border-transparent rounded-[1.5rem] px-6 py-5 focus:border-nu-purple focus:bg-white outline-none transition-all font-bold text-slate-800 text-lg appearance-none"
                        value={nuevoMovimiento.segmentoId || ""}
                        onChange={(e) => {
                          setNuevoMovimiento({...nuevoMovimiento, segmentoId: e.target.value});
                          setLastClassifiedName(nuevoMovimiento.nombre);
                          setShowAiBadge(false);
                        }}
                      >
                        <option value="">Sin Clasificar (Libre)</option>
                        {config.segments.map(s => (
                          <option key={s.id} value={s.id}>{s.nombre} ({s.porcentaje}%)</option>
                        ))}
                      </select>
                    </div>
                  )}

                  <button 
                    disabled={isAdding}
                    className={`w-full text-white font-black py-5 rounded-[1.5rem] transition-all flex items-center justify-center gap-3 active:scale-95 shadow-xl text-lg ${nuevoMovimiento.tipo === "egreso" ? "bg-nu-purple shadow-nu-purple/30" : "bg-emerald-600 shadow-emerald-900/20"}`}
                  >
                    {isAdding ? <Loader2 className="w-6 h-6 animate-spin" /> : (
                      <>
                        {editingId ? "Actualizar" : "Guardar"} Registro
                      </>
                    )}
                  </button>
                </form>
              </div>
            </BottomDrawer>

            <ParcialidadesDrawer 
              isOpen={isParcialidadesOpen} 
              onClose={() => setIsParcialidadesOpen(false)} 
              currentRange={currentRange}
            />

            <BottomDrawer
              isOpen={isReportOpen}
              onClose={() => setIsReportOpen(false)}
              title="Distribución de Gastos"
            >
              <div className="space-y-6">
                <div className="bg-slate-50 p-6 rounded-[2rem] border border-slate-100">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2 text-center">Total Egresos</p>
                  <h3 className="text-3xl font-black text-slate-800 text-center">
                    ${totalEgresos.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                  </h3>
                </div>

                <div className="space-y-4">
                  {/* Gastos Agrupados */}
                  {Object.entries(
                    movimientos
                      .filter(m => m.tipo === "egreso" && m.agrupadorId)
                      .reduce((acc, m) => {
                        const name = agrupadores.find(a => a.id === m.agrupadorId)?.nombre || "Agrupado";
                        acc[name] = (acc[name] || 0) + m.monto;
                        return acc;
                      }, {} as Record<string, number>)
                  ).map(([nombre, monto]) => (
                    <div key={nombre} className="flex items-center justify-between p-4 bg-white border border-slate-100 rounded-2xl">
                      <div className="flex items-center gap-3">
                        <div className="w-2 h-2 bg-nu-purple rounded-full" />
                        <span className="font-bold text-slate-700">{nombre}</span>
                      </div>
                      <span className="font-black text-slate-900">${monto.toLocaleString('es-ES', { minimumFractionDigits: 2 })}</span>
                    </div>
                  ))}

                  {/* Gastos Individuales (Sin Agrupador) */}
                  {movimientos
                    .filter(m => m.tipo === "egreso" && !m.agrupadorId)
                    .map((m) => (
                      <div key={m.id} className="flex items-center justify-between p-4 bg-white border border-slate-100 rounded-2xl border-dashed">
                        <span className="font-medium text-slate-500 text-sm italic">{m.nombre}</span>
                        <span className="font-bold text-slate-600 text-sm">${m.monto.toLocaleString('es-ES', { minimumFractionDigits: 2 })}</span>
                      </div>
                    ))}
                  
                  {movimientos.filter(m => m.tipo === "egreso").length === 0 && (
                    <div className="py-8 text-center">
                      <p className="text-slate-400 text-sm">No hay egresos en esta quincena</p>
                    </div>
                  )}
                </div>

                {/* Guía de Segmentos 50-30-20 */}
                {config && config.segmentsEnabled && segmentCalculations.length > 0 && (
                  <div className="space-y-4 pt-6 border-t border-slate-100">
                    <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                      Metas por Segmento ({totalIngresos > 0 ? "Presupuesto Real vs Meta" : "Distribución de Gastos"})
                    </h4>
                    <div className="space-y-4">
                      {segmentCalculations.map((calc) => {
                        const isOverspent = calc.actualSpend > calc.metaMonto && totalIngresos > 0;
                        return (
                          <div key={calc.id} className="space-y-2 bg-slate-50 p-4 rounded-2xl border border-slate-100">
                            <div className="flex justify-between items-center text-xs font-bold text-slate-700">
                              <div className="flex items-center gap-2">
                                <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: calc.color }} />
                                <span>{calc.nombre}</span>
                                <span className="text-[9px] text-slate-400 font-medium">({calc.porcentaje}%)</span>
                              </div>
                              <span className="font-black text-slate-900">
                                ${calc.actualSpend.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                                {totalIngresos > 0 && (
                                  <span className="text-[10px] text-slate-400 font-medium ml-1">
                                    / ${calc.metaMonto.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                                  </span>
                                )}
                              </span>
                            </div>
                            
                            {/* Barra de progreso */}
                            <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden relative">
                              <div 
                                className="h-full rounded-full transition-all duration-500"
                                style={{ 
                                  width: `${Math.min(totalIngresos > 0 ? calc.progressPercent : calc.shareOfTotalSpend, 100)}%`,
                                  backgroundColor: isOverspent ? "#ef4444" : calc.color
                                }}
                              />
                            </div>

                            <div className="flex justify-between items-center text-[9px] font-bold">
                              <span className={isOverspent ? "text-red-500 font-black" : "text-slate-400"}>
                                {totalIngresos > 0 
                                  ? `${calc.progressPercent.toFixed(0)}% del límite presupuestado`
                                  : `${calc.shareOfTotalSpend.toFixed(0)}% del gasto total`
                                }
                              </span>
                              {isOverspent && (
                                <span className="text-red-500 font-black animate-pulse flex items-center gap-0.5">
                                  ⚠️ Límite excedido
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <button 
                  onClick={() => setIsReportOpen(false)}
                  className="w-full py-4 bg-slate-100 text-slate-600 font-bold rounded-2xl hover:bg-slate-200 transition-colors"
                >
                  Cerrar Reporte
                </button>
              </div>
            </BottomDrawer>

            {/* Lista Mobile */}
            <section className="space-y-4 pb-32">
              {/* Botón de filtros y selección múltiple */}
              <div className="flex items-center justify-between px-2">
                <h4 className="font-black text-slate-400 uppercase text-[10px] tracking-widest">Actividad de la Quincena</h4>
                <div className="flex items-center gap-2">
                  <button
                    onClick={toggleSelectMode}
                    className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95 ${
                      isSelectingMode 
                        ? "bg-nu-purple text-white shadow-md shadow-nu-purple/20" 
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    {isSelectingMode ? "Cancelar" : "Seleccionar"}
                  </button>
                  {hasActiveFilters && (
                    <button
                      onClick={clearFilters}
                      className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest text-red-400 bg-red-50 px-2 py-1 rounded-full"
                    >
                      <X className="w-3 h-3" />
                      Limpiar
                    </button>
                  )}
                  <button
                    onClick={() => setIsFilterOpen(true)}
                    className={`p-1.5 rounded-xl transition-colors ${hasActiveFilters ? "bg-nu-purple text-white" : "bg-slate-100 text-slate-500"}`}
                  >
                    <SlidersHorizontal className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Sub-bar para Selección Múltiple */}
              {isSelectingMode && (
                <div className="bg-purple-50/80 border border-purple-100 p-3.5 rounded-2xl space-y-2">
                  <div className="flex items-center justify-between">
                    <button
                      onClick={toggleSelectAll}
                      className="text-xs font-black text-nu-purple flex items-center gap-2 active:scale-95 transition-transform"
                    >
                      <div className={`w-4.5 h-4.5 rounded border flex items-center justify-center transition-all ${selectedIds.size === filteredMovimientos.length && filteredMovimientos.length > 0 ? "bg-nu-purple border-nu-purple text-white" : "border-slate-300 bg-white"}`}>
                        {selectedIds.size === filteredMovimientos.length && filteredMovimientos.length > 0 && <Check className="w-3 h-3 stroke-[3]" />}
                      </div>
                      {selectedIds.size === filteredMovimientos.length && filteredMovimientos.length > 0 ? "Desmarcar todos" : "Seleccionar todos"}
                    </button>
                    <span className="text-xs font-bold text-slate-500">
                      {selectedIds.size} de {filteredMovimientos.length} seleccionados
                    </span>
                  </div>

                  {selectedIds.size > 0 && (
                    <div className="pt-2 border-t border-purple-100/90 flex items-center justify-between text-xs">
                      <span className="font-bold text-slate-600">Suma seleccionada:</span>
                      <span className="font-black text-nu-purple text-sm">
                        ${selectedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Bottom Drawer para Filtros */}
              <BottomDrawer
                isOpen={isFilterOpen}
                onClose={() => setIsFilterOpen(false)}
                title="Filtrar Movimientos"
              >
                <div className="space-y-8 pb-4">
                  <div className="space-y-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-2">Rango de Fechas</p>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500 ml-4">Desde</label>
                        <input
                          type="date"
                          value={filterFechaDesde}
                          onChange={e => setFilterFechaDesde(e.target.value)}
                          className="w-full bg-slate-50 border-2 border-transparent rounded-2xl px-4 py-4 focus:border-nu-purple focus:bg-white outline-none transition-all font-bold text-slate-700 text-sm"
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-[10px] font-bold uppercase tracking-widest text-slate-500 ml-4">Hasta</label>
                        <input
                          type="date"
                          value={filterFechaHasta}
                          onChange={e => setFilterFechaHasta(e.target.value)}
                          className="w-full bg-slate-50 border-2 border-transparent rounded-2xl px-4 py-4 focus:border-nu-purple focus:bg-white outline-none transition-all font-bold text-slate-700 text-sm"
                        />
                      </div>
                    </div>
                  </div>

                  {agrupadores.length > 0 && (
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-4">Agrupador</label>
                      <select
                        value={filterAgrupadorId}
                        onChange={e => setFilterAgrupadorId(e.target.value)}
                        className="w-full bg-slate-50 border-2 border-transparent rounded-2xl px-6 py-5 focus:border-nu-purple focus:bg-white outline-none transition-all font-bold text-slate-800 text-lg appearance-none"
                      >
                        <option value="">Todos los agrupadores</option>
                        {agrupadores.map(a => (
                          <option key={a.id} value={a.id}>{a.nombre}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-400">
                      {filteredMovimientos.length} resultados encontrados
                    </p>
                    <button
                      onClick={() => setIsFilterOpen(false)}
                      className="px-8 py-4 bg-nu-purple text-white font-black rounded-2xl shadow-lg shadow-nu-purple/20 active:scale-95 transition-transform"
                    >
                      Aplicar Filtros
                    </button>
                  </div>
                </div>
              </BottomDrawer>
              <div className="space-y-3">
                {filteredMovimientos.map((m) => (
                  <div 
                    key={m.id}
                    onClick={() => {
                      if (isSelectingMode) {
                        toggleSelectItem(m.id);
                      } else {
                        handleEditClick(m);
                      }
                    }}
                    className={`group border p-5 rounded-2xl flex items-center justify-between shadow-sm active:bg-slate-50 transition-all cursor-pointer ${
                      isSelectingMode && selectedIds.has(m.id)
                        ? "bg-purple-50/60 border-nu-purple/40 ring-1 ring-nu-purple/30"
                        : "bg-white border-slate-50"
                    }`}
                  >
                    <div className="flex items-center gap-4">
                      {isSelectingMode && (
                        <div className={`w-5 h-5 rounded-lg border-2 transition-all flex items-center justify-center shrink-0 ${
                          selectedIds.has(m.id) 
                            ? "bg-nu-purple border-nu-purple text-white shadow-sm" 
                            : "border-slate-300 bg-white"
                        }`}>
                          {selectedIds.has(m.id) && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                        </div>
                      )}
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${m.tipo === "ingreso" ? "bg-emerald-100 text-emerald-600" : "bg-nu-purple-light text-nu-purple"}`}>
                        {m.tipo === "ingreso" ? <ArrowUpCircle className="w-5 h-5" /> : <ArrowDownCircle className="w-5 h-5" />}
                      </div>
                      <div>
                        <h4 className="font-bold text-slate-800 text-sm leading-none mb-1">{m.nombre}</h4>
                        <div className="flex items-center gap-2">
                          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-tight">
                            {m.fecha?.toDate().toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })}
                          </p>
                          {m.planId && (
                            <span className="text-[9px] bg-amber-50 text-amber-600 px-1.5 py-0.5 rounded-md font-black uppercase">Plan</span>
                          )}
                          {m.agrupadorId && (
                            <span className="text-[9px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded-md font-black uppercase">
                              {agrupadores.find(a => a.id === m.agrupadorId)?.nombre || "Agrupado"}
                            </span>
                          )}
                          {m.prestamoVinculo === "pago_programado" && (
                            <span className="text-[9px] bg-emerald-50 text-emerald-600 px-1.5 py-0.5 rounded-md font-black uppercase">
                              Pago prog.
                            </span>
                          )}
                          {m.prestamoVinculo === "origen" && (
                            <span className="text-[9px] bg-amber-50 text-amber-600 px-1.5 py-0.5 rounded-md font-black uppercase">
                              Origen préstamo
                            </span>
                          )}
                          {m.prestamoVinculo === "abono" && (
                            <span className="text-[9px] bg-emerald-50 text-emerald-600 px-1.5 py-0.5 rounded-md font-black uppercase">
                              Abono
                            </span>
                          )}
                          {config && config.segmentsEnabled && m.segmentoId && (
                            <span 
                              className="text-[9px] px-1.5 py-0.5 rounded-md font-black uppercase text-white"
                              style={{ backgroundColor: config.segments.find(s => s.id === m.segmentoId)?.color || "#820ad1" }}
                            >
                              {config.segments.find(s => s.id === m.segmentoId)?.nombre || "Segmento"}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <span className={`font-black text-base ${m.tipo === "ingreso" ? "text-emerald-600" : "text-slate-900"}`}>
                        {m.tipo === "ingreso" ? "+" : "-"}${m.monto.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                      </span>
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          if (quincenaCerrada) {
                            alert("Esta quincena está cerrada. Reábrela para eliminar movimientos.");
                            return;
                          }
                          setMovimientoAEliminar(m);
                        }}
                        className="p-2 text-slate-200 hover:text-red-500 transition-all"
                        aria-label={`Eliminar ${m.nombre}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
                {filteredMovimientos.length === 0 && (
                  <div className="py-12 text-center">
                    <p className="text-slate-400 font-medium">
                      {hasActiveFilters ? "Sin resultados para los filtros aplicados" : "No hay registros en este periodo"}
                    </p>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* Floating Action Bar para Selección Múltiple */}
        {isSelectingMode && selectedIds.size > 0 && (
          <div className="fixed bottom-20 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] max-w-[460px] z-[95] bg-slate-900/95 backdrop-blur-md text-white p-4 rounded-3xl shadow-2xl border border-slate-800 animate-in fade-in slide-in-from-bottom-5">
            {/* Encabezado: Monto seleccionado y proyección en el presupuesto */}
            <div className="flex items-start justify-between gap-3 mb-3 pb-3 border-b border-slate-800/80">
              <div>
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Seleccionado</span>
                  <span className="bg-nu-purple text-white text-[10px] font-black px-1.5 py-0.2 rounded-full">
                    {selectedIds.size}
                  </span>
                </div>
                <div className="text-xl font-black text-white leading-none">
                  ${selectedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                </div>
                {selectedEgresos > 0 && selectedIngresos > 0 && (
                  <p className="text-[10px] text-slate-400 mt-1 font-medium">
                    Egresos: -${selectedEgresos.toLocaleString('es-ES', { minimumFractionDigits: 2 })} · Ingresos: +${selectedIngresos.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                  </p>
                )}
              </div>

              {/* Indicador de presupuesto / balance de la quincena */}
              <div className="text-right">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block mb-1">
                  {deficitActual > 0 ? "Excedente Quincenal" : "Balance Proyectado"}
                </span>

                {deficitActual > 0 ? (
                  <div>
                    {restanteExcedente > 0 ? (
                      <span className="inline-block text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 px-2 py-0.5 rounded-lg">
                        Falta: ${restanteExcedente.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                      </span>
                    ) : (
                      <span className="inline-block text-[11px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-lg">
                        ✓ Excedente cubierto
                      </span>
                    )}
                    <div className="text-[10px] text-slate-400 mt-1 font-medium">
                      ${balance.toLocaleString('es-ES', { minimumFractionDigits: 0 })} → <span className={balanceProyectado >= 0 ? "text-emerald-400 font-bold" : "text-amber-400 font-bold"}>${balanceProyectado.toLocaleString('es-ES', { minimumFractionDigits: 0 })}</span>
                    </div>
                  </div>
                ) : (
                  <div>
                    <span className={`text-base font-black ${balanceProyectado >= 0 ? "text-emerald-400" : "text-amber-400"}`}>
                      ${balanceProyectado.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                    </span>
                    <span className="text-[10px] text-slate-400 block font-medium">
                      (actual: ${balance.toLocaleString('es-ES', { minimumFractionDigits: 0 })})
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Fila de botones */}
            <div className="flex items-center gap-2">
              <button
                onClick={() => setIsMoveDrawerOpen(true)}
                disabled={isProcessingBulk}
                className="flex-1 bg-nu-purple hover:bg-nu-purple/90 text-white py-2.5 px-3 rounded-2xl text-xs font-bold flex items-center justify-center gap-2 transition-all active:scale-95 shadow-md shadow-nu-purple/30"
              >
                <CalendarDays className="w-4 h-4" />
                Mover de quincena
              </button>

              <button
                onClick={handleBulkDelete}
                disabled={isProcessingBulk}
                className="bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/20 px-3 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition-all active:scale-95"
                title="Eliminar seleccionados"
              >
                {isProcessingBulk ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                <span className="hidden sm:inline">Eliminar</span>
              </button>

              <button
                onClick={() => setSelectedIds(new Set())}
                className="p-2.5 text-slate-400 hover:text-white bg-slate-800 hover:bg-slate-700 rounded-2xl transition-colors active:scale-95"
                title="Limpiar selección"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Drawer para Mover de Quincena */}
        <BottomDrawer
          isOpen={isMoveDrawerOpen}
          onClose={() => setIsMoveDrawerOpen(false)}
          title="Mover Movimientos de Quincena"
        >
          <div className="space-y-6">
            <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500 font-medium">Movimientos seleccionados:</span>
                <span className="text-xs font-black text-slate-800">{selectedIds.size}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500 font-medium">Suma total a mover:</span>
                <span className="text-base font-black text-nu-purple">
                  ${selectedTotal.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                </span>
              </div>
              {selectedEgresos > 0 && (
                <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between text-[11px]">
                  <span className="text-slate-500 font-medium">Balance resultante de esta quincena:</span>
                  <span className={`font-black ${balanceProyectado >= 0 ? "text-emerald-600" : "text-amber-600"}`}>
                    ${balanceProyectado.toLocaleString('es-ES', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-3">
              {/* Opción 1: Siguiente quincena */}
              <button
                onClick={() => handleBulkMoveQuincena(getNextQuincena(currentRange))}
                disabled={isProcessingBulk}
                className="w-full bg-white border-2 border-slate-100 hover:border-nu-purple p-4 rounded-2xl flex items-center justify-between text-left transition-all group active:scale-98"
              >
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-nu-purple-light text-nu-purple rounded-xl group-hover:bg-nu-purple group-hover:text-white transition-colors">
                    <ChevronRight className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Siguiente Quincena</span>
                    <h4 className="font-bold text-slate-800 text-sm capitalize">{getNextQuincena(currentRange).label}</h4>
                  </div>
                </div>
                <MoveRight className="w-5 h-5 text-slate-300 group-hover:text-nu-purple transition-colors" />
              </button>

              {/* Opción 2: Quincena anterior */}
              <button
                onClick={() => handleBulkMoveQuincena(getPreviousQuincena(currentRange))}
                disabled={isProcessingBulk}
                className="w-full bg-white border-2 border-slate-100 hover:border-nu-purple p-4 rounded-2xl flex items-center justify-between text-left transition-all group active:scale-98"
              >
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-slate-100 text-slate-600 rounded-xl group-hover:bg-nu-purple group-hover:text-white transition-colors">
                    <ChevronLeft className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Quincena Anterior</span>
                    <h4 className="font-bold text-slate-800 text-sm capitalize">{getPreviousQuincena(currentRange).label}</h4>
                  </div>
                </div>
                <MoveRight className="w-5 h-5 text-slate-300 group-hover:text-nu-purple transition-colors" />
              </button>

              {/* Opción 3: Próximas quincenas */}
              <div className="pt-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-2 mb-2 block">
                  Otras Quincenas Futuras
                </label>
                <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                  {getNextNQuincenas(currentRange, 6).slice(2).map((qRange, idx) => (
                    <button
                      key={idx}
                      onClick={() => handleBulkMoveQuincena(qRange)}
                      disabled={isProcessingBulk}
                      className="w-full bg-slate-50 hover:bg-white border border-slate-100 hover:border-nu-purple p-3.5 rounded-xl flex items-center justify-between text-left transition-all text-xs font-bold text-slate-700 capitalize"
                    >
                      <span>{qRange.label}</span>
                      <span className="text-[10px] text-nu-purple font-bold">Mover aquí →</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              onClick={() => setIsMoveDrawerOpen(false)}
              className="w-full py-4 bg-slate-100 text-slate-600 font-bold rounded-2xl hover:bg-slate-200 transition-colors"
            >
              Cancelar
            </button>
          </div>
        </BottomDrawer>

        {movimientoAEliminar && (
          <div
            className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 px-6 backdrop-blur-sm"
            onClick={() => !isDeletingMovimiento && setMovimientoAEliminar(null)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !isDeletingMovimiento) setMovimientoAEliminar(null);
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-movement-title"
              aria-describedby="delete-movement-description"
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl"
            >
              <h2 id="delete-movement-title" className="text-lg font-black text-slate-900">
                ¿Eliminar este movimiento?
              </h2>
              <p id="delete-movement-description" className="mt-2 text-sm text-slate-500">
                {movimientoAEliminar.nombre} · {movimientoAEliminar.tipo === "egreso" ? "Gasto" : "Ingreso"} de{" "}
                ${movimientoAEliminar.monto.toLocaleString("es-ES", { minimumFractionDigits: 2 })}
              </p>
              {movimientoAEliminar.planId && (
                <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs font-medium text-amber-800">
                  Este movimiento pertenece a un plan de parcialidades. Elige si quieres eliminar solo este pago o todo el plan.
                </p>
              )}
              <div className="mt-6 flex flex-col gap-2">
                <button
                  type="button"
                  autoFocus
                  disabled={isDeletingMovimiento}
                  onClick={() => setMovimientoAEliminar(null)}
                  className="w-full rounded-2xl bg-slate-100 py-3 font-bold text-slate-600 transition-colors hover:bg-slate-200 disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isDeletingMovimiento}
                  onClick={() => handleDeleteMovimiento(movimientoAEliminar)}
                  className="w-full rounded-2xl border border-red-100 bg-red-50 py-3 font-bold text-red-600 transition-colors hover:bg-red-100 disabled:opacity-50"
                >
                  {isDeletingMovimiento ? "Eliminando..." : movimientoAEliminar.planId ? "Eliminar solo este pago" : "Eliminar movimiento"}
                </button>
                {movimientoAEliminar.planId && (
                  <button
                    type="button"
                    disabled={isDeletingMovimiento}
                    onClick={() => handleDeleteMovimiento(movimientoAEliminar, true)}
                    className="w-full rounded-2xl bg-red-600 py-3 font-bold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
                  >
                    {isDeletingMovimiento ? "Eliminando..." : "Eliminar todo el plan"}
                  </button>
                )}
              </div>
            </section>
          </div>
        )}

        <Navbar />
      </div>
    </main>
  );
}
