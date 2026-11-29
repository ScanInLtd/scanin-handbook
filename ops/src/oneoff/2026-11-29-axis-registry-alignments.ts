/**
 * ATS station transformation — register the two building-aligned prism axes
 * (docs/ats/coordinate-transformation-spec.md §5.4, step A3). Approved by Hillel 2026-11-29.
 * Applied 2026-11-29 (axesVersion 1 → 2). The file name predates the "one transformation per
 * station" decision; it is kept because the registry's axesSource points at it.
 *
 * Adds to devices-types/sensors/devices/prism.axes:
 *   LongitudinalDisplacement  movement along the building line (mm)
 *   TransverseDisplacement    movement perpendicular to it (mm)
 * The bridge writes these fields only for prisms of a station that has a transformation
 * (ats-stations/{gatewayId}.transform). The UI, functions and reports read the registry, so the
 * axes appear there without code changes; an axis with no data and no thresholds stays hidden,
 * so prisms of other stations look the same as before.
 *
 * No defaultThresholds on purpose (spec §5.4): defaults go to every new prism, including those
 * of stations without a transformation. `chart-axes` (legacy readers) is not touched.
 *
 * Same contract as the Settings → Sensor Types editor: a transaction guarded by axesVersion, which
 * bumps it and appends a before/after entry to prism/history.
 *
 * Usage: ./go.sh run src/oneoff/2026-11-29-axis-registry-alignments.ts [--apply]
 * Undo:  ./go.sh run src/oneoff/2026-11-29-axis-registry-alignments.ts --undo [--apply]   (removes the two keys)
 */
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../lib/firebase";
import { confirmApply, parseArgs, run } from "../lib/cli";

const SOURCE = "handbook ops/src/oneoff/2026-11-29-axis-registry-alignments.ts";
const REF = db.doc("devices-types/sensors/devices/prism");

const axis = (he: string, en: string, order: number) => ({
  label: { he, en },
  unit: "mm",
  role: "measurement",
  order,
  chart: true,
  report: true,
  alertable: true,
  suspectJump: 100,
});

const NEW_AXES: Record<string, ReturnType<typeof axis>> = {
  LongitudinalDisplacement: axis("תזוזה לאורך הציר", "Longitudinal", 5),
  TransverseDisplacement: axis("תזוזה בניצב לציר", "Transverse", 6),
};

const same = (a: unknown, b: unknown) => {
  const canon = (v: any): any =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
};

run(async () => {
  const args = parseArgs();
  const undo = args.undo === true;

  // 1. READ + plan
  const snap = await REF.get();
  if (!snap.exists) throw new Error(`${REF.path} missing`);
  const cur = snap.data()!;
  const axes = cur.axes || {};
  const version = typeof cur.axesVersion === "number" ? cur.axesVersion : 0;

  const changes = Object.entries(NEW_AXES)
    .map(([key, def]) => ({ field: `axes.${key}`, key, before: axes[key] ?? null, after: undo ? null : def }))
    .filter((c) => !same(c.before, c.after));
  const takenOrders = Object.entries(axes).filter(([k]) => !(k in NEW_AXES)).map(([k, a]: [string, any]) => `${k}=${a.order}`);

  // 2. SHOW
  console.log(`${REF.path}  axesVersion ${version}  axes: ${Object.keys(axes).join(", ")}`);
  console.log(`existing orders: ${takenOrders.join(", ")}`);
  if (!changes.length) {
    console.log(undo ? "Nothing to undo: the two axes are not in the registry." : "Nothing to do: both axes are already registered with this content.");
    return;
  }
  for (const c of changes) console.log(`  ${c.field}\n    before=${JSON.stringify(c.before)}\n    after =${JSON.stringify(c.after)}`);
  console.log(`  axesVersion ${version} → ${version + 1}, + 1 history entry`);

  // 3. GUARD
  if (!(await confirmApply(args, `${undo ? "remove" : "add"} ${changes.map((c) => c.key).join(" + ")} ${undo ? "from" : "to"} ${REF.path}.axes`))) return;

  // 4. WRITE (transaction guarded by axesVersion, like the UI editor)
  await db.runTransaction(async (tx) => {
    const fresh = (await tx.get(REF)).data() || {};
    const freshVersion = typeof fresh.axesVersion === "number" ? fresh.axesVersion : 0;
    if (freshVersion !== version) throw new Error(`registry changed meanwhile (axesVersion ${freshVersion}, planned on ${version}) — re-run`);
    const now = Date.now();
    const update: Record<string, unknown> = { axesVersion: version + 1, axesUpdatedAt: now, axesSource: SOURCE };
    for (const c of changes) update[c.field] = undo ? FieldValue.delete() : c.after;
    tx.update(REF, update);
    tx.set(REF.collection("history").doc(), {
      at: now,
      by: SOURCE,
      version: version + 1,
      changes: changes.map(({ field, before, after }) => ({ field, before, after })),
    });
  });
  console.log(`✅ done: ${changes.length} axis ${undo ? "removed" : "added"}, axesVersion ${version + 1}`);
});
