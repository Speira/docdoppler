# scrub-sr

Anonymises a DICOM Structured Report received from the Mindray ME8 so a sample
can leave the clinic, then verifies its own output and refuses to hand it over
if any check fails.

The rules come from
[Sharing a sample SR outside the clinic](../../packages/dicom-bridge/README.md#sharing-a-sample-sr-outside-the-clinic)
in the dicom-bridge README — read that first; it explains why two earlier
scripts passed their own checks while still leaking. This tool is standalone:
it is not wired into the app or the bridge.

## Usage

No install step; it uses the dicom-bridge virtualenv (pydicom, pytest). From the
repo root:

```sh
PY=packages/dicom-bridge/.venv/bin/python

# scrub + verify. Paths come in SOURCE OUTPUT pairs; several pairs in one run
# are verified together (same-study grouping).
$PY tools/scrub-sr/scrub_sr.py scrub IN.dcm OUT.dcm [IN2.dcm OUT2.dcm ...] \
    --salt-file ~/.scrub-sr-salt --identity-file identities.txt

# re-check files scrubbed earlier against their sources
$PY tools/scrub-sr/scrub_sr.py verify IN.dcm OUT.dcm [IN2.dcm OUT2.dcm ...] \
    --identity-file identities.txt

# tests (synthetic datasets only — never add a real sample here)
$PY -m pytest tools/scrub-sr
```

| Option | Meaning |
|---|---|
| `--salt-file FILE` / `$SCRUB_SR_SALT` | Secret for UID pseudonymisation. Same salt → same pseudonym for a given UID, in any run. Without one, a random salt is used for that run only (a note is printed). Keep the salt in the clinic; never share it with the samples. |
| `--identity STRING` (repeatable), `--identity-file FILE` (one per line) | Strings that must not appear anywhere in the output: patient name, patient ID, accession number, dates, clinic name… Prefer the file: `--identity` lands in shell history. Matching ignores case and accents. |
| `--allow-datelike KEYWORD` (repeatable) | Accept a date-shaped value in that one attribute (e.g. `CodingSchemeVersion`) after looking at it yourself. |
| `--overwrite` | Replace an existing output file. |

Exit codes: `0` all checks passed · `1` a check failed (**do not share**) ·
`2` usage or read/write error. On `scrub`, the output is written as
`OUT.dcm.unverified` and only renamed once every check passes; on failure it
is deleted, so no leaking file is left behind under an innocent name.

Messages contain tag paths, VRs, counts and lengths — never a value. pydicom's
own warnings and exception texts (which do quote values) are suppressed;
`SCRUB_SR_DEBUG=1` re-raises exceptions for debugging and **will** print
values.

Choose an output file name that is not the source's: a received SR is named
after its `SOPInstanceUID`. The identifier check fails if a source identifier
is in the output file name.

## What is scrubbed

Recursively through every sequence and the file meta, **by VR**:

| VR | Action |
|---|---|
| `UI` | `2.25.<integer>` from HMAC-SHA256(salt, uid). Kept as-is only for `SOPClassUID`, `ReferencedSOPClassUID`, `TransferSyntaxUID`, `ImplementationClassUID`, `MediaStorageSOPClassUID`. |
| `DA` / `TM` / `DT` / `PN` | Placeholder: `19000101` / `000000` / `19000101000000` / `ANONYMOUS`. |
| `ST`, `LT`, `UT` | `REMOVED` — including SR `TEXT` content items. |
| `LO`, `SH`, `UC`, `UR` | `REMOVED`, unless it is part of a coded concept or template reference (`CodeValue`, `CodingSchemeDesignator`, `CodingSchemeVersion`, `CodeMeaning`, `LongCodeValue`, `URNCodeValue`, `MappingResource`, `MappingResourceName`, `ContextIdentifier`, `TemplateIdentifier`) or describes the machine (`Manufacturer`, `ManufacturerModelName`, `SoftwareVersions`, `ImplementationVersionName`). |
| `AE` | `ANON`. |
| `AS` | Emptied. |
| `CS` | Kept if the tag is in the DICOM dictionary, else `REMOVED`. |
| `DS`, `IS`, binary numbers, `AT` | Kept. |
| `UN`, `OB`, `OW`, `OF`, `OD`, `OL`, `OV`, ambiguous VRs | Element removed (cannot be inspected). |
| any VR, private tag (odd group) | Element removed, private creators included. |

Plus, at any depth, a named backstop that is emptied whatever its VR
(`BACKSTOP_KEYWORDS` in `scrub_sr.py`): patient identity, sex, age, size,
weight, accession number, study/procedure-step/order IDs, institution, station
name, device serial number, physician and operator names.

Empty elements stay empty. The output is always written as Explicit VR Little
Endian with a zeroed preamble, so the verifier can read every VR back — in an
implicit-VR file an unknown tag reads as `UN` and hides its type. A consequence:
unknown and private elements of an implicit-VR source (what the ME8 sends) are
`UN` and therefore removed.

## What the checks prove

Five checks, all of which must pass:

1. **UIDs** — every UID is syntactically valid; every one that is not a
   class/syntax UID is a `2.25.` pseudonym; file meta agrees with the dataset.
2. **Content unchanged** — walking source and output together: every kept
   element (numeric values compared as their original text, so sign and
   trailing zeros count; unit and concept codes; flags; template IDs) is
   identical, every sequence has the same number of items, every scrubbed
   element is exactly its placeholder, every removed element is absent, the
   output has nothing the source lacks, and content-item counts per value type
   match. So the scrub removed identity and nothing else.
3. **Grouping** — across all pairs given in the run, one source UID ↔ one
   pseudonym. Two SRs of one study still share a `StudyInstanceUID`. Only
   checked across files verified in the same command.
4. **Known identifiers** — the `--identity` strings, and the source's own
   person-name parts, dates, times, instance UIDs and named-PHI strings
   (harvested automatically), appear in no element, not in the raw bytes, not
   in the output file name.
5. **Generic sweep** — independent of the scrub rules and of any tag list: any
   `DA`/`TM`/`DT`/`PN`/free-text/`AE` value that is not the placeholder, any
   non-empty `AS`, any private or uninspectable element, and any string shaped
   like a date (`yyyymmdd`, `dd/mm/yyyy`, `yyyy-mm-dd`…) fails, wherever it
   sits.

## What they do not prove

- **Identity typed into a kept string.** `CodeMeaning` (and the other kept
  `LO`/`SH` attributes above) are trusted. An operator-defined measurement
  label containing a name passes every by-VR rule; only check 4 can catch it,
  and only for strings it was given or could harvest from the source.
- **Quasi-identifiers inside the content tree are kept.** `Subject Age` (a
  `NUM`) and `Subject Sex` (a `CODE`) are measurement-shaped content and
  survive, although the top-level `PatientAge`/`PatientSex` are cleared.
  Age + sex + the kept make/model/software version narrow things down; decide
  whether that matters for the recipient.
- **Identity encoded as a number.** `DS`/`IS`/binary values are kept so the
  measurements survive; an identifier stored in a numeric VR outside the
  backstop list is not detected (a date-shaped one is).
- **Short identifiers.** A source identifier too short to search for (a
  one-digit `PatientID`) is not swept automatically — its own element is
  emptied and checked, but a copy elsewhere is found only if passed with
  `--identity`, and then only as a whole value.
- **Pixels.** Burned-in text is not looked at. Pixel and other binary data is
  removed rather than inspected, so this tool is for SRs, not images.
- **Text semantics.** All free text is removed, so a clinically meaningful
  `TEXT` item is lost (its place in the tree is kept).
- **Anything outside the file**: the folder name (`<StudyInstanceUID>/`), an
  email subject, a screenshot.
- **The salt.** Whoever has the salt and a candidate UID can confirm a match.
- The checks have only ever run on synthetic datasets built in
  `test_scrub_sr.py`. First use on a real SR should be read line by line.
