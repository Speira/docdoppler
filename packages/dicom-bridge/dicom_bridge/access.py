"""Source-address allowlist for incoming associations.

pynetdicom has a built-in allowlist for calling AE titles
(`AE.require_calling_aet`) but none for the peer's address. The supported
hook is EVT_REQUESTED: it fires once the A-ASSOCIATE-RQ has been read and
before negotiation, and pynetdicom skips negotiation if the handler has
already sent an A-ASSOCIATE-RJ. Rejecting there, rather than dropping the TCP
connection earlier, means the calling AE title is known for the log line and
the modality gets a proper DICOM rejection instead of a dead socket.
"""

import ipaddress

from . import config
from .logging_setup import logger

# A-ASSOCIATE-RJ: rejected-permanent / DUL service-user / no-reason-given.
# DICOM has no "address not allowed" diagnostic, and "calling AE title not
# recognised" would send whoever debugs the modality side down the wrong path.
_REJECT_NO_REASON = (0x01, 0x01, 0x01)


def is_address_allowed(address: str | None) -> bool:
    """True if `address` may associate under BRIDGE_ALLOWED_CALLING_IPS."""
    if not config.ALLOWED_CALLING_IPS:
        return True
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        # An allowlist is configured and we cannot tell who this is.
        return False
    # A dual-stack socket reports IPv4 peers as ::ffff:a.b.c.d.
    mapped = getattr(ip, "ipv4_mapped", None)
    if mapped is not None:
        ip = mapped
    return any(
        ip.version == network.version and ip in network
        for network in config.ALLOWED_CALLING_IPS
    )


def reject_disallowed_address(event) -> None:
    """EVT_REQUESTED handler: reject associations from non-allowlisted IPs.

    pynetdicom swallows exceptions raised by notification handlers and would
    then carry on negotiating, so anything unexpected here must end in a
    rejection, never in a fall-through.
    """
    assoc = event.assoc
    address = None
    try:
        info = assoc.requestor.address_info
        address = info.address if info is not None else None
        allowed = is_address_allowed(address)
    except Exception:  # noqa: BLE001 - fail closed, see docstring
        logger.exception("Could not check the calling address; rejecting")
        allowed = False
    if allowed:
        return
    primitive = assoc.requestor.primitive
    logger.warning(
        "Association REJECTED from AE %r at %s — address not in "
        "BRIDGE_ALLOWED_CALLING_IPS",
        getattr(primitive, "calling_ae_title", None),
        address,
    )
    assoc.acse.send_reject(*_REJECT_NO_REASON)
    # Same follow-up as pynetdicom's own rejections: wait for the DUL to have
    # actually sent the A-ASSOCIATE-RJ. Without it the socket is closed
    # first and the peer sees an abort instead of a rejection.
    assoc.kill()
