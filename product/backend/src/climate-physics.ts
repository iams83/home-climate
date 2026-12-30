import { FACADE_NAMES_ES } from '@project/contracts';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const SOLAR_CONSTANT_WM2 = 1361;
const GROUND_ALBEDO = 0.2;
const STD_PRESSURE_KPA = 101.325;

// Azimuth (deg clockwise from North) for each bit 0..7 in FACADE_BITS:
// N=0, NE=45, E=90, SE=135, S=180, SW=225, W=270, NW=315
export const FACADE_AZIMUTHS_DEG: readonly number[] = [0, 45, 90, 135, 180, 225, 270, 315];

export type SolarPosition = {
  elevationDeg: number;
  azimuthDeg: number;
};

export type FacadeIrradiance = {
  bitIndex: number;
  nameEs: string;
  azimuthDeg: number;
  count: number;
  weight: number;
  directWm2: number;
  diffuseWm2: number;
  reflectedWm2: number;
  totalWm2: number;
};

export type FacadesSolarSummary = {
  elevationDeg: number;
  azimuthDeg: number;
  ghiWm2: number;
  dniWm2: number;
  dhiWm2: number;
  shadedVerticalWm2: number;
  totalWindows: number;
  maxTotalWm2: number;
  maxDirectWm2: number;
  meanTotalWm2: number;
  facades: FacadeIrradiance[];
};

export type Psychrometrics = {
  dewPointC: number;
  humidityRatioGkg: number;
  enthalpyKjKg: number;
};

export type WindowThermalParams = {
  deltaUWm2K: number;
  deltaG: number;
};

/**
 * Standard physical parameters for exterior roller shutters (UNE-EN ISO 10077-1 / ISO 52022)
 * by glazing insulation level: 0 = single, 1 = standard double, 2 = high performance.
 */
export function windowThermalParams(insulation: number): WindowThermalParams {
  if (insulation === 0) return { deltaUWm2K: 2.2, deltaG: 0.68 };
  if (insulation === 2) return { deltaUWm2K: 0.3, deltaG: 0.45 };
  return { deltaUWm2K: 0.8, deltaG: 0.57 };
}

/**
 * Minimum vertical irradiance (W/m2) at which solar gain through open blinds offsets
 * the conductive heat-loss reduction from closing exterior blinds:
 *   I_eq = (deltaU / deltaG) * max(0, T_in - T_out)
 */
export function equilibriumSolarIrradianceWm2(
  indoorTargetC: number,
  outdoorTempC: number,
  insulation: number,
): number {
  const deltaT = Math.max(0, indoorTargetC - outdoorTempC);
  if (deltaT <= 0) return 0;
  const { deltaUWm2K, deltaG } = windowThermalParams(insulation);
  return (deltaUWm2K / deltaG) * deltaT;
}

/**
 * NOAA/Spencer astronomical solar position algorithm (accuracy < 0.5 deg).
 * Uses UTC epoch seconds + latitude/longitude directly, completely immune to
 * local timezone / DST offsets.
 */
export function solarPosition(
  epochSec: number,
  latitudeDeg: number,
  longitudeDeg: number,
): SolarPosition {
  const d = new Date(epochSec * 1000);
  const yearStartMs = Date.UTC(d.getUTCFullYear(), 0, 1, 0, 0, 0);
  const dayOfYear = Math.floor((d.getTime() - yearStartMs) / 86400000) + 1;
  const utcHours =
    d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;

  // Fractional year gamma (radians)
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (utcHours - 12) / 24);

  // Equation of time (minutes)
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  // Solar declination (radians)
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  // True solar time (minutes)
  const trueSolarMin = (((utcHours * 60 + eqTime + 4 * longitudeDeg) % 1440) + 1440) % 1440;
  const hourAngleDeg = trueSolarMin / 4 - 180;
  const hourAngleRad = hourAngleDeg * DEG2RAD;
  const latRad = latitudeDeg * DEG2RAD;

  const sinElev = Math.max(
    -1,
    Math.min(
      1,
      Math.sin(latRad) * Math.sin(decl) +
        Math.cos(latRad) * Math.cos(decl) * Math.cos(hourAngleRad),
    ),
  );
  const elevRad = Math.asin(sinElev);
  const cosElev = Math.cos(elevRad);

  let azimuthDeg = 180;
  if (cosElev > 1e-6) {
    const cosAz = Math.max(
      -1,
      Math.min(
        1,
        (Math.sin(decl) - Math.sin(latRad) * sinElev) / (Math.cos(latRad) * cosElev),
      ),
    );
    const azFromNorth = Math.acos(cosAz) * RAD2DEG;
    azimuthDeg = hourAngleDeg > 0 ? (360 - azFromNorth) % 360 : azFromNorth % 360;
  }

  return {
    elevationDeg: elevRad * RAD2DEG,
    azimuthDeg,
  };
}

/**
 * Erbs (1982) diffuse-fraction model used as fallback when only GHI
 * (shortwave_radiation) is available without explicit DNI/DHI from Open-Meteo.
 */
export function decomposeGhi(
  ghiWm2: number,
  elevationDeg: number,
  dniHintWm2 = -1,
  dhiHintWm2 = -1,
): { ghiWm2: number; dniWm2: number; dhiWm2: number } {
  const ghi = Math.max(0, ghiWm2);
  if (ghi <= 0.1 || elevationDeg <= 0.5) {
    return { ghiWm2: ghi, dniWm2: 0, dhiWm2: ghi };
  }

  if (dniHintWm2 >= 0 && dhiHintWm2 >= 0) {
    return {
      ghiWm2: ghi,
      dniWm2: Math.max(0, dniHintWm2),
      dhiWm2: Math.max(0, dhiHintWm2),
    };
  }

  const sinAlpha = Math.sin(elevationDeg * DEG2RAD);
  const extraterrestrialHoriz = SOLAR_CONSTANT_WM2 * Math.max(sinAlpha, 0.05);
  const kt = Math.max(0, Math.min(1.1, ghi / extraterrestrialHoriz));

  let kd: number;
  if (kt <= 0.22) {
    kd = 1.0 - 0.09 * kt;
  } else if (kt <= 0.8) {
    kd =
      0.9511 -
      0.1604 * kt +
      4.388 * kt * kt -
      16.638 * kt * kt * kt +
      12.336 * kt * kt * kt * kt;
  } else {
    kd = 0.165;
  }
  kd = Math.max(0.12, Math.min(1.0, kd));

  const dhi = ghi * kd;
  const directHoriz = Math.max(0, ghi - dhi);
  const dni = Math.min(1050, directHoriz / Math.max(sinAlpha, 0.08));
  return { ghiWm2: ghi, dniWm2: dni, dhiWm2: dhi };
}

/**
 * Compute vertical-plane solar irradiance on every active facade in facadeMask.
 * Models direct beam projection (with grazing-angle Fresnel attenuation),
 * isotropic sky diffuse (view factor 0.5) and ground-reflected albedo (0.5 * 0.2).
 */
export function evaluateFacadesSolar(
  epochSec: number,
  latitudeDeg: number,
  longitudeDeg: number,
  facadeMask: number,
  ghiWm2: number,
  dniHintWm2 = -1,
  dhiHintWm2 = -1,
  facadeCounts?: readonly number[],
): FacadesSolarSummary {
  const pos = solarPosition(epochSec, latitudeDeg, longitudeDeg);
  const { ghiWm2: ghi, dniWm2: dni, dhiWm2: dhi } = decomposeGhi(
    ghiWm2,
    pos.elevationDeg,
    dniHintWm2,
    dhiHintWm2,
  );

  const diffuseVertical = 0.5 * dhi;
  const reflectedVertical = 0.5 * GROUND_ALBEDO * ghi;
  const shadedVerticalWm2 = diffuseVertical + reflectedVertical;

  const cosElev = Math.cos(pos.elevationDeg * DEG2RAD);
  const rawFacades: Omit<FacadeIrradiance, 'weight'>[] = [];
  let totalWindows = 0;

  for (let bit = 0; bit < 8; bit++) {
    const active = (facadeMask & (1 << bit)) !== 0;
    const rawCount =
      Array.isArray(facadeCounts) && facadeCounts.length === 8
        ? Math.max(0, Math.trunc(facadeCounts[bit] ?? 0))
        : active
          ? 1
          : 0;
    if (!active || rawCount <= 0) continue;

    const facadeAz = FACADE_AZIMUTHS_DEG[bit]!;
    let directWm2 = 0;
    if (pos.elevationDeg > 1.0 && dni > 0) {
      const cosIncidence = cosElev * Math.cos((pos.azimuthDeg - facadeAz) * DEG2RAD);
      if (cosIncidence > 0.05) {
        // Grazing-angle attenuation for glazing reflection at incidence > ~75 deg
        const fresnelFactor = cosIncidence < 0.25 ? cosIncidence / 0.25 : 1.0;
        directWm2 = dni * cosIncidence * fresnelFactor;
      }
    }
    const totalWm2 = directWm2 + diffuseVertical + reflectedVertical;
    totalWindows += rawCount;
    rawFacades.push({
      bitIndex: bit,
      nameEs: FACADE_NAMES_ES[bit]!,
      azimuthDeg: facadeAz,
      count: rawCount,
      directWm2,
      diffuseWm2: diffuseVertical,
      reflectedWm2: reflectedVertical,
      totalWm2,
    });
  }

  const facades: FacadeIrradiance[] = rawFacades.map((f) => ({
    ...f,
    weight: totalWindows > 0 ? f.count / totalWindows : 0,
  }));

  let maxTotalWm2 = shadedVerticalWm2;
  let maxDirectWm2 = 0;
  let meanTotalWm2 = shadedVerticalWm2;

  if (facades.length > 0 && totalWindows > 0) {
    maxTotalWm2 = 0;
    let weightedSumTotal = 0;
    for (const f of facades) {
      if (f.totalWm2 > maxTotalWm2) maxTotalWm2 = f.totalWm2;
      if (f.directWm2 > maxDirectWm2) maxDirectWm2 = f.directWm2;
      weightedSumTotal += f.totalWm2 * f.weight;
    }
    meanTotalWm2 = weightedSumTotal;
  }

  return {
    elevationDeg: pos.elevationDeg,
    azimuthDeg: pos.azimuthDeg,
    ghiWm2: ghi,
    dniWm2: dni,
    dhiWm2: dhi,
    shadedVerticalWm2,
    totalWindows,
    maxTotalWm2,
    maxDirectWm2,
    meanTotalWm2,
    facades,
  };
}

/**
 * Saturation vapor pressure (kPa) via Alduchov-Eskridge / Magnus-Tetens formula.
 */
export function saturationVaporPressureKpa(tempC: number): number {
  return 0.61094 * Math.exp((17.625 * tempC) / (243.04 + tempC));
}

/**
 * Dew point temperature (C), humidity ratio (g/kg dry air), and moist-air enthalpy (kJ/kg).
 */
export function computePsychrometrics(tempC: number, relativeHumidityPct: number): Psychrometrics {
  const rh = Math.max(1, Math.min(100, relativeHumidityPct));
  const gamma = Math.log(rh / 100) + (17.625 * tempC) / (243.04 + tempC);
  const dewPointC = (243.04 * gamma) / (17.625 - gamma);

  const pws = saturationVaporPressureKpa(tempC);
  const pw = Math.min(STD_PRESSURE_KPA - 0.5, (rh / 100) * pws);
  const humidityRatioGkg = 621.98 * (pw / (STD_PRESSURE_KPA - pw));
  const enthalpyKjKg = 1.006 * tempC + (humidityRatioGkg / 1000) * (2501 + 1.86 * tempC);

  return {
    dewPointC,
    humidityRatioGkg,
    enthalpyKjKg,
  };
}

/**
 * EN 16798-1 exponentially weighted running mean outdoor temperature (alpha = 0.8)
 * from recent past daily means ordered newest-first: [T_{d-1}, T_{d-2}, T_{d-3}, ...].
 */
export function runningMeanOutdoorTemp(pastDailyMeansNewestFirst: number[]): number | undefined {
  if (pastDailyMeansNewestFirst.length === 0) return undefined;
  const alpha = 0.8;
  let weightedSum = 0;
  let weightTotal = 0;
  let w = 1;
  for (const meanC of pastDailyMeansNewestFirst) {
    if (!Number.isFinite(meanC)) continue;
    weightedSum += w * meanC;
    weightTotal += w;
    w *= alpha;
  }
  return weightTotal > 0 ? weightedSum / weightTotal : undefined;
}
