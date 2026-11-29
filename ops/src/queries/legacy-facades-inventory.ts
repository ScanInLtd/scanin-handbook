/**
 * Read-only inventory of the retired "facades" experiment, before its purge
 * (docs/ats/coordinate-transformation-spec.md §3).
 *
 *   ats/{id} + ats/{id}/facades/{id}   — the old settings screen's collections
 *   work-sensors/{id}.facade           — the old per-sensor link
 *   work-sensors with `sources`        — virtual sensors (the old tilt rotation read their source's facade)
 *
 * Usage: ./go.sh run src/queries/legacy-facades-inventory.ts
 */
import { db } from "../lib/firebase";
import { run } from "../lib/cli";

run(async () => {
  const atsSnap = await db.collection("ats").get();
  console.log(`ats docs: ${atsSnap.size}`);
  let facadeTotal = 0;
  for (const ats of atsSnap.docs) {
    const facades = await ats.ref.collection("facades").get();
    facadeTotal += facades.size;
    console.log(`  ats/${ats.id}  ${JSON.stringify(ats.data())}  facades: ${facades.size}`);
    for (const f of facades.docs) console.log(`    facades/${f.id}  ${JSON.stringify(f.data())}`);
  }
  console.log(`facade docs: ${facadeTotal}`);

  const sensors = await db.collection("work-sensors").select("facade", "type", "name", "location", "sources", "active").get();
  const withField = sensors.docs.filter((d) => d.get("facade") !== undefined);
  const withAts = withField.filter((d) => !!d.get("facade")?.atsId);
  const byType: Record<string, number> = {};
  for (const d of withField) byType[d.get("type") || "(none)"] = (byType[d.get("type") || "(none)"] || 0) + 1;
  console.log(`\nwork-sensors: ${sensors.size} total, ${withField.length} have a facade field (${JSON.stringify(byType)}), ${withAts.length} with a non-empty facade.atsId`);
  const byAts: Record<string, number> = {};
  for (const d of withAts) byAts[d.get("facade").atsId] = (byAts[d.get("facade").atsId] || 0) + 1;
  console.log(`  non-empty atsId by value: ${JSON.stringify(byAts)}`);
  const extraKeys = new Set<string>();
  for (const d of withField) Object.keys(d.get("facade") || {}).forEach((k) => extraKeys.add(k));
  console.log(`  keys seen inside facade: ${[...extraKeys].join(", ") || "(none)"}`);

  const virtual = sensors.docs.filter((d) => Array.isArray(d.get("sources")) && d.get("sources").length > 0);
  const virtualTilts = virtual.filter((d) => d.get("type") === "tilt");
  console.log(`\nvirtual sensors (sources[]): ${virtual.length}, of which type tilt: ${virtualTilts.length}`);
  for (const d of virtualTilts) {
    console.log(`  ${d.id}  "${d.get("name") || ""}"  active=${d.get("active")}  site=${d.get("location")?.site}  sources=${JSON.stringify(d.get("sources"))}`);
  }
});
