# Chemical Processing (TEP Reactor + Separator) — Standard Operating & Fault IDV Manual

## Page 1: Section 1 — Reactor Cooling Water Control (`Reactor_Cooling_Valve` & `Coolant_Flow_Rate`)
- **Asset ID:** `Reactor_Cooling_Valve` (TEP Loop `XMV-10` / `TCV-401`).
- **Normal Operating Setpoint:** `62.0%` opening, sustaining `120.0 L/min` on `Coolant_Flow_Rate`.
- **Physical Safety Bounds:** Minimum `15.0%`, Maximum `95.0%`. Low-flow runaway warning below `35.0%` (`Coolant_Flow_Rate < 80.0 L/min`).
- **Failure Signature (IDV-4 Step Disturbance):** Restricted `Reactor_Cooling_Valve` starves jacket heat removal, driving `Reactor_Core_Temp` above `155.0 °C` and `Condenser_Pressure` above `3050.0 kPa`, while throttling `Processed_Feed_Flow` (`< 16.0 L/min`) fed downstream to the Assembly Plant.
- **Software Remediation SOP (`TCV-401`):**
  1. Confirm chilled water supply header from the Cooling & Water Loop is active.
  2. Restore `Reactor_Cooling_Valve` toward `60.0–65.0%` via cascade temperature controller `TCV-401`.

## Page 2: Section 2 — Reactor Feed Thermal Preheater (`Reactor_Feed_Temp` & `Reactor_Core_Temp`)
- **Asset ID:** `Reactor_Feed_Temp` (Preheater Loop `TIC-402`).
- **Normal Operating Envelope:** `115.0 °C` feed temperature (`Reactor_Core_Temp` nominal `125.0 °C`).
- **Physical Safety Bounds & LOTO (`LOTO-CHM-R4`):** Hard high-temperature ceiling `Reactor_Feed_Temp <= 145.0 °C` (`Reactor_Core_Temp <= 155.0 °C`). If manual steam-jacket isolation is required, close upstream HP steam block valve and apply `LOTO-CHM-R4`.
- **Process Remediation SOP (`TIC-402`):**
  1. Trim preheater steam bypass to hold `Reactor_Feed_Temp` near `112.0–118.0 °C`.
  2. Verify `Condenser_Pressure` drops below `2850.0 kPa` and `Processed_Feed_Flow` recovers above `22.0 L/min`.

## Page 3: Section 3 — Vapor-Liquid Separator Level Symptom (`Separator_Level`)
- **Asset ID:** `Separator_Level` (Downstream Level Transmitter `LIC-409`).
- **Symptom Trap Warning:** Rising `Condenser_Pressure` flashes excess overhead vapor into the separator drum, spiking `Separator_Level` above `78.0%`. Purging `Separator_Level` directly wastes product without cooling the reactor core. Address `Reactor_Cooling_Valve` and `Reactor_Feed_Temp` first.
