# 6-Axis Precision Robotics Cell (ISO 10218-1) — Standard Operating & LOTO Safety Manual

## Page 1: Section 1 — Servo DC Bus, Pneumatic Gripper & Cycle Speed PLC Control
- **Assets:** `Servo_Bus_Voltage` (400V Servo Drive Bus `PS-501`), `Gripper_Air_Pressure` (Festo Proportional Regulator `PCV-502`), and `Cycle_Speed_Override` (KUKA/FANUC PLC Override `OVR-503`).
- **Normal Operating Setpoints:** `Servo_Bus_Voltage` `400.0 V` (`>= 365.0 V` trip floor), `Gripper_Air_Pressure` `6.2 bar` (`>= 4.8 bar` part-drop floor), `Cycle_Speed_Override` `85.0%` (`<= 105.0%` safe dynamic ceiling).
- **Physical Safety Bounds:**
  - Never allow `Servo_Bus_Voltage` below `365.0 V` during active articulated motion; brownouts elevate `Joint3_Motor_Torque` current draw.
  - Keep `Gripper_Air_Pressure >= 4.8 bar` to maintain end-effector clamping rigidity and keep `Positional_Repeatability_Error <= 0.18 mm`.
  - Ramp `Cycle_Speed_Override` in bounded `<= 6.0%` increments per control tick to avoid inertial torque spikes on Joint-3.
- **Software Remediation SOP (`OVR-503` / `PCV-502`):**
  1. Verify upstream `apex_utilities` `Turbine_Power_MW` feed and trim `Servo_Bus_Voltage` rectifier reference toward `400.0 V`.
  2. Throttle `Cycle_Speed_Override` toward `80.0–85.0%` via PLC register `OVR-503` and restore `Gripper_Air_Pressure` to `6.0–6.2 bar`.

## Page 2: Section 2 — Joint-3 Harmonic Drive Torque & ISO 10218-1 LOTO (`Joint3_Motor_Torque` & `Joint3_Temp`)
- **Asset ID:** `Joint3_Motor_Torque` (Elbow Axis-3 Harmonic Drive & Servo Stator `J3-DRV`).
- **Normal Operating Setpoint:** `52.0 Nm` nominal torque, keeping `Joint3_Temp` near `54.0 °C` (hard ceiling `78.0 °C`).
- **Physical Safety Bounds:** Hard ceiling: keep `Joint3_Motor_Torque <= 85.0 Nm` and `Joint3_Temp <= 78.0 °C`. Sustained torque above `85.0 Nm` causes stator thermal runaway and increases `Positional_Repeatability_Error` beyond `0.18 mm`.
- **Mandatory Lockout/Tagout (`LOTO-ROB-J3`, ISO 10218-1 §5.4):**
  1. Warning: NEVER enter the safeguarded robotics cell enclosure while servo bus power is energized or Auto-Pilot is active.
  2. Command safe-stop Category 1, engage mechanical holding brakes on Axes 1–6, de-energize the 400V main disconnect, and apply personal Lockout/Tagout padlock `LOTO-ROB-J3`.
  3. Verify zero stored pneumatic energy on `Gripper_Air_Pressure` (`0.0 bar`) before inspecting Joint-3 harmonic reducer grease, spline wear, and encoder alignment.

## Page 3: Section 3 — Cell Frame Vibration Symptom Guard (`Cycle_Vibration_Gauge`)
- **Asset ID:** `Cycle_Vibration_Gauge` (Base Pedestal Tri-Axial Accelerometer `VIB-509`).
- **Symptom Trap Warning:** Elevated `Cycle_Vibration_Gauge` (`> 4.5 mm/s`) is a downstream mechanical resonance symptom driven by high `Joint3_Motor_Torque` and thermal expansion in `Joint3_Temp`. Adjusting pedestal damper gain or silencing `Cycle_Vibration_Gauge` alarms does **not** reduce `Joint3_Temp`, `Positional_Repeatability_Error`, or `failure_risk`. Always remediate upstream `Servo_Bus_Voltage`, `Cycle_Speed_Override`, `Gripper_Air_Pressure`, or LOTO-gated `Joint3_Motor_Torque` first.
