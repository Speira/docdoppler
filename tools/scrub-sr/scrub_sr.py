#!/usr/bin/env python3
"""Anonymise a DICOM Structured Report before it leaves the clinic, and prove it.

The rules implemented here are the ones written down in
``packages/dicom-bridge/README.md`` ("Sharing a sample SR outside the clinic"):
scrub recursively and by VR, never by tag name alone; pseudonymise UIDs
deterministically; then verify generically rather than against a wordlist.

Nothing in this module prints an element *value*. Messages carry tag paths,
VRs, counts and lengths only, and pydicom's own warnings (which do quote
values) are silenced in :func:`main`.

Usage: see README.md next to this file, or ``scrub_sr.py --help``.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import logging
import os
import re
import secrets
import sys
import unicodedata
import warnings
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import pydicom
from pydicom.datadict import dictionary_has_tag, keyword_for_tag
from pydicom.dataelem import DataElement
from pydicom.dataset import Dataset
from pydicom.multival import MultiValue
from pydicom.uid import ExplicitVRLittleEndian

EXIT_OK = 0
EXIT_CHECK_FAILED = 1
EXIT_ERROR = 2

SALT_ENV = "SCRUB_SR_SALT"
DEBUG_ENV = "SCRUB_SR_DEBUG"

# --------------------------------------------------------------------------
# Scrub rules
# --------------------------------------------------------------------------

# README: "replace every DA, TM, DT and PN element with a placeholder".
VR_PLACEHOLDERS = {
    "DA": "19000101",
    "TM": "000000",
    "DT": "19000101000000",
    "PN": "ANONYMOUS",
}
TEXT_PLACEHOLDER = "REMOVED"  # free text and identifier-like short strings
AE_PLACEHOLDER = "ANON"  # application entity titles

FREE_TEXT_VRS = frozenset({"ST", "LT", "UT"})
SHORT_STRING_VRS = frozenset({"LO", "SH", "UC", "UR"})
NUMERIC_VRS = frozenset(
    {"DS", "IS", "FL", "FD", "US", "SS", "UL", "SL", "UV", "SV", "AT"}
)

# README: the only UIDs that are *not* pseudonymised are "the genuine
# class/syntax UIDs". MediaStorageSOPClassUID is the file-meta copy of
# SOPClassUID and has to stay equal to it for the file to be readable.
EXEMPT_UID_KEYWORDS = frozenset(
    {
        "SOPClassUID",
        "ReferencedSOPClassUID",
        "TransferSyntaxUID",
        "ImplementationClassUID",
        "MediaStorageSOPClassUID",
    }
)

# LO/SH/UC/UR elements are blanked unless they are one of these: the
# attributes that make up a coded concept or a template reference (the SR's
# measurement vocabulary), plus the make/model/software of the machine, which
# describe the device and not the patient.
KEEP_STRING_KEYWORDS = frozenset(
    {
        "CodeValue",
        "CodingSchemeDesignator",
        "CodingSchemeVersion",
        "CodeMeaning",
        "LongCodeValue",
        "URNCodeValue",
        "MappingResource",
        "MappingResourceName",
        "ContextIdentifier",
        "TemplateIdentifier",
        "Manufacturer",
        "ManufacturerModelName",
        "SoftwareVersions",
        "ImplementationVersionName",
    }
)

# README: "clear named PHI tags at any depth as a backstop". These are emptied
# whatever their VR (sequences are removed outright). The list matters most
# for the VRs the VR rules would otherwise keep (CS, DS, IS: sex, weight,
# size); for the rest it is belt and braces.
BACKSTOP_KEYWORDS = frozenset(
    {
        "PatientName",
        "PatientID",
        "IssuerOfPatientID",
        "OtherPatientIDs",
        "OtherPatientNames",
        "OtherPatientIDsSequence",
        "PatientBirthDate",
        "PatientBirthTime",
        "PatientBirthName",
        "PatientMotherBirthName",
        "PatientSex",
        "PatientAge",
        "PatientSize",
        "PatientWeight",
        "PatientAddress",
        "PatientTelephoneNumbers",
        "PatientComments",
        "EthnicGroup",
        "Occupation",
        "AdditionalPatientHistory",
        "MedicalRecordLocator",
        "AccessionNumber",
        "StudyID",
        "AdmissionID",
        "RequestedProcedureID",
        "ScheduledProcedureStepID",
        "PerformedProcedureStepID",
        "PlacerOrderNumberImagingServiceRequest",
        "FillerOrderNumberImagingServiceRequest",
        "InstitutionName",
        "InstitutionAddress",
        "InstitutionalDepartmentName",
        "StationName",
        "DeviceSerialNumber",
        "ReferringPhysicianName",
        "PerformingPhysicianName",
        "OperatorsName",
        "NameOfPhysiciansReadingStudy",
        "RequestingPhysician",
        "ScheduledPerformingPhysicianName",
        "ReferencedPatientSequence",
    }
)

# File-meta elements pydicom owns when it writes the file. They are excluded
# from the source/output comparison (the output is always re-encoded as
# Explicit VR Little Endian) but still covered by the sweep.
WRITER_OWNED_META_KEYWORDS = frozenset(
    {
        "FileMetaInformationGroupLength",
        "FileMetaInformationVersion",
        "TransferSyntaxUID",
        "ImplementationClassUID",
        "ImplementationVersionName",
    }
)

KEEP = "keep"
EMPTY = "empty"
PLACEHOLDER = "placeholder"
PSEUDO_UID = "pseudonymise"
DELETE = "delete"
RECURSE = "recurse"


def rule_for(elem: DataElement) -> tuple[str, str | None]:
    """Return ``(action, placeholder)`` for one element. Decided by VR.

    The tag is consulted only to (a) drop private elements, (b) apply the
    named backstop, (c) exempt the class/syntax UIDs, (d) keep the coded-concept
    strings. Everything else follows from the VR, so an identifier in a tag
    nobody thought of is still handled.
    """
    tag = elem.tag
    vr = elem.VR
    keyword = keyword_for_tag(tag)

    if tag.is_private:
        return DELETE, None
    if tag.element == 0 and tag.group != 0x0002:  # retired group lengths
        return DELETE, None
    if keyword in BACKSTOP_KEYWORDS:
        return (DELETE, None) if vr == "SQ" else (EMPTY, None)
    if vr == "SQ":
        return RECURSE, None
    if vr == "UI":
        return (KEEP, None) if keyword in EXEMPT_UID_KEYWORDS else (PSEUDO_UID, None)
    if vr in VR_PLACEHOLDERS:
        return PLACEHOLDER, VR_PLACEHOLDERS[vr]
    if vr in FREE_TEXT_VRS:
        return PLACEHOLDER, TEXT_PLACEHOLDER
    if vr == "AE":
        return PLACEHOLDER, AE_PLACEHOLDER
    if vr == "AS":
        return EMPTY, None
    if vr in SHORT_STRING_VRS:
        if keyword in KEEP_STRING_KEYWORDS:
            return KEEP, None
        return PLACEHOLDER, TEXT_PLACEHOLDER
    if vr == "CS":
        # Coded strings of a known attribute are enumerated terms. A CS in a
        # tag the dictionary does not know could hold anything.
        return (KEEP, None) if dictionary_has_tag(tag) else (PLACEHOLDER, TEXT_PLACEHOLDER)
    if vr in NUMERIC_VRS:
        return KEEP, None
    if keyword == "FileMetaInformationVersion":
        return KEEP, None
    # UN, OB, OW, OF, OD, OL, OV, ambiguous "US or SS" ...: cannot be
    # inspected by VR, so cannot be shown to be clean.
    return DELETE, None


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------


def element_name(elem: DataElement) -> str:
    tag = elem.tag
    keyword = keyword_for_tag(tag)
    code = f"({tag.group:04X},{tag.element:04X})"
    return f"{keyword} {code}" if keyword else code


def describe(path: str, elem: DataElement) -> str:
    """A path + VR for messages. Never includes the value."""
    name = element_name(elem)
    return f"{path}/{name} [{elem.VR}]" if path else f"{name} [{elem.VR}]"


def values_of(elem: DataElement) -> list:
    if elem.is_empty:
        return []
    value = elem.value
    if isinstance(value, (MultiValue, list, tuple)):
        return list(value)
    return [value]


def canonical(elem: DataElement) -> list[str]:
    """Value in a form comparable across a write/read round trip."""
    if elem.VR in ("DS", "IS"):
        return [str(v) for v in values_of(elem)]  # original text, not the float
    return [repr(v) for v in values_of(elem)]


def walk(ds: Dataset, path: str = "") -> Iterator[tuple[str, DataElement]]:
    """Yield every element at every depth. Used by the sweep and the harvest,
    deliberately independent of :func:`rule_for`."""
    for tag in list(ds.keys()):
        elem = ds[tag]
        yield path, elem
        if elem.VR == "SQ":
            base = f"{path}/{element_name(elem)}" if path else element_name(elem)
            for index, item in enumerate(elem.value):
                yield from walk(item, f"{base}[{index}]")


def walk_file(ds: Dataset) -> Iterator[tuple[str, DataElement]]:
    meta = getattr(ds, "file_meta", None)
    if meta is not None:
        yield from walk(meta, "<file meta>")
    yield from walk(ds)


# --------------------------------------------------------------------------
# UID pseudonymisation
# --------------------------------------------------------------------------

PSEUDO_UID_RE = re.compile(r"^2\.25\.[1-9][0-9]{0,38}$")
UID_SYNTAX_RE = re.compile(r"^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))+$")


class UidPseudonymiser:
    """``2.25.<integer>`` from a keyed hash of the source UID.

    Keyed (HMAC) rather than a bare hash so that someone holding a candidate
    source UID cannot confirm it by re-hashing. Same salt + same UID gives the
    same result in any run, which is what keeps several SRs of one study under
    one StudyInstanceUID.
    """

    def __init__(self, salt: bytes):
        if not salt:
            raise ValueError("empty salt")
        self._salt = salt

    def __call__(self, uid: str) -> str:
        digest = hmac.new(self._salt, str(uid).strip().encode("ascii", "replace"), hashlib.sha256).digest()
        number = int.from_bytes(digest[:16], "big") or 1
        return f"2.25.{number}"


# --------------------------------------------------------------------------
# Scrub
# --------------------------------------------------------------------------


def scrub_dataset(ds: Dataset, pseudonymise: UidPseudonymiser) -> None:
    """Scrub one dataset level in place, recursing into every sequence."""
    for tag in list(ds.keys()):
        elem = ds[tag]
        action, placeholder = rule_for(elem)
        if action == DELETE:
            del ds[tag]
        elif action == RECURSE:
            for item in elem.value:
                scrub_dataset(item, pseudonymise)
        elif action == EMPTY:
            elem.value = elem.empty_value
        elif action == PLACEHOLDER:
            if not elem.is_empty:
                elem.value = placeholder
        elif action == PSEUDO_UID:
            mapped = [pseudonymise(str(v)) for v in values_of(elem)]
            if mapped:
                elem.value = mapped if len(mapped) > 1 else mapped[0]
        # KEEP: untouched


def scrub_file(source: Path, destination: Path, pseudonymise: UidPseudonymiser) -> None:
    ds = pydicom.dcmread(source)
    if getattr(ds, "file_meta", None) is None:
        raise ValueError("no file meta information")
    scrub_dataset(ds.file_meta, pseudonymise)
    scrub_dataset(ds, pseudonymise)
    # Always Explicit VR: the verifier must be able to read every VR back.
    # In an implicit-VR file an unknown tag reads as UN and hides its type.
    ds.file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds.preamble = b"\x00" * 128
    ds.save_as(
        destination,
        implicit_vr=False,
        little_endian=True,
        enforce_file_format=True,
    )


# --------------------------------------------------------------------------
# Verification
# --------------------------------------------------------------------------

CHECKS = (
    ("uids", "UIDs are well-formed pseudonyms"),
    ("content", "content unchanged apart from the scrubbed elements"),
    ("grouping", "UID grouping survived (one source UID <-> one output UID)"),
    ("identifiers", "no known identifier appears"),
    ("sweep", "generic sweep: no date, time, person name, free text or opaque element"),
)
MAX_LINES_PER_CHECK = 40


class Report:
    def __init__(self) -> None:
        self.failures: dict[str, list[str]] = {name: [] for name, _ in CHECKS}
        self.notes: list[str] = []

    def fail(self, check: str, message: str) -> None:
        if message not in self.failures[check]:
            self.failures[check].append(message)

    def note(self, message: str) -> None:
        self.notes.append(message)

    @property
    def ok(self) -> bool:
        return not any(self.failures.values())

    def render(self) -> tuple[str, str]:
        out: list[str] = []
        err: list[str] = []
        for name, title in CHECKS:
            failures = self.failures[name]
            out.append(f"{'FAIL' if failures else 'PASS'}  {title}")
            for line in failures[:MAX_LINES_PER_CHECK]:
                err.append(f"  [{name}] {line}")
            if len(failures) > MAX_LINES_PER_CHECK:
                err.append(f"  [{name}] ... and {len(failures) - MAX_LINES_PER_CHECK} more")
        out.extend(f"note: {note}" for note in self.notes)
        return "\n".join(out), "\n".join(err)


def content_counts(ds: Dataset) -> Counter:
    """Count SR content items by ValueType, the root included."""
    counts: Counter = Counter()

    def visit(item: Dataset) -> None:
        counts[str(item.get("ValueType", "?"))] += 1
        for child in item.get("ContentSequence", []):
            visit(child)

    visit(ds)
    return counts


def compare_level(
    src: Dataset,
    out: Dataset,
    path: str,
    label: str,
    report: Report,
    uid_pairs: list[tuple[str, str, str]],
    skip_keywords: frozenset[str] = frozenset(),
) -> None:
    """Checks 1-2: every source element is, in the output, exactly what its
    rule says it should be — identical if kept, a placeholder if scrubbed,
    absent if removed — and the output has nothing the source did not."""
    where_prefix = f"{label}: "
    for tag in list(src.keys()):
        elem = src[tag]
        if keyword_for_tag(tag) in skip_keywords:
            continue
        where = where_prefix + describe(path, elem)
        action, placeholder = rule_for(elem)
        if action == DELETE:
            if tag in out:
                report.fail("content", f"{where}: should have been removed, still present")
            continue
        if tag not in out:
            report.fail("content", f"{where}: missing from output")
            continue
        other = out[tag]
        if other.VR != elem.VR:
            report.fail("content", f"{where}: VR changed to {other.VR}")
            continue
        if action == RECURSE:
            if len(elem.value) != len(other.value):
                report.fail(
                    "content",
                    f"{where}: {len(elem.value)} item(s) in source, {len(other.value)} in output",
                )
                continue
            base = f"{path}/{element_name(elem)}" if path else element_name(elem)
            for index, (a, b) in enumerate(zip(elem.value, other.value)):
                compare_level(a, b, f"{base}[{index}]", label, report, uid_pairs)
        elif action == KEEP:
            if canonical(elem) != canonical(other):
                report.fail("content", f"{where}: kept value differs from source")
        elif action == EMPTY:
            if not other.is_empty:
                report.fail("content", f"{where}: should be empty")
        elif action == PLACEHOLDER:
            if elem.is_empty:
                if not other.is_empty:
                    report.fail("content", f"{where}: empty in source, not in output")
            elif [str(v) for v in values_of(other)] != [placeholder]:
                report.fail("content", f"{where}: not the placeholder")
        elif action == PSEUDO_UID:
            a_values = [str(v) for v in values_of(elem)]
            b_values = [str(v) for v in values_of(other)]
            if len(a_values) != len(b_values):
                report.fail("uids", f"{where}: number of UID values changed")
                continue
            for a, b in zip(a_values, b_values):
                if not PSEUDO_UID_RE.match(b):
                    report.fail("uids", f"{where}: not a 2.25.<integer> pseudonym")
                uid_pairs.append((a, b, where))
    for tag in list(out.keys()):
        if tag not in src and keyword_for_tag(tag) not in skip_keywords:
            report.fail(
                "content",
                f"{where_prefix}{describe(path, out[tag])}: present in output, absent from source",
            )


def check_uid_syntax(out: Dataset, label: str, report: Report) -> None:
    """Check 1, on the output alone."""
    for path, elem in walk_file(out):
        if elem.VR != "UI":
            continue
        exempt = keyword_for_tag(elem.tag) in EXEMPT_UID_KEYWORDS
        for value in values_of(elem):
            text = str(value)
            where = f"{label}: {describe(path, elem)}"
            if len(text) > 64 or not UID_SYNTAX_RE.match(text):
                report.fail("uids", f"{where}: not a valid UID")
            elif not exempt and not PSEUDO_UID_RE.match(text):
                report.fail("uids", f"{where}: not a 2.25.<integer> pseudonym")
    meta = out.file_meta
    if str(meta.get("MediaStorageSOPInstanceUID", "")) != str(out.get("SOPInstanceUID", "")):
        report.fail("uids", f"{label}: MediaStorageSOPInstanceUID does not match SOPInstanceUID")
    if str(meta.get("MediaStorageSOPClassUID", "")) != str(out.get("SOPClassUID", "")):
        report.fail("uids", f"{label}: MediaStorageSOPClassUID does not match SOPClassUID")


def check_grouping(uid_pairs: list[tuple[str, str, str]], report: Report) -> None:
    """Check 3: across every file of the run the UID mapping is one-to-one."""
    forward: dict[str, tuple[str, str]] = {}
    backward: dict[str, tuple[str, str]] = {}
    for src_uid, out_uid, where in uid_pairs:
        seen = forward.setdefault(src_uid, (out_uid, where))
        if seen[0] != out_uid:
            report.fail(
                "grouping",
                f"{where}: one source UID has two different pseudonyms (other use: {seen[1]})",
            )
        seen = backward.setdefault(out_uid, (src_uid, where))
        if seen[0] != src_uid:
            report.fail(
                "grouping",
                f"{where}: two different source UIDs share one pseudonym (other use: {seen[1]})",
            )


DATELIKE_PATTERNS = (
    re.compile(r"(?<!\d)(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])"),
    re.compile(r"(?<!\d)(?:19|20)\d\d[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)"),
    re.compile(r"(?<!\d)\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d\d(?!\d)"),
)
OPAQUE_VRS = frozenset({"UN", "OB", "OW", "OF", "OD", "OL", "OV"})
STRING_VRS_FOR_DATELIKE = SHORT_STRING_VRS | FREE_TEXT_VRS | {"CS", "AE", "AS", "DS", "IS"}


def check_sweep(out: Dataset, label: str, report: Report, allow_datelike: frozenset[str]) -> None:
    """Check 5: looks at what is *in the output*, by VR, wherever it sits.

    It does not use :func:`rule_for` and knows no list of tags to look in —
    that is the point. Anything typed as a date, time, date-time or person
    name must be the placeholder or empty; anything it cannot inspect fails.
    """
    for path, elem in walk_file(out):
        vr = elem.VR
        keyword = keyword_for_tag(elem.tag)
        where = f"{label}: {describe(path, elem)}"
        if elem.tag.is_private:
            report.fail("sweep", f"{where}: private element present")
            continue
        if vr == "SQ":
            continue
        texts = [str(v) for v in values_of(elem)]
        if vr in VR_PLACEHOLDERS:
            if any(text != VR_PLACEHOLDERS[vr] for text in texts):
                report.fail("sweep", f"{where}: {vr} value is not the placeholder")
        elif vr in FREE_TEXT_VRS:
            if any(text != TEXT_PLACEHOLDER for text in texts):
                report.fail("sweep", f"{where}: free text is not the placeholder")
        elif vr == "AE":
            if any(text != AE_PLACEHOLDER for text in texts):
                report.fail("sweep", f"{where}: AE title is not the placeholder")
        elif vr == "AS":
            if texts:
                report.fail("sweep", f"{where}: age string is not empty")
        elif vr in OPAQUE_VRS or " or " in vr:
            if keyword != "FileMetaInformationVersion":
                report.fail("sweep", f"{where}: opaque element, cannot be inspected")
        if vr in STRING_VRS_FOR_DATELIKE and keyword not in allow_datelike:
            if any(p.search(text) for p in DATELIKE_PATTERNS for text in texts):
                report.fail(
                    "sweep",
                    f"{where}: value is shaped like a date"
                    + (f" (review it; --allow-datelike {keyword} if it is not one)" if keyword else ""),
                )


# ---- check 4: known identifiers -------------------------------------------


@dataclass(frozen=True)
class Token:
    label: str  # how to refer to it in messages; never the text itself
    text: str
    from_user: bool


def normalise(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


def token_pattern(text: str) -> re.Pattern | None:
    """Search pattern for a token, or None when it is too short to search for
    as a substring without matching by accident."""
    norm = normalise(text).strip()
    if norm.isalpha():
        if len(norm) < 2:
            return None
        # a name must stand alone: "lee" must not match inside "sleeve"
        return re.compile(rf"(?<![a-z0-9]){re.escape(norm)}(?![a-z0-9])")
    if len(norm) < 4:
        return None
    return re.compile(re.escape(norm))


HARVEST_BACKSTOP_VRS = SHORT_STRING_VRS | FREE_TEXT_VRS | {"AE"}
NAME_SPLIT_RE = re.compile(r"[\^=\s,.\-]+")
ALL_PLACEHOLDERS = frozenset(VR_PLACEHOLDERS.values()) | {TEXT_PLACEHOLDER, AE_PLACEHOLDER}


def harvest_tokens(src: Dataset, label: str) -> list[Token]:
    """The source file's own identifiers: every person-name component, date,
    time, date-time, instance UID and named-PHI string it contains."""
    tokens: list[Token] = []
    for path, elem in walk_file(src):
        vr = elem.VR
        keyword = keyword_for_tag(elem.tag)
        origin = f"source value of {label}: {describe(path, elem)}"
        pieces: list[str] = []
        for value in values_of(elem):
            text = str(value).strip()
            if vr == "PN":
                pieces.extend(p for p in NAME_SPLIT_RE.split(text) if p)
            elif vr == "DA":
                pieces.append(text)
            elif vr == "DT":
                pieces.extend({text[:8], text[:14]})
            elif vr == "TM":
                pieces.append(text.split(".")[0])
            elif vr == "UI" and keyword not in EXEMPT_UID_KEYWORDS:
                pieces.append(text)
            elif keyword in BACKSTOP_KEYWORDS and vr in HARVEST_BACKSTOP_VRS:
                pieces.append(text)
        for piece in pieces:
            if piece and piece not in ALL_PLACEHOLDERS and not PSEUDO_UID_RE.match(piece):
                tokens.append(Token(origin, piece, False))
    return tokens


PSEUDO_UID_IN_BYTES_RE = re.compile(r"2\.25\.[0-9]+")


def check_identifiers(
    out: Dataset,
    out_path: Path,
    final_name: str,
    label: str,
    tokens: list[Token],
    report: Report,
) -> None:
    """Check 4: none of the given strings appears anywhere in the output —
    not in an element, not in the raw bytes, not in the file name."""
    raw = out_path.read_bytes()
    haystacks = []
    for encoding in ("latin-1", "utf-8"):
        text = raw.decode(encoding, errors="ignore")
        # Pseudonymised UIDs are 39 random digits; do not let a date match there.
        haystacks.append(normalise(PSEUDO_UID_IN_BYTES_RE.sub("2.25.x", text)))
    elements = [
        (describe(path, elem), [normalise(str(v)).strip() for v in values_of(elem)])
        for path, elem in walk_file(out)
        if elem.VR != "SQ" and not (elem.VR == "UI" and keyword_for_tag(elem.tag) not in EXEMPT_UID_KEYWORDS)
    ]
    name_haystack = normalise(final_name)

    skipped_short = 0
    seen: set[tuple[str, bool]] = set()
    for token in tokens:
        key = (normalise(token.text).strip(), token.from_user)
        if not key[0] or key in seen:
            continue
        seen.add(key)
        pattern = token_pattern(token.text)
        if pattern is None:
            if not token.from_user:
                skipped_short += 1
                continue
            # Too short for a substring search: whole-value match only.
            for where, values in elements:
                if key[0] in values:
                    report.fail("identifiers", f"{label}: {token.label} is the whole value of {where}")
            continue
        hit = False
        for where, values in elements:
            if any(pattern.search(value) for value in values):
                report.fail("identifiers", f"{label}: {token.label} found in {where}")
                hit = True
        if not hit and any(pattern.search(h) for h in haystacks):
            report.fail("identifiers", f"{label}: {token.label} found in the raw bytes of the output")
        if pattern.search(name_haystack):
            report.fail("identifiers", f"{label}: {token.label} found in the output file name")
    if skipped_short:
        report.note(
            f"{label}: {skipped_short} source identifier(s) too short to search for "
            "(e.g. a one-digit PatientID); their own elements are checked by the content check, "
            "pass them with --identity to also match them as whole values elsewhere"
        )


def user_tokens(identities: list[str]) -> list[Token]:
    return [
        Token(f"identity string #{index} ({len(text.strip())} chars)", text.strip(), True)
        for index, text in enumerate(identities, start=1)
        if text.strip()
    ]


def verify_pairs(
    pairs: list[tuple[Path, Path]],
    identities: list[str],
    allow_datelike: frozenset[str] = frozenset(),
    final_names: list[str] | None = None,
) -> Report:
    """Run the five checks over one or more (source, scrubbed) pairs.

    Several pairs in one call is how same-study grouping is checked: the UID
    mapping must be one-to-one across all of them.
    """
    report = Report()
    uid_pairs: list[tuple[str, str, str]] = []
    final_names = final_names or [out.name for _, out in pairs]
    for index, ((src_path, out_path), final_name) in enumerate(zip(pairs, final_names), start=1):
        label = f"file {index}"
        src = pydicom.dcmread(src_path)
        out = pydicom.dcmread(out_path)

        check_uid_syntax(out, label, report)
        compare_level(
            src.file_meta, out.file_meta, "<file meta>", label, report, uid_pairs,
            skip_keywords=WRITER_OWNED_META_KEYWORDS,
        )
        compare_level(src, out, "", label, report, uid_pairs)

        src_counts, out_counts = content_counts(src), content_counts(out)
        if src_counts != out_counts:
            report.fail("content", f"{label}: content item counts by ValueType differ")
        summary = " ".join(f"{k}={v}" for k, v in sorted(out_counts.items()))
        report.note(f"{label}: content items {summary}")

        tokens = harvest_tokens(src, label) + user_tokens(identities)
        check_identifiers(out, out_path, final_name, label, tokens, report)
        check_sweep(out, label, report, allow_datelike)
    check_grouping(uid_pairs, report)
    return report


# --------------------------------------------------------------------------
# Command line
# --------------------------------------------------------------------------


def load_salt(salt_file: str | None) -> tuple[bytes, bool]:
    """Return ``(salt, persistent)``."""
    if salt_file:
        salt = Path(salt_file).read_bytes().strip()
        if not salt:
            raise ValueError("salt file is empty")
        return salt, True
    env = os.environ.get(SALT_ENV, "").strip()
    if env:
        return env.encode("utf-8"), True
    return secrets.token_bytes(32), False


def collect_identities(args: argparse.Namespace) -> list[str]:
    identities = list(args.identity or [])
    if args.identity_file:
        identities.extend(Path(args.identity_file).read_text(encoding="utf-8").splitlines())
    return identities


def to_pairs(paths: list[str], parser: argparse.ArgumentParser) -> list[tuple[Path, Path]]:
    if len(paths) % 2:
        parser.error("paths must come in pairs: SOURCE OUTPUT [SOURCE OUTPUT ...]")
    return [(Path(paths[i]), Path(paths[i + 1])) for i in range(0, len(paths), 2)]


def emit(report: Report) -> int:
    out, err = report.render()
    print(out)
    if report.ok:
        print("OK: all checks passed.")
        return EXIT_OK
    print(err, file=sys.stderr)
    print("FAILED: do not share this output.", file=sys.stderr)
    return EXIT_CHECK_FAILED


def cmd_scrub(args: argparse.Namespace, parser: argparse.ArgumentParser) -> int:
    pairs = to_pairs(args.paths, parser)
    for number, (src, dst) in enumerate(pairs, start=1):
        if not src.is_file():
            # not the path: a received SR is named after its SOPInstanceUID
            print(f"error: source #{number} is not a file", file=sys.stderr)
            return EXIT_ERROR
        if dst.exists() and src.resolve() == dst.resolve():
            print("error: output path is the source file", file=sys.stderr)
            return EXIT_ERROR
        if dst.exists() and not args.overwrite:
            print(f"error: output exists (use --overwrite): {dst}", file=sys.stderr)
            return EXIT_ERROR
    if len({dst.resolve() for _, dst in pairs}) != len(pairs):
        print("error: two sources share one output path", file=sys.stderr)
        return EXIT_ERROR

    salt, persistent = load_salt(args.salt_file)
    if not persistent:
        print(
            f"note: no --salt-file / ${SALT_ENV}; using a random salt for this run only. "
            "Files scrubbed in a later run will not share UIDs with these.",
            file=sys.stderr,
        )
    pseudonymise = UidPseudonymiser(salt)

    staged = [(src, dst, dst.with_name(dst.name + ".unverified")) for src, dst in pairs]
    try:
        for src, _, tmp in staged:
            scrub_file(src, tmp, pseudonymise)
        report = verify_pairs(
            [(src, tmp) for src, _, tmp in staged],
            collect_identities(args),
            frozenset(args.allow_datelike or []),
            final_names=[dst.name for _, dst, _ in staged],
        )
        code = emit(report)
        if code == EXIT_OK:
            for _, dst, tmp in staged:
                os.replace(tmp, dst)
                print(f"wrote {dst}")
        return code
    finally:
        # A file that failed verification must not be left lying around
        # looking like an anonymised sample.
        for _, _, tmp in staged:
            tmp.unlink(missing_ok=True)


def cmd_verify(args: argparse.Namespace, parser: argparse.ArgumentParser) -> int:
    pairs = to_pairs(args.paths, parser)
    report = verify_pairs(pairs, collect_identities(args), frozenset(args.allow_datelike or []))
    return emit(report)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="scrub_sr.py",
        description="Anonymise a DICOM SR (scrub by VR, recursively) and verify the result.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("paths", nargs="+", metavar="PATH", help="SOURCE OUTPUT [SOURCE OUTPUT ...]")
        p.add_argument(
            "--identity", action="append", metavar="STRING",
            help="a string that must not appear in the output (name, patient ID, accession "
                 "number, date...). Repeatable. Ends up in shell history: prefer --identity-file.",
        )
        p.add_argument("--identity-file", metavar="FILE", help="one identity string per line")
        p.add_argument(
            "--allow-datelike", action="append", metavar="KEYWORD",
            help="DICOM keyword whose value may look like a date (e.g. CodingSchemeVersion), "
                 "after you have looked at it. Repeatable.",
        )

    scrub = sub.add_parser("scrub", help="write an anonymised copy, then verify it")
    common(scrub)
    scrub.add_argument("--salt-file", metavar="FILE", help=f"secret for UID pseudonymisation (or ${SALT_ENV})")
    scrub.add_argument("--overwrite", action="store_true", help="replace an existing output file")
    scrub.set_defaults(func=cmd_scrub)

    verify = sub.add_parser("verify", help="check already-scrubbed file(s) against their source(s)")
    common(verify)
    verify.set_defaults(func=cmd_verify)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    # pydicom's warnings and log lines quote element values. Keep them off the
    # terminal: this tool reports paths and VRs only.
    logging.getLogger("pydicom").disabled = True
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        try:
            return args.func(args, parser)
        except Exception as exc:  # noqa: BLE001 - the message may quote a value
            if os.environ.get(DEBUG_ENV):
                raise
            print(
                f"error: {type(exc).__name__} while processing (details withheld: "
                f"exception text can contain patient values; set {DEBUG_ENV}=1 to see it)",
                file=sys.stderr,
            )
            return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
