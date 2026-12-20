# Feature classification — computed, derived and labelled outputs

Status: draft, 2026-12-07. Roadmap task C2 (`docs/roadmap.md`).

Scope: every value the software computes, derives or labels on its own, as
opposed to values a person types and the software merely stores and prints.
Each row was checked in the code at the cited location; nothing here is taken
from documentation alone. This document describes behaviour. It draws no
regulatory conclusion — that is task D1, owned by an external professional.

Read against commit `35c32d4` plus the uncommitted working tree of 2026-12-07.
Other work was in progress in `packages/api-gateway` at the time (server
start-up/configuration); none of it touched the functions cited below.

Paths are relative to the repository root. Abbreviations: `api` =
`packages/api-gateway/src`, `client` = `packages/client-secretary/src`,
`labels` = `packages/shared-labels/src`, `bridge` =
`packages/dicom-bridge/dicom_bridge`.

## 1. Implemented — clinical values and labels

| # | Feature | Input | Output | Exact rule as coded | Where shown | Doctor can override today? | Clinical decision it could influence |
|---|---|---|---|---|---|---|---|
| 1 | **IPS / ABI, per side** — `api/db/reports.ts` `computeIps`, called from `createReport`; live preview duplicate in `client/features/reportFeatures/ips.ts` `computeIpsPreview` | Four systolic pressures typed by the doctor (ankle right/left, arm right/left, mmHg) | `mi_ips_droit`, `mi_ips_gauche` (number, 2 decimals), stored in `reports` | `ankle(side) ÷ max(arm right, arm left)`, rounded with `Math.round(x*100)/100`. Same denominator for both sides. A side's result is `null` when that side's ankle pressure or either arm pressure is missing (the other ankle is not required). Since 2026-12-21: the API accepts a pressure only if it is a finite number `> 0` and `≤ 400` mmHg (`400 PRESSURE_OUT_OF_RANGE` otherwise, `api/validation/reports.ts` `PRESSURE_MAX_MMHG`; the form applies the same bounds), and `computeIps` itself returns `null` — never `Infinity` or `NaN` — for any zero, negative or non-finite pressure. No interpretive label is attached to the number | Form: read-only row "IPS (calculé)", recomputed as the doctor types. PDF: `IPS : <value>` on each side's line. The four raw pressures are stored but **not** printed in the PDF | **No.** IPS is not an input: the form has no field for it and `validateCreateReport` (`api/validation/reports.ts`) does not read one from the request. The only levers are leaving a pressure empty (no IPS) or commenting in the free-text findings | Presence/severity of lower-limb arterial disease (AOMI), suspicion of incompressible arteries. The PDF prints the interpretation bands next to it (row 5) |
| 2 | **Aorta diameter band** — `api/pdf/report-pdf.ts` `classifyAorteDiameter` | `reports.aorte_diametre` (free text in the DB and API; the current form restricts it to a number) | One of `Normal`, `Ectasie`, `Anévrisme`, or the unresolved string `Normal/Ectasie/Anévrisme` | Extract every number in the text (`/\d+(?:[.,]\d+)?/g`). If there is not exactly one, or it is not finite → unresolved string. Otherwise, with comma read as decimal point: `< 25` → Normal; `≥ 25 and < 30` → Ectasie; `≥ 30` → Anévrisme. The unit is not checked (the number is assumed to be mm); a sign is ignored | PDF only: `Diamètre antéro-postérieur : 22 mm (Normal)`. **Not shown in the form** — the doctor first sees the band in the generated PDF. Not stored | **No.** There is no field to set or suppress the band. Through the current form the diameter is always a single number, so a band is always printed. (Only a non-form API call with a range or prose yields the unresolved string.) | Whether the abdominal aorta is reported as normal, ectatic or aneurysmal — follow-up interval, referral |
| 3 | **Flux derived from Spectre** — `labels/arteries.ts` `fluxForSpectre`, used in `api/pdf/report-pdf.ts` `buildReportPdf` | Spectre chosen by the doctor per artery and side (`monophasique` / `diphasique` / `triphasique` / not examined), six lower-limb arteries | Text clause `Flux : laminaire` or `Flux : amortie`, or nothing | `triphasique` → `laminaire`; `monophasique` → `amortie`; anything else (including `diphasique`) → no clause | PDF only, on the artery's line after `Spectre : …`. **Not shown in the form.** Never stored | **No.** There is no Flux input. The clause follows the spectre; the only way to avoid it is to choose `diphasique` or leave the artery unexamined | Characterisation of flow in a lower-limb artery (normal vs damped), which feeds the assessment of arterial disease |
| 4 | **Aorta diameter unit** — `api/pdf/report-pdf.ts` `formatAorteDiametre` | `reports.aorte_diametre` | The same text with ` mm` appended | Appended only when the trimmed value matches `/^[\d.,\s]+$/` (digits, dot, comma, spaces); otherwise printed as stored | PDF | No (follows the input) | Reading of the diameter's unit; a value typed in another unit would be printed as mm |
| 5 | **Fixed reference notes ("Repères")** — `api/pdf/report-pdf.ts` constants `TSA_REFERENCE_NOTE`, `AORTE_REFERENCE_NOTE`, `MI_REFERENCE_NOTE` | None (static text) | An 8 pt paragraph of interpretation thresholds under each region | Printed whenever the region has any content. Text as coded — TSA: ACI VSM `< 180 cm/s` no stenosis, `180-230` moderate, `> 230` severe; vertebral flow anterograde normal / retrograde pathological. Aorta: normal `< 25 mm`, ectasie `25 à 29 mm`, anévrisme `> 30 mm`. Lower limbs: triphasique normal, diphasique early arteriopathy, monophasique pathological; IPS normal `1,00 à 1,40`, `< 0,90` = AOMI, `> 1,40` = médiacalcose. The notes are not computed from the entered data | PDF | **No.** Cannot be edited or switched off; there is no setting for them | They sit beside the measured values and give the reader the cut-offs to interpret them with. Note: the aorta note says anévrisme `> 30 mm` while row 2 classifies exactly 30 as Anévrisme, and the note leaves 29–30 undefined while row 2 classifies it as Ectasie |
| 6 | **Risk-factor line** — `labels/riskFactors.ts` `formatRiskFactorList`; used in `api/pdf/report-pdf.ts` and `api/routes/worklist.ts` | The patient's **latest** `risk_factors` row (8 booleans, ticked by the secretary) | One French line, e.g. `Diabète, HTA, Tabagisme`, or `null` | Keeps the keys whose value is `1`, in the fixed order diabetes, hypertension, cholesterol, obesity, vertigo, carotid_bruit, avc, smoking; maps to the fixed labels `Diabète, HTA, Dyslipidémie, Obésité, Vertiges, Souffle carotidien, AVC, Tabagisme`; joins with `, `. `null` when none is set | PDF: `Bilan vasculaire : …` (fallback `Aucun antécédent renseigné.`). Worklist: `additional_patient_history` → DICOM `AdditionalPatientHistory` (0010,21B0), tag omitted when `null` (`bridge/mapping.py`). Report-builder header shows the same factors as "Antécédents" | Indirectly: by changing the ticked factors on the patient file (this appends a new entry). The wording and order are fixed. The PDF always uses the latest entry at the time the PDF is requested, not the entry that existed when the report was written | Context for the examination (cardiovascular risk profile) as read by the doctor on the scanner and by the report's recipient |
| 7 | **Age** — `client/features/patientFeatures/PatientListHelper.ts` `calculateAge` | `patients.dob`, the browser's current date | Whole years | Year difference, minus 1 if this year's birthday has not yet occurred (local date) | Patient list, patient file header, intake form next to the date of birth. Not in the PDF, not in the worklist (both carry the date of birth itself) | No (follows the date of birth) | None directly; display aid for identity checking |
| 8 | **Pressure plausibility warning** — `client/features/reportFeatures/ips.ts` `isPressureOutOfRange` | Each typed systolic pressure | Amber message "Valeur inhabituelle — vérifier la saisie" | Shown when the value is `< 60` or `> 300` mmHg, within the hard bounds of row 1 (`> 0`, `≤ 400`), which are a separate, blocking validation error | Form only | Yes — advisory, does not block saving, not stored | None intended (typing-error check); it does not look at the IPS |
| 9 | **Gendered wording** — `api/pdf/report-pdf.ts` `bornLabel`, `sexLabel` | `patients.sex` | `née` / `né` / `né(e)` (continuation-page header) and `féminin` / `masculin` / `non précisé` (identity line) | `F` / `M` / anything else | PDF | No (follows the sex field) | None |
| 10 | **Omission of empty regions and fixed fallbacks** — `api/pdf/report-pdf.ts` `buildReportPdf` | Which report fields are filled | A region (heading, fields, reference note) is printed or left out | A region prints only if one of its fields has content; none → `Aucun résultat renseigné.`; empty conclusion → `Non renseignée.`; a side or artery with nothing entered prints nothing. The title line `Compte rendu : Echodoppler des TSA, de la aorte abdominal, et des membres inférieurs et IPS` is fixed and always names all three regions | PDF | No | A reader may infer from an absent region that it was not examined |

## 2. Implemented — administrative derivations (no clinical value)

| # | Feature | Input | Output | Rule as coded | Where shown | Override? | Decision it could influence |
|---|---|---|---|---|---|---|---|
| 11 | **Accession number** — `api/db/patients.ts` `nextAccessionNumber`, `formatAccessionNumber` | Exam date, existing patients on that date | `YYYYMMDD-NNN` | Highest existing sequence for that exam date + 1, zero-padded to 3. Set at creation; `updatePatient` does not recompute it when the exam date changes | Patient file, worklist (`AccessionNumber`, `RequestedProcedureID`, `ScheduledProcedureStepID`) | No (the API ignores a caller-supplied value) | Matching of scanner output to a patient |
| 12 | **StudyInstanceUID and other worklist attributes** — `bridge/mapping.py` `patient_to_worklist_item` | Accession number, patient row | `StudyInstanceUID` derived deterministically from the accession number (`generate_uid(entropy_srcs=[…])`); `PatientID` = internal row id; `PatientName` = `LAST^First`; fixed `Modality = US`, description `Echo Doppler Vasculaire`, station AE from config | As stated | Sent to the scanner | No | Identity shown on the scanner; matching of received SR files |
| 13 | **Worklist date selection** — `bridge/scp.py` `_extract_requested_date` | Date in the scanner's query | Which day's patients are returned | The requested 8-digit date if present, otherwise today's date on the bridge machine | Scanner worklist | n/a | Which patients the operator can pick |
| 14 | **TECHNIQUE paragraph** — `api/pdf/report-pdf.ts` `buildTechniqueParagraph` | `clinic_settings.mindray_characteristics`, `mindray_service_date` | One sentence | `Examen réalisé avec <characteristics or "l'échographe vasculaire du cabinet">[, mis en service le dd/mm/yyyy].`; a generic placeholder sentence when both are empty. Uses the settings current when the PDF is requested | PDF | Yes, through `/settings` (applies to every PDF generated afterwards, including PDFs of older reports) | None clinical |
| 15 | **Pre-filled report fields** — `client/features/reportFeatures/consts.ts` `getReportBuilderDefaultValues` | Patient exam date, `clinic_settings.doctor_name` | Initial values of "date de l'examen" and "médecin" | Copied into the form when it opens | Form | Yes — both are ordinary editable fields | None |
| 16 | **Patient-list grouping and report status** — `client/features/patientFeatures/PatientListHelper.ts` `groupByExamDay`; home statistics in `client/features/homeFeatures/HomeHelper.ts` | Exam dates, report counts | Sections Aujourd'hui / À venir / Précédents, a "report exists" chip, counts on the home page | Comparison with the browser's local day; report count > 0 | Patient list, home page | n/a | Organisation of the day only |
| 17 | **Date and file-name formatting** — `api/pdf/report-pdf.ts` `formatDateFR`, `buildReportPdfFilename`; PDF metadata | Dates, patient name, exam date, report id | `dd/mm/yyyy` dates; file name `Rapport_Echodoppler_<NOM>_<Prenom>_<date>_<id>.pdf`; PDF title containing the patient's name | As stated | PDF, download name | No | None |

Values that are **entered, not computed** (listed so their absence above is not
read as an omission): IMT per side, ACI/ACC ratio per side, VSM at the AFC, the
spectre per artery, the aorta diameter, the four pressures, and all free text
(indication, findings, conclusion). The deprecated `aorte_anevrisme` /
`aorte_anevrisme_diametre_mm` columns are still accepted by the API and stored,
but no longer sent by the form or printed.

## 3. Planned — not built

Nothing in this table exists in code today. No SR parser exists; the Storage
SCP (`bridge/store_scp.py`) writes the received file to disk and reads no
measurement from it. Rules are those recorded in
`packages/dicom-bridge/README.md` and `docs/roadmap.md` (Stage 2).

| Feature | Intended input | Intended output | Rule on record | Planned display | Planned override | Clinical decision it could influence |
|---|---|---|---|---|---|---|
| ACI/ACC ratio computed from SR | ICA PSV and CCA PSV from the scanner's SR | Ratio per side (today typed by hand) | ICA PSV ÷ **distal** CCA PSV; check the CCA container's Topographical Modifier before computing. Unverified on a real sample | Proposal in the report form | Roadmap Stage 2: imported values are proposals the doctor accepts; no silent prefill | Grading of carotid stenosis |
| IMT imported from SR | IMT container in the SR | IMT per side | Never derived; taken only where the scanner exports it | Proposal | Same | Carotid wall assessment |
| Other SR-imported measurements (velocities, later RI, PI, gradients, VTI) | SR measurement items | Values in the report form | Keep the item carrying `Selection Status`; signed velocities; `0.00` = not measured; a `[Carotid Stenosis N]` container never by itself means stenosis | Proposal | Same | Depends on the value |
| Patient ↔ SR matching | `StudyInstanceUID`, `PatientID`, `AccessionNumber` echoed back in the SR | Link from an SR to a `patients` row | Exact match on our own identifiers; no fuzzy matching on names without confirmation | — | — | Attributing measurements to the right patient |
| Provenance and "calculé" marking (roadmap C3) | — | `source: computed \| entered \| imported` per value; flags to disable the aorta band and the Flux label | Not designed yet | Form and storage | Goal of the task | — |
| Validation step (roadmap C4) | — | Draft / "validé" state on a report | Not designed yet | — | — | — |

## 4. Outputs the doctor cannot currently override

Factual list, from sections 1 and 2:

1. **IPS per side** — computed by the server, no input field, printed as computed.
2. **Aorta band** (`Normal` / `Ectasie` / `Anévrisme`) — printed in the PDF after the diameter, not visible in the form before saving, cannot be changed or removed.
3. **Flux clause** (`laminaire` / `amortie`) — printed in the PDF from the spectre, not visible in the form, cannot be changed or removed except by changing the spectre.
4. **Reference notes ("Repères")** — fixed threshold text under every region that has content.
5. **The ` mm` unit** appended to a numeric aorta diameter.
6. **The report title line** naming all three regions, and the fixed fallback sentences.
7. **Risk-factor wording and order**, and the fact that the PDF uses the latest risk-factor entry rather than the one current when the report was written.

Related facts that bear on "the doctor verifies every result":

- A saved report cannot be edited or deleted (append-only; `POST /patients/:id/reports` is the only write, and since 2026-12-21 neither a report nor its patient can be deleted — a patient is archived instead, which keeps every report readable and blocks new ones until it is restored). A correction is a new report; the earlier one stays listed in the patient's history with its PDF link.
- There is no draft / validated state: a PDF can be opened for any saved report.
- The aorta band and the Flux clause first appear in the PDF, i.e. after the report is saved.
- The PDF is rebuilt on every request from the stored report plus the **current** patient identity, latest risk factors and clinic settings, so the PDF of an old report can differ from what was first issued.
