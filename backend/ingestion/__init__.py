"""Factory dataset ingestion, raw-CSV auto-inference, and live telemetry replay."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .enterprise_loader import (
    list_bundled_enterprises,
    load_bundled_enterprise,
    validate_enterprise_links,
)
from .factory_loader import (
    CsvLimitExceededError,
    CsvValidationError,
    LoadedFactory,
    get_factory_template,
    import_custom_factory,
    list_bundled_factories,
    load_bundled_factory,
)
from .stream_replayer import LiveFactoryReplayer

if TYPE_CHECKING:
    from .live_signal import LiveEnterpriseSimulator

__all__ = [
    "CsvLimitExceededError",
    "CsvValidationError",
    "LiveEnterpriseSimulator",
    "LiveFactoryReplayer",
    "LoadedFactory",
    "get_factory_template",
    "import_custom_factory",
    "list_bundled_enterprises",
    "list_bundled_factories",
    "load_bundled_enterprise",
    "load_bundled_factory",
    "validate_enterprise_links",
]


def __getattr__(name: str) -> Any:
    """Lazily load LiveEnterpriseSimulator to prevent circular imports with backend.causal."""
    if name == "LiveEnterpriseSimulator":
        from .live_signal import LiveEnterpriseSimulator

        return LiveEnterpriseSimulator
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
