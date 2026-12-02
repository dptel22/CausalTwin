# Power & Steam Utilities (HAI Boiler + Turbine) — Standard Operating & Safety Manual

## Page 1: Section 1 — Boiler Feedwater PLC Control (`Feedwater_Valve_Pos` & `Boiler_Drum_Level`)
- **Asset ID:** `Feedwater_Valve_Pos` (Emerson Ovation Loop `FCV-101`).
- **Normal Operating Setpoint:** `60.0%` valve opening, maintaining `Boiler_Drum_Level` near `55.0%`.
- **Physical Safety Bounds:** Minimum `20.0%`, Maximum `95.0%`. Low-level trip ceiling: keep `Feedwater_Valve_Pos >= 35.0%` and `Boiler_Drum_Level >= 30.0%`.
- **Failure Signature:** When `Feedwater_Valve_Pos` closes below `40.0%`, `Boiler_Drum_Level` drops rapidly, superheating `Steam_Header_Temp` (`> 465.0 °C`) and spiking `Steam_Header_Pressure` (`> 55.0 bar`), which cascades into the downstream Chemical Processing feed preheater.
- **Software Remediation SOP (`FCV-101`):**
  1. Verify deaerator pump suction pressure is stable before stepping `Feedwater_Valve_Pos`.
  2. Ramp `Feedwater_Valve_Pos` back toward `58.0–62.0%` via Ovation controller `FCV-101` in `<= 4.0%` increments.

## Page 2: Section 2 — Turbine Governor & Power Bus (`Turbine_Inlet_Valve` & `Turbine_Power_MW`)
- **Asset ID:** `Turbine_Inlet_Valve` (GE Mark VIe Governor `GCV-201`).
- **Normal Operating Setpoint:** `65.0%` admission, delivering `48.0 MW` on `Turbine_Power_MW`.
- **Physical Safety Bounds:** Minimum `20.0%`, Maximum `95.0%`. Low-admission trip limit: keep `Turbine_Inlet_Valve >= 35.0%` and `Turbine_Power_MW >= 32.0 MW`.
- **Failure Signature & LOTO (`LOTO-UTL-B1`):** Uncommanded closure of `Turbine_Inlet_Valve` drops `Turbine_Power_MW`, starving electrical power to the downstream Assembly & Packaging line. Before physical actuator servicing, isolate steam admission block valve and apply `LOTO-UTL-B1`.
- **Process Remediation SOP (`GCV-201`):**
  1. Confirm HP steam header pressure is below `55.0 bar` before opening governor admission.
  2. Step `Turbine_Inlet_Valve` smoothly toward `62.0–67.0%` until `Turbine_Power_MW` stabilizes above `45.0 MW`.

## Page 3: Section 3 — Turbine Bearing Vibration Symptom Guard (`Turbine_Bearing_Vib`)
- **Asset ID:** `Turbine_Bearing_Vib` (Downstream Acoustic/Vibration Probe `VIB-204`).
- **Symptom Trap Warning:** Thermal expansion from high `Steam_Header_Temp` induces transient shaft vibration on `Turbine_Bearing_Vib`. Adjusting local bearing damper trim or silencing `Turbine_Bearing_Vib` alarms does **not** restore boiler drum level or steam header temperature. Always resolve upstream `Feedwater_Valve_Pos` first.
