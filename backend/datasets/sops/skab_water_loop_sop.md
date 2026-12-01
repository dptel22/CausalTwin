# Skoltech SKAB Industrial Water-Circulation Loop — Operating & Maintenance Manual

## Page 1: Section 1 — Circulation Flow Valve & Motor Drive (`Volume Flow RateRMS`, `Voltage`, `Current`)
- **Circulation Loop Overview:** Closed water-circulation testbed driven by an electric centrifugal pump (`Voltage` nominal `231.5 V`, `Current` nominal `1.05 A`) delivering `32.0 L/min` (`Volume Flow RateRMS`).
- **Valve Closure / Flow Starvation Fault:** Partial closure of inlet or outlet butterfly valves restricts `Volume Flow RateRMS` below `28.0 L/min`, perturbing loop `Pressure` (`-0.6` to `+0.7 bar`) and altering fluid heat transfer (`Temperature` / `Thermocouple`).
- **Drive & Process Recovery SOP (`SKAB-FLOW-01`):**
  1. Inspect inlet (`valve1`) and outlet (`valve2`) mechanical stops and restore `Volume Flow RateRMS` to `32.0 L/min`.
  2. Stabilize motor drive `Voltage` within `215 V – 245 V` via VFD software trim before resetting fault interlocks.

## Page 2: Section 2 — Pump Motor Thermal & Bearing Inspection (`Temperature`, `Current`, `Accelerometer1RMS`)
- **Thermal Anomaly Signature:** Sustained shifts in motor housing `Temperature` (`> 84.0 °C` or rapid cooling drop coupled with `Thermocouple` drift) alongside `Current` draw deviation (`> 1.6 A` or cavitation drop) indicate mechanical impeller drag or air entrainment.
- **Vibration Symptom Notice (`Accelerometer1RMS`, `Accelerometer2RMS`):** Accelerometers measure housing vibration (`0.026 g` / `0.040 g` nominal). They are downstream mechanical symptoms—tightening sensor mounts without correcting pump `Current` or valve flow does not clear loop faults.
- **Hardware Inspection SOP (`SKAB-PUMP-02`):**
  1. De-energize pump VFD and apply Lockout/Tagout (`LOTO-SKAB-M1`).
  2. Bleed air pockets from pump volute casing, inspect shaft coupling balance, and verify cooling jacket flow.
