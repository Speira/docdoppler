"""Retention purge of received SRs.

Synthetic files under tmp_path only, aged with os.utime — never the real
store.
"""

import logging
import os
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from dicom_bridge import purge_sr
from dicom_bridge.purge_sr import (
    RetentionConfigError,
    UnsafeStoreRoot,
    check_store_root,
    main,
    parse_retention_days,
)

STUDY_A = "1.2.826.0.1.100"
STUDY_B = "1.2.826.0.1.200"
DAY = 86400


def _sr(root: Path, study: str, sop: str, age_days: float) -> Path:
    directory = root / study
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{sop}.dcm"
    path.write_bytes(b"synthetic")
    _age(path, age_days)
    return path


def _age(path: Path, age_days: float) -> None:
    moment = time.time() - age_days * DAY
    os.utime(path, (moment, moment), follow_symlinks=False)


def _run(root, *args, retention="90") -> int:
    environment = {} if retention is None else {
        "BRIDGE_SR_RETENTION_DAYS": retention
    }
    with (
        patch("dicom_bridge.purge_sr.config.STORE_DIR", root),
        patch("dicom_bridge.purge_sr.configure_logging"),
        patch.dict(os.environ, environment),
    ):
        if retention is None:
            os.environ.pop("BRIDGE_SR_RETENTION_DAYS", None)
        return main(list(args))


@pytest.fixture
def store(tmp_path):
    root = tmp_path / "received_sr"
    root.mkdir()
    return root


@pytest.fixture(autouse=True)
def _info_logs(caplog):
    caplog.set_level(logging.INFO)


# --- retention value ------------------------------------------------------


@pytest.mark.parametrize("raw", [None, "", "   "])
def test_unset_or_empty_retention_means_disabled(raw):
    assert parse_retention_days(raw) is None


def test_retention_reads_a_positive_integer():
    assert parse_retention_days(" 90 ") == 90


@pytest.mark.parametrize(
    "raw", ["0", "-5", "90.5", "ninety", "1e2", "90d", "+90", "٩٠"]
)
def test_invalid_retention_is_an_error(raw):
    with pytest.raises(RetentionConfigError):
        parse_retention_days(raw)


def test_invalid_retention_stops_the_command_and_deletes_nothing(
    store, caplog
):
    old = _sr(store, STUDY_A, "1.1", 400)

    assert _run(store, retention="soon") == 2

    assert old.exists()
    assert "BRIDGE_SR_RETENTION_DAYS" in caplog.text


@pytest.mark.parametrize("retention", [None, ""])
def test_purge_is_disabled_when_retention_is_unset(store, caplog, retention):
    old = _sr(store, STUDY_A, "1.1", 4000)

    assert _run(store, retention=retention) == 0

    assert old.exists()
    assert "disabled" in caplog.text


def test_disabled_purge_does_not_even_look_at_the_store(tmp_path):
    with patch("dicom_bridge.purge_sr.check_store_root") as check:
        assert _run(tmp_path, retention=None) == 0

    check.assert_not_called()


# --- what gets deleted ----------------------------------------------------


def test_old_files_are_deleted_and_recent_ones_kept(store, caplog):
    old = _sr(store, STUDY_A, "1.1", 91)
    recent = _sr(store, STUDY_A, "1.2", 89)

    assert _run(store) == 0

    assert not old.exists()
    assert recent.exists()
    assert f"Deleted study {STUDY_A} SOP instance 1.1 (age 91 days)" in (
        caplog.text
    )
    assert "1 files deleted, 1 kept" in caplog.text


def test_dry_run_lists_and_deletes_nothing(store, caplog):
    old = _sr(store, STUDY_A, "1.1", 120)
    recent = _sr(store, STUDY_B, "2.1", 1)

    assert _run(store, "--dry-run") == 0

    assert old.exists() and recent.exists()
    assert f"Would delete study {STUDY_A} SOP instance 1.1 (age 120 days)" in (
        caplog.text
    )
    assert f"Would remove emptied study directory {STUDY_A}" in caplog.text
    assert "2.1" not in caplog.text


def test_emptied_study_directory_is_removed_and_non_empty_kept(store):
    _sr(store, STUDY_A, "1.1", 200)
    _sr(store, STUDY_A, "1.2", 200)
    _sr(store, STUDY_B, "2.1", 200)
    survivor = _sr(store, STUDY_B, "2.2", 2)

    assert _run(store) == 0

    assert not (store / STUDY_A).exists()
    assert sorted(p.name for p in (store / STUDY_B).iterdir()) == [
        survivor.name
    ]


def test_directory_holding_only_an_unrelated_file_is_kept(store):
    old = _sr(store, STUDY_A, "1.1", 200)
    notes = store / STUDY_A / "notes.txt"
    notes.write_text("keep")
    _age(notes, 200)

    assert _run(store) == 0

    assert not old.exists()
    assert notes.exists()


def test_study_directory_that_was_already_empty_is_left_alone(store):
    (store / STUDY_A).mkdir()

    assert _run(store) == 0

    assert (store / STUDY_A).is_dir()


def test_non_dcm_and_non_uid_files_are_untouched(store):
    _sr(store, STUDY_A, "1.1", 5)
    others = []
    for name in ["notes.txt", "1.1.dcm.bak", "export.dcm", ".1.1.dcm.x.part"]:
        path = store / STUDY_A / name
        path.write_bytes(b"x")
        _age(path, 500)
        others.append(path)

    assert _run(store) == 0

    assert all(path.exists() for path in others)


def test_nested_directories_are_not_descended_into(store):
    deep = store / STUDY_A / "1.9" / "1.1.dcm"
    deep.parent.mkdir(parents=True)
    deep.write_bytes(b"x")
    _age(deep, 500)
    directory_named_like_a_file = store / STUDY_A / "1.5.dcm"
    directory_named_like_a_file.mkdir()
    _age(directory_named_like_a_file, 500)

    assert _run(store) == 0

    assert deep.exists()
    assert directory_named_like_a_file.is_dir()


def test_symlinked_file_is_untouched_along_with_its_target(store, tmp_path):
    outside = tmp_path / "outside.dcm"
    outside.write_bytes(b"precious")
    _age(outside, 500)
    link = store / STUDY_A / "1.1.dcm"
    link.parent.mkdir()
    link.symlink_to(outside)
    _age(link, 500)

    assert _run(store) == 0

    assert link.is_symlink()
    assert outside.read_bytes() == b"precious"


def test_symlinked_study_directory_makes_the_purge_refuse(store, tmp_path):
    elsewhere = tmp_path / "elsewhere"
    outside = _sr(elsewhere, STUDY_B, "2.1", 500)
    (store / STUDY_A).symlink_to(elsewhere / STUDY_B)

    assert _run(store) == 2

    assert outside.exists()


def test_purge_function_itself_never_enters_a_symlinked_study(
    store, tmp_path
):
    """Second line of defence, should the root check ever be bypassed."""
    elsewhere = tmp_path / "elsewhere"
    outside = _sr(elsewhere, STUDY_B, "2.1", 500)
    (store / STUDY_A).symlink_to(elsewhere / STUDY_B)

    result = purge_sr.purge(store, 90)

    assert outside.exists()
    assert result.deleted == 0
    assert result.failures == 1


def test_failed_deletion_gives_a_non_zero_exit(store, caplog):
    old = _sr(store, STUDY_A, "1.1", 200)
    other = _sr(store, STUDY_B, "2.1", 200)

    def unlink(name, *, dir_fd=None):
        if name == "1.1.dcm":
            raise PermissionError(13, "Permission denied")
        return real_unlink(name, dir_fd=dir_fd)

    real_unlink = os.unlink
    with patch("dicom_bridge.purge_sr.os.unlink", side_effect=unlink):
        code = _run(store)

    assert code == 1
    assert old.exists()
    assert not other.exists()  # one failure does not stop the rest
    assert "Could not delete" in caplog.text
    assert "1 failures" in caplog.text


def test_missing_store_is_nothing_to_do(tmp_path, caplog):
    assert _run(tmp_path / "never_created") == 0

    assert "does not exist" in caplog.text


def test_log_lines_carry_uids_only(store, caplog):
    _sr(store, STUDY_A, "1.1", 200)
    named = store / STUDY_A / "Dupont_Jean.dcm"
    named.write_bytes(b"x")
    _age(named, 500)

    assert _run(store) == 0

    assert named.exists()
    assert "Dupont" not in caplog.text


# --- unsafe roots ---------------------------------------------------------


def test_refuses_the_filesystem_root():
    with pytest.raises(UnsafeStoreRoot):
        check_store_root("/")


def test_refuses_a_top_level_directory():
    with pytest.raises(UnsafeStoreRoot):
        check_store_root("/tmp")


def test_refuses_the_home_directory_and_its_parents(tmp_path):
    home = tmp_path / "home" / "someone"
    home.mkdir(parents=True)
    with patch("dicom_bridge.purge_sr.Path.home", return_value=home):
        with pytest.raises(UnsafeStoreRoot):
            check_store_root(home)
        with pytest.raises(UnsafeStoreRoot):
            check_store_root(home.parent)


def test_refuses_a_symlink_to_the_home_directory(tmp_path):
    home = tmp_path / "someone"
    home.mkdir()
    link = tmp_path / "store"
    link.symlink_to(home)
    with patch("dicom_bridge.purge_sr.Path.home", return_value=home):
        with pytest.raises(UnsafeStoreRoot):
            check_store_root(link)


def test_refuses_a_root_that_is_a_file(tmp_path):
    file = tmp_path / "store"
    file.write_bytes(b"x")

    with pytest.raises(UnsafeStoreRoot):
        check_store_root(file)


def test_refuses_a_directory_that_does_not_look_like_a_store(
    tmp_path, caplog
):
    """E.g. BRIDGE_STORE_DIR pointed one level too high."""
    parent = tmp_path / "data"
    old = _sr(parent / "received_sr", STUDY_A, "1.1", 500)
    stray = _sr(parent, "Documents", "1.1", 500)

    assert _run(parent) == 2

    assert old.exists() and stray.exists()
    assert "does not look like an SR store" in caplog.text
    assert "Documents" not in caplog.text


def test_refuses_a_store_with_a_stray_file_at_its_top_level(store):
    old = _sr(store, STUDY_A, "1.1", 500)
    (store / "export.dcm").write_bytes(b"x")

    assert _run(store) == 2

    assert old.exists()


def test_accepts_an_empty_store_and_a_plain_one(store):
    assert check_store_root(store) == store.resolve()
    _sr(store, STUDY_A, "1.1", 1)
    assert check_store_root(store) == store.resolve()
