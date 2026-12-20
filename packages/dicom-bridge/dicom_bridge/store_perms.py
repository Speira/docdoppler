"""Permissions of the received-SR store.

A received SR holds the patient's identity in clear, so the store is private
to the account running the bridge: files 0600, directories 0700. The storage
SCP creates them that way (`store_scp.py`); this module finds and tightens
what was written before that, or copied in by hand.

Nothing here logs a path below the store root: names in there are UIDs when
the SCP wrote them, but anything else found in the tree is of unknown origin.
"""

import os
import stat
from dataclasses import dataclass, field
from pathlib import Path

FILE_MODE = 0o600
DIR_MODE = 0o700
# Any group or world bit at all, including execute/search.
_LOOSE_BITS = 0o077


@dataclass
class PermissionReport:
    directories: int = 0
    files: int = 0
    failures: int = 0
    errors: list = field(default_factory=list)

    @property
    def total(self) -> int:
        return self.directories + self.files


def _loose_entries(root: Path, report: PermissionReport):
    """Yield (path, is_directory) for each group/world-accessible entry.

    Top-down and lazy: the consumer may chmod a directory before the walk
    descends into it. Symbolic links are never followed nor yielded.
    """

    def on_error(error: OSError) -> None:
        report.failures += 1
        report.errors.append(error.strerror or type(error).__name__)

    def check(path: str, want_directory: bool):
        try:
            mode = os.lstat(path).st_mode
        except OSError as error:
            on_error(error)
            return None
        if want_directory and not stat.S_ISDIR(mode):
            return None  # a symlink to a directory, listed among dirnames
        if not want_directory and not stat.S_ISREG(mode):
            return None  # symlink, socket, fifo…
        return (path, want_directory) if mode & _LOOSE_BITS else None

    found = check(str(root), True)
    if found:
        yield found
    for dirpath, dirnames, filenames in os.walk(
        root, topdown=True, onerror=on_error, followlinks=False
    ):
        for name in dirnames:
            found = check(os.path.join(dirpath, name), True)
            if found:
                yield found
        for name in filenames:
            found = check(os.path.join(dirpath, name), False)
            if found:
                yield found


def audit(root: Path) -> PermissionReport:
    """Count what is group/world-accessible under `root`. Changes nothing."""
    report = PermissionReport()
    if not os.path.isdir(root):
        return report
    for _path, is_directory in _loose_entries(Path(root), report):
        if is_directory:
            report.directories += 1
        else:
            report.files += 1
    return report


def tighten(root: Path, dry_run: bool = False) -> PermissionReport:
    """Set loose directories to 0700 and loose regular files to 0600.

    Only entries with a group/world bit are touched; one already stricter
    than the target (say 0400) is left alone.
    """
    report = PermissionReport()
    if not os.path.isdir(root):
        return report
    for path, is_directory in _loose_entries(Path(root), report):
        if not dry_run:
            try:
                _chmod_no_follow(path, DIR_MODE if is_directory else FILE_MODE)
            except OSError as error:
                report.failures += 1
                report.errors.append(error.strerror or type(error).__name__)
                continue
        if is_directory:
            report.directories += 1
        else:
            report.files += 1
    return report


def _chmod_no_follow(path: str, mode: int) -> None:
    # Through a descriptor opened with O_NOFOLLOW, so that an entry swapped
    # for a symlink between the lstat and here cannot redirect the chmod.
    flags = os.O_RDONLY | os.O_NOFOLLOW | getattr(os, "O_NONBLOCK", 0)
    try:
        fd = os.open(path, flags)
    except PermissionError:
        # Owner bits too tight to open it (e.g. 0044): we already know from
        # lstat that it is not a symlink, so chmod by path.
        os.chmod(path, mode)
        return
    try:
        os.fchmod(fd, mode)
    finally:
        os.close(fd)


def startup_warning(root: Path) -> str | None:
    """One line for the storage SCP's startup log, or None if all is tight."""
    try:
        report = audit(root)
    except OSError:
        return None
    if not report.total:
        return None
    return (
        f"WARNING: {report.directories} directories and {report.files} files "
        f"under the SR store {root} are readable by other accounts (group/"
        "world permission bits set). Received SRs hold patient identity. "
        "Nothing was changed; tighten them with "
        "`python -m dicom_bridge.purge_sr --fix-permissions` "
        "(add --dry-run to see the counts first)."
    )
