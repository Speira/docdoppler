# Next on-site capture checklist

**Purpose: collect the SR evidence the parser is blocked on.** Everything in
this file is an *absence-of-evidence* question — the three SRs already in
`data/received_sr/` (2026-09-11, 2026-09-17 ×2) cannot answer it no matter how
carefully they are re-read, because the measurement was never taken. See
[README.md](README.md) for what those samples *do* establish (container
structure, the duplicate-pair rule, laterality tagging, several SRs per study)
— all of that is settled and needs no further capture.

Written 2026-10-10, before the next clinic visit. Tick items as they are
confirmed and keep the notes inline, the way the two on-site validation
sections in [README.md](README.md) were kept — the value of those sections is
that the failures stayed written down.

> [!IMPORTANT]
> **Part A is the whole blocker and takes about ten minutes.** It does not
> need a real patient or a clinical protocol: a volunteer (or the operator
> himself) scanned to the right *structure* produces exactly the SR a patient
> would. Part B is a separate question, Part C cannot be scheduled at all.

## Visit 2026-11-28: SR received, IMT confirmed — right side only

A specialist operator ran one exam from a worklist entry; **the SR arrived and
was stored on the first send** (16:13, `Association accepted … negotiated:
1.2.840.10008.5.1.4.1.1.88.33`). Full analysis in
[README.md](README.md#fourth-real-sr-2026-11-28-specialist-exam-imt-confirmed).

- [x] **IMT exported into the SR** — CCA far wall, Max/Mean/Min/SD/Quality.Index.
- [ ] Distal CCA — **still not measured** (only Mid-longitudinal + Proximal).
- [ ] ICA — **not measured at all**, so ACI/ACC is still not computable.
- [ ] Bilateral → one SR or two — **still open**, the exam was right side only.
      Found instead: neck + lower limb of one exam share **one SR**, as two
      `[Findings]` containers.
- [ ] Abdominal aorta — no SR yet.
- [x] Lower limb — partly answered: CFA + dorsalis pedis, velocities only, no
      pressures/IPS, no Spectre/VSM-shaped concept.
- [ ] The 2026-10-11 exam was not re-sent.
- [ ] Firewall opened **runtime-only** that day — permanent ports are still
      empty, so the next reboot closes them again.

Not settled by the visit, new questions for the doctor: which IMT figure goes
in the report (Mean?), whether a low Quality.Index (0.06 here) matters, and
whether negative (direction-signed) velocities should be reported as
magnitudes.

## Attempt 2026-10-11: exam done, SR never arrived — unresolved

A full exam was performed and sent. **No SR reached the storage SCP**:
`data/received_sr/` still holds only the three 2026-09 files, and nothing was
written under `data/` at all that day. Both SCPs stayed up throughout
(1h41m+), so the receiver did not crash — the file never arrived.

**Confirmed working that day**, so these are not the cause:

- Worklist query from the ME8 succeeded → the ME8 can reach the bridge, the
  bridge IP on the Worklist entry is right, AE titles match.
- C-ECHO from the ME8 (`192.168.1.196`) accepted at 11:45:23, released
  cleanly. **Note the negotiated contexts were `1.2.840.10008.1.1` ×3 —
  Verification only.** A real SR send must negotiate Comprehensive SR Storage
  (`1.2.840.10008.5.1.4.1.1.88.33`); its absence from the negotiated list is
  how you tell a C-ECHO apart from a send attempt in the log.
- Bridge on `192.168.1.55`, both SCPs bound to it, both ports open at runtime
  in zone `public` (which holds `wlan0`).

**The one diagnostic still needed** — the storage terminal's lines from around
the send, which were never captured. `handle_store` has exactly three
outcomes, each with its own log line, and *nothing was written* so it was not
the third:

| Line | Meaning |
|---|---|
| `C-STORE refused (SOP class …): StudyInstanceUID is missing` / `not a well-formed UID` | SR arrived, rejected `0xC000`, **no file written** — an association that looks successful |
| `Association accepted … but no presentation contexts accepted — it offered …` | Connected, but offered only unsupported SOP classes |
| `Stored SOP instance … to …` | Success (did not happen) |

If *no* C-STORE association appears at all, it is the 2026-09-11 cause
repeating: **Stockage entry → `Option stockage SR` back on `Pas stocker SR`**,
which creates no storage job, so nothing touches the network. Check that
entry's own IP field too — it is configured independently of the Worklist
entry, so the working worklist query proves nothing about it.

Useful detail for reading the rejection case: the three stored SRs carry
`StudyInstanceUID` under `1.2.826.0.1.3680043.8.498.…`, which is **pydicom's
UID root** — i.e. the UID came from our own worklist entry. An exam started
outside the worklist would carry a Mindray-root UID instead; still well-formed,
so it would be stored, just unmatched to a `patients` row.

**The exam data is not lost** — it is on the ME8 and can be re-sent from its
patient/exam browser once the setting is fixed. No rescan needed.

Also found that day, unrelated to the failure but worth fixing:

- [ ] **Permanent firewall ports are empty** (`firewall-cmd --permanent
      --list-ports` returns nothing) — runtime was open, so that day worked,
      but the next reboot repeats the 2026-09-15 breakage:
      ```bash
      sudo firewall-cmd --permanent --zone=public --add-port=11112/tcp --add-port=11113/tcp
      ```
- [ ] `BRIDGE_LOG_LEVEL` was unset, so both SCPs ran at `INFO`. Enough to see
      arrivals and refusals, but restart the storage SCP with `DEBUG` before
      the next attempt — it prints the full presentation-context negotiation,
      which is exactly what was missing here.

## Before the exam: the setup that has broken twice

- [ ] **Firewall ports 11112 + 11113 open, `--permanent` as well as runtime** —
      lost on every reboot otherwise. This killed the 2026-09-01 and
      2026-09-15 visits. A local `echoscu`/`findscu` from the bridge machine
      goes through loopback and **does not prove the port is open**; only a
      test from the Mindray does. See
      [Before running either SCP](README.md#before-running-either-scp-open-the-firewall-ports).
- [ ] **`BRIDGE_BIND_HOST` is the machine's *current* DHCP LAN IP**
      (`ip -brief addr`) — otherwise the SCP crashes at startup with
      `OSError: [Errno 99] Cannot assign requested address`. If it changed,
      update the IP on the Mindray's DICOM service entries too.
- [ ] **ME8 → Setup → DICOM/HL7 → Param. service DICOM → Stockage:
      "Option stockage SR" is `Enr. seulement rapport structuré`** — it was
      found on `Pas stocker SR`, which creates no storage job at all, so a
      send produces *no TCP connection* and the SCP terminal stays empty.
      Re-verify: nothing guarantees it survived a service visit or a settings
      reset.
- [ ] **Storage SCP running with debug logging**, in its own terminal
      (`dicom_bridge.run` does **not** start it):
      ```bash
      BRIDGE_LOG_LEVEL=DEBUG BRIDGE_ALLOWED_CALLING_AETS=mindray \
        .venv/bin/python -m dicom_bridge.run_store
      ```
      `DEBUG` prints names and birth dates of the day's worklist patients to
      the terminal — use it with a test patient only, and go back to `INFO`
      before real patients.
- [ ] **Source-IP allowlist (added 2026-12-07, never tried against the ME8)** —
      once the SR arrives without it, restart both SCPs with
      `BRIDGE_ALLOWED_CALLING_IPS=<ME8 IP>` and re-run C-ECHO, a worklist
      query and an SR send. Note whether the ME8's IP is static or
      DHCP-reserved (if it changes, every association is rejected; the log
      line names the address it came from) and what the ME8 console shows for
      a rejected association.
- [ ] **A worklist entry exists for whoever is being scanned** — create a test
      patient in DocDoppler and start the exam *from the worklist*, not as a
      walk-in. The SR carries back our `StudyInstanceUID` / `PatientID` /
      `AccessionNumber` only if the exam began from a worklist entry; a
      free-typed patient produces an SR that matches no `patients` row.
- [ ] **End the exam.** The send fires on exam end, not on measurement. An
      un-ended exam sends nothing.

## Part A — one bilateral carotid exam, measured to protocol

This single exam answers all three blocking questions.

- [ ] **IMT deliberately measured, both sides.** The only way to settle whether
      this ME8 software version maps IMT into TID 5100 at all. The machine
      measures it via the 2D B-mode workflow (freeze a linear-array image →
      Measure → IMT → side, near/far wall, location → place the ROI), and the
      result is known to land in the ME8's *own* report; whether it also
      reaches the SR is unverified. **Record the answer either way** — a
      confirmed absence is just as useful as a presence, because it tells us
      `reports.imt_*` can never be filled from an SR and sends the question to
      image annotations or another DICOM object instead.
- [ ] **CCA measured *distally*, both sides** — i.e. `Topographical Modifier`
      = distal, not `Mid-longitudinal` as in the 2026-09-17 sample. Mindray
      defines ICA/CCA as a PSV ratio against the **distal** CCA, and no
      explicit ratio concept is exported, so `aci_acc_ratio` must be derived
      as `ICA PSV ÷ distal CCA PSV`. Without one distal sample we cannot
      confirm the modifier value a parser has to match on, and deriving from
      the wrong segment yields a plausible, wrong number in a medical report.
- [ ] **Both sides in one exam, then check what arrived**: one SR with two
      `[Findings]` containers, or two separate SRs? Untested — all three
      samples are right carotid only. Either answer is fine; the parser just
      has to know which. (It already must read *every* SR under a study, which
      the 2026-09-17 pair established.)

## Part B — the other two report regions: no evidence at all

All three samples are carotid. The `reports` schema covers **TSA, aorte
abdominale and membres inférieurs**, and we have never seen an SR from the
latter two. This is unexplored rather than blocked — worth one short capture
each if SR import is ever meant to serve the whole report rather than just the
carotid section.

- [ ] **One abdominal-aorta exam with the diameter measured.** Does the ME8
      emit an SR for it, and under which template? The aorta diameter is a
      genuine ME8 measurement and one of the few fields the schema already has
      a home for (`reports.diametre` → `classifyAorteDiameter`).
- [ ] **One lower-limb arterial exam.** Expected to carry velocities/spectra
      but **not IPS** — the systolic pressures come from a cuff, not the probe,
      so they are almost certainly absent from any SR and will stay
      hand-entered. Confirm that rather than assume it, and note whether the
      per-artery Spectre/VSM concepts behind `report_arteries` appear in any
      form.

## Part C — opportunistic, cannot be scheduled

- [ ] **A real stenosis case, measured properly**, to settle what
      `[Carotid Stenosis N]` means. In the 2026-09-11 sample it duplicated the
      CCA container exactly (17 shared concepts, identical values), most likely
      a reused trace from an untrained test. **Do not block the parser on
      this.** The rule already written down stands regardless: "Stenosis D" and
      "Stenosis A" are *calculation tools*, so a stenosis container never by
      itself means stenosis — require an explicit measured value or finding.

## For the doctor — a conversation, not an exam

- [ ] **Confirm his ACI/ACC ratio is the PSV ratio** (`ICA PSV ÷ distal CCA
      PSV`), matching Mindray's definition. If he defines it differently, the
      derivation above is wrong whatever the SR contains.
- [ ] **The product decision the parser waits on**: the SR carries RI, PI,
      peak/mean gradients, VTI, acceleration/deceleration times and
      time-averaged velocities — the `reports` schema has nowhere to put any of
      it. Importing SRs therefore means **widening the report schema**, not
      filling existing fields. Which of those values does he actually want in a
      report? *This direction is solid evidence already* — those concepts are
      present regardless of who measured them — so the question is purely what
      to keep.

## After the visit

- [ ] Received files land in
      `data/received_sr/<StudyInstanceUID>/<SOPInstanceUID>.dcm`. **Gitignored,
      real patient data — do not commit.** Keep every file: they are the
      parser's fixtures.
- [ ] Record the answers in [README.md](README.md) next to the existing
      sample analyses, including the negatives, and update the
      `### Domain rules for the parser` section if a rule changed. The whole
      point of that section is that it holds what was *confirmed*, not what
      was expected.
- [ ] To share a sample outside the clinic, anonymise it first — **scrub by VR,
      not by tag name**, and verify the clinical content is byte-identical
      afterwards, with `tools/scrub-sr/` (`scrub` then `verify`, on the clinic
      machine). See
      [Sharing a sample SR outside the clinic](README.md#sharing-a-sample-sr-outside-the-clinic);
      the first two versions of that script both passed their own checks while
      still leaking identity.
