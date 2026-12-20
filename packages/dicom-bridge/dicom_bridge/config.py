import ipaddress
import os
from pathlib import Path

AE_TITLE = os.environ.get("BRIDGE_AE_TITLE", "DOCDOPPLER")
PORT = int(os.environ.get("BRIDGE_PORT", "11112"))

# Confirmed on-site (docs/dicom-worklist-bridge.md): the Mindray ME8's own
# DICOM AE title is "mindray". Worklist items advertise this as the
# ScheduledStationAETitle so the modality recognizes steps scheduled for it.
STATION_AET = os.environ.get("BRIDGE_STATION_AET", "mindray")
WORKLIST_ENDPOINT_URL = os.environ.get(
    "BRIDGE_WORKLIST_URL", "http://localhost:3000/worklist"
)

# Defaults to the wildcard address so the SCP is reachable without knowing
# the clinic machine's LAN interface IP in advance. Set BRIDGE_BIND_HOST to
# that machine's specific LAN IP once it's known, to avoid also listening on
# other interfaces (e.g. a laptop's Wi-Fi/VPN).
BIND_HOST = os.environ.get("BRIDGE_BIND_HOST", "0.0.0.0")

# Off by default: the correct AE titles are unconfirmed against the real
# Mindray unit (see docs/dicom-worklist-bridge.md). Once confirmed on-site,
# set these to reject associations from unexpected peers.
REQUIRE_CALLED_AET = os.environ.get("BRIDGE_REQUIRE_CALLED_AET", "") == "1"
ALLOWED_CALLING_AETS = [
    aet.strip()
    for aet in os.environ.get("BRIDGE_ALLOWED_CALLING_AETS", "").split(",")
    if aet.strip()
]



def parse_ip_allowlist(raw: str) -> list:
    """Comma-separated IPs and/or CIDR ranges -> list of ip_network.

    A malformed entry raises ValueError, so a typo stops the SCP at startup
    instead of silently producing an allowlist that matches nothing (or
    everything).
    """
    return [
        ipaddress.ip_network(entry.strip(), strict=False)
        for entry in raw.split(",")
        if entry.strip()
    ]


# Source-address allowlist, on top of the AE-title one: an AE title is a
# string any peer can claim, the address it connects from is harder to fake
# on the clinic LAN. Empty (the default) keeps the previous behaviour — any
# address may associate — so nothing breaks on site until this is set to the
# ME8's IP (single addresses or CIDR ranges, e.g. "192.168.1.50" or
# "192.168.1.0/24"). Shared by both SCPs.
ALLOWED_CALLING_IPS = parse_ip_allowlist(
    os.environ.get("BRIDGE_ALLOWED_CALLING_IPS", "")
)

# Storage SCP (Comprehensive SR from the Mindray). Deliberately a separate AE
# title and port from the worklist SCP above: the ME8 conformance statement
# lists Storage and Worklist as distinct SOP classes, configured as separate
# DICOM services on the Mindray side. The calling-AE and calling-IP
# allowlists and the called-AE flag above are shared by both services — same
# peer, same policy.
STORE_AE_TITLE = os.environ.get("BRIDGE_STORE_AE_TITLE", "DOCDOPPLER-STORE")
STORE_PORT = int(os.environ.get("BRIDGE_STORE_PORT", "11113"))
# Follows BRIDGE_BIND_HOST unless overridden, so the usual single-interface
# setup needs one variable, not two.
STORE_BIND_HOST = os.environ.get("BRIDGE_STORE_BIND_HOST") or BIND_HOST

# Received SRs land under the package directory rather than the process's cwd,
# so the files are in a predictable place whichever directory the SCP is
# started from.
STORE_DIR = Path(
    os.environ.get(
        "BRIDGE_STORE_DIR",
        Path(__file__).resolve().parent.parent / "data" / "received_sr",
    )
)
