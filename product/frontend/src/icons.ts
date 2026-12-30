import { svg } from 'lit';
import type { WeatherIcon } from '@project/contracts';

export function tempClass(tempC: number): string {
  if (tempC < 10) return 'temp-cold';
  if (tempC < 18.5) return 'temp-cool';
  if (tempC <= 24.5) return 'temp-ok';
  if (tempC < 29) return 'temp-warm';
  return 'temp-hot';
}

export function tempStroke(tempC: number): string {
  if (tempC < 10) return '#60a5fa';
  if (tempC < 18.5) return '#38bdf8';
  if (tempC <= 24.5) return '#22c55e';
  if (tempC < 29) return '#f59e0b';
  return '#f43f5e';
}

export function renderWeatherIcon(icon: WeatherIcon) {
  switch (icon) {
    case 'clear_day':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="13" fill="#facc15" />
        <g stroke="#facc15" stroke-width="3" stroke-linecap="round">
          <line x1="32" y1="6" x2="32" y2="13" />
          <line x1="32" y1="51" x2="32" y2="58" />
          <line x1="6" y1="32" x2="13" y2="32" />
          <line x1="51" y1="32" x2="58" y2="32" />
          <line x1="13" y1="13" x2="18" y2="18" />
          <line x1="46" y1="46" x2="51" y2="51" />
          <line x1="51" y1="13" x2="46" y2="18" />
          <line x1="18" y1="46" x2="13" y2="51" />
        </g>
      </svg>`;
    case 'clear_night':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <path d="M40 14a18 18 0 1 0 10 31 15 15 0 1 1-10-31z" fill="#f59e0b" />
      </svg>`;
    case 'partly_cloudy_day':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="24" cy="23" r="10" fill="#facc15" />
        <path d="M22 46h24a10 10 0 0 0 1-20 13 13 0 0 0-25-2 9 9 0 0 0 0 22z" fill="#e2e8f0" />
      </svg>`;
    case 'partly_cloudy_night':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <path d="M25 11a11 11 0 1 0 8 18 9 9 0 1 1-8-18z" fill="#f59e0b" />
        <path d="M22 47h24a10 10 0 0 0 1-20 13 13 0 0 0-25-2 9 9 0 0 0 0 22z" fill="#cbd5e1" />
      </svg>`;
    case 'fog':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <path d="M18 37h28a9 9 0 0 0 1-18 12 12 0 0 0-23-2 8 8 0 0 0-6 20z" fill="#94a3b8" />
        <line x1="14" y1="45" x2="50" y2="45" stroke="#94a3b8" stroke-width="3" stroke-linecap="round" />
        <line x1="20" y1="52" x2="44" y2="52" stroke="#94a3b8" stroke-width="3" stroke-linecap="round" />
      </svg>`;
    case 'rain':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <path d="M18 36h28a9 9 0 0 0 1-18 12 12 0 0 0-23-2 8 8 0 0 0-6 20z" fill="#94a3b8" />
        <g stroke="#38bdf8" stroke-width="3" stroke-linecap="round">
          <line x1="22" y1="42" x2="19" y2="53" />
          <line x1="33" y1="42" x2="30" y2="53" />
          <line x1="44" y1="42" x2="41" y2="53" />
        </g>
      </svg>`;
    case 'snow':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <path d="M18 36h28a9 9 0 0 0 1-18 12 12 0 0 0-23-2 8 8 0 0 0-6 20z" fill="#94a3b8" />
        <circle cx="22" cy="45" r="2.5" fill="#f8fafc" />
        <circle cx="32" cy="49" r="2.5" fill="#38bdf8" />
        <circle cx="42" cy="45" r="2.5" fill="#f8fafc" />
      </svg>`;
    case 'storm':
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <path d="M18 36h28a9 9 0 0 0 1-18 12 12 0 0 0-23-2 8 8 0 0 0-6 20z" fill="#94a3b8" />
        <polyline points="34,38 27,48 34,48 28,58" fill="none" stroke="#facc15" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      </svg>`;
    case 'cloudy':
    default:
      return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
        <path d="M18 42h28a10 10 0 0 0 1-20 13 13 0 0 0-25-2 9 9 0 0 0-4 22z" fill="#94a3b8" />
      </svg>`;
  }
}

export function renderBlindsIcon(closed: boolean, tone: string) {
  const accent =
    tone === 'warn'
      ? '#f59e0b'
      : tone === 'alert'
        ? '#f43f5e'
        : tone === 'ok'
          ? '#22c55e'
          : tone === 'cold'
            ? '#60a5fa'
            : '#38bdf8';
  const slats = closed ? [9, 14, 19, 24, 29, 34, 39] : [9, 14];
  return svg`<svg class="blinds-icon" viewBox="0 0 38 46" aria-hidden="true">
    <rect x="2" y="2" width="34" height="42" rx="3" fill="none" stroke="#64748b" stroke-width="2" />
    <rect x="2" y="2" width="34" height="6" rx="2" fill=${accent} />
    ${slats.map(
      (y) => svg`<rect x="5" y=${y} width="28" height="3" rx="1" fill=${closed ? accent : '#94a3b8'} />`,
    )}
    ${
      !closed
        ? svg`<line x1="10" y1="24" x2="27" y2="39" stroke="#facc15" stroke-width="2" stroke-linecap="round" />
              <line x1="17" y1="22" x2="31" y2="34" stroke="#facc15" stroke-width="2" stroke-linecap="round" />`
        : ''
    }
  </svg>`;
}

export function renderWindowIcon(open: boolean, tone: string) {
  const accent =
    tone === 'warn'
      ? '#f59e0b'
      : tone === 'alert'
        ? '#f43f5e'
        : tone === 'ok'
          ? '#22c55e'
          : '#38bdf8';
  return svg`<svg class="blinds-icon" viewBox="0 0 38 46" aria-hidden="true">
    <rect x="2" y="2" width="34" height="40" rx="3" fill="none" stroke="#64748b" stroke-width="2" />
    <rect x="1" y="41" width="36" height="3" rx="1" fill="#64748b" />
    ${
      open
        ? svg`
          <polygon points="4,4 13,8 13,38 4,40" fill="rgba(56,189,248,0.18)" stroke=${accent} stroke-width="2" />
          <polygon points="34,4 25,8 25,38 34,40" fill="rgba(56,189,248,0.18)" stroke=${accent} stroke-width="2" />
          <path d="M14 17c3-2 7-2 10 0" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" />
          <path d="M13 24c4-2 8-2 12 0" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" />
          <path d="M15 31c3-2 6-2 8 0" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" />
        `
        : svg`
          <rect x="5" y="5" width="12" height="34" rx="1" fill="rgba(148,163,184,0.12)" stroke=${accent} stroke-width="1.8" />
          <rect x="21" y="5" width="12" height="34" rx="1" fill="rgba(148,163,184,0.12)" stroke=${accent} stroke-width="1.8" />
          <line x1="19" y1="3" x2="19" y2="41" stroke="#64748b" stroke-width="2" />
          <line x1="15" y1="20" x2="15" y2="25" stroke="#e2e8f0" stroke-width="2" stroke-linecap="round" />
          <line x1="23" y1="20" x2="23" y2="25" stroke="#e2e8f0" stroke-width="2" stroke-linecap="round" />
        `
    }
  </svg>`;
}

export function renderIndoorIcon(fresh: boolean) {
  const stroke = fresh ? '#38bdf8' : '#f59e0b';
  return svg`<svg class="weather-icon" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M10 30L32 12l22 18" fill="none" stroke=${stroke} stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M16 26v24a3 3 0 0 0 3 3h26a3 3 0 0 0 3-3V26" fill="none" stroke="#94a3b8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
    <rect x="29" y="25" width="6" height="15" rx="3" fill="none" stroke=${stroke} stroke-width="2.4" />
    <circle cx="32" cy="43" r="4.5" fill=${stroke} />
  </svg>`;
}

export function renderWarningIcon() {
  return svg`<svg class="warn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" fill="rgba(245,158,11,0.22)" />
    <line x1="12" y1="9" x2="12" y2="13.5" />
    <circle cx="12" cy="17" r="0.8" fill="currentColor" />
  </svg>`;
}

export function renderRefreshIcon(spinning = false) {
  return svg`<svg class="ui-icon ${spinning ? 'spin' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <polyline points="21 3 21 9 15 9" />
  </svg>`;
}

export function renderGearIcon() {
  return svg`<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>`;
}

export function renderCloudIcon() {
  return svg`<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />
  </svg>`;
}

export function renderThermometerIcon() {
  return svg`<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M14 14.76V3.5a2.5 2.5 0 0 0-5 0v11.26a4.5 4.5 0 1 0 5 0z" />
    <circle cx="11.5" cy="17.5" r="1.5" fill="currentColor" stroke="none" />
  </svg>`;
}

