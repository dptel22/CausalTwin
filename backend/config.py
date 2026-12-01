"""Central runtime configuration for the CausalTwin backend."""

from pathlib import Path
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Application settings loaded from environment variables with safe defaults."""

    app_name: str = "CausalTwin SNH-AI-01"
    app_version: str = "0.1.0"
    base_dir: Path = Path(__file__).resolve().parent.parent
    datasets_dir: Path = Path(__file__).resolve().parent / "datasets"
    sops_dir: Path = Path(__file__).resolve().parent / "datasets" / "sops"

    session_cache_maxsize: int = 32
    session_cache_ttl_sec: int = 900

    default_max_lag: int = 2
    default_pc_alpha: float = 0.05
    default_safe_risk_threshold: float = 0.05

    rag_embedding_model: str = "BAAI/bge-small-en-v1.5"
    rag_reranker_model: str = "Xenova/ms-marco-MiniLM-L-6-v2"

    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
    ]


settings = Settings()
