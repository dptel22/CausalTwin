# Apex Robotics Cell — Standard Operating & Fault Identification Manual

## Page 1: Servo bus and zero-energy verification
- Maintain `Servo_Bus_Voltage` within the approved cell envelope (nominal 400 V; low-voltage warning below 365 V). Confirm the upstream plant power bus is stable before restarting servo drives.
- Before opening a drive cabinet, servicing a motor, or investigating torque faults, stop the robot, isolate electrical and pneumatic supplies, apply the site lockout/tagout procedure, and verify zero energy at the designated test points. Never rely on the controller's safe-stop indication as electrical isolation.
- After isolation, verify the DC bus has discharged according to the drive manufacturer's waiting time and test for absence of voltage with a proved meter.

## Page 2: Joint torque, thermal limits, and repeatability
- `Joint3_Motor_Torque` has a high-limit warning at 85 Nm. If torque approaches the limit, stop the cell and inspect the payload, tooling, joint obstruction, reducer, and trajectory before resuming.
- `Joint3_Temp` high warning is 78 °C. Allow the drive and motor to cool; investigate overload or impaired cooling if temperature remains elevated.
- `Positional_Repeatability_Error` above 0.18 mm requires a controlled stop and calibration/fixture inspection. Do not compensate by increasing `Cycle_Speed_Override`.
- `Cycle_Vibration_Gauge` is a symptom indicator only. Check torque, temperature, alignment, and repeatability before replacing parts based on vibration alone.

## Page 3: Servo bus recovery and controlled restart
1. Confirm the upstream power supply is stable and `Servo_Bus_Voltage` is above 365 V before enabling the servo bus.
2. Clear the initiating overload only after the mechanical cause is removed and guards/interlocks are verified.
3. Restore `Gripper_Air_Pressure` to at least 4.8 bar and verify secure workpiece gripping.
4. Return `Cycle_Speed_Override` gradually under the approved PLC procedure; validate torque, temperature, and repeatability at reduced speed before production release.
5. Record the fault, checks, and authorization in the maintenance log. Only authorized personnel may remove personal LOTO locks.
