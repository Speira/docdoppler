"""Source-address allowlist (BRIDGE_ALLOWED_CALLING_IPS), for both SCPs.

Every association here comes from 127.0.0.1, so "allowed" and "disallowed"
are decided by what the allowlist holds, not by where the client runs.
"""

import ipaddress
import logging
import time
from unittest.mock import patch

import pytest
from pynetdicom import AE
from pynetdicom.sop_class import Verification

from dicom_bridge.access import is_address_allowed
from dicom_bridge.config import parse_ip_allowlist
from dicom_bridge.run import build_ae, worklist_handlers
from dicom_bridge.run_store import build_store_ae, store_handlers

SCPS = [
    pytest.param(build_ae, worklist_handlers, id="worklist"),
    pytest.param(build_store_ae, store_handlers, id="storage"),
]


def _allow(*entries: str):
    return patch(
        "dicom_bridge.config.ALLOWED_CALLING_IPS",
        [ipaddress.ip_network(entry) for entry in entries],
    )


def _echo(build, handlers, calling_aet: str = "mindray"):
    """Associate from 127.0.0.1 and C-ECHO; None if the association failed."""
    server_ae = build()
    server = server_ae.start_server(
        ("127.0.0.1", 0), evt_handlers=handlers(), block=False
    )
    port = server.server_address[1]
    try:
        client_ae = AE(ae_title=calling_aet)
        client_ae.add_requested_context(Verification)
        assoc = client_ae.associate(
            "127.0.0.1", port, ae_title=server_ae.ae_title
        )
        if not assoc.is_established:
            return None, assoc
        status = assoc.send_c_echo()
        assoc.release()
        return status.Status, assoc
    finally:
        server.shutdown()


def _rejection_lines(caplog, timeout: float = 2.0) -> list[str]:
    """Handlers log from the server thread: wait for the line, then give a
    would-be duplicate a moment to show up too."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline and "REJECTED" not in caplog.text:
        time.sleep(0.01)
    time.sleep(0.1)
    return [
        record.getMessage()
        for record in caplog.records
        if record.name == "dicom_bridge" and "REJECTED" in record.getMessage()
    ]


def test_allowlist_parses_addresses_and_ranges():
    assert parse_ip_allowlist(" 192.168.1.50 , 10.0.0.0/24 ,") == [
        ipaddress.ip_network("192.168.1.50/32"),
        ipaddress.ip_network("10.0.0.0/24"),
    ]


def test_allowlist_is_empty_when_unset():
    assert parse_ip_allowlist("") == []


def test_malformed_allowlist_entry_fails_loudly():
    with pytest.raises(ValueError):
        parse_ip_allowlist("192.168.1.50, not-an-ip")


def test_any_address_allowed_when_allowlist_empty():
    with _allow():
        assert is_address_allowed("203.0.113.9")


def test_address_matching():
    with _allow("192.168.1.50", "10.0.0.0/24"):
        assert is_address_allowed("192.168.1.50")
        assert is_address_allowed("10.0.0.77")
        assert is_address_allowed("::ffff:192.168.1.50")
        assert not is_address_allowed("192.168.1.51")
        assert not is_address_allowed("10.0.1.1")
        assert not is_address_allowed("::1")


def test_unreadable_address_is_refused_once_an_allowlist_is_set():
    with _allow("192.168.1.50"):
        assert not is_address_allowed(None)
        assert not is_address_allowed("garbage")


@pytest.mark.parametrize("build, handlers", SCPS)
def test_association_accepted_without_an_allowlist(build, handlers):
    with _allow():
        status, _ = _echo(build, handlers)

    assert status == 0x0000


@pytest.mark.parametrize("build, handlers", SCPS)
def test_association_accepted_from_allowlisted_address(build, handlers):
    with _allow("127.0.0.1"):
        status, _ = _echo(build, handlers)

    assert status == 0x0000


@pytest.mark.parametrize("build, handlers", SCPS)
def test_association_rejected_from_other_address(build, handlers):
    with _allow("192.0.2.10"):
        status, assoc = _echo(build, handlers)

    assert status is None
    assert assoc.is_rejected


@pytest.mark.parametrize("build, handlers", SCPS)
def test_disallowed_address_logs_one_line_with_ae_title_and_address(
    build, handlers, caplog
):
    caplog.set_level(logging.INFO)
    with _allow("192.0.2.10"):
        _echo(build, handlers, calling_aet="INTRUDER")
        lines = _rejection_lines(caplog)

    assert len(lines) == 1
    assert "INTRUDER" in lines[0]
    assert "127.0.0.1" in lines[0]
    assert "BRIDGE_ALLOWED_CALLING_IPS" in lines[0]


@pytest.mark.parametrize("build, handlers", SCPS)
def test_unknown_calling_aet_logs_one_line_with_ae_title_and_address(
    build, handlers, caplog
):
    caplog.set_level(logging.INFO)
    with (
        patch("dicom_bridge.config.ALLOWED_CALLING_AETS", ["mindray"]),
        _allow("127.0.0.1"),
    ):
        status, assoc = _echo(build, handlers, calling_aet="INTRUDER")
        lines = _rejection_lines(caplog)

    assert status is None
    assert assoc.is_rejected
    assert len(lines) == 1
    assert "INTRUDER" in lines[0]
    assert "127.0.0.1" in lines[0]
    assert "BRIDGE_ALLOWED_CALLING_AETS" in lines[0]
