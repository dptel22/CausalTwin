import { useState } from "react";
import { Link } from "react-router-dom";
import { TECHNICAL_FAQS } from "../lib/faqData";

type InquiryType = "pilot" | "demo" | "integration";

interface ContactFormState {
  inquiryType: InquiryType;
  fullName: string;
  workEmail: string;
  company: string;
  role: string;
  plantCount: string;
  notes: string;
}

const INITIAL_FORM: ContactFormState = {
  inquiryType: "pilot",
  fullName: "",
  workEmail: "",
  company: "",
  role: "Reliability Engineer",
  plantCount: "1-2 facilities",
  notes: "",
};

const INQUIRY_LABELS: Record<InquiryType, string> = {
  pilot: "2-Week Plant Pilot",
  demo: "Technical Walkthrough",
  integration: "Historian / On-Prem Integration",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function ContactPage() {
  const [form, setForm] = useState<ContactFormState>(INITIAL_FORM);
  const [errors, setErrors] = useState<Partial<Record<keyof ContactFormState, string>>>({});
  const [submitted, setSubmitted] = useState<ContactFormState | null>(null);

  const validate = (state: ContactFormState) => {
    const next: Partial<Record<keyof ContactFormState, string>> = {};
    if (state.fullName.trim().length < 2) {
      next.fullName = "Enter your full name.";
    }
    if (!EMAIL_RE.test(state.workEmail.trim())) {
      next.workEmail = "Enter a valid work email address.";
    }
    if (state.company.trim().length < 2) {
      next.company = "Enter your company or plant name.";
    }
    return next;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validationErrors = validate(form);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }
    setErrors({});
    setSubmitted({ ...form });
  };

  const handleReset = () => {
    setSubmitted(null);
    setForm(INITIAL_FORM);
    setErrors({});
  };

  return (
    <main className="container about-page">
        <header className="guide-head">
          <p className="landing-kicker">Solutions Engineering | Plant Pilots &amp; Integration</p>
          <h1 className="landing-h1">Talk directly with a CausalTwin engineer</h1>
          <p className="counter-hero__lede">
            Whether you want to test CausalTwin on a single historian CSV export or plan an
            air-gapped on-premise deployment, your message goes straight to an industrial systems
            engineer.
          </p>
        </header>

        <section className="contact-layout" aria-label="Contact CausalTwin engineering">
          <div className="contact-info">
            <article className="role-card">
              <h2>What a 2-week read-only pilot includes</h2>
              <ul className="contact-checklist">
                <li>Connect one production line using a standard historian CSV export</li>
                <li>Index existing equipment SOP PDFs or Markdown maintenance manuals</li>
                <li>Validate root-cause accuracy and safe setpoint bounds with your shift leads</li>
                <li>Zero live PLC write access and zero production downtime during evaluation</li>
              </ul>
            </article>

            <article className="role-card">
              <h2>Deployment &amp; security options</h2>
              <div className="contact-specs">
                <div>
                  <span className="label-muted">Deployment</span>
                  <p>Managed Cloud VPC or Air-Gapped On-Premise Container</p>
                </div>
                <div>
                  <span className="label-muted">CMMS Output</span>
                  <p>SAP PM / IBM Maximo JSON and Markdown LOTO Checklists</p>
                </div>
                <div>
                  <span className="label-muted">Direct Engineering Desk</span>
                  <p className="measure">engineering@causaltwin.io</p>
                </div>
                <div>
                  <span className="label-muted">Response Time</span>
                  <p>Within 1 business day from a solutions engineer</p>
                </div>
              </div>
            </article>

            <div className="counter-hero__actions">
              <Link to="/app" className="btn">
                Try the live simulator first
              </Link>
              <Link to="/validation" className="btn">
                View validation benchmarks
              </Link>
            </div>
          </div>

          <div className="contact-form-card">
            {submitted ? (
              <div className="contact-confirm" role="status" aria-live="polite">
                <span className="counter-badge counter-badge--safe">Request received</span>
                <h2>We have your {INQUIRY_LABELS[submitted.inquiryType].toLowerCase()} request.</h2>
                <p className="label-muted">
                  A solutions engineer will follow up at{" "}
                  <strong className="measure">{submitted.workEmail}</strong> within one business
                  day with pilot onboarding steps for <strong>{submitted.company}</strong>.
                </p>

                <dl className="contact-summary">
                  <div>
                    <dt className="label-muted">Contact</dt>
                    <dd>
                      {submitted.fullName} ({submitted.role})
                    </dd>
                  </div>
                  <div>
                    <dt className="label-muted">Topic</dt>
                    <dd>{INQUIRY_LABELS[submitted.inquiryType]}</dd>
                  </div>
                  <div>
                    <dt className="label-muted">Facility scope</dt>
                    <dd>{submitted.plantCount}</dd>
                  </div>
                  {submitted.notes.trim() && (
                    <div>
                      <dt className="label-muted">Notes</dt>
                      <dd>{submitted.notes}</dd>
                    </div>
                  )}
                </dl>

                <div className="counter-hero__actions">
                  <button type="button" className="btn btn--primary" onClick={handleReset}>
                    Send another inquiry
                  </button>
                  <Link to="/app" className="btn">
                    Open simulator
                  </Link>
                </div>
              </div>
            ) : (
              <form className="form-grid" onSubmit={handleSubmit} noValidate>
                <h2>Request a pilot or technical walkthrough</h2>

                <div className="form-row">
                  <span className="label-muted">How can we help?</span>
                  <div className="segmented" role="group" aria-label="Inquiry type">
                    {(["pilot", "demo", "integration"] as InquiryType[]).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        className="segmented__btn"
                        aria-pressed={form.inquiryType === kind}
                        onClick={() => setForm((f) => ({ ...f, inquiryType: kind }))}
                      >
                        {INQUIRY_LABELS[kind]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="contact-two-col">
                  <div className="form-row">
                    <label htmlFor="contact-name">Full name *</label>
                    <input
                      id="contact-name"
                      className="field"
                      type="text"
                      autoComplete="name"
                      placeholder="Jordan Rivera"
                      value={form.fullName}
                      aria-invalid={Boolean(errors.fullName)}
                      onChange={(e) => {
                        setForm((f) => ({ ...f, fullName: e.target.value }));
                        if (errors.fullName) setErrors((er) => ({ ...er, fullName: undefined }));
                      }}
                    />
                    {errors.fullName && (
                      <span className="field-error" role="alert">
                        {errors.fullName}
                      </span>
                    )}
                  </div>

                  <div className="form-row">
                    <label htmlFor="contact-email">Work email *</label>
                    <input
                      id="contact-email"
                      className="field"
                      type="email"
                      autoComplete="email"
                      placeholder="jordan@plantops.com"
                      value={form.workEmail}
                      aria-invalid={Boolean(errors.workEmail)}
                      onChange={(e) => {
                        setForm((f) => ({ ...f, workEmail: e.target.value }));
                        if (errors.workEmail) setErrors((er) => ({ ...er, workEmail: undefined }));
                      }}
                    />
                    {errors.workEmail && (
                      <span className="field-error" role="alert">
                        {errors.workEmail}
                      </span>
                    )}
                  </div>
                </div>

                <div className="contact-two-col">
                  <div className="form-row">
                    <label htmlFor="contact-company">Company or plant name *</label>
                    <input
                      id="contact-company"
                      className="field"
                      type="text"
                      autoComplete="organization"
                      placeholder="Apex Industrial Corp"
                      value={form.company}
                      aria-invalid={Boolean(errors.company)}
                      onChange={(e) => {
                        setForm((f) => ({ ...f, company: e.target.value }));
                        if (errors.company) setErrors((er) => ({ ...er, company: undefined }));
                      }}
                    />
                    {errors.company && (
                      <span className="field-error" role="alert">
                        {errors.company}
                      </span>
                    )}
                  </div>

                  <div className="form-row">
                    <label htmlFor="contact-role">Engineering role</label>
                    <select
                      id="contact-role"
                      className="field"
                      value={form.role}
                      onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}
                    >
                      <option value="Reliability Engineer">Reliability Engineer</option>
                      <option value="Process Engineer">Process Engineer</option>
                      <option value="Controls / PLC Engineer">Controls / PLC Engineer</option>
                      <option value="Plant Operations Manager">Plant Operations Manager</option>
                      <option value="OT / Industrial IT Lead">OT / Industrial IT Lead</option>
                    </select>
                  </div>
                </div>

                <div className="form-row">
                  <label htmlFor="contact-plants">Facility scope</label>
                  <select
                    id="contact-plants"
                    className="field"
                    value={form.plantCount}
                    onChange={(e) => setForm((f) => ({ ...f, plantCount: e.target.value }))}
                  >
                    <option value="Single production line">Single production line</option>
                    <option value="1-2 facilities">1-2 facilities</option>
                    <option value="3-10 facilities">3-10 facilities</option>
                    <option value="10+ global sites">10+ global sites</option>
                  </select>
                </div>

                <div className="form-row">
                  <label htmlFor="contact-notes">
                    Historian, SCADA, or troubleshooting goals (optional)
                  </label>
                  <textarea
                    id="contact-notes"
                    className="field contact-textarea"
                    rows={4}
                    placeholder="Example: PI Historian CSV exports, cooling loop upsets affecting curing ovens, interested in on-premise Docker deployment."
                    value={form.notes}
                    onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  />
                </div>

                <div className="counter-hero__actions">
                  <button type="submit" className="btn btn--primary btn--lg">
                    Submit engineering inquiry
                  </button>
                  <span className="label-muted">No spam. Direct engineering reply only.</span>
                </div>
              </form>
            )}
          </div>
        </section>

        <section id="faq" className="landing-section" aria-label="Technical frequently asked questions">
          <div className="landing-section__head">
            <div>
              <h2>Frequently Asked Questions</h2>
              <p className="label-muted">
                Clear engineering answers on historian onboarding, safety limits, and on-premise deployment.
              </p>
            </div>
          </div>
          <div className="faq-accordion">
            {TECHNICAL_FAQS.map((item) => (
              <details key={item.q} className="faq-item">
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </section>

        <footer className="site-footer" aria-label="Site footer">
          <div className="site-footer__col">
            <h3>Product</h3>
            <Link to="/">Landing</Link>
            <Link to="/app">5-Plant Live Simulator</Link>
          </div>
          <div className="site-footer__col">
            <h3>Validation &amp; Benchmarks</h3>
            <Link to="/validation">How CausalTwin works</Link>
            <Link to="/validation#validation-lab">Live Safety &amp; Stress-Test Lab</Link>
          </div>
        </footer>
      </main>
  );
}
