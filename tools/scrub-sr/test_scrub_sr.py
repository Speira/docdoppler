"""Tests for scrub_sr.py. Every dataset is built in code — no real sample is
read, and none may be added here."""

from __future__ import annotations

import pydicom
import pytest
from pydicom.datadict import dictionary_has_tag, tag_for_keyword
from pydicom.dataset import Dataset, FileDataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.tag import Tag
from pydicom.uid import ExplicitVRLittleEndian, ImplicitVRLittleEndian

import scrub_sr
from scrub_sr import UidPseudonymiser, main, scrub_file, verify_pairs

SR_CLASS = "1.2.840.10008.5.1.4.1.1.88.33"
US_IMAGE_CLASS = "1.2.840.10008.5.1.4.1.1.6.1"
STUDY_UID = "1.2.826.0.1.3680043.8.498.111111111111"
MINDRAY_IMAGE_UID = "1.2.156.112536.2.560.7050.99.20260911.1"

FAMILY = "ZZFAMILY"
GIVEN = "QQGIVEN"
NESTED_NAME = "XXNESTED"
ACCESSION = "20260911-001"
EXAM_DATE = "20260911"
BIRTH_DATE = "19580423"
EXAM_TIME = "223417"
SECRETS = [FAMILY, GIVEN, NESTED_NAME, ACCESSION, EXAM_DATE, BIRTH_DATE, EXAM_TIME, STUDY_UID, MINDRAY_IMAGE_UID]

UNKNOWN_PUBLIC_TAG = Tag(0x0012, 0x9998)  # even group, not in the dictionary
UNKNOWN_PUBLIC_CS_TAG = Tag(0x0012, 0x9996)
SALT = b"test-salt"


def code(value: str, scheme: str, meaning: str) -> Sequence:
    item = Dataset()
    item.CodeValue = value
    item.CodingSchemeDesignator = scheme
    item.CodeMeaning = meaning
    return Sequence([item])


def content_item(value_type: str, name: Sequence, relationship: str = "CONTAINS") -> Dataset:
    item = Dataset()
    item.RelationshipType = relationship
    item.ValueType = value_type
    item.ConceptNameCodeSequence = name
    return item


def num(meaning: str, value: str, unit: str = "cm/s") -> Dataset:
    item = content_item("NUM", code("11726-7", "LN", meaning))
    measured = Dataset()
    measured.NumericValue = value
    measured.MeasurementUnitsCodeSequence = code(unit, "UCUM", unit)
    item.MeasuredValueSequence = Sequence([measured])
    return item


def build_sr(sop_uid: str, *, with_untyped_extras: bool = True) -> FileDataset:
    """A small TID 5100-shaped SR with identity planted the way the README's
    leak table describes: in nested sequences, and in tags no list names."""
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = SR_CLASS
    meta.MediaStorageSOPInstanceUID = sop_uid
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    meta.ImplementationClassUID = "1.2.156.112536.1.1"
    meta.SourceApplicationEntityTitle = "mindray"

    ds = FileDataset("unused", {}, file_meta=meta, preamble=b"\x00" * 128)
    ds.SpecificCharacterSet = "ISO_IR 100"
    ds.SOPClassUID = SR_CLASS
    ds.SOPInstanceUID = sop_uid
    ds.StudyInstanceUID = STUDY_UID
    ds.SeriesInstanceUID = sop_uid + ".9"
    ds.Modality = "SR"
    ds.Manufacturer = "MINDRAY"
    ds.ManufacturerModelName = "ME8"
    ds.SoftwareVersions = "4.1.0(Rev41081)"
    ds.StationName = "ECHO-ROOM-1"
    ds.InstitutionName = "ZZCLINIC"
    ds.PatientName = f"{FAMILY}^{GIVEN}"
    ds.PatientID = "5"
    ds.PatientBirthDate = BIRTH_DATE
    ds.PatientSex = "M"
    ds.PatientAge = "068Y"
    ds.PatientWeight = "81.5"
    ds.AccessionNumber = ACCESSION
    ds.StudyDate = EXAM_DATE
    ds.StudyTime = EXAM_TIME
    ds.ContentDate = EXAM_DATE
    ds.ContentTime = EXAM_TIME
    # the two dates the second scrub attempt missed
    ds.InstanceCreationDate = EXAM_DATE
    ds.PerformedProcedureStepStartDate = EXAM_DATE
    ds.AcquisitionDateTime = EXAM_DATE + EXAM_TIME
    ds.StudyDescription = "Doppler TSA"
    ds.AdditionalPatientHistory = "HTA, diabete"
    ds.CompletionFlag = "PARTIAL"
    ds.VerificationFlag = "UNVERIFIED"

    request = Dataset()
    request.ScheduledProcedureStepID = ACCESSION
    request.RequestedProcedureID = ACCESSION
    ds.RequestAttributesSequence = Sequence([request])

    referenced = Dataset()
    referenced.AccessionNumber = ACCESSION
    referenced.StudyInstanceUID = STUDY_UID
    referenced.RequestedProcedureDescription = "free text"
    ds.ReferencedRequestSequence = Sequence([referenced])

    # dates and names typed by VR in tags nobody would list by name
    ds.add_new(UNKNOWN_PUBLIC_TAG, "DA", EXAM_DATE)
    ds.add_new(UNKNOWN_PUBLIC_CS_TAG, "CS", "ANYTHING")
    block = ds.private_block(0x0011, "ACME TEST", create=True)
    block.add_new(0x01, "DA", EXAM_DATE)
    block.add_new(0x02, "PN", f"{FAMILY}^{GIVEN}")
    if with_untyped_extras:
        block.add_new(0x03, "UN", FAMILY.encode())

    # root container
    ds.ValueType = "CONTAINER"
    ds.ConceptNameCodeSequence = code("125100", "DCM", "Vascular Ultrasound Procedure Report")
    ds.ContinuityOfContent = "SEPARATE"
    template = Dataset()
    template.MappingResource = "DCMR"
    template.TemplateIdentifier = "5100"
    ds.ContentTemplateSequence = Sequence([template])

    pname = content_item("PNAME", code("121029", "DCM", "Subject Name"), "HAS OBS CONTEXT")
    pname.PersonName = f"{FAMILY}^{GIVEN}"
    birth = content_item("DATE", code("121031", "DCM", "Subject Birth Date"), "HAS OBS CONTEXT")
    birth.Date = BIRTH_DATE
    comment = content_item("TEXT", code("121106", "DCM", "Comment"))
    comment.TextValue = f"vu avec Mme {FAMILY}"

    stenosis = content_item("CONTAINER", code("T-45005", "SRT", "Carotid Stenosis 1"))
    selected = num("Peak Systolic Velocity", "-87.30")
    selected.ContentSequence = Sequence(
        [
            _code_item("121401", "Derivation", "R-002E1", "Mean"),
            _code_item("121404", "Selection Status", "121411", "Mean value chosen"),
        ]
    )
    stenosis.ContentSequence = Sequence(
        [
            num("Peak Systolic Velocity", "-87.30"),
            selected,
            num("Vessel lumen diameter", "0.62", "cm"),
            num("End Diastolic Velocity", "0.00"),
        ]
    )
    findings = content_item("CONTAINER", code("121070", "DCM", "Findings"))
    findings.ContentSequence = Sequence([stenosis])

    image = content_item("IMAGE", code("121080", "DCM", "Best illustration of finding"))
    ref = Dataset()
    ref.ReferencedSOPClassUID = US_IMAGE_CLASS
    ref.ReferencedSOPInstanceUID = MINDRAY_IMAGE_UID
    ref.add_new(Tag(0x0012, 0x9994), "PN", NESTED_NAME)  # a name three levels down
    image.ReferencedSOPSequence = Sequence([ref])
    library = content_item("CONTAINER", code("111028", "DCM", "Image Library"))
    library.ContentSequence = Sequence([image])

    ds.ContentSequence = Sequence([pname, birth, comment, findings, library])
    return ds


def _code_item(name_value: str, name_meaning: str, value: str, meaning: str) -> Dataset:
    item = content_item("CODE", code(name_value, "DCM", name_meaning), "HAS CONCEPT MOD")
    item.ConceptCodeSequence = code(value, "DCM", meaning)
    return item


def write(ds: FileDataset, path, *, implicit: bool = False) -> None:
    ds.file_meta.TransferSyntaxUID = ImplicitVRLittleEndian if implicit else ExplicitVRLittleEndian
    ds.save_as(path, implicit_vr=implicit, little_endian=True, enforce_file_format=True)


@pytest.fixture
def source(tmp_path):
    path = tmp_path / "source.dcm"
    write(build_sr("1.2.156.112536.5.1"), path)
    return path


@pytest.fixture
def scrubbed(tmp_path, source):
    path = tmp_path / "scrubbed.dcm"
    scrub_file(source, path, UidPseudonymiser(SALT))
    return path


def failed_checks(report) -> set[str]:
    return {name for name, lines in report.failures.items() if lines}


def all_text(path) -> str:
    return path.read_bytes().decode("latin-1")


# --- the test data itself ---------------------------------------------------


def test_fixture_tags_are_what_the_tests_assume():
    assert not dictionary_has_tag(UNKNOWN_PUBLIC_TAG)
    assert not UNKNOWN_PUBLIC_TAG.is_private
    for keyword in (
        scrub_sr.BACKSTOP_KEYWORDS
        | scrub_sr.KEEP_STRING_KEYWORDS
        | scrub_sr.EXEMPT_UID_KEYWORDS
        | scrub_sr.WRITER_OWNED_META_KEYWORDS
    ):
        assert tag_for_keyword(keyword) is not None, keyword


# --- scrub ------------------------------------------------------------------


def test_nested_identifiers_from_the_readme_leak_table_are_scrubbed(scrubbed):
    out = pydicom.dcmread(scrubbed)
    request = out.RequestAttributesSequence[0]
    assert request.ScheduledProcedureStepID == ""
    assert request.RequestedProcedureID == ""
    referenced = out.ReferencedRequestSequence[0]
    assert referenced.AccessionNumber == ""
    assert referenced.StudyInstanceUID.startswith("2.25.")
    assert referenced.StudyInstanceUID == out.StudyInstanceUID  # still the same study
    assert referenced.RequestedProcedureDescription == "REMOVED"

    image_ref = out.ContentSequence[4].ContentSequence[0].ReferencedSOPSequence[0]
    assert image_ref.ReferencedSOPInstanceUID.startswith("2.25.")
    assert image_ref.ReferencedSOPClassUID == US_IMAGE_CLASS  # class UID kept
    assert str(image_ref[Tag(0x0012, 0x9994)].value) == "ANONYMOUS"

    raw = all_text(scrubbed)
    for secret in SECRETS:
        assert secret not in raw


def test_dates_are_scrubbed_by_vr_whatever_the_tag(scrubbed):
    out = pydicom.dcmread(scrubbed)
    # named tags the earlier, name-based attempt missed
    assert out.InstanceCreationDate == "19000101"
    assert out.PerformedProcedureStepStartDate == "19000101"
    assert out.StudyTime == "000000"
    assert out.AcquisitionDateTime == "19000101000000"
    # a DA in a tag the dictionary has never heard of
    assert out[UNKNOWN_PUBLIC_TAG].VR == "DA"
    assert out[UNKNOWN_PUBLIC_TAG].value == "19000101"
    assert out[UNKNOWN_PUBLIC_CS_TAG].value == "REMOVED"
    # private elements are gone altogether, creator included
    assert not [elem for elem in out if elem.tag.is_private]
    # the DATE and PNAME content items keep their place, with placeholders
    assert str(out.ContentSequence[0].PersonName) == "ANONYMOUS"
    assert out.ContentSequence[1].Date == "19000101"
    assert out.ContentSequence[2].TextValue == "REMOVED"


def test_named_backstop_and_kept_device_fields(scrubbed):
    out = pydicom.dcmread(scrubbed)
    for keyword in ("PatientName", "PatientID", "PatientBirthDate", "PatientSex", "PatientAge",
                    "AccessionNumber", "StationName", "InstitutionName", "AdditionalPatientHistory"):
        assert keyword in out and out[keyword].is_empty, keyword
    assert out.PatientWeight is None
    assert out.file_meta.SourceApplicationEntityTitle == "ANON"
    assert (out.Manufacturer, out.ManufacturerModelName, out.SoftwareVersions) == (
        "MINDRAY", "ME8", "4.1.0(Rev41081)")
    assert out.SOPClassUID == SR_CLASS
    assert out.file_meta.MediaStorageSOPClassUID == SR_CLASS
    assert out.file_meta.ImplementationClassUID == "1.2.156.112536.1.1"
    assert out.file_meta.MediaStorageSOPInstanceUID == out.SOPInstanceUID
    assert out.file_meta.TransferSyntaxUID == ExplicitVRLittleEndian


def test_measurements_survive_untouched(scrubbed):
    out = pydicom.dcmread(scrubbed)
    stenosis = out.ContentSequence[3].ContentSequence[0]
    values = [str(i.MeasuredValueSequence[0].NumericValue) for i in stenosis.ContentSequence]
    assert values == ["-87.30", "-87.30", "0.62", "0.00"]  # sign and trailing zeros intact
    unit = stenosis.ContentSequence[2].MeasuredValueSequence[0].MeasurementUnitsCodeSequence[0]
    assert (unit.CodeValue, unit.CodingSchemeDesignator) == ("cm", "UCUM")
    assert stenosis.ConceptNameCodeSequence[0].CodeMeaning == "Carotid Stenosis 1"
    assert stenosis.ContentSequence[1].ContentSequence[1].ConceptCodeSequence[0].CodeMeaning == "Mean value chosen"
    assert out.ContentTemplateSequence[0].TemplateIdentifier == "5100"
    assert out.CompletionFlag == "PARTIAL"


def test_implicit_vr_source_is_written_explicit_and_untyped_elements_dropped(tmp_path):
    src = tmp_path / "implicit.dcm"
    write(build_sr("1.2.156.112536.5.7"), src, implicit=True)
    out_path = tmp_path / "out.dcm"
    scrub_file(src, out_path, UidPseudonymiser(SALT))
    out = pydicom.dcmread(out_path)
    assert out.file_meta.TransferSyntaxUID == ExplicitVRLittleEndian
    assert UNKNOWN_PUBLIC_TAG not in out  # read back as UN: cannot be typed, so removed
    assert not any(elem.VR == "UN" for _, elem in scrub_sr.walk_file(out))
    assert verify_pairs([(src, out_path)], SECRETS).ok
    for secret in SECRETS:
        assert secret not in all_text(out_path)


# --- deterministic UIDs -----------------------------------------------------


def test_uid_mapping_is_deterministic_across_two_files(tmp_path):
    first, second = tmp_path / "a.dcm", tmp_path / "b.dcm"
    write(build_sr("1.2.156.112536.5.1"), first)
    write(build_sr("1.2.156.112536.5.2"), second)
    out_first, out_second = tmp_path / "a.out.dcm", tmp_path / "b.out.dcm"
    # two separate pseudonymisers = two separate runs sharing only the salt
    scrub_file(first, out_first, UidPseudonymiser(SALT))
    scrub_file(second, out_second, UidPseudonymiser(SALT))
    a, b = pydicom.dcmread(out_first), pydicom.dcmread(out_second)

    assert a.StudyInstanceUID == b.StudyInstanceUID
    assert a.StudyInstanceUID != STUDY_UID
    assert a.SOPInstanceUID != b.SOPInstanceUID
    assert scrub_sr.PSEUDO_UID_RE.match(a.StudyInstanceUID)
    assert len(a.StudyInstanceUID) <= 64
    assert verify_pairs([(first, out_first), (second, out_second)], SECRETS).ok

    other_salt = tmp_path / "c.out.dcm"
    scrub_file(first, other_salt, UidPseudonymiser(b"another salt"))
    assert pydicom.dcmread(other_salt).StudyInstanceUID != a.StudyInstanceUID


def test_grouping_check_fails_when_one_study_gets_two_pseudonyms(tmp_path):
    first, second = tmp_path / "a.dcm", tmp_path / "b.dcm"
    write(build_sr("1.2.156.112536.5.1"), first)
    write(build_sr("1.2.156.112536.5.2"), second)
    out_first, out_second = tmp_path / "a.out.dcm", tmp_path / "b.out.dcm"
    scrub_file(first, out_first, UidPseudonymiser(b"salt one"))
    scrub_file(second, out_second, UidPseudonymiser(b"salt two"))
    report = verify_pairs([(first, out_first), (second, out_second)], [])
    assert failed_checks(report) == {"grouping"}


# --- verification -----------------------------------------------------------


def test_verify_passes_on_a_scrubbed_file(source, scrubbed):
    report = verify_pairs([(source, scrubbed)], SECRETS)
    assert report.ok, report.failures
    assert any("CONTAINER=4" in note and "NUM=4" in note for note in report.notes)


def test_verify_rejects_the_unscrubbed_source(source):
    report = verify_pairs([(source, source)], [])
    assert {"uids", "content", "identifiers", "sweep"} <= failed_checks(report)


def _tamper(path, change) -> None:
    ds = pydicom.dcmread(path)
    change(ds)
    ds.save_as(path, implicit_vr=False, little_endian=True, enforce_file_format=True)


def _stenosis(ds):
    return ds.ContentSequence[3].ContentSequence[0]


@pytest.mark.parametrize(
    "change",
    [
        lambda ds: setattr(_stenosis(ds).ContentSequence[0].MeasuredValueSequence[0], "NumericValue", "-87.31"),
        lambda ds: setattr(_stenosis(ds).ContentSequence[0].MeasuredValueSequence[0], "NumericValue", "-87.3"),
        lambda ds: setattr(
            _stenosis(ds).ContentSequence[2].MeasuredValueSequence[0].MeasurementUnitsCodeSequence[0],
            "CodeValue", "mm"),
        lambda ds: setattr(_stenosis(ds).ConceptNameCodeSequence[0], "CodeMeaning", "Carotid Stenosis 2"),
        lambda ds: _stenosis(ds).ContentSequence.pop(),
        lambda ds: setattr(ds, "CompletionFlag", "COMPLETE"),
    ],
    ids=["value", "trailing-zero", "unit", "concept", "item-removed", "flag"],
)
def test_content_comparison_fails_when_measurement_content_is_altered(source, scrubbed, change):
    _tamper(scrubbed, change)
    report = verify_pairs([(source, scrubbed)], [])
    assert failed_checks(report) == {"content"}


def test_sweep_catches_a_planted_name_in_a_tag_nobody_listed(source, scrubbed):
    def plant(ds):
        nested = ds.ContentSequence[4].ContentSequence[0].ReferencedSOPSequence[0]
        nested.add_new(Tag(0x0012, 0x9992), "PN", "PLANTED^NAME")

    _tamper(scrubbed, plant)
    report = verify_pairs([(source, scrubbed)], [])
    assert "sweep" in failed_checks(report)
    line = next(line for line in report.failures["sweep"] if "(0012,9992)" in line)
    assert "ReferencedSOPSequence" in line and "[PN]" in line
    assert "PLANTED" not in line


@pytest.mark.parametrize("vr,value", [("DA", "20260911"), ("TM", "101500"), ("DT", "20260911101500")])
def test_sweep_catches_a_planted_date_or_time_by_vr(source, scrubbed, vr, value):
    _tamper(scrubbed, lambda ds: ds.RequestAttributesSequence[0].add_new(Tag(0x0012, 0x9990), vr, value))
    assert "sweep" in failed_checks(verify_pairs([(source, scrubbed)], []))


def test_sweep_catches_private_opaque_and_date_shaped_values(source, scrubbed):
    def plant(ds):
        block = ds.private_block(0x0011, "ACME TEST", create=True)
        block.add_new(0x01, "LO", "anything")
        ds.add_new(Tag(0x0012, 0x9988), "UN", b"anything")
        ds.SoftwareVersions = "build 11/09/2026"

    _tamper(scrubbed, plant)
    lines = verify_pairs([(source, scrubbed)], []).failures["sweep"]
    assert any("private element" in line for line in lines)
    assert any("opaque" in line for line in lines)
    assert any("shaped like a date" in line and "SoftwareVersions" in line for line in lines)


def test_identity_strings_are_found_in_fields_the_scrub_keeps(source, scrubbed):
    # a name typed into a custom measurement label: nothing by-VR can see it
    def plant(ds):
        _stenosis(ds).ConceptNameCodeSequence[0].CodeMeaning = "Plaque Mme Dürand"

    _tamper(scrubbed, plant)
    assert "identifiers" not in failed_checks(verify_pairs([(source, scrubbed)], ["someone-else"]))
    report = verify_pairs([(source, scrubbed)], ["durand"])  # case and accent insensitive
    assert "identifiers" in failed_checks(report)
    assert all("rand" not in line.casefold() for line in report.failures["identifiers"])


def test_source_identifiers_are_swept_without_being_passed(source, scrubbed):
    # the patient's own name leaks into a kept field; no --identity given
    _tamper(scrubbed, lambda ds: setattr(ds, "ManufacturerModelName", f"ME8 {FAMILY.lower()}"))
    report = verify_pairs([(source, scrubbed)], [])
    assert "identifiers" in failed_checks(report)
    assert any("ManufacturerModelName" in line for line in report.failures["identifiers"])


def test_short_identity_string_matches_whole_values_only(source, scrubbed):
    # "5" (the README's real-world PatientID shape) must not match every 5 in the file
    assert verify_pairs([(source, scrubbed)], ["5"]).ok
    _tamper(scrubbed, lambda ds: setattr(ds, "StudyDescription", "5"))
    assert "identifiers" in failed_checks(verify_pairs([(source, scrubbed)], ["5"]))


def test_output_file_name_must_not_carry_a_source_uid(tmp_path, source):
    out = tmp_path / "1.2.156.112536.5.1.dcm"  # the source SOPInstanceUID, as run_store names files
    scrub_file(source, out, UidPseudonymiser(SALT))
    report = verify_pairs([(source, out)], [])
    assert failed_checks(report) == {"identifiers"}
    assert any("file name" in line for line in report.failures["identifiers"])


# --- command line -----------------------------------------------------------


def test_cli_scrub_writes_verified_output_and_exits_zero(tmp_path, source, capsys):
    out = tmp_path / "shared.dcm"
    salt = tmp_path / "salt"
    salt.write_text("s3cret\n")
    code_ = main(["scrub", str(source), str(out), "--salt-file", str(salt), "--identity", FAMILY])
    captured = capsys.readouterr()
    assert code_ == 0
    assert out.is_file()
    assert "OK: all checks passed." in captured.out
    assert captured.out.count("PASS") == 5
    assert not list(tmp_path.glob("*.unverified"))
    assert main(["verify", str(source), str(out), "--identity", ACCESSION]) == 0


def test_cli_scrub_refuses_to_leave_a_failing_output(tmp_path, source, capsys):
    out = tmp_path / "shared.dcm"
    # "MINDRAY" is kept on purpose (Manufacturer), so naming it as an identity must fail the run
    code_ = main(["scrub", str(source), str(out), "--identity", "mindray"])
    captured = capsys.readouterr()
    assert code_ == 1
    assert not out.exists()
    assert not list(tmp_path.glob("*.unverified"))
    assert "FAIL" in captured.out
    assert "FAILED: do not share this output." in captured.err
    assert "identity string #1 (7 chars)" in captured.err
    assert "Manufacturer (0008,0070) [LO]" in captured.err


def test_cli_verify_exits_nonzero_and_never_prints_values(tmp_path, source, capsys):
    code_ = main(["verify", str(source), str(source), "--identity", FAMILY, "--identity", "5"])
    captured = capsys.readouterr()
    assert code_ == 1
    printed = (captured.out + captured.err).casefold()
    for secret in SECRETS + ["ECHO-ROOM-1", "ZZCLINIC", "068Y", "diabete"]:
        assert secret.casefold() not in printed
    assert "patientname (0010,0010) [pn]" in printed


def test_cli_errors_do_not_echo_exception_text_or_source_name(tmp_path, capsys):
    garbage = tmp_path / f"{FAMILY}.dcm"
    garbage.write_bytes(b"not dicom " + FAMILY.encode())
    assert main(["scrub", str(garbage), str(tmp_path / "o.dcm")]) == 2
    assert main(["scrub", str(tmp_path / f"{GIVEN}-missing.dcm"), str(tmp_path / "o.dcm")]) == 2
    captured = capsys.readouterr()
    assert FAMILY not in captured.out + captured.err
    assert GIVEN not in captured.out + captured.err
    assert not (tmp_path / "o.dcm").exists()


def test_cli_refuses_to_overwrite_and_odd_path_counts(tmp_path, source):
    out = tmp_path / "exists.dcm"
    out.write_bytes(b"keep me")
    assert main(["scrub", str(source), str(out)]) == 2
    assert out.read_bytes() == b"keep me"
    assert main(["scrub", str(source), str(source), "--overwrite"]) == 2
    with pytest.raises(SystemExit) as excinfo:
        main(["scrub", str(source)])
    assert excinfo.value.code == 2


def test_allow_datelike_is_an_explicit_opt_in(tmp_path, capsys):
    ds = build_sr("1.2.156.112536.5.1")
    ds.ConceptNameCodeSequence[0].CodingSchemeVersion = "20020904"
    src = tmp_path / "s.dcm"
    write(ds, src)
    out = tmp_path / "o.dcm"
    assert main(["scrub", str(src), str(out)]) == 1
    assert "--allow-datelike CodingSchemeVersion" in capsys.readouterr().err
    assert main(["scrub", str(src), str(out), "--allow-datelike", "CodingSchemeVersion"]) == 0
