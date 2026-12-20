import importlib
import os
from unittest.mock import patch

from dicom_bridge import config


def test_defaults_are_permissive_when_env_unset():
    try:
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("BRIDGE_BIND_HOST", None)
            os.environ.pop("BRIDGE_REQUIRE_CALLED_AET", None)
            os.environ.pop("BRIDGE_ALLOWED_CALLING_AETS", None)
            importlib.reload(config)

            assert config.BIND_HOST == "0.0.0.0"
            assert config.REQUIRE_CALLED_AET is False
            assert config.ALLOWED_CALLING_AETS == []
    finally:
        importlib.reload(config)


def test_require_called_aet_reads_boolean_flag():
    try:
        with patch.dict(os.environ, {"BRIDGE_REQUIRE_CALLED_AET": "1"}):
            importlib.reload(config)

            assert config.REQUIRE_CALLED_AET is True
    finally:
        importlib.reload(config)


def test_allowed_calling_aets_parses_comma_separated_list():
    try:
        with patch.dict(os.environ, {"BRIDGE_ALLOWED_CALLING_AETS": "mindray, OTHER "}):
            importlib.reload(config)

            assert config.ALLOWED_CALLING_AETS == ["mindray", "OTHER"]
    finally:
        importlib.reload(config)


def test_store_defaults_are_a_separate_ae_and_port():
    try:
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("BRIDGE_STORE_AE_TITLE", None)
            os.environ.pop("BRIDGE_STORE_PORT", None)
            importlib.reload(config)

            assert config.STORE_AE_TITLE == "DOCDOPPLER-STORE"
            assert config.STORE_PORT == 11113
            assert config.STORE_PORT != config.PORT
    finally:
        importlib.reload(config)


def test_store_ae_title_and_port_are_overridable():
    try:
        with patch.dict(
            os.environ,
            {"BRIDGE_STORE_AE_TITLE": "OTHER_STORE", "BRIDGE_STORE_PORT": "11999"},
        ):
            importlib.reload(config)

            assert config.STORE_AE_TITLE == "OTHER_STORE"
            assert config.STORE_PORT == 11999
    finally:
        importlib.reload(config)


def test_store_dir_is_overridable():
    try:
        with patch.dict(os.environ, {"BRIDGE_STORE_DIR": "/tmp/received"}):
            importlib.reload(config)

            assert str(config.STORE_DIR) == "/tmp/received"
    finally:
        importlib.reload(config)


def test_calling_ip_allowlist_defaults_to_empty():
    try:
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("BRIDGE_ALLOWED_CALLING_IPS", None)
            importlib.reload(config)

            assert config.ALLOWED_CALLING_IPS == []
    finally:
        importlib.reload(config)


def test_calling_ip_allowlist_reads_addresses_and_ranges():
    try:
        with patch.dict(
            os.environ,
            {"BRIDGE_ALLOWED_CALLING_IPS": "192.168.1.50, 10.0.0.0/24"},
        ):
            importlib.reload(config)

            assert [str(n) for n in config.ALLOWED_CALLING_IPS] == [
                "192.168.1.50/32",
                "10.0.0.0/24",
            ]
    finally:
        importlib.reload(config)


def test_store_bind_host_follows_bind_host_by_default():
    try:
        with patch.dict(os.environ, {"BRIDGE_BIND_HOST": "192.168.1.10"}):
            os.environ.pop("BRIDGE_STORE_BIND_HOST", None)
            importlib.reload(config)

            assert config.STORE_BIND_HOST == "192.168.1.10"
    finally:
        importlib.reload(config)


def test_store_bind_host_is_overridable_on_its_own():
    try:
        with patch.dict(
            os.environ,
            {
                "BRIDGE_BIND_HOST": "192.168.1.10",
                "BRIDGE_STORE_BIND_HOST": "127.0.0.1",
            },
        ):
            importlib.reload(config)

            assert config.BIND_HOST == "192.168.1.10"
            assert config.STORE_BIND_HOST == "127.0.0.1"
    finally:
        importlib.reload(config)
