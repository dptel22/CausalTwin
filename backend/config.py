"""Central runtime configuration for the CausalTwin backend."""

from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables with safe defaults."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "CausalTwin SNH-AI-01"
    app_version: str = "5.0.0"
    base_dir: Path = Path(__file__).resolve().parent.parent
    datasets_dir: Path = Path(__file__).resolve().parent / "datasets"
    enterprises_dir: Path = Path(__file__).resolve().parent / "datasets" / "enterprises"
    sops_dir: Path = Path(__file__).resolve().parent / "datasets" / "sops"
    pid_cache_dir: Path = Path(__file__).resolve().parent / "datasets" / "pid_cache"
    eval_scorecard_path: Path = Path(__file__).resolve().parent.parent / "artifacts" / "eval_scorecard.json"

    session_cache_maxsize: int = 32
    session_cache_ttl_sec: int = 900

    default_max_lag: int = 2
    default_pc_alpha: float = 0.05
    default_safe_risk_threshold: float = 0.05

    max_csv_rows: int = 50_000
    max_csv_cols: int = 64

    rag_embedding_model: str = "BAAI/bge-small-en-v1.5"
    rag_reranker_model: str = "Xenova/ms-marco-MiniLM-L-6-v2"

    # Official Meta Model API (https://api.meta.ai/v1) & optional air-gapped local GGUF server
    llama_api_key: str = ""
    llama_api_base_url: str = "https://api.meta.ai/v1"
    causaltwin_copilot_model: str = "muse-ember-1.0"
    causaltwin_vision_model: str = "muse-ember-1.0"
    causaltwin_judge_model: str = "muse-spark-1.3-contributor"
    causaltwin_local_llm_base_url: str = ""
    causaltwin_local_llm_model: str = "muse-glimmer-30b"

    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ]
    cors_origins_extra: str = ""

    def resolved_cors_origins(self) -> list[str]:
        import os

        raw_extra = (os.environ.get("CORS_ORIGINS", "") or self.cors_origins_extra or "").strip()
        if raw_extra == "*":
            return ["*"]
        extras = [o.strip().rstrip("/") for o in raw_extra.split(",") if o.strip()]
        seen: set[str] = set()
        merged: list[str] = []
        for origin in [*self.cors_origins, *extras]:
            if origin not in seen:
                seen.add(origin)
                merged.append(origin)
        return merged


settings = Settings()
