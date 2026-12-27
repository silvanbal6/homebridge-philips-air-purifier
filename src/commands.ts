import type {Values} from './client';

// Everything one HomeKit request asks for. A scene sets several controls at once.
export interface Intent {
  on?: boolean;
  auto?: boolean;
  speed?: number;
  humidify?: boolean;
  humidityTarget?: number;
  lock?: boolean;
}

// Off wins over everything that would start the purifier, Auto wins over a saved
// speed, and turning anything on wins over a saved speed of zero.
export function commands(intent: Intent, levels: string[], manualMode: string): Values[] {
  const {on, auto, speed, humidify, humidityTarget, lock} = intent;
  const off = on === false || (speed === 0 && !on && !auto && !humidify);
  const list: Values[] = [];
  if (off) list.push({pwr: '0'});
  else {
    if (on && !humidify) list.push({pwr: '1'});
    if (humidify) list.push({pwr: '1', func: 'PH'});
    if (auto) list.push({mode: 'P'});
    else if (speed) {
      const om = levels[Math.max(1, Math.round(speed * levels.length / 100)) - 1];
      // Both the AC2729 and AC3829 use a separate mode for sleep.
      list.push({mode: om === 's' ? 'S' : 'M', om});
    } else if (auto === false) list.push({mode: manualMode});
  }
  if (humidify === false) list.push({func: 'P'});
  if (humidityTarget != null) list.push({rhset: humidityTarget});
  if (lock != null) list.push({cl: lock});
  return list;
}
