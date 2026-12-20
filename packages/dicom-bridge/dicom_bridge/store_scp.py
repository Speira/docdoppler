"""C-STORE handler: persist incoming Structured Reports, nothing more.

This deliberately does not read measurement values out of the SR — parsing
is a separate task, gated on having a real ME8 export to validate against
(see docs/dicom-worklist-bridge.md). Everything here treats the dataset as
an opaque file to write to disk.
"""

import os
import re
import tempfile
from pathlib import Path

from . import config
from .logging_setup import logger
from .store_perms import DIR_MODE

# A DICOM UID is digits and dots only, at most 64 characters. Enforcing that
# is what makes it safe to use one as a path component: no separators, no
# "..", nothing that can escape the storage directory.
_UID_PATTERN = re.compile(r"^[0-9]+(\.[0-9]+)*$")
_UID_MAX_LENGTH = 64


def is_wellformed_uid(value: str) -> bool:
    return len(value) <= _UID_MAX_LENGTH and bool(_UID_PATTERN.match(value))


class StoreTargetError(ValueError):
    """The dataset carries no UIDs we can safely turn into a file path."""


def _path_component(dataset, keyword: str) -> str:
    # get_item, not attribute access: on a dataset fresh off the wire the
    # latter makes pydicom convert and validate the element, and its warning
    # for a malformed UID quotes the value into the log.
    element = dataset.get_item(keyword)
    value = getattr(element, "value", None)
    if value is None:
        raise StoreTargetError(f"{keyword} is missing")
    if isinstance(value, bytes):
        value = value.decode("ascii", errors="replace").rstrip("\x00 ")
    value = str(value)
    if not is_wellformed_uid(value):
        # The value is deliberately not echoed: this message is logged, and a
        # malformed field is by definition content we know nothing about.
        raise StoreTargetError(
            f"{keyword} is not a well-formed UID ({len(value)} characters)"
        )
    return value


def target_path(dataset, root: Path) -> Path:
    """`<root>/<StudyInstanceUID>/<SOPInstanceUID>.dcm`.

    Grouping by study keeps an exam's reports together; naming the file by
    SOP instance means a study with several SRs keeps all of them, while a
    re-sent instance overwrites itself instead of piling up duplicates.
    """
    study_uid = _path_component(dataset, "StudyInstanceUID")
    sop_uid = _path_component(dataset, "SOPInstanceUID")
    return Path(root) / study_uid / f"{sop_uid}.dcm"


def write_private(dataset, path: Path) -> None:
    """Write `dataset` to `path`: file 0600, store and study directory 0700.

    A received SR holds the patient's identity in clear. The modes are given
    at creation — never created wider and chmod-ed afterwards — so there is
    no moment at which another account can open the file, whatever the
    process umask (a umask only ever removes bits). The data goes to a
    private temporary file that is then renamed over the target, so a
    re-sent instance replaces the earlier copy atomically and ends up 0600
    even if that copy was not.

    Directories that already exist keep their mode: see
    `store_perms.startup_warning` and `purge_sr --fix-permissions`.
    """
    study_dir = path.parent
    study_dir.parent.mkdir(mode=DIR_MODE, parents=True, exist_ok=True)
    for attempt in (1, 2):
        study_dir.mkdir(mode=DIR_MODE, exist_ok=True)
        try:
            # mkstemp: O_EXCL, mode 0600, unique name.
            fd, tmp = tempfile.mkstemp(
                dir=study_dir, prefix=f".{path.name}.", suffix=".part"
            )
            break
        except FileNotFoundError:
            # The purge removed the (just emptied) study directory between
            # the mkdir and here; create it again, once.
            if attempt == 2:
                raise
    try:
        with os.fdopen(fd, "wb") as file:
            dataset.save_as(file, enforce_file_format=True)
            file.flush()
            os.fsync(file.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def handle_store(event) -> int:
    dataset = event.dataset
    sop_class = getattr(event.file_meta, "MediaStorageSOPClassUID", None)
    try:
        path = target_path(dataset, config.STORE_DIR)
    except StoreTargetError as error:
        logger.warning(
            "C-STORE refused (SOP class %s): %s", sop_class, error
        )
        return 0xC000  # Cannot understand
    try:
        dataset.file_meta = event.file_meta
        write_private(dataset, path)
    except OSError as error:
        logger.error("C-STORE could not write %s: %s", path, error)
        return 0xA700  # Out of resources
    logger.info(
        "Stored SOP instance %s (SOP class %s) to %s",
        path.stem,
        sop_class,
        path,
    )
    return 0x0000
