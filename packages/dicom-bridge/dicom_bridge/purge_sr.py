"""Retention purge of received SR files, and a permission fixer.

    python -m dicom_bridge.purge_sr [--dry-run]
    python -m dicom_bridge.purge_sr --fix-permissions [--dry-run]

The purge is OFF unless BRIDGE_SR_RETENTION_DAYS is set. That default is
deliberate and must stay: the only real samples the future SR parser depends
on are months old, so any default period would destroy them on the first
run. See the README ("Retention of received SRs") before enabling it.

Scope is as narrow as it can be made: regular files named `<UID>.dcm`,
directly inside `<UID>` directories, directly inside the configured store
root — reached through directory descriptors, never through a symbolic link.
Log lines carry UIDs and counts only.
"""

import argparse
import errno
import os
import stat
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from . import config, store_perms
from .logging_setup import configure_logging, logger
from .store_scp import is_wellformed_uid

RETENTION_ENV = "BRIDGE_SR_RETENTION_DAYS"
_SECONDS_PER_DAY = 86400
_SUFFIX = ".dcm"

EXIT_OK = 0
EXIT_FAILURES = 1
EXIT_REFUSED = 2


class RetentionConfigError(ValueError):
    """BRIDGE_SR_RETENTION_DAYS is set to something unusable."""


class UnsafeStoreRoot(Exception):
    """The configured store root is not something we will delete from."""


def parse_retention_days(raw: str | None) -> int | None:
    """None when unset/empty (purge disabled), else a positive integer."""
    if raw is None or not raw.strip():
        return None
    text = raw.strip()
    # isdecimal + isascii: no sign, no "1e2", no "90.0", no other digits.
    if not (text.isascii() and text.isdecimal()) or int(text) < 1:
        raise RetentionConfigError(
            f"{RETENTION_ENV} must be a positive whole number of days "
            f"(got {raw!r}); leave it unset to keep the purge disabled"
        )
    return int(text)


def check_store_root(root) -> Path | None:
    """The resolved root if it is safe to operate on, None if it is absent.

    Raises UnsafeStoreRoot for anything that is not plainly an SR store:
    the purge deletes files, so when in doubt it does nothing.
    """
    resolved = Path(os.path.realpath(root))
    home = Path(os.path.realpath(Path.home()))
    if resolved == Path(resolved.anchor):
        raise UnsafeStoreRoot("the store root is the filesystem root")
    if resolved == home:
        raise UnsafeStoreRoot("the store root is the home directory")
    if resolved in home.parents:
        raise UnsafeStoreRoot("the store root contains the home directory")
    if len(resolved.parts) < 3:
        raise UnsafeStoreRoot(
            "the store root is a top-level directory of the filesystem"
        )
    if not os.path.lexists(resolved):
        return None
    if not resolved.is_dir():
        raise UnsafeStoreRoot("the store root is not a directory")
    foreign = 0
    with os.scandir(resolved) as entries:
        for entry in entries:
            if not (
                is_wellformed_uid(entry.name)
                and entry.is_dir(follow_symlinks=False)
            ):
                foreign += 1
    if foreign:
        # Count only: a name that is not a UID is of unknown content.
        raise UnsafeStoreRoot(
            f"the store root does not look like an SR store: {foreign} "
            "entries directly inside it are not study directories named by "
            "a StudyInstanceUID (move them out, or fix BRIDGE_STORE_DIR)"
        )
    return resolved


@dataclass
class PurgeResult:
    deleted: int = 0
    kept: int = 0
    skipped: int = 0
    directories_removed: int = 0
    failures: int = 0


def purge(
    root: Path,
    retention_days: int,
    dry_run: bool = False,
    now: float | None = None,
) -> PurgeResult:
    """Delete `<root>/<UID>/<UID>.dcm` files older than the retention.

    Age is the file's modification time, i.e. when the SCP received it.
    `root` must already have been through `check_store_root`.
    """
    result = PurgeResult()
    now = time.time() if now is None else now
    limit = retention_days * _SECONDS_PER_DAY
    verb = "Would delete" if dry_run else "Deleted"

    root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for study in sorted(os.listdir(root_fd)):
            if not is_wellformed_uid(study):
                result.skipped += 1
                continue
            try:
                study_fd = os.open(
                    study,
                    os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                    dir_fd=root_fd,
                )
            except OSError as error:
                # Includes a symlink or a non-directory under that name.
                result.failures += 1
                logger.error(
                    "Could not open study directory %s: %s",
                    study,
                    error.strerror,
                )
                continue
            try:
                deleted_here, remaining = _purge_study(
                    study, study_fd, now, limit, dry_run, verb, result
                )
            finally:
                os.close(study_fd)
            if deleted_here and not remaining:
                _remove_study_directory(study, root_fd, dry_run, result)
    finally:
        os.close(root_fd)
    return result


def _purge_study(study, study_fd, now, limit, dry_run, verb, result):
    """Returns (files deleted or to delete, entries left in the directory)."""
    deleted_here = 0
    remaining = 0
    for name in sorted(os.listdir(study_fd)):
        sop = name[: -len(_SUFFIX)]
        if not (name.endswith(_SUFFIX) and is_wellformed_uid(sop)):
            result.skipped += 1
            remaining += 1
            continue
        try:
            info = os.stat(name, dir_fd=study_fd, follow_symlinks=False)
        except OSError as error:
            result.failures += 1
            remaining += 1
            logger.error(
                "Could not examine study %s SOP instance %s: %s",
                study,
                sop,
                error.strerror,
            )
            continue
        if not stat.S_ISREG(info.st_mode):
            result.skipped += 1  # symlink, directory, device…
            remaining += 1
            continue
        age = now - info.st_mtime
        if age <= limit:
            result.kept += 1
            remaining += 1
            continue
        if not dry_run:
            try:
                os.unlink(name, dir_fd=study_fd)
            except OSError as error:
                result.failures += 1
                remaining += 1
                logger.error(
                    "Could not delete study %s SOP instance %s: %s",
                    study,
                    sop,
                    error.strerror,
                )
                continue
        result.deleted += 1
        deleted_here += 1
        logger.info(
            "%s study %s SOP instance %s (age %d days)",
            verb,
            study,
            sop,
            age // _SECONDS_PER_DAY,
        )
    return deleted_here, remaining


def _remove_study_directory(study, root_fd, dry_run, result) -> None:
    if dry_run:
        result.directories_removed += 1
        logger.info("Would remove emptied study directory %s", study)
        return
    try:
        os.rmdir(study, dir_fd=root_fd)
    except OSError as error:
        if error.errno in (errno.ENOTEMPTY, errno.EEXIST):
            # The SCP stored a new SR for this study in the meantime.
            return
        result.failures += 1
        logger.error(
            "Could not remove emptied study directory %s: %s",
            study,
            error.strerror,
        )
        return
    result.directories_removed += 1
    logger.info("Removed emptied study directory %s", study)


def run_purge(root, raw_retention: str | None, dry_run: bool) -> int:
    try:
        retention_days = parse_retention_days(raw_retention)
    except RetentionConfigError as error:
        logger.error("%s", error)
        return EXIT_REFUSED
    if retention_days is None:
        logger.info(
            "SR purge disabled: %s is not set. Nothing was examined or "
            "deleted.",
            RETENTION_ENV,
        )
        return EXIT_OK
    try:
        resolved = check_store_root(root)
    except (UnsafeStoreRoot, OSError) as error:
        logger.error("SR purge refused, nothing deleted: %s", _reason(error))
        return EXIT_REFUSED
    if resolved is None:
        logger.info(
            "SR purge: store %s does not exist yet, nothing to do.", root
        )
        return EXIT_OK
    try:
        result = purge(resolved, retention_days, dry_run=dry_run)
    except OSError as error:
        logger.error("SR purge aborted: %s", _reason(error))
        return EXIT_FAILURES
    logger.info(
        "SR purge%s of %s, retention %d days: %d files %s, %d kept, "
        "%d entries ignored (not a regular <UID>.dcm file), "
        "%d study directories %s, %d failures",
        " (dry run, nothing deleted)" if dry_run else "",
        resolved,
        retention_days,
        result.deleted,
        "would be deleted" if dry_run else "deleted",
        result.kept,
        result.skipped,
        result.directories_removed,
        "would be removed" if dry_run else "removed",
        result.failures,
    )
    return EXIT_FAILURES if result.failures else EXIT_OK


def run_fix_permissions(root, dry_run: bool) -> int:
    try:
        resolved = check_store_root(root)
    except (UnsafeStoreRoot, OSError) as error:
        logger.error(
            "Fix-permissions refused, nothing changed: %s", _reason(error)
        )
        return EXIT_REFUSED
    if resolved is None:
        logger.info(
            "Fix-permissions: store %s does not exist yet, nothing to do.",
            root,
        )
        return EXIT_OK
    report = store_perms.tighten(resolved, dry_run=dry_run)
    logger.info(
        "Fix-permissions%s of %s: %d directories %s 0700, %d files %s "
        "0600, %d failures",
        " (dry run, nothing changed)" if dry_run else "",
        resolved,
        report.directories,
        "would be set to" if dry_run else "set to",
        report.files,
        "would be set to" if dry_run else "set to",
        report.failures,
    )
    for reason in sorted(set(report.errors)):
        logger.error("Fix-permissions failure: %s", reason)
    return EXIT_FAILURES if report.failures else EXIT_OK


def _reason(error: Exception) -> str:
    if isinstance(error, OSError):
        return error.strerror or type(error).__name__
    return str(error)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m dicom_bridge.purge_sr",
        description=(
            "Delete received SR files older than BRIDGE_SR_RETENTION_DAYS "
            "from BRIDGE_STORE_DIR (disabled while that variable is unset), "
            "or tighten the store's permissions."
        ),
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="report what would be deleted or changed, and change nothing",
    )
    parser.add_argument(
        "--fix-permissions",
        action="store_true",
        help=(
            "instead of purging, set directories to 0700 and files to 0600 "
            "under the store root"
        ),
    )
    args = parser.parse_args(argv)
    configure_logging()
    if args.fix_permissions:
        return run_fix_permissions(config.STORE_DIR, args.dry_run)
    return run_purge(
        config.STORE_DIR, os.environ.get(RETENTION_ENV), args.dry_run
    )


if __name__ == "__main__":
    sys.exit(main())
