/**
 * Purge the data of the retired "facades" experiment (docs/ats/coordinate-transformation-spec.md §3.3, step A2).
 * Hillel 2026-11-29: the experiment never worked and is unusable; remove every trace. The new system
 * (one transformation per station, ats-stations/{gatewayId}) shares nothing with it. The UI code was
 * removed in scanin-web-platform 84c520f.
 *
 * Applied 2026-11-29: 9 docs deleted, `facade` removed from 292 sensors
 * (backup out/legacy-facades-backup-2026-11-29T07-33-26-628Z.json). Safe to repeat: re-run after the
 * purged UI build is deployed, because the old live UI still writes `facade` when a prism is saved.
 *
 *   1. delete ats/{id}/facades/{id} and ats/{id}        (the old settings screen's collections)
 *   2. delete the `facade` field on every work-sensors doc that has it
 *
 * Nothing reads these to produce a value (inventory: src/queries/legacy-facades-inventory.ts).
 *
 * Usage: ./go.sh run src/oneoff/2026-11-29-purge-legacy-facades.ts [--apply]
 * Undo:  ./go.sh run src/oneoff/2026-11-29-purge-legacy-facades.ts --undo=out/<backup>.json [--apply]
 *        (the backup is written before any delete; --undo restores the docs and the field as they were)
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { FieldValue } from "firebase-admin/firestore";
import { db } from "../lib/firebase";
import { BatchWriter, confirmApply, parseArgs, run, str } from "../lib/cli";

type Backup = {
  takenAt: string;
  docs: { path: string; data: FirebaseFirestore.DocumentData }[];
  sensorFacade: { id: string; facade: unknown }[];
};

run(async () => {
  const args = parseArgs();

  const undo = str(args.undo);
  if (undo) {
    const backup: Backup = JSON.parse(fs.readFileSync(undo, "utf8"));
    console.log(`Restore from ${undo} (taken ${backup.takenAt}): ${backup.docs.length} docs, facade field on ${backup.sensorFacade.length} sensors`);
    if (!(await confirmApply(args, `restore ${backup.docs.length} ats docs + facade on ${backup.sensorFacade.length} sensors`))) return;
    const w = new BatchWriter();
    for (const d of backup.docs) await w.set(db.doc(d.path), d.data, false);
    for (const s of backup.sensorFacade) await w.update(db.doc(`work-sensors/${s.id}`), { facade: s.facade as any });
    await w.flush();
    console.log(`✅ restored: ${w.committed} writes`);
    return;
  }

  // 1. READ + plan
  const backup: Backup = { takenAt: new Date().toISOString(), docs: [], sensorFacade: [] };
  const deletes: FirebaseFirestore.DocumentReference[] = [];
  const atsSnap = await db.collection("ats").get();
  let facadeDocs = 0;
  for (const ats of atsSnap.docs) {
    const subs = await ats.ref.listCollections();
    const unexpected = subs.map((c) => c.id).filter((id) => id !== "facades");
    if (unexpected.length) throw new Error(`${ats.ref.path} has unexpected subcollections: ${unexpected.join(", ")} — not part of the facades experiment, stopping`);
    const facades = await ats.ref.collection("facades").get();
    facadeDocs += facades.size;
    for (const f of facades.docs) {
      backup.docs.push({ path: f.ref.path, data: f.data() });
      deletes.push(f.ref);
    }
    backup.docs.push({ path: ats.ref.path, data: ats.data() });
    deletes.push(ats.ref);
  }

  const sensors = await db.collection("work-sensors").select("facade", "type").get();
  const withFacade = sensors.docs.filter((d) => d.get("facade") !== undefined);
  for (const d of withFacade) backup.sensorFacade.push({ id: d.id, facade: d.get("facade") });
  const nonEmpty = withFacade.filter((d) => !!d.get("facade")?.atsId).length;
  const byType: Record<string, number> = {};
  for (const d of withFacade) byType[d.get("type") || "(none)"] = (byType[d.get("type") || "(none)"] || 0) + 1;

  // 2. SHOW
  console.log(`ats docs to delete:      ${atsSnap.size}  (${atsSnap.docs.map((d) => `${d.id} "${d.get("name") ?? ""}"`).join(", ") || "none"})`);
  console.log(`facade docs to delete:   ${facadeDocs}`);
  console.log(`sensors losing 'facade': ${withFacade.length} of ${sensors.size}  ${JSON.stringify(byType)}  (${nonEmpty} with a non-empty atsId)`);
  withFacade.slice(0, 3).forEach((d) => console.log(`  e.g. work-sensors/${d.id}  facade=${JSON.stringify(d.get("facade"))}`));

  if (!deletes.length && !withFacade.length) {
    console.log("Nothing to purge.");
    return;
  }

  // 3. GUARD
  if (!(await confirmApply(args, `delete ${facadeDocs} facade docs + ${atsSnap.size} ats docs, remove 'facade' from ${withFacade.length} sensors`))) return;

  // 4. BACKUP, then WRITE
  const outDir = path.resolve(__dirname, "../../out");
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `legacy-facades-backup-${backup.takenAt.replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(backup, null, 2));
  console.log(`backup: ${file}`);

  const w = new BatchWriter();
  for (const ref of deletes) await w.delete(ref);
  for (const d of withFacade) await w.update(d.ref, { facade: FieldValue.delete() });
  await w.flush();
  console.log(`✅ done: ${w.committed} writes (${deletes.length} deletes, ${withFacade.length} field removals)`);
});
