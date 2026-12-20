"""Shared logging for both SCPs.

Neither SCP used to emit anything, which made three very different
situations indistinguishable from the terminal: the modality never reached
us, its association was rejected, or it associated fine but offered a SOP
class we don't support. All three looked like silence. These handlers make
each one say so.
"""

import logging
import os

from pynetdicom import _config as pynetdicom_config

logger = logging.getLogger("dicom_bridge")

LOG_FORMAT = "%(asctime)s %(levelname)-7s %(name)s: %(message)s"


def set_identifier_logging(enabled: bool) -> None:
    """Whether pynetdicom may print C-FIND identifier datasets.

    Left at its defaults, pynetdicom logs every incoming C-FIND *request*
    identifier at INFO — the modality's query keys, which hold a patient name
    as soon as the operator searches the worklist by name — and every
    *response* identifier (name, birth date, sex of each scheduled patient)
    at DEBUG. Bridge logs must only ever carry internal ids, so both are off
    unless DEBUG was asked for explicitly.
    """
    pynetdicom_config.LOG_REQUEST_IDENTIFIERS = enabled
    pynetdicom_config.LOG_RESPONSE_IDENTIFIERS = enabled


# Off from import, not only from configure_logging(): anything that runs the
# handlers without going through main() gets the safe setting too.
set_identifier_logging(False)


def configure_logging(level: str | None = None) -> None:
    """Send our own logs and pynetdicom's protocol logs to the terminal.

    At DEBUG, pynetdicom prints the full association negotiation — every
    presentation context the modality offered and whether we accepted it,
    which is what you want on-site when a transfer silently does nothing.
    DEBUG also turns identifier dumps back on, so DEBUG output contains
    patient names and birth dates: see the README before keeping or sharing
    it.
    """
    resolved = (level or os.environ.get("BRIDGE_LOG_LEVEL") or "INFO").upper()
    logging.basicConfig(level=resolved, format=LOG_FORMAT, force=True)
    logger.setLevel(resolved)
    logging.getLogger("pynetdicom").setLevel(resolved)
    set_identifier_logging(resolved == "DEBUG")


def log_connection_open(event) -> None:
    address, port = event.address[0], event.address[1]
    logger.info("TCP connection opened from %s:%s", address, port)


def log_association_accepted(event) -> None:
    requestor = event.assoc.requestor
    accepted = [str(cx.abstract_syntax) for cx in event.assoc.accepted_contexts]
    if accepted:
        logger.info(
            "Association accepted from AE %r at %s — negotiated: %s",
            requestor.ae_title,
            requestor.address,
            ", ".join(accepted),
        )
        return
    logger.warning(
        "Association accepted from AE %r at %s but no presentation contexts "
        "accepted — it offered %s, none of which this SCP supports. Nothing "
        "can be transferred over this association.",
        requestor.ae_title,
        requestor.address,
        ", ".join(
            str(cx.abstract_syntax) for cx in requestor.requested_contexts
        )
        or "nothing",
    )


# (source, diagnostic) of the A-ASSOCIATE-RJ pynetdicom sends on our behalf.
_REJECTION_REASONS = {
    (0x01, 0x03): "calling AE title not in BRIDGE_ALLOWED_CALLING_AETS",
    (0x01, 0x07): "called AE title is not ours (BRIDGE_REQUIRE_CALLED_AET)",
    (0x03, 0x02): "too many simultaneous associations",
}


def log_association_rejected(event) -> None:
    """One line per association pynetdicom itself rejected.

    Rejections for a disallowed source address are sent — and logged — by
    `access.reject_disallowed_address`; EVT_REJECTED does not fire for those,
    so each rejected caller produces exactly one line either way.
    """
    requestor = event.assoc.requestor
    primitive = event.assoc.acceptor.primitive
    reason = _REJECTION_REASONS.get(
        (
            getattr(primitive, "result_source", None),
            getattr(primitive, "diagnostic", None),
        ),
        "see pynetdicom's log line above",
    )
    logger.warning(
        "Association REJECTED from AE %r at %s — %s",
        requestor.ae_title,
        requestor.address_info.address if requestor.address_info else None,
        reason,
    )
