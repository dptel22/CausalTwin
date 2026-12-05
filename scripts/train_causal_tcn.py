"""Train, calibrate, export, and benchmark ChannelIndependentCausalTCN on waico/SKAB."""

from __future__ import annotations

import json
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import onnxruntime as ort
import pandas as pd
import torch
import torch.nn as nn
from scipy.optimize import minimize
from sklearn.metrics import average_precision_score, f1_score, roc_auc_score
from torch.utils.data import DataLoader, TensorDataset
from xgboost import XGBClassifier

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.ml.causal_tcn_infer import (
    DEFAULT_ONNX_PATH,
    WINDOW_LEN,
    apply_causal_cusum_hysteresis,
    build_tcn_windows,
)

SKAB_RAW_DIR = ROOT / "data" / "skab_raw"
BENCHMARK_ARTIFACT_PATH = ROOT / "artifacts" / "causal_tcn_benchmark.json"
SKAB_TREE_URL = "https://api.github.com/repos/waico/SKAB/git/trees/master?recursive=1"
SKAB_RAW_BASE = "https://raw.githubusercontent.com/waico/SKAB/master/"


class ChannelIndependentCausalTCN(nn.Module):
    """Shared causal 1D dilated encoder per sensor + symmetric DeepSets cross-channel pooling."""

    def __init__(self, hidden_dim: int = 16) -> None:
        super().__init__()
        self.conv1 = nn.Conv1d(3, hidden_dim, kernel_size=3, dilation=1)
        self.conv2 = nn.Conv1d(hidden_dim, hidden_dim, kernel_size=3, dilation=2)
        self.conv3 = nn.Conv1d(hidden_dim, hidden_dim, kernel_size=3, dilation=4)
        self.act = nn.GELU()
        self.drop = nn.Dropout(0.1)

        chan_dim = hidden_dim * 2
        self.head = nn.Sequential(
            nn.Linear(chan_dim * 3, 24),
            nn.GELU(),
            nn.Dropout(0.1),
            nn.Linear(24, 1),
        )

    def _causal_block(self, x: torch.Tensor, conv: nn.Conv1d, pad: int, residual: bool) -> torch.Tensor:
        out = nn.functional.pad(x, (pad, 0))
        out = self.act(conv(out))
        if residual:
            out = out + x
        return self.drop(out)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: (B, C, 2, W) -> augment inside graph with |z| while keeping (B, C, 2, W) API
        batch_size, n_channels, _, win_len = x.shape
        abs_z = torch.abs(x[:, :, 0:1, :])
        x3 = torch.cat([x, abs_z], dim=2)
        h = x3.reshape(batch_size * n_channels, 3, win_len)
        h = self._causal_block(h, self.conv1, pad=2, residual=False)
        h = self._causal_block(h, self.conv2, pad=4, residual=True)
        h = self._causal_block(h, self.conv3, pad=8, residual=True)

        chan_feat = torch.cat([h[:, :, -1], h.mean(dim=-1)], dim=-1).reshape(batch_size, n_channels, -1)
        max_c = chan_feat.max(dim=1).values
        mean_c = chan_feat.mean(dim=1)
        var_c = (chan_feat - mean_c.unsqueeze(1)).pow(2).mean(dim=1)
        std_c = torch.sqrt(torch.clamp(var_c, min=1e-6))
        pooled = torch.cat([max_c, mean_c, std_c], dim=-1)
        return self.head(pooled).squeeze(-1)


class CausalTcnExportWrapper(nn.Module):
    """ONNX wrapper baking validation Platt calibration and [0.01, 0.99] probability bounds."""

    def __init__(self, backbone: ChannelIndependentCausalTCN, scale: float, bias: float) -> None:
        super().__init__()
        self.backbone = backbone
        self.register_buffer("cal_scale", torch.tensor(float(scale), dtype=torch.float32))
        self.register_buffer("cal_bias", torch.tensor(float(bias), dtype=torch.float32))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        probs = torch.sigmoid(self.backbone(x) * self.cal_scale + self.cal_bias)
        return torch.clamp(probs, 0.01, 0.99)


def download_skab_dataset(dest_dir: Path = SKAB_RAW_DIR) -> list[Path]:
    """Download all 35 waico/SKAB CSV files once into data/skab_raw/."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    cached = sorted(dest_dir.rglob("*.csv"))
    if len(cached) >= 35:
        return cached

    with httpx.Client(timeout=30.0, follow_redirects=True) as client:
        tree_resp = client.get(SKAB_TREE_URL)
        tree_resp.raise_for_status()
        paths = sorted(
            item["path"]
            for item in tree_resp.json().get("tree", [])
            if item.get("path", "").startswith("data/") and item.get("path", "").endswith(".csv")
        )
        if len(paths) < 35:
            raise RuntimeError(f"Expected >= 35 SKAB CSVs on GitHub, found {len(paths)}")

        local_files: list[Path] = []
        for rel in paths:
            sub_rel = Path(rel).relative_to("data")
            target = dest_dir / sub_rel
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                resp = client.get(SKAB_RAW_BASE + rel)
                resp.raise_for_status()
                target.write_bytes(resp.content)
            local_files.append(target)
    return sorted(local_files)


def split_skab_files(files: list[Path], raw_dir: Path = SKAB_RAW_DIR) -> tuple[list[Path], list[Path], list[Path]]:
    """Deterministic whole-experiment 25 train / 5 val / 5 test split with zero cross-file leakage."""
    by_rel = {p.relative_to(raw_dir).as_posix(): p for p in sorted(files)}
    anomaly_free = [p for k, p in by_rel.items() if "anomaly-free" in k]
    other = [p for k, p in by_rel.items() if k.startswith("other/")]
    valve1 = [p for k, p in by_rel.items() if k.startswith("valve1/")]
    valve2 = [p for k, p in by_rel.items() if k.startswith("valve2/")]

    test_files: list[Path] = []
    if anomaly_free:
        test_files.append(anomaly_free[0])
    if len(other) >= 1:
        test_files.append(other[-1])
    if len(valve1) >= 2:
        test_files.extend([valve1[0], valve1[len(valve1) // 2]])
    if len(valve2) >= 1:
        test_files.append(valve2[-1])

    used = set(test_files)
    val_candidates = [p for group in (other, valve1, valve2, anomaly_free) for p in group if p not in used]
    step = max(1, len(val_candidates) // 5)
    val_files: list[Path] = []
    for p in val_candidates[::step]:
        if len(val_files) < 5:
            val_files.append(p)
            used.add(p)
    for p in val_candidates:
        if len(val_files) >= 5:
            break
        if p not in used:
            val_files.append(p)
            used.add(p)

    train_files = [p for p in sorted(files) if p not in used]
    return train_files, val_files, test_files


def load_skab_split(files: list[Path]) -> tuple[np.ndarray, np.ndarray, list[np.ndarray]]:
    """Build causal windows and binary labels per file using the same early-window baseline as production."""
    x_list: list[np.ndarray] = []
    y_list: list[np.ndarray] = []
    per_file_windows: list[np.ndarray] = []

    for path in files:
        df = pd.read_csv(path, sep=";")
        if "anomaly" in df.columns:
            y = pd.to_numeric(df["anomaly"], errors="coerce").fillna(0.0).to_numpy(dtype=np.float32)
        else:
            y = np.zeros(len(df), dtype=np.float32)

        ignore = {"anomaly", "changepoint", "datetime"}
        sensor_cols = [c for c in df.columns if c not in ignore and pd.api.types.is_numeric_dtype(df[c])]
        base_df = df.iloc[: max(10, len(df) // 3)]
        windows = build_tcn_windows(df, sensor_cols, base_df, window_len=WINDOW_LEN)
        x_list.append(windows)
        y_list.append((y >= 0.5).astype(np.float32))
        per_file_windows.append(windows)

    return np.concatenate(x_list, axis=0), np.concatenate(y_list, axis=0), per_file_windows


def heuristic_predict_windows(x: np.ndarray) -> np.ndarray:
    """Vectorized equivalent of factory_loader's early-window MAD z-score heuristic."""
    abs_z = np.clip(np.abs(x[:, :, 0, -1]), 0.0, 8.0)
    mean_z = abs_z.mean(axis=1)
    return np.clip(1.0 / (1.0 + np.exp(-1.5 * (mean_z - 2.0))), 0.01, 0.99)


def extract_tabular_features(x: np.ndarray) -> np.ndarray:
    """Permutation-invariant summary stats per window for the XGBoost rolling baseline."""
    z_last = x[:, :, 0, -1]
    dz_last = x[:, :, 1, -1]
    abs_z_win = np.abs(x[:, :, 0, :])
    z_mean_win = abs_z_win.mean(axis=-1)
    z_std_win = x[:, :, 0, :].std(axis=-1)
    return np.column_stack(
        [
            np.abs(z_last).mean(axis=1),
            np.abs(z_last).max(axis=1),
            np.abs(z_last).std(axis=1),
            z_last.mean(axis=1),
            np.abs(dz_last).mean(axis=1),
            np.abs(dz_last).max(axis=1),
            z_mean_win.max(axis=1),
            z_mean_win.mean(axis=1),
            z_std_win.max(axis=1),
            z_std_win.mean(axis=1),
        ]
    ).astype(np.float32)


def compute_ece(y_true: np.ndarray, probs: np.ndarray, n_bins: int = 10) -> float:
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    n = max(len(y_true), 1)
    for lo, hi in zip(bins[:-1], bins[1:]):
        mask = (probs >= lo) & (probs <= hi if hi == 1.0 else probs < hi)
        if np.any(mask):
            ece += (float(np.sum(mask)) / n) * abs(float(np.mean(y_true[mask])) - float(np.mean(probs[mask])))
    return float(ece)


def tune_f1_threshold(y_val: np.ndarray, p_val: np.ndarray) -> float:
    best_thr, best_f1 = 0.5, -1.0
    for thr in np.linspace(0.20, 0.80, 25):
        score = f1_score(y_val, (p_val >= thr).astype(int), zero_division=0)
        if score > best_f1:
            best_f1 = float(score)
            best_thr = float(thr)
    return best_thr


def tune_cusum_hysteresis_on_val(
    y_val: np.ndarray,
    p_val: np.ndarray,
    val_file_lengths: list[int],
) -> tuple[float, float, float, int]:
    """Grid-search causal CUSUM-EMA hysteresis hyperparameters strictly on the 5 validation files."""
    best_params = (0.42, 0.56, 0.38, 3)
    best_obj = -1e9
    healthy_mask = y_val < 0.5
    for alpha_ema in (0.35, 0.42, 0.50):
        for theta_on in (0.52, 0.56, 0.60, 0.64):
            for theta_off in (0.34, 0.38, 0.42):
                if theta_off >= theta_on - 0.08:
                    continue
                for min_p in (2, 3, 4):
                    cal_p, preds = apply_causal_cusum_hysteresis(
                        p_val,
                        alpha_ema=alpha_ema,
                        theta_on=theta_on,
                        theta_off=theta_off,
                        min_persistence=min_p,
                        file_lengths=val_file_lengths,
                    )
                    f1 = float(f1_score(y_val, preds, zero_division=0))
                    far = float(np.mean(preds[healthy_mask])) if np.any(healthy_mask) else 0.0
                    ece = compute_ece(y_val, cal_p)
                    obj = f1 - 0.65 * far - 0.25 * ece
                    if obj > best_obj:
                        best_obj = obj
                        best_params = (alpha_ema, theta_on, theta_off, min_p)
    return best_params


def evaluate_predictions(
    method: str,
    y_true: np.ndarray,
    probs: np.ndarray,
    threshold: float,
    inference_ms: float,
    model_size_kb: float,
    explicit_preds: np.ndarray | None = None,
) -> dict[str, Any]:
    preds = explicit_preds if explicit_preds is not None else (probs >= threshold).astype(int)
    healthy_mask = y_true < 0.5
    healthy_far = float(np.mean(preds[healthy_mask])) if np.any(healthy_mask) else 0.0
    return {
        "method": method,
        "pr_auc": round(float(average_precision_score(y_true, probs)), 4),
        "window_f1": round(float(f1_score(y_true, preds, zero_division=0)), 4),
        "roc_auc": round(float(roc_auc_score(y_true, probs)), 4),
        "ece_calibrated": round(compute_ece(y_true, probs), 4),
        "healthy_far": round(healthy_far, 4),
        "inference_ms": round(float(inference_ms), 2),
        "model_size_kb": round(float(model_size_kb), 1),
    }


def main() -> None:
    torch.manual_seed(42)
    np.random.seed(42)

    files = download_skab_dataset()
    train_files, val_files, test_files = split_skab_files(files)
    x_train, y_train, _ = load_skab_split(train_files)
    x_val, y_val, val_wins = load_skab_split(val_files)
    x_test, y_test, test_wins = load_skab_split(test_files)
    val_lengths = [len(w) for w in val_wins]
    test_lengths = [len(w) for w in test_wins]

    bench_window = np.ascontiguousarray(x_test[:260], dtype=np.float32)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if device.type == "cuda":
        torch.cuda.reset_peak_memory_stats()

    # 1. Heuristic baseline
    p_val_heur = heuristic_predict_windows(x_val)
    p_test_heur = heuristic_predict_windows(x_test)
    thr_heur = tune_f1_threshold(y_val, p_val_heur)
    t0 = time.perf_counter()
    for _ in range(10):
        _ = heuristic_predict_windows(bench_window)
    heur_ms = ((time.perf_counter() - t0) / 10.0) * 1000.0
    heur_row = evaluate_predictions("heuristic_mad_zscore", y_test, p_test_heur, thr_heur, heur_ms, 0.0)

    # 2. Rolling XGBoost baseline (fit strictly on train_files)
    fx_train = extract_tabular_features(x_train)
    fx_val = extract_tabular_features(x_val)
    fx_test = extract_tabular_features(x_test)
    fx_bench = extract_tabular_features(bench_window)

    pos_weight_val = float(np.sum(y_train == 0) / max(np.sum(y_train == 1), 1.0))
    xgb = XGBClassifier(
        n_estimators=200,
        max_depth=4,
        learning_rate=0.06,
        subsample=0.85,
        colsample_bytree=0.85,
        scale_pos_weight=pos_weight_val,
        eval_metric="aucpr",
        early_stopping_rounds=20,
        random_state=42,
        n_jobs=2,
    )
    xgb.fit(fx_train, y_train, eval_set=[(fx_val, y_val)], verbose=False)
    p_val_xgb = np.clip(xgb.predict_proba(fx_val)[:, 1], 0.01, 0.99)
    p_test_xgb = np.clip(xgb.predict_proba(fx_test)[:, 1], 0.01, 0.99)
    thr_xgb = tune_f1_threshold(y_val, p_val_xgb)
    t0 = time.perf_counter()
    for _ in range(10):
        _ = xgb.predict_proba(fx_bench)
    xgb_ms = ((time.perf_counter() - t0) / 10.0) * 1000.0
    with tempfile.TemporaryDirectory() as tmpdir:
        xgb_path = Path(tmpdir) / "xgb.json"
        xgb.save_model(str(xgb_path))
        xgb_kb = xgb_path.stat().st_size / 1024.0
    xgb_row = evaluate_predictions("rolling_xgboost", y_test, p_test_xgb, thr_xgb, xgb_ms, xgb_kb)

    # 3. ChannelIndependentCausalTCN v2 (PyTorch -> val Platt + val CUSUM hysteresis -> ONNX)
    train_start = time.perf_counter()
    model = ChannelIndependentCausalTCN(hidden_dim=16).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=1e-3, weight_decay=5e-4)
    epochs = 22
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)
    criterion = nn.BCEWithLogitsLoss()

    train_loader = DataLoader(
        TensorDataset(torch.from_numpy(x_train), torch.from_numpy(y_train)),
        batch_size=128,
        shuffle=True,
    )

    best_val_ap = -1.0
    best_state: dict[str, torch.Tensor] | None = None
    best_epoch = 0
    rng = np.random.default_rng(42)

    for epoch in range(1, epochs + 1):
        model.train()
        for xb, yb in train_loader:
            xb = xb.to(device)
            yb = yb.to(device)
            n_ch = xb.shape[1]
            # Channel-count & permutation augmentation while preserving fault observability
            k = int(rng.integers(max(4, (n_ch + 1) // 2), n_ch + 1)) if rng.random() < 0.5 else n_ch
            perm = torch.as_tensor(rng.permutation(n_ch)[:k], dtype=torch.long, device=device)
            xb_aug = xb[:, perm, :, :]

            optimizer.zero_grad(set_to_none=True)
            logits = model(xb_aug)
            loss = criterion(logits, yb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            optimizer.step()
        scheduler.step()

        model.eval()
        with torch.no_grad():
            val_logits = []
            for start in range(0, len(x_val), 512):
                vx = torch.from_numpy(x_val[start : start + 512]).to(device)
                val_logits.append(model(vx).cpu().numpy())
            v_probs = 1.0 / (1.0 + np.exp(-np.concatenate(val_logits)))
        val_ap = float(average_precision_score(y_val, v_probs))
        if val_ap > best_val_ap:
            best_val_ap = val_ap
            best_epoch = epoch
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    training_time_s = time.perf_counter() - train_start
    peak_vram_mb = (torch.cuda.max_memory_allocated() / (1024.0 * 1024.0)) if device.type == "cuda" else 0.0

    assert best_state is not None
    model.load_state_dict(best_state)
    model_cpu = model.cpu().eval()

    # Platt scaling (a * logit + b) on float64 validation logits to minimize NLL and ECE
    with torch.no_grad():
        val_logits_t = model_cpu(torch.from_numpy(x_val)).numpy().astype(np.float64)
    y_val_f64 = y_val.astype(np.float64)

    def _nll(params: np.ndarray) -> float:
        a, b = float(params[0]), float(params[1])
        z = np.clip(a * val_logits_t + b, -30.0, 30.0)
        p = np.clip(1.0 / (1.0 + np.exp(-z)), 1e-6, 1.0 - 1e-6)
        return float(-np.mean(y_val_f64 * np.log(p) + (1.0 - y_val_f64) * np.log(1.0 - p)))

    opt = minimize(_nll, x0=np.array([1.0, 0.0]), method="Nelder-Mead")
    platt_scale = float(np.clip(opt.x[0], 0.2, 5.0))
    platt_bias = float(np.clip(opt.x[1], -3.0, 3.0))

    # Export ONNX artifact (< 250 KB)
    DEFAULT_ONNX_PATH.parent.mkdir(parents=True, exist_ok=True)
    export_model = CausalTcnExportWrapper(model_cpu, platt_scale, platt_bias).eval()
    dummy_in = torch.zeros((2, 8, 2, WINDOW_LEN), dtype=torch.float32)
    torch.onnx.export(
        export_model,
        (dummy_in,),
        str(DEFAULT_ONNX_PATH),
        export_params=True,
        opset_version=18,
        do_constant_folding=True,
        input_names=["windows"],
        output_names=["failure_risk"],
        dynamic_axes={
            "windows": {0: "batch", 1: "channels"},
            "failure_risk": {0: "batch"},
        },
        dynamo=False,
    )
    onnx_size_kb = DEFAULT_ONNX_PATH.stat().st_size / 1024.0

    # Verify ONNX parity on C=8 and C=4 + score val/test via batched ONNX Runtime
    sess_opts = ort.SessionOptions()
    sess_opts.inter_op_num_threads = 1
    sess_opts.intra_op_num_threads = 2
    ort_session = ort.InferenceSession(str(DEFAULT_ONNX_PATH), sess_options=sess_opts, providers=["CPUExecutionProvider"])
    ort_in = ort_session.get_inputs()[0].name

    with torch.no_grad():
        torch_check8 = export_model(torch.from_numpy(x_test[:32])).numpy()
        torch_check4 = export_model(torch.from_numpy(x_test[:32, :4, :, :])).numpy()
    ort_check8 = ort_session.run(None, {ort_in: x_test[:32]})[0]
    ort_check4 = ort_session.run(None, {ort_in: x_test[:32, :4, :, :]})[0]
    parity_err = float(max(np.max(np.abs(torch_check8 - ort_check8)), np.max(np.abs(torch_check4 - ort_check4))))
    if parity_err >= 1e-5:
        raise RuntimeError(f"ONNX export parity error too high: {parity_err}")

    p_val_raw = ort_session.run(None, {ort_in: np.ascontiguousarray(x_val, dtype=np.float32)})[0].reshape(-1)
    p_test_raw = ort_session.run(None, {ort_in: np.ascontiguousarray(x_test, dtype=np.float32)})[0].reshape(-1)

    # Tune CUSUM-EMA hysteresis strictly on validation split (zero test leakage)
    alpha_ema, theta_on, theta_off, min_p = tune_cusum_hysteresis_on_val(y_val, p_val_raw, val_lengths)
    p_test_tcn, preds_test_tcn = apply_causal_cusum_hysteresis(
        p_test_raw,
        alpha_ema=alpha_ema,
        theta_on=theta_on,
        theta_off=theta_off,
        min_persistence=min_p,
        file_lengths=test_lengths,
    )
    thr_tcn = theta_on

    # Warmup & time batched CPU ORT inference on 260-row window
    _ = ort_session.run(None, {ort_in: bench_window})
    t0 = time.perf_counter()
    for _ in range(10):
        raw_bench = ort_session.run(None, {ort_in: bench_window})[0].reshape(-1)
        _ = apply_causal_cusum_hysteresis(raw_bench, alpha_ema, theta_on, theta_off, min_p)
    tcn_ms = ((time.perf_counter() - t0) / 10.0) * 1000.0
    tcn_row = evaluate_predictions(
        "causal_tcn_onnx",
        y_test,
        p_test_tcn,
        thr_tcn,
        tcn_ms,
        onnx_size_kb,
        explicit_preds=preds_test_tcn,
    )

    if device.type == "cuda":
        torch.cuda.empty_cache()

    artifact = {
        "dataset": "waico/SKAB",
        "split": {
            "train_files": len(train_files),
            "val_files": len(val_files),
            "test_files": len(test_files),
            "train_rows": int(len(y_train)),
            "val_rows": int(len(y_val)),
            "test_rows": int(len(y_test)),
        },
        "training": {
            "device": torch.cuda.get_device_name(0) if device.type == "cuda" else "cpu",
            "epochs_run": epochs,
            "best_epoch": best_epoch,
            "best_val_pr_auc": round(best_val_ap, 4),
            "platt_scale": round(platt_scale, 4),
            "platt_bias": round(platt_bias, 4),
            "training_time_s": round(training_time_s, 2),
            "peak_vram_mb": round(peak_vram_mb, 2),
            "onnx_parity_max_err": parity_err,
            "onnx_path": str(DEFAULT_ONNX_PATH.relative_to(ROOT)).replace("\\", "/"),
            "thresholds_tuned_on_val": {
                "heuristic_mad_zscore": round(thr_heur, 4),
                "rolling_xgboost": round(thr_xgb, 4),
                "causal_tcn_onnx": round(thr_tcn, 4),
            },
        },
        "causal_tcn_vs_baselines": [heur_row, xgb_row, tcn_row],
    }
    BENCHMARK_ARTIFACT_PATH.parent.mkdir(parents=True, exist_ok=True)
    BENCHMARK_ARTIFACT_PATH.write_text(json.dumps(artifact, indent=2), encoding="utf-8")
    print(json.dumps(artifact, indent=2))


if __name__ == "__main__":
    main()
