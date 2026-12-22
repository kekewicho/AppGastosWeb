import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebaseAdmin";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { hashApiKey } from "@/lib/apiKeys";
import {
  MAX_QUINCENAS_LOOKAHEAD,
  getQuincenaRangeInTimeZone,
  getZonedQuincenaRanges,
  normalizeTimeZone,
  resolveWebhookDate,
  type CorteResumen,
  type MovimientoResumen,
  type QuincenaMotivo,
  type RecurrenteResumen,
} from "@/lib/webhookCapacity";

/**
 * Webhook API para MyPocket
 *
 * Este endpoint permite a automatizaciones de terceros (Zapier, Make, IFTTT,
 * scripts propios, etc.) insertar movimientos de forma remota, autenticándose
 * con la API Key personal generada por el usuario en su pantalla de
 * Configuración (sección "Automatizaciones").
 *
 * Si el usuario activa `webhookAutoAdvanceDate` en Ajustes, los movimientos
 * se registran en la siguiente quincena abierta con capacidad suficiente
 * (usando sus movimientos recurrentes como estimación cuando una quincena aún
 * no tiene ingresos registrados).
 *
 * Headers requeridos:
 * - x-api-key: La API Key personal del usuario.
 *
 * Payload (JSON):
 * {
 *   "nombre": "Descripción del gasto",
 *   "monto": 123.45,
 *   "tipo": "ingreso" | "egreso",
 *   "agrupador": "Nombre o ID del agrupador" (opcional)
 * }
 *
 * Nota de seguridad: el usuario NO se envía en el payload. Se resuelve en el
 * servidor a partir del hash de la API Key (usando Firebase Admin SDK, que
 * omite las reglas de seguridad de Firestore), para evitar que cualquiera
 * con una clave válida pueda registrar movimientos a nombre de otro usuario.
 */

export async function POST(request: Request) {
  try {
    const apiKey = request.headers.get("x-api-key");

    if (!apiKey) {
      return NextResponse.json({ error: "Falta el header x-api-key" }, { status: 401 });
    }

    // 1. Resolver el usuario dueño de la API Key a partir de su hash.
    const db = getAdminDb();
    const hash = hashApiKey(apiKey.trim());
    const lookupRef = db.collection("api_key_lookup").doc(hash);
    const lookupSnap = await lookupRef.get();

    if (!lookupSnap.exists || lookupSnap.data()?.revoked) {
      return NextResponse.json({ error: "API Key inválida o revocada" }, { status: 401 });
    }

    const userId = lookupSnap.data()?.userId;
    if (!userId) {
      return NextResponse.json({ error: "API Key inválida" }, { status: 401 });
    }

    // 2. Validar campos obligatorios del movimiento.
    let body: Record<string, unknown>;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "El cuerpo de la petición debe ser JSON válido" }, { status: 400 });
    }
    const { nombre, monto, tipo } = body;
    if (!nombre || monto === undefined || monto === null || !tipo) {
      return NextResponse.json({ error: "Faltan campos obligatorios" }, { status: 400 });
    }
    if (tipo !== "ingreso" && tipo !== "egreso") {
      return NextResponse.json({ error: "El campo 'tipo' debe ser 'ingreso' o 'egreso'" }, { status: 400 });
    }
    const montoNum = parseFloat(monto as string);
    if (Number.isNaN(montoNum)) {
      return NextResponse.json({ error: "El campo 'monto' debe ser numérico" }, { status: 400 });
    }

    // 3. Resolver agrupador (opcional).
    const rawAgrupadorInput = body.agrupadorId ?? body.agrupador ?? body.agrupador_nombre ?? body.agrupadorNombre;
    let agrupadorId: string | null = null;

    if (typeof rawAgrupadorInput === "string" && rawAgrupadorInput.trim().length > 0) {
      const targetAgrupador = rawAgrupadorInput.trim();

      // a) Verificar si coincide directamente con el ID de un agrupador del usuario
      const directDocSnap = await db.collection("agrupadores").doc(targetAgrupador).get();
      if (directDocSnap.exists && directDocSnap.data()?.userId === userId) {
        agrupadorId = directDocSnap.id;
      } else {
        // b) Buscar por nombre (insensible a mayúsculas/minúsculas)
        const agrupadoresSnap = await db.collection("agrupadores")
          .where("userId", "==", userId)
          .get();

        const matchDoc = agrupadoresSnap.docs.find((d) => {
          const nombreAgr = d.data().nombre;
          return typeof nombreAgr === "string" && nombreAgr.trim().toLowerCase() === targetAgrupador.toLowerCase();
        });

        if (matchDoc) {
          agrupadorId = matchDoc.id;
        } else {
          // c) Si no existe por ID ni por nombre, crearlo automáticamente para el usuario
          const newAgrRef = await db.collection("agrupadores").add({
            nombre: targetAgrupador,
            userId
          });
          agrupadorId = newAgrRef.id;
        }
      }
    }

    // 4. Determinar la fecha de registro (ajuste opcional por capacidad y cierres).
    // Si cualquier consulta o cálculo opcional falla (p. ej. índice faltante),
    // se registra el movimiento con la fecha actual para no perder automatizaciones.
    const now = new Date();
    let fechaRegistro = now;
    let fechaAjustada = false;
    let quincenaLabel: string | null = null;
    let quincenaMotivo: QuincenaMotivo = "desactivado";

    try {
      const userConfigSnap = await db.collection("user_configs").doc(userId).get();
      const userConfigData = userConfigSnap.exists ? userConfigSnap.data() : undefined;
      const autoAdvanceEnabled = userConfigData?.webhookAutoAdvanceDate === true;
      const timeZone = normalizeTimeZone(userConfigData?.webhookTimeZone);

      quincenaLabel = getQuincenaRangeInTimeZone(now, timeZone).label;

      if (autoAdvanceEnabled) {
        const ranges = getZonedQuincenaRanges(now, MAX_QUINCENAS_LOOKAHEAD, timeZone);
        const horizonStart = Timestamp.fromDate(ranges[0].start);
        const horizonEnd = Timestamp.fromDate(ranges[ranges.length - 1].end);

        const [movimientosSnap, cortesSnap, recurrentesSnap] = await Promise.all([
          db.collection("movimientos")
            .where("userId", "==", userId)
            .where("fecha", ">=", horizonStart)
            .where("fecha", "<=", horizonEnd)
            // Mismo orden que page.tsx y ahorros/page.tsx para reutilizar el índice (userId ASC, fecha DESC).
            .orderBy("fecha", "desc")
            .get(),
          db.collection("cortes_quincena")
            .where("userId", "==", userId)
            .get(),
          db.collection("movimientos_recurrentes")
            .where("userId", "==", userId)
            .get(),
        ]);

        const movimientos: MovimientoResumen[] = [];
        for (const docSnap of movimientosSnap.docs) {
          const data = docSnap.data();
          const itemTipo = data.tipo;
          const itemMonto = Number(data.monto);
          const fechaMs = data.fecha?.toMillis?.();
          if ((itemTipo !== "ingreso" && itemTipo !== "egreso") || !Number.isFinite(itemMonto) || typeof fechaMs !== "number") {
            continue;
          }
          movimientos.push({
            monto: itemMonto,
            tipo: itemTipo,
            fechaMs,
            recurrente: data.recurrente === true,
          });
        }

        const cortes: CorteResumen[] = [];
        for (const docSnap of cortesSnap.docs) {
          const data = docSnap.data();
          const inicioMs = data.inicio?.toMillis?.();
          const finMs = data.fin?.toMillis?.();
          const estado = data.estado;
          if ((estado !== "cerrada" && estado !== "reabierta") || typeof inicioMs !== "number" || typeof finMs !== "number") {
            continue;
          }
          cortes.push({ inicioMs, finMs, estado });
        }

        const recurrentes: RecurrenteResumen[] = [];
        for (const docSnap of recurrentesSnap.docs) {
          const data = docSnap.data();
          const itemTipo = data.tipo;
          const itemMonto = Number(data.monto);
          if ((itemTipo !== "ingreso" && itemTipo !== "egreso") || !Number.isFinite(itemMonto)) {
            continue;
          }
          recurrentes.push({ monto: itemMonto, tipo: itemTipo });
        }

        const resolved = resolveWebhookDate({
          now,
          timeZone,
          tipo,
          monto: montoNum,
          movimientos,
          cortes,
          recurrentes,
        });

        fechaRegistro = resolved.fecha;
        fechaAjustada = resolved.adjusted;
        quincenaLabel = resolved.range.label;
        quincenaMotivo = resolved.motivo;
      }
    } catch (autoDateError) {
      console.error(
        "Error al calcular fecha automática en webhook (se usará fecha actual):",
        autoDateError
      );
      fechaRegistro = now;
      fechaAjustada = false;
      quincenaMotivo = "error_fallback";
    }

    // 5. Insertar en Firestore.
    const docRef = await db.collection("movimientos").add({
      userId,
      nombre,
      monto: montoNum,
      tipo,
      fecha: Timestamp.fromDate(fechaRegistro),
      agrupadorId: agrupadorId ?? null,
      source: "webhook"
    });

    // 6. Registrar el último uso de la API Key (sin bloquear la respuesta si falla).
    lookupRef.update({ lastUsedAt: FieldValue.serverTimestamp() }).catch((err) =>
      console.error("No se pudo actualizar lastUsedAt de la API Key:", err)
    );

    return NextResponse.json({
      success: true,
      id: docRef.id,
      agrupadorId: agrupadorId ?? null,
      fecha: fechaRegistro.toISOString(),
      fechaAjustada,
      quincena: quincenaLabel,
      quincenaMotivo
    });

  } catch (error) {
    console.error("Error en Webhook:", error);
    return NextResponse.json({ error: "Error interno del servidor" }, { status: 500 });
  }
}
