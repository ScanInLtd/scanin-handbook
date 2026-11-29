# ATS station transformation — building-aligned axes, computed at the bridge

_Status: **design approved** (Hillel, 2026-11-29). Decisions so far:_

1. _Transform at ingestion in `scanin-svc-mqtt-bridge`; the result is saved in Firestore._
2. _The old "facades" experiment is purged completely; nothing of it is reused (§3, done)._
3. _**One transformation per station.** All the station's prisms use it. It is not like a baseline: when it changes, the whole history is recalculated, with no alerts._

_Progress: A1 (UI purge), A2 (data purge), A3 (registry axes) are done. See §10._

_Repos: `scanin-svc-mqtt-bridge`, `scanin-svc-firebase-functions`, `scanin-web-platform`, handbook `ops/`._

## 1. Goal

ATS samples carry displacements in the station's **site frame**: fixed, but arbitrary, set by where the station was founded (`ats-monitoring-concept.md` §2). On site, the useful directions are **along the building line** and **perpendicular to it**.

Each station has at most one **transformation**: a direction in its site frame, defined by two prisms or by a typed angle. For every prism sample of that station, two extra axes are stored:

| Field | Meaning |
|---|---|
| `LongitudinalDisplacement` | movement along the building line (mm) |
| `TransverseDisplacement` | movement perpendicular to it (mm) |

The raw site-frame fields (`EastingDisplacement`, `NorthingDisplacement`, `e`, `n`, …) are written unchanged, and every transformed value is computed from them. Height is not affected.

The two axes always describe the station's **current** transformation over the whole history. There are no versions and no per-period transformations.

The UI, reports and alerts get the two axes through the axis registry and contain no transformation math.

## 2. Naming

| Term | Used for |
|---|---|
| **station transformation** (`transform`) | the one direction definition stored on the station doc |
| longitudinal / transverse | the two axes; standard wording (Leica GeoMoS "Profiles" use the same pair) |
| ~~facade~~ | nothing; retired with the old experiment |
| ~~baseline~~ | not used here; it already means the zero reading (`baseline-events`) |

## 3. Purge of the old "facades" experiment — done

| Step | What | State |
|---|---|---|
| A1 | `scanin-web-platform`: all facades code, route, settings entry and the per-sensor ATS picker removed | Committed `84c520f` |
| A2 | Firestore: 8 `ats/*/facades/*` docs, 1 `ats/*` doc deleted; `facade` field removed from 292 sensors | Applied 2026-11-29 (301 writes). Backup: `ops/out/legacy-facades-backup-2026-11-29T07-33-26-628Z.json`; undo with `--undo=<backup>` |

Verified after A2 with `src/queries/legacy-facades-inventory.ts`: 0 `ats` docs, 0 facade docs, 0 sensors with a `facade` field.

Until the A1 build is deployed to hosting, the live UI still writes `facade: {atsId: ""}` when a prism's settings are saved. Re-run the purge script after the deploy; it is safe to repeat.

The old `ats` collection is gone and stays unused. The new station doc lives in a different collection (§5.1).

## 4. The math

Site frame: `e` = east, `n` = north, metres. Displacements `de`, `dn` in mm.

### 4.1 Direction from two prisms

P1 = `(e1, n1)`, P2 = `(e2, n2)`, from each prism's latest sample.

```
Δe = e2 − e1        Δn = n2 − n1        L = √(Δe² + Δn²)
α  = atan2(Δe, Δn)                  azimuth of the building line, clockwise from site north
```

Manual mode: the user types `α` in degrees, same convention.

### 4.2 The two axes

```
Longitudinal = sL · ( de·sin α + dn·cos α )
Transverse   = sT · ( de·cos α − dn·sin α )
```

- With `sL = sT = +1`: positive longitudinal is from P1 toward P2; positive transverse is to the **right** when looking from P1 to P2.
- `sL`, `sT` are `+1` or `−1` (`longitudinalSign`, `transverseSign`). They let the user choose, for example, "positive = away from the building".
- The origin doesn't appear: a displacement is a difference, so translation cancels.
- Check: `Longitudinal² + Transverse² = de² + dn²`.

Example: `α = 90°` (the line runs due east). Then `Longitudinal = de` and `Transverse = −dn`: movement to the south is positive transverse, which is to the right when facing east.

### 4.3 Zero readings rotate the same way

The charted value of an axis is `raw − initial`, where `initial` comes from the baseline event in force. The formula is linear, so applying it to an event's `(E₀, N₀)` gives the `initial` of the two new axes, and the new axes are zero at exactly the moments E and N are. Baseline events themselves are not added or removed by a transformation change.

### 4.4 Guards

- `L < 0.05 m`: the UI refuses to save.
- `de_mm` or `dn_mm` missing or not finite: no transformed fields on that sample.
- `held` and `suspect` samples are transformed like any other; their flags are unchanged.

## 5. Firestore schema

### 5.1 `ats-stations/{gatewayId}` (new)

One doc per station, keyed by the station's MQTT gateway id (`ATS-5`, `ats-7`, …), the same key as `ats-station-health/{gatewayId}`. It is a separate collection because the bridge overwrites the whole `ats-station-health` doc on every health message, so settings can't live there.

```jsonc
{
  "schemaVersion": 1,

  "transform": {                         // null or absent = the station has no transformation
    "atsSiteId": "DeVinci-1",            // the station's siteId this direction was defined for
    "method": "two-points",              // "two-points" | "manual"
    "points": [                          // two-points only: what was picked and the positions used
      { "sensorId": "…", "name": "C1", "e": 100.1234, "n": 200.5678, "sampleTime": 1764400000000 },
      { "sensorId": "…", "name": "C4", "e": 112.9999, "n": 200.1100, "sampleTime": 1764400000000 }
    ],
    "azimuthDeg": 92.03,                 // α, clockwise from site north — the value everything uses
    "longitudinalSign": 1,
    "transverseSign": -1,
    "origin": { "e": 100.1234, "n": 200.5678 },   // optional; not used by the two axes
    "updatedAt": 1764400123456,          // ms; set by the UI on every save
    "updatedBy": "…"
  },

  "recalc": {                            // written by functions only
    "transformAt": 1764400123456,        // which transform this run is for
    "status": "running",                 // "running" | "done" | "failed"
    "startedAt": 1764400125000, "finishedAt": null,
    "sensorsTotal": 48, "sensorsDone": 12, "samplesUpdated": 30412,
    "errors": []
  }
}
```

`atsSiteId` is a safety check, not a second key: a station's site frame belongs to one site. If the station is moved to another site and starts sending a different `siteId`, the old direction is meaningless there, so it is not applied until the transformation is redefined.

### 5.2 Which prisms belong to a station

No field on the sensor. A sensor belongs to station `G` when an `ats-device-map/{G}-{point}` entry points to it. This is the routing table the bridge already uses, and `resolveStationProject` in functions already lists a station's sensors this way.

### 5.3 `work-sensors/{id}/data-log/{ms}` — added fields

```jsonc
{
  // existing fields unchanged
  "LongitudinalDisplacement": 1.23,     // mm
  "TransverseDisplacement": -0.87,      // mm
  "transformAt": 1764400123456          // transform.updatedAt of the parameters that produced these values
}
```

Present only on samples of a station that has a transformation. A missing field means "not transformed"; readers must not treat it as 0.

`transformAt` is a completeness marker, not a version history: a sample is up to date when its `transformAt` equals the station's `transform.updatedAt`. It lets the recalculation resume after a failure and lets a query prove that a run is complete.

### 5.4 Axis registry — done (A3)

`devices-types/sensors/devices/prism.axes` now has both keys (applied 2026-11-29 by `ops/src/oneoff/2026-11-29-axis-registry-alignments.ts`, `axesVersion` 1 → 2, undo with `--undo`):

| Key | label.he | label.en | unit | order | chart | report | alertable | suspectJump |
|---|---|---|---|---|---|---|---|---|
| `LongitudinalDisplacement` | תזוזה לאורך הציר | Longitudinal | mm | 5 | ✓ | ✓ | ✓ | 100 |
| `TransverseDisplacement` | תזוזה בניצב לציר | Transverse | mm | 6 | ✓ | ✓ | ✓ | 100 |

Effect today: none on charts and reports (an axis with no data and no thresholds is hidden). One visible change: the threshold editor of every prism now lists the two axes as "לא מתריע". Thresholds set there on a station without a transformation never fire, because the samples have no such field.

No `defaultThresholds` for the two axes: defaults go to every new prism, including those on stations without a transformation.

## 6. Bridge (`scanin-svc-mqtt-bridge`)

### 6.1 New module `src/services/atsTransformService.js`

| Function | Does |
|---|---|
| `init()` | One `onSnapshot` listener on `ats-stations` → in-memory `Map<gatewayId, transform>`. Same pattern as the firmware listener. An edit reaches the bridge within seconds; no restart |
| `transformFor(gatewayId, siteId)` | The cached transform when it exists and `transform.atsSiteId === siteId`; else `null`. Gateway ids are compared case-insensitively |
| `apply(sensorData, transform)` | Pure function, §4.2. Returns the three §5.3 fields, or `{}` when a guard in §4.4 fails |

No per-sample Firestore read: the station is known from the message itself (`sensorData.gateway_id`, or the device id without its `-{pointId}` suffix).

### 6.2 Where it is applied

- `scaninHandler.processAtsSample` → `storeAtsSample(sensorId, timestamp, sensorData, transform)` merges `apply(...)` into the doc it already writes.
- `createAtsSensorAndMap` (a new prism's first sample): the seeded `initial-value` and the `ats-setup` baseline event also get the two axes, computed from the same first sample, so a new prism starts at zero on them too.

### 6.3 Failure behaviour

- An error in the transformation path is caught and logged; the sample is stored with the raw fields. A transformation problem never drops a sample. The marker in §5.3 makes such samples visible, and the next recalculation fills them.
- Listener down: the last cached transformations keep being used.

### 6.4 Tests

`npm test` is a stub in this repo. `apply` is pure, so add a `node:test` file for it: the §4.2 example, both sign flips, the magnitude check, missing inputs, site mismatch.

## 7. Recalculating history (functions) — no alerts

### 7.1 When it runs

A Firestore trigger on `ats-stations/{gatewayId}` runs when the transformation's parameters change: `azimuthDeg`, either sign, `atsSiteId`, or the transformation being added or removed. It ignores writes that only touch `recalc` or the descriptive fields.

It always covers the **whole history of every prism of the station**. Setting a transformation for the first time is the same operation as changing it.

### 7.2 What it does

The trigger writes `recalc` (`status: running`, `transformAt`), lists the station's sensors (§5.2) and creates one task per sensor, each handled by its own function invocation. This is the fan-out pattern `processDataRequest` already uses (`data-requests/{id}/tasks/{sensorId}`); here the tasks are `ats-stations/{gatewayId}/recalc-tasks/{transformAt}_{sensorId}`.

Per sensor:

1. **Samples.** Page through the data-log. For each sample that has `EastingDisplacement` and `NorthingDisplacement` and whose `transformAt` differs from the current one, update the three §5.3 fields. If the transformation was removed, delete the three fields instead.
2. **Zero readings.** For each `baseline-events` doc whose `initial` has E and N, set the two axes in `initial` by §4.3; do the same on the sensor's `initial-value` mirror.
3. **Smoothing.** Run the existing `recomputeSmoothingCore` over the sensor's whole range, so `smooth` and `eval` exist for the two axes.
4. **Alert memory.** Set the sensor's `status.axes` and `alert_state.axes` entries for the two axes to match the newest recalculated sample (level and reference value), without creating an alert.
5. Mark the task done and add to `recalc.sensorsDone` / `samplesUpdated`. When all tasks are done, set `status: done` and `finishedAt`.

If the transformation is edited again while a run is in progress, tasks of the older run stop when they see that their `transformAt` is no longer the station's, and the new run covers everything. A failed task is retried; it resumes from the samples whose marker is still old.

New samples that arrive during a run are written by the bridge with the new parameters already.

### 7.3 Why no alert or notification can go out

| Path | Why it stays silent |
|---|---|
| Threshold alerts | `checkThresholds` fires on sample **creation** only. The recalculation only updates existing samples. No other trigger watches `data-log` |
| Smoothing recompute | `recomputeSmoothingCore` never alerts and never touches `alerts`, `status` or `alert_state` (its documented contract; it is the tool already used after baseline changes) |
| First live sample after the change | Step 4 leaves the alert memory equal to the recalculated state, so the next sample is compared with the right level and reference. Without this step, a prism already beyond a threshold on a new axis would raise one alert each, and the old reference value could flag a false "implausible jump" |
| WhatsApp / email | `handleAlerts` and the multi-sensor rules run only when an `alerts/{id}` doc is created; the recalculation creates none |
| Data-integrity notices | The recalculation raises none. `detectLevelShifts` watches E, N and Height only; the two new axes are deliberately not added there, since a shift on them is the same shift already detected on E/N |

A real change of level on a later live sample alerts normally.

### 7.4 Size

A prism measured every 1.5 h has about 6,000 samples a year. One task handles one sensor: about 15 batched writes per year of data, plus the smoothing pass. A station with 60 prisms and a year of history is about 360,000 sample updates, spread over 60 parallel tasks.

### 7.5 Manual run and verification

- `scripts/recalc-ats-transform.js` in the functions repo (next to `recompute-smoothing.js`) runs the same core for one station from a terminal, with a dry run. Used for the first station and for retries.
- `ops/src/queries/ats-transform.ts` (read-only): the station's transformation and `recalc` state, and per sensor the number of samples whose `transformAt` is not current. A complete run shows 0 everywhere.

## 8. Other components

| Component | Change |
|---|---|
| functions `checkThresholds` | None in code. It evaluates every registered, alertable axis that has a threshold and a numeric value. **Condition:** only in projects on `prismAxes: 'registry'`. In projects on the legacy prism rule, only Height and TwoD alert; the two axes are charted but never alert |
| functions `ats/atsStationHealth.ts` `processAtsEvent` (:302) | **Required.** Station re-baseline / iron events set `initial` to 0 for a hardcoded list of four axes. Add the two new axes |
| functions `setBaseline` (`applyBaseline`) | **Required.** It computes `initial` only for axes that have thresholds. For a prism of a station with a transformation, also set the two axes from the event's E/N by §4.3, so they are zeroed even when they have no thresholds |
| functions `detectLevelShifts`, `smoothing.ts` fallback lists | None (§7.3; the registry supplies `suspectJump`) |
| web-platform | Setup UI (§9). Charts, sidebar, threshold editor: no change |
| reports | None (`prepareReportDataV2` takes axes from the registry) |
| prism-daily | None. Its `daily*` axes are out of the registry |
| hexagon-ats-ingestion | Out of scope. Email-ingested prisms have no MQTT station; if wanted later, their station key would be the group in `PRISM%<group>%<point>` |

## 9. Setup UI (web-platform)

One card per station, on the ATS station screen in Settings (admin). No per-prism setting.

1. The card shows the station, its current site id and its prisms.
2. Define the direction:
   - **Two prisms:** pick P1 and P2 from the station's prisms. The card reads each one's latest sample (`e`, `n`) and shows the distance, the azimuth and a small sketch with the positive directions.
   - **Manual:** type the azimuth in degrees.
3. Two switches: reverse longitudinal, reverse transverse.
4. Save. Because a save rewrites the whole history of all the station's prisms, the confirmation says so and gives the number of prisms.
5. While `recalc.status` is `running`, the card shows progress (`sensorsDone / sensorsTotal`) and the save button is disabled. `done` shows the finish time; `failed` shows the errors.
6. "Remove transformation" clears `transform`; the two axes disappear from the station's prisms after the run.

Thresholds: saving a transformation sets none. They are set per prism in the normal threshold editor, which already lists the two axes. The card states whether the project is on `prismAxes: 'registry'`, since alerts on the two axes need it (§8).

Firestore rules: `ats-stations` falls under the authenticated catch-all, like the other ATS collections. Restricting writes to admins belongs with the rules owner.

## 10. Rollout

| Step | Repo | Content | State |
|---|---|---|---|
| A1 | web-platform | Purge the old facades code | Done, committed `84c520f`; not confirmed deployed |
| A2 | handbook ops | Purge the old data | Done 2026-11-29 |
| A3 | handbook ops | Register the two axes | Done 2026-11-29 |
| A4 | functions | Recalculation trigger + per-sensor task (§7); `processAtsEvent` and `setBaseline` changes (§8); CLI (§7.5) | To do |
| A5 | mqtt-bridge | `atsTransformService`, `storeAtsSample`, `createAtsSensorAndMap`, tests (§6) | To do |
| A6 | web-platform | Station card (§9) | To do |
| A7 | handbook ops | `queries/ats-transform.ts`; first station end to end: save, watch the run, verify 0 stale samples and 0 new alerts | To do |

A4 and A5 change nothing until a station doc with a `transform` exists. Deploy A4 before A6, so that the first save in the UI triggers the recalculation.

## 11. Limits to know

- **Station frame re-base.** `azimuthDeg` is expressed in the station's site frame. A deliberate frame re-base (`ats-monitoring-concept.md` §4.11, not built yet) rotates that frame; the transformation must be redefined afterwards. Add this step to that task when it is built.
- **Station moved to another site.** The transformation stops applying when the station's `siteId` changes (§5.1) until it is redefined. History from the previous site keeps the values it had.
- **Samples without E/N displacement** (very old or partial docs) get no transformed fields.
