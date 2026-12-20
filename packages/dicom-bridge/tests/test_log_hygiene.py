"""Bridge logs carry internal ids only — never a patient name or birth date.

Runs the real handler sets of both SCPs end to end with an obviously fake
identity and checks nothing of it reaches the log at INFO, whichever logger
(ours, pynetdicom's, pydicom's) the line comes from.
"""

import logging
import time
from unittest.mock import patch

from pydicom.dataset import Dataset
from pynetdicom import AE, _config as pynetdicom_config
from pynetdicom.sop_class import (
    ComprehensiveSRStorage,
    ModalityWorklistInformationFind,
)

from dicom_bridge.logging_setup import configure_logging, set_identifier_logging
from dicom_bridge.mapping import patient_to_worklist_item
from dicom_bridge.run import build_ae, worklist_handlers
from dicom_bridge.run_store import build_store_ae, store_handlers

from .test_store_scp import SOP_UID, build_vascular_sr

FAKE_LAST_NAME = "ZZFAKENAME"
FAKE_FIRST_NAME = "QQTESTPATIENT"
FAKE_DOB = "1901-02-03"
IDENTITY_FRAGMENTS = [
    FAKE_LAST_NAME,
    FAKE_FIRST_NAME,
    FAKE_DOB,
    "19010203",
    "03/02/1901",
]

FAKE_PATIENT = {
    "id": 4242,
    "first_name": FAKE_FIRST_NAME,
    "last_name": FAKE_LAST_NAME,
    "dob": FAKE_DOB,
    "sex": "O",
    "exam_date": "2026-08-12",
    "accession_number": "20260812-042",
}


def _await_log(caplog, needle: str, timeout: float = 2.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if needle in caplog.text:
            return True
        time.sleep(0.01)
    return False


def _worklist_find():
    server_ae = build_ae()
    server = server_ae.start_server(
        ("127.0.0.1", 0), evt_handlers=worklist_handlers(), block=False
    )
    try:
        client_ae = AE(ae_title="mindray")
        client_ae.add_requested_context(ModalityWorklistInformationFind)
        assoc = client_ae.associate(
            "127.0.0.1", server.server_address[1], ae_title="DOCDOPPLER"
        )
        assert assoc.is_established

        # What the ME8 sends when the operator searches the worklist by
        # name: the query itself carries identity.
        identifier = Dataset()
        identifier.PatientName = f"{FAKE_LAST_NAME}*"
        identifier.PatientBirthDate = "19010203"
        step = Dataset()
        step.ScheduledProcedureStepStartDate = "20260812"
        identifier.ScheduledProcedureStepSequence = [step]

        matches = [
            dataset
            for status, dataset in assoc.send_c_find(
                identifier, ModalityWorklistInformationFind
            )
            if status and status.Status == 0xFF00
        ]
        assoc.release()
        return matches
    finally:
        server.shutdown()


def _store_sr(dataset):
    server_ae = build_store_ae()
    server = server_ae.start_server(
        ("127.0.0.1", 0), evt_handlers=store_handlers(), block=False
    )
    try:
        client_ae = AE(ae_title="mindray")
        client_ae.add_requested_context(ComprehensiveSRStorage)
        assoc = client_ae.associate(
            "127.0.0.1", server.server_address[1], ae_title="DOCDOPPLER-STORE"
        )
        assert assoc.is_established
        status = assoc.send_c_store(dataset)
        assoc.release()
        return status
    finally:
        server.shutdown()


def test_find_and_store_log_no_patient_identity_at_info(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    # Another test may have switched the process to DEBUG-style dumps.
    set_identifier_logging(False)

    with patch("dicom_bridge.scp.fetch_worklist", return_value=[FAKE_PATIENT]):
        matches = _worklist_find()

    sr = build_vascular_sr()
    sr.PatientName = f"{FAKE_LAST_NAME}^{FAKE_FIRST_NAME}"
    sr.PatientBirthDate = "19010203"
    sr.PatientID = "4242"
    with patch("dicom_bridge.store_scp.config.STORE_DIR", tmp_path):
        status = _store_sr(sr)

    # The identity did travel, so its absence from the log means something.
    assert len(matches) == 1
    assert matches[0].PatientName == f"{FAKE_LAST_NAME}^{FAKE_FIRST_NAME}"
    assert matches[0].PatientBirthDate == "19010203"
    assert status.Status == 0x0000
    # And both exchanges did log.
    assert _await_log(caplog, f"Stored SOP instance {SOP_UID}")
    assert _await_log(caplog, str(ModalityWorklistInformationFind))
    assert "Find SCP" in caplog.text

    for fragment in IDENTITY_FRAGMENTS:
        assert fragment not in caplog.text


def test_malformed_birth_date_is_not_echoed_into_the_log(caplog):
    """pydicom quotes an invalid DA value in a WARNING; we must not feed it one."""
    caplog.set_level(logging.INFO)

    item = patient_to_worklist_item({**FAKE_PATIENT, "dob": "1901-2-31x"})

    assert item.PatientBirthDate == ""
    assert "1901" not in caplog.text
    assert "PatientID 4242" in caplog.text


def test_refused_store_does_not_echo_the_malformed_value(tmp_path, caplog):
    caplog.set_level(logging.INFO)
    sr = build_vascular_sr()
    # A field we cannot vouch for: it could hold anything, a name included.
    sr.StudyInstanceUID = "1.2.3"
    sr["StudyInstanceUID"]._value = FAKE_LAST_NAME

    with patch("dicom_bridge.store_scp.config.STORE_DIR", tmp_path):
        status = _store_sr(sr)

    assert status.Status == 0xC000
    assert _await_log(caplog, "C-STORE refused")
    # Neither our own line nor pydicom's "Invalid value for VR UI" warning.
    assert FAKE_LAST_NAME not in caplog.text


def test_identifier_dumps_follow_the_log_level():
    pynetdicom_logger = logging.getLogger("pynetdicom")
    original_level = pynetdicom_logger.level
    try:
        configure_logging("DEBUG")
        assert pynetdicom_config.LOG_REQUEST_IDENTIFIERS is True
        assert pynetdicom_config.LOG_RESPONSE_IDENTIFIERS is True

        configure_logging("INFO")
        assert pynetdicom_config.LOG_REQUEST_IDENTIFIERS is False
        assert pynetdicom_config.LOG_RESPONSE_IDENTIFIERS is False
    finally:
        pynetdicom_logger.setLevel(original_level)
        set_identifier_logging(False)
