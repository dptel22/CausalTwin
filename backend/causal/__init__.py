"""Causal discovery, lag-aligned invertible SCM, multi-lever SLSQP recourse, and TreeSHAP foil."""

from .correlation_foil import evaluate_correlation_foil
from .discovery import discover_causal_dag
from .recourse_optimizer import optimize_joint_multi_lever, optimize_single_lever
from .scm_engine import LagAlignedInvertibleSCM

__all__ = [
    "LagAlignedInvertibleSCM",
    "discover_causal_dag",
    "evaluate_correlation_foil",
    "optimize_joint_multi_lever",
    "optimize_single_lever",
]
