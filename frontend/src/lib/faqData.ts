export interface TechnicalFaqItem {
  q: string;
  a: string;
}

export const TECHNICAL_FAQS: TechnicalFaqItem[] = [
  {
    q: "How does CausalTwin connect to existing plant historians, SCADA, or P&ID drawings?",
    a: "Drop any combination of CSV, TSV, or JSON historian exports (up to 50,000 rows and 64 tags), a P&ID schematic image, SOP PDFs, or plain engineering notes. CausalTwin normalizes tag names, extracts operating limits from SOPs, and generates a physically correlated starter simulation when telemetry is missing.",
  },
  {
    q: "Can CausalTwin run on-premise inside an air-gapped plant network?",
    a: "Yes. Use Meta Cloud models (Muse Ember & Muse Spark 1.3) for fast cloud onboarding, or switch to the On-Site Private Server (Muse Glimmer 30B) or Offline Safety Engine with local SOP retrieval so zero plant data leaves your firewall.",
  },
  {
    q: "How does CausalTwin handle compound faults that need both software and hardware fixes?",
    a: "Real plant upsets rarely resolve with a single slider. CausalTwin coordinates three coupled tracks: gradual PLC control stabilization, IEC 61131-3 controller firmware updates to stop recurrence, and department-routed LOTO work orders with engineer sign-off before clearing residual plant risk.",
  },
  {
    q: "How are equipment danger limits enforced on suggested setpoints?",
    a: "Every candidate setpoint is constrained strictly inside a 2% safety buffer away from each asset's high and low danger thresholds. When plant risk is below 15%, CausalTwin emits zero unnecessary adjustments so teams are never fatigued by nuisance recommendations.",
  },
  {
    q: "What makes CausalTwin different from standard anomaly or threshold alerting?",
    a: "Standard threshold and correlation alerts fire loudest on downstream gauges (such as exhaust temperature or pressure) that swing dramatically after an upset begins. Adjusting those passive symptoms yields 0% fault reduction. CausalTwin traces process lag upstream to the controllable valve, drive, or PLC register actually driving the cascade.",
  },
  {
    q: "How are plant data and SOP manuals isolated across sessions or facilities?",
    a: "Each browser session runs inside an isolated workspace with its own scoped SOP document index and custom plant registry. Uploaded CSVs and manuals never bleed across teams or facilities.",
  },
];
