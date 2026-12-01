"""Run Base Eval -> QLoRA Fine-Tuning -> Distilled Eval for CausalTwin Copilot on Colab T4."""

from __future__ import annotations

import inspect
import json
import time
from pathlib import Path
from typing import Any

import torch
from datasets import load_dataset
from trl import SFTConfig, SFTTrainer
from unsloth import FastLanguageModel
from unsloth.chat_templates import get_chat_template, train_on_responses_only

MODEL_NAME = "unsloth/Llama-3.2-3B-Instruct-bnb-4bit"
MAX_SEQ_LEN = 3072
TRAIN_PATH = Path("/content/causaltwin_copilot_train.jsonl")
VAL_PATH = Path("/content/causaltwin_copilot_val.jsonl")
TEST_PATH = Path("/content/causaltwin_copilot_test.jsonl")


def _extract_json_obj(raw_text: str) -> dict[str, Any] | None:
    txt = (raw_text or "").strip()
    if not txt:
        return None
    try:
        parsed = json.loads(txt)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        lo, hi = txt.find("{"), txt.rfind("}")
        if lo != -1 and hi > lo:
            try:
                parsed = json.loads(txt[lo : hi + 1])
                return parsed if isinstance(parsed, dict) else None
            except json.JSONDecodeError:
                return None
    return None


def _run_greedy_eval(
    model: Any,
    tokenizer: Any,
    test_rows: list[dict[str, Any]],
    variant_name: str,
) -> list[dict[str, Any]]:
    FastLanguageModel.for_inference(model)
    results: list[dict[str, Any]] = []
    pad_id = tokenizer.pad_token_id or tokenizer.eos_token_id

    for idx, row in enumerate(test_rows):
        prompt_text = tokenizer.apply_chat_template(
            row["messages"][:2],
            tokenize=False,
            add_generation_prompt=True,
        )
        enc = tokenizer(prompt_text, return_tensors="pt", truncation=True, max_length=MAX_SEQ_LEN - 384).to("cuda")
        prompt_len = int(enc["input_ids"].shape[1])

        t0 = time.perf_counter()
        with torch.no_grad():
            out = model.generate(
                **enc,
                max_new_tokens=384,
                do_sample=False,
                use_cache=True,
                pad_token_id=pad_id,
            )
        elapsed_ms = max(1.0, (time.perf_counter() - t0) * 1000.0)
        gen_ids = out[0, prompt_len:]
        n_gen = int(gen_ids.shape[0])
        raw_text = tokenizer.decode(gen_ids, skip_special_tokens=True)
        parsed = _extract_json_obj(raw_text)

        results.append(
            {
                "id": row["id"],
                "variant": variant_name,
                "raw_text": raw_text,
                "parsed": parsed,
                "completion_tokens": n_gen,
                "total_latency_ms": round(elapsed_ms, 2),
                "ttft_ms": round(elapsed_ms / max(n_gen, 1), 2),
                "tokens_per_sec": round(n_gen / (elapsed_ms / 1000.0), 2) if n_gen > 0 else 0.0,
            }
        )
        if (idx + 1) % 10 == 0:
            print(f"[{variant_name}] evaluated {idx + 1}/{len(test_rows)} scenarios")
    return results


def main() -> None:
    print("CUDA:", torch.cuda.is_available(), "Device:", torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu")
    test_rows = [json.loads(line) for line in TEST_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]

    model, tokenizer = FastLanguageModel.from_pretrained(
        model_name=MODEL_NAME,
        max_seq_length=MAX_SEQ_LEN,
        dtype=torch.float16,
        load_in_4bit=True,
    )
    tokenizer = get_chat_template(tokenizer, chat_template="llama-3.1")

    # Step A: Evaluate un-tuned Base Llama-3.2-3B-Instruct (4-bit) on all 50 held-out test scenarios
    base_path = Path("/content/base_predictions.json")
    if base_path.exists():
        print("Reusing existing /content/base_predictions.json")
    else:
        base_preds = _run_greedy_eval(model, tokenizer, test_rows, "base_llama32_3b")
        base_path.write_text(json.dumps(base_preds, indent=2), encoding="utf-8")

    # Step B: Attach QLoRA adapters & train 3 epochs on T4 (fp16) with train_on_responses_only
    FastLanguageModel.for_training(model)
    model = FastLanguageModel.get_peft_model(
        model,
        r=16,
        lora_alpha=32,
        lora_dropout=0,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        bias="none",
        use_gradient_checkpointing="unsloth",
        random_state=42,
    )

    dataset = load_dataset(
        "json",
        data_files={"train": str(TRAIN_PATH), "validation": str(VAL_PATH)},
    )
    dataset = dataset.map(
        lambda ex: {
            "text": [
                tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=False)
                for msgs in ex["messages"]
            ]
        },
        batched=True,
    )

    torch.cuda.reset_peak_memory_stats()
    t_start = time.perf_counter()

    sft_config = SFTConfig(
        output_dir="/content/outputs/causaltwin_qlora",
        dataset_text_field="text",
        max_length=MAX_SEQ_LEN,
        per_device_train_batch_size=2,
        gradient_accumulation_steps=4,
        learning_rate=2e-4,
        lr_scheduler_type="cosine",
        warmup_steps=8,
        num_train_epochs=3,
        fp16=True,
        bf16=False,
        optim="paged_adamw_8bit",
        logging_steps=10,
        eval_strategy="steps",
        eval_steps=25,
        save_strategy="steps",
        save_steps=25,
        load_best_model_at_end=True,
        metric_for_best_model="eval_loss",
        seed=42,
        report_to="none",
    )
    tok_kwarg = (
        {"processing_class": tokenizer}
        if "processing_class" in inspect.signature(SFTTrainer.__init__).parameters
        else {"tokenizer": tokenizer}
    )
    trainer = SFTTrainer(
        model=model,
        train_dataset=dataset["train"],
        eval_dataset=dataset["validation"],
        args=sft_config,
        **tok_kwarg,
    )
    trainer = train_on_responses_only(
        trainer,
        instruction_part="<|start_header_id|>user<|end_header_id|>\n\n",
        response_part="<|start_header_id|>assistant<|end_header_id|>\n\n",
    )

    train_result = trainer.train()
    train_elapsed_s = time.perf_counter() - t_start
    peak_vram_gb = torch.cuda.max_memory_allocated() / (1024**3)
    eval_metrics = trainer.evaluate()

    # Step C: Evaluate QLoRA-distilled Llama-3.2-3B-Instruct on the exact same 50 test scenarios
    qlora_preds = _run_greedy_eval(model, tokenizer, test_rows, "qlora_distilled_llama32_3b")
    Path("/content/qlora_predictions.json").write_text(json.dumps(qlora_preds, indent=2), encoding="utf-8")

    # Step D: Persist LoRA adapter & summary
    model.save_pretrained("/content/causaltwin_lora_adapter")
    tokenizer.save_pretrained("/content/causaltwin_lora_adapter")

    summary = {
        "base_model": MODEL_NAME,
        "gpu_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
        "lora_r": 16,
        "lora_alpha": 32,
        "max_seq_len": MAX_SEQ_LEN,
        "epochs": 3,
        "training_time_s": round(train_elapsed_s, 2),
        "peak_vram_gb": round(peak_vram_gb, 3),
        "train_loss": round(float(train_result.training_loss), 4),
        "best_eval_loss": round(float(eval_metrics.get("eval_loss", 0.0)), 4),
    }
    Path("/content/qlora_training_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("COLAB_DONE", json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
