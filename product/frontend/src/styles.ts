import { css } from 'lit';

export const appStyles = css`
  :host {
    --bg: #08101c;
    --bg-grad: radial-gradient(circle at top right, #12233d 0%, #08101c 58%);
    --card: #101d30;
    --card-alt: #17273f;
    --border: #253b59;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --cyan: #38bdf8;
    --green: #22c55e;
    --green-dark: #0b3324;
    --amber: #f59e0b;
    --amber-dark: #3b2609;
    --alert: #f43f5e;
    --alert-dark: #45101d;
    --cold: #60a5fa;
    --cold-dark: #102545;
    --sun: #facc15;
    display: block;
    min-height: 100vh;
    background: var(--bg-grad);
    color: var(--text);
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    line-height: 1.4;
    box-sizing: border-box;
  }

  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  .shell {
    max-width: 780px;
    margin: 0 auto;
    padding: 1rem 1rem 2.5rem;
  }

  .landing {
    max-width: 520px;
    margin: 3rem auto;
    padding: 1.5rem;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 16px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
  }

  .landing h1 {
    margin: 0 0 0.4rem;
    font-size: 1.6rem;
    color: var(--cyan);
  }

  .landing p {
    margin: 0 0 1.2rem;
    color: var(--muted);
    font-size: 0.95rem;
  }

  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.6rem;
    margin-bottom: 0.9rem;
    padding: 0.7rem 0.95rem;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
  }

  .topbar-left {
    display: flex;
    align-items: center;
    gap: 0.65rem;
    flex-wrap: wrap;
  }

  .city-name {
    font-size: 1.15rem;
    font-weight: 700;
    color: var(--cyan);
  }

  .clock {
    font-size: 1.1rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .date-tz {
    font-size: 0.82rem;
    color: var(--muted);
  }

  .stale-badge {
    display: inline-flex;
    align-items: center;
    padding: 0.1rem 0.45rem;
    border-radius: 999px;
    background: var(--amber-dark);
    border: 1px solid var(--amber);
    color: var(--amber);
    font-size: 0.74rem;
    font-weight: 600;
  }

  .topbar-right {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .profile-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.28rem 0.65rem;
    border-radius: 999px;
    background: var(--card-alt);
    border: 1px solid var(--border);
    color: var(--muted);
    font-size: 0.8rem;
    text-decoration: none;
    cursor: pointer;
  }

  .profile-pill:hover {
    border-color: var(--cyan);
    color: var(--text);
  }

  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--green);
    display: inline-block;
  }

  .dot.syncing {
    background: var(--cyan);
  }

  .dot.warn {
    background: var(--amber);
  }

  .banner {
    padding: 0.85rem 1rem;
    border-radius: 12px;
    margin-bottom: 0.9rem;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.7rem;
    font-size: 0.9rem;
  }

  .banner.info {
    background: rgba(14, 165, 233, 0.12);
    border: 1px solid var(--cyan);
    color: #bae6fd;
  }

  .banner.ok {
    background: var(--green-dark);
    border: 1px solid var(--green);
    color: #bbf7d0;
  }

  .banner.err {
    background: var(--alert-dark);
    border: 1px solid var(--alert);
    color: #fecdd3;
  }

  .banner-actions {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 1rem;
    margin-bottom: 0.9rem;
  }

  .clickable-card {
    cursor: pointer;
    transition: border-color 0.15s ease, transform 0.12s ease;
  }

  .clickable-card:hover {
    border-color: var(--cyan);
  }

  .clickable-card:active {
    transform: scale(0.995);
  }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 38px;
    height: 38px;
    padding: 0;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--card-alt);
    color: var(--text);
    cursor: pointer;
    position: relative;
    transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
  }

  .icon-btn:hover:not(:disabled) {
    border-color: var(--cyan);
    color: var(--cyan);
  }

  .icon-btn.active {
    background: var(--green-dark);
    border-color: var(--green);
    color: #ecfdf5;
  }

  .icon-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .icon-btn .dirty-dot {
    position: absolute;
    top: 5px;
    right: 5px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--amber);
  }

  .ui-icon {
    width: 19px;
    height: 19px;
    display: block;
  }

  .ui-icon.spin {
    animation: spin-cw 0.9s linear infinite;
  }

  @keyframes spin-cw {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  .view-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.8rem;
    gap: 0.6rem;
  }

  .view-title {
    font-size: 0.95rem;
    font-weight: 700;
    color: var(--cyan);
    letter-spacing: 0.03em;
    text-transform: uppercase;
  }

  .current-split {
    display: grid;
    grid-template-columns: 1.25fr 1fr;
    gap: 0.9rem;
    margin-bottom: 0.9rem;
  }

  .current-split > .card {
    margin-bottom: 0;
  }

  .current-card {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 0.9rem;
    align-items: center;
  }

  .indoor-card {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 0.85rem;
    align-items: center;
    border-color: rgba(56, 189, 248, 0.35);
  }

  .indoor-card.stale {
    border-color: rgba(245, 158, 11, 0.5);
  }

  .indoor-edit-btn {
    margin-top: 0.45rem;
  }

  .indoor-cta-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    flex-wrap: wrap;
    padding: 0.65rem 0.9rem;
    margin-bottom: 0.9rem;
    background: var(--card);
    border: 1px dashed var(--border);
    border-radius: 12px;
  }

  .indoor-cta-copy {
    display: flex;
    align-items: center;
    gap: 0.55rem;
    color: var(--muted);
    font-size: 0.85rem;
  }

  .indoor-cta-copy .ui-icon {
    color: var(--cyan);
    flex-shrink: 0;
  }

  .indoor-form-card {
    border-color: var(--cyan);
  }

  .indoor-form-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
    margin-bottom: 0.8rem;
  }

  .indoor-form-hint {
    font-size: 0.82rem;
    color: var(--muted);
    margin-top: 0.15rem;
  }

  .indoor-form-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.55rem;
    margin-top: 0.9rem;
  }

  .indoor-clear-btn {
    margin-left: auto;
  }

  .panel-kicker {
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--cyan);
    margin-bottom: 0.12rem;
  }

  .panel-kicker.stale {
    color: var(--amber);
  }

  .aq-pill.alert {
    background: var(--alert-dark);
    color: var(--alert);
    border-color: rgba(244, 63, 94, 0.5);
  }

  .weather-icon {
    width: 58px;
    height: 58px;
    flex-shrink: 0;
  }

  .temp-main {
    font-size: 2.25rem;
    font-weight: 800;
    line-height: 1.05;
    font-variant-numeric: tabular-nums;
  }

  .temp-sub {
    font-size: 0.84rem;
    color: var(--muted);
    margin-top: 0.25rem;
  }

  .temp-day {
    font-size: 0.82rem;
    color: var(--cyan);
    margin-top: 0.15rem;
  }

  .current-right {
    text-align: right;
  }

  .current-desc {
    font-size: 1.05rem;
    font-weight: 600;
  }

  .current-meta {
    font-size: 0.9rem;
    color: var(--muted);
    margin-top: 0.2rem;
  }

  .aq-pill {
    display: inline-block;
    margin-top: 0.35rem;
    padding: 0.15rem 0.5rem;
    border-radius: 999px;
    font-size: 0.78rem;
    font-weight: 600;
    background: var(--green-dark);
    color: var(--green);
    border: 1px solid rgba(34, 197, 94, 0.35);
  }

  .aq-pill.warn {
    background: var(--amber-dark);
    color: var(--amber);
    border-color: rgba(245, 158, 11, 0.45);
  }

  .grid-two {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.9rem;
    margin-bottom: 0.9rem;
  }

  .action-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .action-card.tone-ok {
    border-color: var(--green);
  }

  .action-card.tone-info {
    border-color: var(--cyan);
  }

  .action-card.tone-cold {
    border-color: var(--cold);
  }

  .action-card.tone-warn {
    border-color: var(--amber);
  }

  .action-card.tone-alert {
    border-color: var(--alert);
  }

  .action-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.55rem 0.85rem;
    background: var(--card-alt);
    font-size: 0.85rem;
    font-weight: 700;
    letter-spacing: 0.04em;
  }

  .action-card.tone-ok .action-head {
    background: var(--green-dark);
  }

  .action-card.tone-info .action-head {
    background: var(--green-dark);
  }

  .action-card.tone-cold .action-head {
    background: var(--cold-dark);
  }

  .action-card.tone-warn .action-head {
    background: var(--amber-dark);
  }

  .action-card.tone-alert .action-head {
    background: var(--alert-dark);
  }

  .status-tag {
    font-size: 0.72rem;
    padding: 0.12rem 0.45rem;
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.25);
  }

  .action-body {
    padding: 0.9rem;
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    flex: 1;
    justify-content: space-between;
  }

  .action-headline {
    font-size: 1.25rem;
    font-weight: 800;
    text-align: center;
  }

  .action-headline.tone-ok {
    color: var(--green);
  }

  .action-headline.tone-info {
    color: var(--cyan);
  }

  .action-headline.tone-cold {
    color: var(--cold);
  }

  .action-headline.tone-warn {
    color: var(--amber);
  }

  .action-headline.tone-alert {
    color: var(--alert);
  }

  .headline-row {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
  }

  .warn-icon {
    width: 20px;
    height: 20px;
    color: var(--amber);
    flex-shrink: 0;
  }

  .action-detail {
    font-size: 0.88rem;
    color: var(--muted);
    text-align: center;
  }

  .blinds-row {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.8rem;
  }

  .blinds-icon {
    width: 38px;
    height: 46px;
    flex-shrink: 0;
  }

  .blinds-copy {
    text-align: left;
  }

  .blinds-copy .action-headline {
    text-align: left;
  }

  .progress-track {
    height: 10px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 999px;
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background: var(--green);
    transition: width 0.25s ease;
  }

  .progress-fill.warn {
    background: var(--amber);
  }

  .progress-fill.alert {
    background: var(--alert);
  }

  button,
  input,
  select {
    font: inherit;
    color: inherit;
  }

  .btn {
    border: 1px solid var(--border);
    background: var(--card-alt);
    color: var(--text);
    padding: 0.58rem 0.9rem;
    border-radius: 10px;
    font-weight: 600;
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease, opacity 0.15s ease;
  }

  .btn:hover:not(:disabled) {
    border-color: var(--cyan);
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn-block {
    width: 100%;
  }

  .btn-sm {
    padding: 0.34rem 0.65rem;
    font-size: 0.82rem;
    border-radius: 8px;
  }

  .btn-ok {
    background: var(--green-dark);
    border-color: var(--green);
    color: #ecfdf5;
  }

  .btn-info {
    background: rgba(56, 189, 248, 0.15);
    border-color: var(--cyan);
    color: #e0f2fe;
  }

  .btn-amber {
    background: var(--amber-dark);
    border-color: var(--amber);
    color: #fef3c7;
  }

  .btn-alert {
    background: var(--alert-dark);
    border-color: var(--alert);
    color: #ffe4e6;
  }

  .chart-card h2,
  .section-title {
    margin: 0 0 0.55rem;
    font-size: 0.9rem;
    font-weight: 700;
    color: var(--muted);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .chart-legend {
    display: flex;
    gap: 0.7rem;
    font-size: 0.75rem;
    font-weight: 500;
    text-transform: none;
    letter-spacing: normal;
  }

  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .legend-swatch {
    width: 10px;
    height: 10px;
    border-radius: 3px;
    display: inline-block;
  }

  .chart-svg {
    width: 100%;
    height: auto;
    display: block;
  }

  .nav-bar {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.55rem;
    margin-bottom: 0.9rem;
  }

  .nav-btn {
    padding: 0.62rem 0.5rem;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    font-weight: 600;
    cursor: pointer;
    text-align: center;
  }

  .nav-btn.active {
    background: var(--green-dark);
    border-color: var(--green);
    color: #ecfdf5;
  }

  .forecast-list {
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
    margin-bottom: 0.9rem;
  }

  .forecast-row {
    display: grid;
    grid-template-columns: 3.8rem 4.2rem 1fr auto 4.8rem;
    align-items: center;
    gap: 0.55rem;
    padding: 0.65rem 0.85rem;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
  }

  .forecast-hm {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .forecast-temp {
    font-weight: 800;
    font-variant-numeric: tabular-nums;
  }

  .forecast-desc {
    color: var(--muted);
    font-size: 0.9rem;
  }

  .forecast-meta {
    font-size: 0.82rem;
    color: var(--muted);
  }

  .forecast-meta.info {
    color: var(--cyan);
  }

  .forecast-meta.warn {
    color: var(--amber);
  }

  .forecast-badge {
    text-align: right;
    font-weight: 800;
    font-size: 0.85rem;
  }

  .forecast-badge.open {
    color: var(--green);
  }

  .forecast-badge.close {
    color: var(--amber);
  }

  .summary-lines {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    font-size: 0.9rem;
  }

  .summary-lines .accent {
    color: var(--cyan);
  }

  .summary-lines .muted {
    color: var(--muted);
  }

  .subtabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.45rem;
    margin-bottom: 0.9rem;
  }

  .form-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.8rem;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
  }

  .field.full {
    grid-column: 1 / -1;
  }

  .field label {
    font-size: 0.84rem;
    color: var(--muted);
  }

  .field input[type='text'],
  .field input[type='number'],
  .field input[type='time'],
  .field select {
    width: 100%;
    padding: 0.52rem 0.65rem;
    border-radius: 9px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
  }

  .field-inline {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .check-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.92rem;
    padding: 0.3rem 0;
  }

  .facade-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.45rem;
  }

  .facade-btn {
    padding: 0.55rem;
    border-radius: 9px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--muted);
    font-weight: 700;
    cursor: pointer;
    text-align: center;
  }

  .facade-btn.on {
    background: var(--green-dark);
    border-color: var(--green);
    color: #ecfdf5;
  }

  .facade-counts-row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin-top: 0.55rem;
  }

  .facade-count-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.3rem 0.5rem;
    border-radius: 9px;
    background: var(--card-alt);
    border: 1px solid var(--border);
    font-size: 0.84rem;
  }

  .facade-count-name {
    font-weight: 700;
    color: var(--cyan);
    min-width: 1.5rem;
  }

  .facade-count-val {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    min-width: 1.4rem;
    text-align: center;
  }

  .facade-step-btn {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    font-weight: 700;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
  }

  .facade-step-btn:hover:not(:disabled) {
    border-color: var(--cyan);
    color: var(--cyan);
  }

  .facade-step-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .facade-shade-btn {
    padding: 0.2rem 0.45rem;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--muted);
    font-size: 0.76rem;
    font-weight: 600;
    cursor: pointer;
  }

  .facade-shade-btn:hover {
    border-color: var(--cyan);
    color: var(--text);
  }

  .facade-toggles {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .facade-toggle-btn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    padding: 0.42rem 0.65rem;
    border-radius: 9px;
    border: 1px solid var(--border);
    background: var(--card-alt);
    color: var(--text);
    font-size: 0.82rem;
    cursor: pointer;
    text-align: left;
    transition: border-color 0.15s ease, background 0.15s ease;
  }

  .facade-toggle-btn:hover:not(:disabled) {
    border-color: var(--cyan);
  }

  .facade-toggle-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .facade-toggle-left {
    display: inline-flex;
    align-items: baseline;
    gap: 0.45rem;
  }

  .facade-toggle-state {
    font-size: 0.76rem;
    color: var(--muted);
  }

  .facade-toggle-badge {
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
  }

  .facade-toggle-btn.synced {
    background: var(--green-dark);
    border-color: rgba(34, 197, 94, 0.45);
  }

  .facade-toggle-btn.synced .facade-toggle-badge {
    color: #86efac;
  }

  .facade-toggle-btn.need-hot,
  .facade-toggle-btn.need-open {
    background: var(--amber-dark);
    border-color: rgba(245, 158, 11, 0.55);
  }

  .facade-toggle-btn.need-hot .facade-toggle-badge,
  .facade-toggle-btn.need-open .facade-toggle-badge {
    color: #fde68a;
  }

  .facade-toggle-btn.need-cold {
    background: var(--cold-dark);
    border-color: rgba(96, 165, 250, 0.55);
  }

  .facade-toggle-btn.need-cold .facade-toggle-badge {
    color: #bfdbfe;
  }

  .search-results {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    margin-top: 0.45rem;
  }

  .search-item {
    text-align: left;
    padding: 0.5rem 0.7rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--card-alt);
    cursor: pointer;
    font-size: 0.88rem;
  }

  .search-item:hover {
    border-color: var(--cyan);
  }

  .settings-footer {
    display: flex;
    flex-wrap: wrap;
    gap: 0.55rem;
    margin-top: 1rem;
  }

  .guition-box {
    margin-top: 1rem;
    padding: 0.75rem 0.9rem;
    border-radius: 10px;
    background: var(--bg);
    border: 1px dashed var(--border);
    font-size: 0.82rem;
    color: var(--muted);
    word-break: break-all;
  }

  .guition-box code {
    color: var(--cyan);
  }

  .recent-list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.45rem;
    margin-top: 1rem;
  }

  .temp-cold {
    color: var(--cold);
  }
  .temp-cool {
    color: var(--cyan);
  }
  .temp-ok {
    color: var(--green);
  }
  .temp-warm {
    color: var(--amber);
  }
  .temp-hot {
    color: var(--alert);
  }

  @media (max-width: 760px) {
    .current-split {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 640px) {
    .current-card,
    .indoor-card {
      grid-template-columns: auto 1fr;
    }
    .current-right {
      grid-column: 1 / -1;
      text-align: left;
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
      align-items: center;
    }
    .indoor-edit-btn {
      margin-top: 0;
    }
    .indoor-clear-btn {
      margin-left: 0;
    }
    .grid-two,
    .form-grid {
      grid-template-columns: 1fr;
    }
    .forecast-row {
      grid-template-columns: 3.3rem 3.8rem 1fr 4.2rem;
    }
    .forecast-meta {
      display: none;
    }
  }
`;
