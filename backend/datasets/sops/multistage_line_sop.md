# 3-Stage Precision Coating & Curing Line — Standard Operating & Maintenance Manual

## Page 1: Section 1 — Inlet Mixing PLC Control (`Inlet_PID_Setpoint` & `Inlet_Flow_Rate`)
- **Asset ID:** `Inlet_PID_Setpoint` (PLC Loop Tag: `PLC-MIX-101`).
- **Normal Operating Setpoint:** `50.0%` valve duty cycle (producing `25.0 L/min` at `Inlet_Flow_Rate`).
- **Physical Safety Bounds:** Minimum `20.0%`, Maximum `80.0%`. Hard software high-alarm ceiling: `72.0%`.
- **Failure Signature:** When `Inlet_PID_Setpoint` drifts downward below `40.0%`, `Inlet_Flow_Rate` starves downstream transfer pressure (`< 16.0 L/min`), reducing cooling/coating mass flow and driving `Oven_Core_Temp` spikes.
- **Software Remediation SOP (`PLC-MIX-101`):**
  1. Verify downstream manifold is clear of physical blockage before stepping PID setpoint.
  2. Ramp `Inlet_PID_Setpoint` back toward `50.0%` in bounded `<= 5.0%` per-second increments via PLC register `HR_101`.
  3. Never exceed `72.0%` to avoid chemical over-pressurization at the mixing header.

## Page 2: Section 2 — Transfer Pump Hardware Maintenance (`Pump_Bearing_Wear` & `Transfer_Pressure`)
- **Asset ID:** `Pump_Bearing_Wear` (Mechanical Asset: `PUMP-TRF-204`).
- **Normal Vibration Envelope:** `0.20 mm/s` RMS (`Transfer_Pressure` nominal `4.5 bar`).
- **Failure Signature & Lockout/Tagout (LOTO):** Vibration exceeding `1.20 mm/s` indicates inner-race bearing spalling or shaft misalignment. Rising `Pump_Bearing_Wear` drops `Transfer_Pressure` below `2.2 bar` and radiates secondary structural vibration into `Line_End_Vibration_Gauge`.
- **Important Trap Warning:** `Line_End_Vibration_Gauge` is a passive downstream structural sensor. Dampening or re-zeroing `Line_End_Vibration_Gauge` does **not** restore transfer pressure or cure pump bearing wear.
- **Hardware Technician Work Order SOP (`LOTO-PUMP-204`):**
  1. Switch `PUMP-TRF-204` to bypass standby manifold and execute electrical Lockout/Tagout (`LOTO-480V-B2`).
  2. Inspect SKF-6308 drive-end bearing clearance and laser-align motor coupling (`< 0.05 mm` radial offset).
  3. Flush lubricant sump and verify bearing vibration stabilizes below `0.35 mm/s` under test load.

## Page 3: Section 3 — Curing Oven Process Optimization (`Curing_Oven_Feed_Rate` & `Oven_Core_Temp`)
- **Asset ID:** `Curing_Oven_Feed_Rate` (Conveyor Drive: `DRV-OVN-301`).
- **Normal Operating Feed Rate:** `100.0 units/hr` (maintaining `Oven_Core_Temp` near `185.0 °C`).
- **Physical Safety Bounds:** Minimum `60.0 units/hr`, Maximum `140.0 units/hr`. Hard thermal overload ceiling: `125.0 units/hr` (`Oven_Core_Temp` danger above `215.0 °C`).
- **Symptom Trap Warning (`Exhaust_Temp_Gauge`):** `Exhaust_Temp_Gauge` tracks `Oven_Core_Temp` instantaneously via the shared exhaust duct. Opening the exhaust damper or tweaking `Exhaust_Temp_Gauge` offsets will cool only the hood probe while `Oven_Core_Temp` continues scorching product yield.
- **Process Remediation SOP (`PROC-OVN-301`):**
  1. Reduce `Curing_Oven_Feed_Rate` drive command toward `95–102 units/hr` to restore thermal residence balance.
  2. Confirm `Oven_Core_Temp` drops below `200.0 °C` and `Production_Yield` recovers above `92.0%`.
