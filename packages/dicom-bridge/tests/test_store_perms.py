"""The received-SR store is private to the bridge's account.

Synthetic files under tmp_path only — never the real store.
"""

import logging
import os
import stat
from unittest.mock import patch

import pytest

from dicom_bridge import store_perms
from dicom_bridge.purge_sr import main
from dicom_bridge.store_scp import write_private
from tests.test_store_scp import SOP_UID, STUDY_UID, _store, build_vascular_sr


def _mode(path) -> int:
    return stat.S_IMODE(os.lstat(path).st_mode)


@pytest.fixture
def permissive_umask():
    previous = os.umask(0)
    try:
        yield
    finally:
        os.umask(previous)


def test_stored_file_and_directories_are_private_under_a_permissive_umask(
    tmp_path, permissive_umask
):
    root = tmp_path / "received_sr"
    with patch("dicom_bridge.store_scp.config.STORE_DIR", root):
        status = _store(build_vascular_sr())

    assert status.Status == 0x0000
    assert _mode(root) == 0o700
    assert _mode(root / STUDY_UID) == 0o700
    assert _mode(root / STUDY_UID / f"{SOP_UID}.dcm") == 0o600


def test_store_leaves_no_temporary_file_behind(tmp_path):
    with patch("dicom_bridge.store_scp.config.STORE_DIR", tmp_path):
        _store(build_vascular_sr())

    assert [p.name for p in (tmp_path / STUDY_UID).iterdir()] == [
        f"{SOP_UID}.dcm"
    ]


def test_resent_instance_replaces_a_loose_copy_with_a_private_one(
    tmp_path, permissive_umask
):
    target = tmp_path / STUDY_UID / f"{SOP_UID}.dcm"
    target.parent.mkdir()
    target.write_bytes(b"earlier copy")
    target.chmod(0o644)

    write_private(build_vascular_sr(), target)

    assert _mode(target) == 0o600
    assert target.read_bytes() != b"earlier copy"


def test_failed_write_removes_its_temporary_file(tmp_path):
    target = tmp_path / STUDY_UID / f"{SOP_UID}.dcm"
    dataset = build_vascular_sr()
    with patch.object(
        type(dataset), "save_as", side_effect=OSError("disk full")
    ):
        with pytest.raises(OSError):
            write_private(dataset, target)

    assert list(target.parent.iterdir()) == []


def _loose_store(root):
    study = root / STUDY_UID
    study.mkdir(parents=True)
    file = study / f"{SOP_UID}.dcm"
    file.write_bytes(b"x")
    root.chmod(0o755)
    study.chmod(0o750)
    file.chmod(0o644)
    return study, file


def test_audit_counts_group_and_world_accessible_entries(tmp_path):
    root = tmp_path / "store"
    _loose_store(root)
    tight = root / STUDY_UID / "1.2.3.dcm"
    tight.write_bytes(b"x")
    tight.chmod(0o600)

    report = store_perms.audit(root)

    assert (report.directories, report.files) == (2, 1)


def test_audit_changes_nothing(tmp_path):
    root = tmp_path / "store"
    study, file = _loose_store(root)

    store_perms.audit(root)

    assert (_mode(root), _mode(study), _mode(file)) == (0o755, 0o750, 0o644)


def test_startup_warning_gives_counts_and_the_command_not_paths(tmp_path):
    root = tmp_path / "store"
    _loose_store(root)

    warning = store_perms.startup_warning(root)

    assert "2 directories and 1 files" in warning
    assert "--fix-permissions" in warning
    assert STUDY_UID not in warning
    assert SOP_UID not in warning


def test_no_startup_warning_for_a_private_or_absent_store(tmp_path):
    with patch("dicom_bridge.store_scp.config.STORE_DIR", tmp_path / "store"):
        _store(build_vascular_sr())

    assert store_perms.startup_warning(tmp_path / "store") is None
    assert store_perms.startup_warning(tmp_path / "absent") is None


def test_storage_scp_startup_logs_exactly_one_permission_warning(
    tmp_path, caplog
):
    from dicom_bridge import run_store

    root = tmp_path / "store"
    _loose_store(root)
    caplog.set_level(logging.INFO)
    with (
        patch("dicom_bridge.run_store.config.STORE_DIR", root),
        patch("dicom_bridge.run_store.config.ALLOWED_CALLING_AETS", ["mindray"]),
        patch("dicom_bridge.run_store.configure_logging"),
        patch("dicom_bridge.run_store.AE.start_server"),
    ):
        run_store.main()

    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "--fix-permissions" in warnings[0].getMessage()
    assert _mode(root) == 0o755  # startup never chmods


def _fix(root, *args) -> int:
    with (
        patch("dicom_bridge.purge_sr.config.STORE_DIR", root),
        patch("dicom_bridge.purge_sr.configure_logging"),
    ):
        return main(["--fix-permissions", *args])


def test_fix_permissions_tightens_files_and_directories(tmp_path):
    root = tmp_path / "store"
    study, file = _loose_store(root)

    assert _fix(root) == 0

    assert (_mode(root), _mode(study), _mode(file)) == (0o700, 0o700, 0o600)
    assert store_perms.audit(root).total == 0


def test_fix_permissions_dry_run_changes_nothing(tmp_path, caplog):
    root = tmp_path / "store"
    study, file = _loose_store(root)
    caplog.set_level(logging.INFO)

    assert _fix(root, "--dry-run") == 0

    assert (_mode(root), _mode(study), _mode(file)) == (0o755, 0o750, 0o644)
    assert "2 directories would be set to 0700" in caplog.text
    assert "1 files would be set to 0600" in caplog.text


def test_fix_permissions_leaves_stricter_modes_and_symlink_targets_alone(
    tmp_path,
):
    root = tmp_path / "store"
    study, _file = _loose_store(root)
    read_only = study / "1.2.3.dcm"
    read_only.write_bytes(b"x")
    read_only.chmod(0o400)
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"x")
    outside.chmod(0o644)
    (study / "link.dcm").symlink_to(outside)
    outside_dir = tmp_path / "outside_dir"
    outside_dir.mkdir()
    outside_dir.chmod(0o755)
    (study / "linked_dir").symlink_to(outside_dir)

    assert _fix(root) == 0

    assert _mode(read_only) == 0o400
    assert _mode(outside) == 0o644
    assert _mode(outside_dir) == 0o755


def test_fix_permissions_refuses_a_root_that_is_not_a_store(tmp_path):
    root = tmp_path / "not_a_store"
    root.mkdir()
    document = root / "notes.txt"
    document.write_bytes(b"x")
    document.chmod(0o644)

    assert _fix(root) == 2

    assert _mode(document) == 0o644
