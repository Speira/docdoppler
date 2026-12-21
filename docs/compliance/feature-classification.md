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

**Updated 2026-12-21** for the validation step (roadmap C3, C4, F2, F3):
rows 1–3, 5, 6, 10, 14, 16, 17 and sections 3–4 were re-read against the
working tree of branch `feat/production-readiness`. `classifyAorteDiameter`
now lives in `labels/aorte.ts` (moved verbatim — same boundaries); thresholds,
formulas and wording were deliberately left untouched.

Paths are relative to the repository root. Abbreviations: `api` =
`packages/api-gateway/src`, `client` = `packages/client-secretary/src`,
`labels` = `packages/shared-labels/src`, `bridge` =
`packages/dicom-bridge/dicom_bridge`.

## 1. Implemented — clinical values and labels

| # | Feature | Input | Output | Exact rule as coded | Where shown | Doctor can override today? | Clinical decision it could influence |
|---|---|---|---|---|---|---|---|
| 1 | **IPS / ABI, per side** — `api/db/reports.ts` `computeIps`, called from `createReport`; live preview duplicate in `client/features/reportFeatures/ips.ts` `computeIpsPreview` | Four systolic pressures typed by the doctor (ankle right/left, arm right/left, mmHg) | `mi_ips_droit`, `mi_ips_gauche` (number, 2 decimals), stored in `reports` | `ankle(side) ÷ max(arm right, arm left)`, rounded with `Math.round(x*100)/100`. Same denominator for both sides. A side's result is `null` when that side's ankle pressure or either arm pressure is missing (the other ankle is not required). Since 2026-12-21: the API accepts a pressure only if it is a finite number `> 0` and `≤ 400` mmHg (`400 PRESSURE_OUT_OF_RANGE` otherwise, `api/validation/reports.ts` `PRESSURE_MAX_MMHG`; the form applies the same bounds), and `computeIps` itself returns `null` — never `Infinity` or `NaN` — for any zero, negative or non-finite pressure. No interpretive label is attached to the number | Form: row "IPS", the value tagged "calculé", recomputed as the doctor types; listed again in the validation dialog. PDF: `IPS : <value>` on each side's line, with no "calculé" mark. The four raw pressures are stored but **not** printed in the PDF | **Yes, since 2026-12-21.** "Modifier" replaces the calculated value by one the doctor types (0 to 10, a typing guard) or by nothing; it is stored with `mi_ips_<side>_source = 'entered'` and is never recomputed afterwards, whatever the pressures become. The form then shows the calculation beside it when the two differ and offers to take it back. Left alone, the server computes it at each draft save (`resolveDerivedValues`, `api/db/reports.ts`) and stores `'computed'` | Presence/severity of lower-limb arterial disease (AOMI), suspicion of incompressible arteries. The PDF prints the interpretation bands next to it (row 5) |
| 2 | **Aorta diameter band** — `labels/aorte.ts` `classifyAorteDiameter` (proposal), stored in `reports.aorte_band` at each draft save | `reports.aorte_diametre` (free text in the DB and API; the current form restricts it to a number) | One of `Normal`, `Ectasie`, `Anévrisme`, or the unresolved string `Normal/Ectasie/Anévrisme` | Extract every number in the text (`/\d+(?:[.,]\d+)?/g`). If there is not exactly one, or it is not finite → unresolved string. Otherwise, with comma read as decimal point: `< 25` → Normal; `≥ 25 and < 30` → Ectasie; `≥ 30` → Anévrisme. The unit is not checked (the number is assumed to be mm); a sign is ignored | Form: "Qualification du diamètre", tagged "calculé", updated as the diameter is typed; validation dialog. PDF: `Diamètre antéro-postérieur : 22 mm (Normal)` — the **stored** band, no "calculé" mark | **Yes, since 2026-12-21.** The doctor can replace it with free wording (one line, 80 characters) or clear it so that no band prints; stored with `aorte_band_source = 'entered'`, never recomputed. The clinic switch `propose_aorte_band` (`/settings`) turns the proposal off altogether. Without a diameter no band is stored | Whether the abdominal aorta is reported as normal, ectatic or aneurysmal — follow-up interval, referral |
| 3 | **Flux derived from Spectre** — `labels/arteries.ts` `fluxForSpectre` (proposal), stored in `report_arteries.flux` at each draft save | Spectre chosen by the doctor per artery and side (`monophasique` / `diphasique` / `triphasique` / not examined), six lower-limb arteries | Text clause `Flux : laminaire` or `Flux : amortie`, or nothing | `triphasique` → `laminaire`; `monophasique` → `amortie`; anything else (including `diphasique`) → no clause | Form: under each artery's spectre, tagged "calculé"; validation dialog. PDF: on the artery's line after `Spectre : …` — the **stored** clause | **Yes, since 2026-12-21.** Per artery and side the doctor can replace the clause (one line, 80 characters) or clear it; stored with `flux_source = 'entered'`, never recomputed when the spectre changes (the form shows the differing proposal). The clinic switch `propose_flux` turns the proposal off. Without a spectre no Flux is stored | Characterisation of flow in a lower-limb artery (normal vs damped), which feeds the assessment of arterial disease |
| 4 | **Aorta diameter unit** — `api/pdf/report-pdf.ts` `formatAorteDiametre` | `reports.aorte_diametre` | The same text with ` mm` appended | Appended only when the trimmed value matches `/^[\d.,\s]+$/` (digits, dot, comma, spaces); otherwise printed as stored | PDF | No (follows the input) | Reading of the diameter's unit; a value typed in another unit would be printed as mm |
| 5 | **Fixed reference notes ("Repères")** — `api/pdf/report-pdf.ts` constants `TSA_REFERENCE_NOTE`, `AORTE_REFERENCE_NOTE`, `MI_REFERENCE_NOTE` | None (static text) | An 8 pt paragraph of interpretation thresholds under each region | Printed whenever the region has any content. Text as coded — TSA: ACI VSM `< 180 cm/s` no stenosis, `180-230` moderate, `> 230` severe; vertebral flow anterograde normal / retrograde pathological. Aorta: normal `< 25 mm`, ectasie `25 à 29 mm`, anévrisme `> 30 mm`. Lower limbs: triphasique normal, diphasique early arteriopathy, monophasique pathological; IPS normal `1,00 à 1,40`, `< 0,90` = AOMI, `> 1,40` = médiacalcose. The notes are not computed from the entered data | PDF | **Partly, since 2026-12-21.** The clinic switch `print_reference_notes` (`/settings`, doctor only) removes all three notes from drafts and future reports. Still not possible: editing the text, or deciding per report or per region | They sit beside the measured values and give the reader the cut-offs to interpret them with. Note: the aorta note says anévrisme `> 30 mm` while row 2 classifies exactly 30 as Anévrisme, and the note leaves 29–30 undefined while row 2 classifies it as Ectasie |
| 6 | **Risk-factor line** — `labels/riskFactors.ts` `formatRiskFactorList`; used in `api/pdf/report-pdf.ts` and `api/routes/worklist.ts` | The patient's **latest** `risk_factors` row (8 booleans, ticked by the secretary) | One French line, e.g. `Diabète, HTA, Tabagisme`, or `null` | Keeps the keys whose value is `1`, in the fixed order diabetes, hypertension, cholesterol, obesity, vertigo, carotid_bruit, avc, smoking; maps to the fixed labels `Diabète, HTA, Dyslipidémie, Obésité, Vertiges, Souffle carotidien, AVC, Tabagisme`; joins with `, `. `null` when none is set | PDF: `Bilan vasculaire : …` (fallback `Aucun antécédent renseigné.`). Worklist: `additional_patient_history` → DICOM `AdditionalPatientHistory` (0010,21B0), tag omitted when `null` (`bridge/mapping.py`). Report-builder header shows the same factors as "Antécédents" | Indirectly: by changing the ticked factors on the patient file (this appends a new entry). The wording and order are fixed. Since 2026-12-21 the PDF is generated once, at validation, from the latest entry at that moment, and stored: later changes to the patient file no longer alter a validated report. The validation dialog shows the line that will print | Context for the examination (cardiovascular risk profile) as read by the doctor on the scanner and by the report's recipient |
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
| 14 | **TECHNIQUE paragraph** — `api/pdf/report-pdf.ts` `buildTechniqueParagraph` | `clinic_settings.mindray_characteristics`, `mindray_service_date` | One sentence | `Examen réalisé avec <characteristics or "l'échographe vasculaire du cabinet">[, mis en service le dd/mm/yyyy].`; a generic placeholder sentence when both are empty. Uses the settings current when the report is validated (the PDF is then stored) | PDF | Yes, through `/settings` (applies to drafts and to reports validated afterwards; a validated report's stored PDF does not change) | None clinical |
| 15 | **Pre-filled report fields** — `client/features/reportFeatures/consts.ts` `getReportBuilderDefaultValues` | Patient exam date, `clinic_settings.doctor_name` | Initial values of "date de l'examen" and "médecin" | Copied into the form when it opens | Form | Yes — both are ordinary editable fields | None |
| 16 | **Patient-list grouping and report status** — `client/features/patientFeatures/PatientListHelper.ts` `groupByExamDay`; home statistics in `client/features/homeFeatures/HomeHelper.ts` | Exam dates, report counts | Sections Aujourd'hui / À venir / Précédents, a chip "Aucun rapport" / "Brouillon" / "Validé" for the latest report, counts on the home page | Comparison with the browser's local day; status of the latest report (a draft counts as "with report" in the filter and the home count) | Patient list, home page | n/a | Organisation of the day only |
| 17 | **Date and file-name formatting** — `api/pdf/report-pdf.ts` `formatDateFR`, `buildReportPdfFilename`; PDF metadata | Dates, patient name, exam date, report id | `dd/mm/yyyy` dates; file name `Rapport_Echodoppler_<NOM>_<Prenom>_<date>_<id>.pdf`; PDF title containing the patient's name. A draft preview is named `BROUILLON_…`, titled `BROUILLON — …` and carries "BROUILLON — non validé" on every page | As stated; the validated PDF's name is stored with it | PDF, download name | No | None |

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
| `imported` provenance | — | A third `source` value beside `computed` and `entered`, for values taken from an SR | Not built; `computed \| entered` exist since 2026-12-21 (section 1, rows 1–3) | Form and storage | Same as above | — |
| Correction of a validated report ("rectificatif") | A validated report | A new report that references the one it amends | Not built. Would fit as a new draft linked to the original and validated into its own stored PDF, the original staying untouched | — | — | — |

## 4. Outputs the doctor cannot currently override

Factual list, from sections 1 and 2, as of 2026-12-21. IPS, the aorta band and
the Flux clause left this list on that date (rows 1–3): each is shown in the
form before saving, tagged "calculé", and can be replaced or cleared per report.

1. **Reference notes ("Repères")** — all-or-nothing clinic switch; the text itself and a per-report choice are not available.
2. **The ` mm` unit** appended to a numeric aorta diameter.
3. **The report title line** naming all three regions, and the fixed fallback sentences.
4. **Risk-factor wording and order** (the content follows the patient file; it is frozen into the PDF at validation).
5. **The TECHNIQUE paragraph's sentence structure** (its content comes from `/settings`).

All five are visible to the doctor before validation, in the watermarked draft
preview ("Aperçu PDF (brouillon)"); items 1 and 4 are also in the validation
dialog.

Related facts that bear on "the doctor verifies every result":

- **Draft, then validated (since 2026-12-21).** A report is a draft until the doctor validates it. A draft can be saved any number of times and has no PDF other than a preview marked "BROUILLON — non validé" on every page, which only the doctor can open. Validation is doctor-only, goes through a dialog that lists the calculated and entered values and the statement being made, and records who validated and when (`validated_at`, `validated_by_user_id`, `validated_by_name`).
- **A validated report is immutable**, enforced by database triggers as well as by the API, and cannot be deleted. There is no correction workflow: a correction is a new report; the earlier one stays listed with its PDF.
- **The PDF is generated once, at validation, and stored** (`report_documents`, with its SHA-256). Every later download returns those bytes, whatever has since changed in the patient file or the clinic settings.
- **Reports that existed before 2026-12-21 are all drafts** after the upgrade: none was validated under this rule and none has a stored PDF. Their band and Flux were filled in as the earlier PDF derived them, marked `computed`.
- At most one draft per patient; an archived patient's draft cannot be edited or validated until the patient is restored.
- Provenance (`computed` / `entered`) is stored but **not printed**: the PDF shows final values only.
