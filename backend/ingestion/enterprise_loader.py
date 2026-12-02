"""Load and validate bundled EnterpriseManifest bundles connecting multiple factories."""

from __future__ import annotations

from pathlib import Path

from backend.config import settings
from backend.ingestion.factory_loader import _SAFE_ID_RE, load_bundled_factory
from backend.models.schemas import EnterpriseManifest, FactoryManifest


def validate_enterprise_links(
    enterprise: EnterpriseManifest,
    manifests: dict[str, FactoryManifest],
) -> None:
    """Validate that every InterSystemLink points to existing non-target assets in loaded factories."""
    for link in enterprise.inter_system_links:
        src_man = manifests.get(link.source_factory_id)
        dst_man = manifests.get(link.target_factory_id)
        if src_man is None:
            raise ValueError(f"Link '{link.link_id}' references unloaded factory '{link.source_factory_id}'.")
        if dst_man is None:
            raise ValueError(f"Link '{link.link_id}' references unloaded factory '{link.target_factory_id}'.")

        src_assets = {a.id for a in src_man.assets}
        dst_assets = {a.id for a in dst_man.assets}
        if link.source_asset_id not in src_assets:
            raise ValueError(
                f"Link '{link.link_id}' references unknown source asset '{link.source_asset_id}' in '{link.source_factory_id}'."
            )
        if link.target_asset_id not in dst_assets:
            raise ValueError(
                f"Link '{link.link_id}' references unknown target asset '{link.target_asset_id}' in '{link.target_factory_id}'."
            )
        if link.source_asset_id in (src_man.target_metric, src_man.yield_metric):
            raise ValueError(
                f"Link '{link.link_id}' cannot source from metric '{link.source_asset_id}'."
            )
        if link.target_asset_id in (dst_man.target_metric, dst_man.yield_metric):
            raise ValueError(
                f"Link '{link.link_id}' cannot target metric '{link.target_asset_id}'."
            )


def list_bundled_enterprises(
    enterprises_dir: Path | None = None,
    datasets_dir: Path | None = None,
) -> list[EnterpriseManifest]:
    """Return validated EnterpriseManifest bundles from backend/datasets/enterprises."""
    ent_root = (enterprises_dir or settings.enterprises_dir).resolve()
    if not ent_root.exists():
        return []
    out: list[EnterpriseManifest] = []
    for path in sorted(ent_root.glob("*.json")):
        ent = EnterpriseManifest.model_validate_json(path.read_text(encoding="utf-8-sig"))
        manifests = {fid: load_bundled_factory(fid, datasets_dir=datasets_dir).manifest for fid in ent.factory_ids}
        validate_enterprise_links(ent, manifests)
        out.append(ent)
    return out


def load_bundled_enterprise(
    enterprise_id: str,
    enterprises_dir: Path | None = None,
    datasets_dir: Path | None = None,
) -> EnterpriseManifest:
    """Load and validate a single bundled EnterpriseManifest."""
    if not _SAFE_ID_RE.match(enterprise_id):
        raise FileNotFoundError(f"Invalid enterprise_id '{enterprise_id}'.")
    ent_root = (enterprises_dir or settings.enterprises_dir).resolve()
    ent_path = (ent_root / f"{enterprise_id}.json").resolve()
    if ent_path.parent != ent_root or not ent_path.exists():
        raise FileNotFoundError(f"Bundled enterprise '{enterprise_id}' not found in {ent_root}")
    ent = EnterpriseManifest.model_validate_json(ent_path.read_text(encoding="utf-8-sig"))
    manifests = {fid: load_bundled_factory(fid, datasets_dir=datasets_dir).manifest for fid in ent.factory_ids}
    validate_enterprise_links(ent, manifests)
    return ent
