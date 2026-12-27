import type {Client, Values} from './client';
import type {Status} from './deviceTypes';

// Newer purifiers use codes instead of the original field names (pwr, om, mode).
// One family sends words (D03-02: "ON"), the other numbers (D03102: 1).
interface Family {
  power: string;
  on: string | number;
  off: string | number;
  mode: string;
  auto: string | number;
  lock?: string;
  fields: Record<string, string>;
  models: Record<string, Model>;
}
// Manual steps from slow to fast, starting with sleep. The purifier reports the mode code of each.
interface Model {
  steps: Values[];
  auto?: Values;
  // These report a pre-filter value that never changes.
  fixedPreFilter?: boolean;
}

const words = (...modes: string[]) => modes.map(mode => ({'D03-12': mode}));
const numbers = (...modes: number[]) => modes.map(mode => ({D0310C: mode}));
const withAirflow = (airflow: number, mode: number) => ({D0310A: airflow, D0310C: mode});
const small: Model = {steps: numbers(17, 19, 18), fixedPreFilter: true};
const large: Model = {steps: numbers(17, 1, 2, 3, 4, 5, 18)};
const tower: Model = {steps: numbers(17, 1, 2, 3, 4, 5)};

const families: Family[] = [{
  power: 'D03-02', on: 'ON', off: 'OFF', mode: 'D03-12', auto: 'Auto General',
  fields: {modelid: 'D01-05', swversion: 'D01-21', iaql: 'D03-32', pm25: 'D03-33',
    fltsts0: 'D05-13', flttotal0: 'D05-07', fltsts1: 'D05-14', flttotal1: 'D05-08'},
  models: {
    AC0850: {steps: words('Sleep', 'Turbo'), fixedPreFilter: true},
    AC1715: {steps: words('Sleep', 'Gentle/Speed 1', 'Speed 2', 'Turbo')}
  }
}, {
  power: 'D03102', on: 1, off: 0, mode: 'D0310C', auto: 0, lock: 'D03103',
  fields: {modelid: 'D01S05', swversion: 'D01S12', iaql: 'D03120', pm25: 'D03221', rh: 'D03125', cl: 'D03103',
    fltsts0: 'D0520D', flttotal0: 'D05207', fltsts1: 'D0540E', flttotal1: 'D05408'},
  models: {
    AC0850: {steps: [withAirflow(2, 17), withAirflow(2, 18)], auto: withAirflow(2, 0), fixedPreFilter: true},
    AC0950: small, AC0951: small,
    AC1715: {steps: numbers(17, 1, 2, 18)},
    AC2210: large, AC2220: large, AC2221: large,
    AC3210: large, AC3220: large, AC3221: large,
    AC3420: small, AC3421: small,
    AC3737: {steps: [withAirflow(2, 17), withAirflow(2, 1), withAirflow(2, 2), withAirflow(3, 18)], auto: withAirflow(2, 0)},
    AC4220: tower, AC4221: tower
  }
}];

type Raw = Record<string, unknown>;

function identify(raw: Raw) {
  const family = raw.pwr == null ? families.find(f => raw[f.power] != null) : undefined;
  if (!family) return;
  const id = /^AC\d{4}/.exec(String(raw[family.fields.modelid]))?.[0] ?? '';
  return {family, model: Object.hasOwn(family.models, id) ? family.models[id] : undefined};
}

// Give every purifier the original field names. "steps" is the number of fan
// speeds of a newer model, or 0 when its commands are not known.
export function translate(input: unknown): Status {
  const raw = (input ?? {}) as Raw;
  const found = identify(raw);
  if (!found) return raw as Status;
  const {family, model} = found;
  const power = raw[family.power];
  const mode = raw[family.mode];
  const status: Raw = {
    pwr: power === family.on ? 1 : power === family.off ? 0 : undefined,
    mode: mode === family.auto ? 'P' : 'M',
    // Any name that is not a step keeps the last known fan speed.
    om: String((model?.steps.findIndex(s => s[family.mode] === mode) ?? -1) + 1 || 'other'),
    steps: model?.steps.length ?? 0
  };
  for (const [name, code] of Object.entries(family.fields)) status[name] = raw[code];
  if (model?.fixedPreFilter) delete status.fltsts0;
  return status as Status;
}

// Wrap a connection so that the rest of the plugin only sees the original names.
export function adapt(client: Client): Client {
  let seen = false;
  let found: ReturnType<typeof identify>;
  let lastStep = 0;
  const read = (raw: Status) => {
    seen = true;
    found = identify(raw as Raw);
    const status = translate(raw);
    if (found && Number(status.om)) lastStep = Number(status.om) - 1;
    return status;
  };
  const encode = (values: Values): Values => {
    if (!found) return values;
    const {family, model} = found;
    if (!model) throw Error('Unknown model');
    if (values.pwr != null) return {[family.power]: values.pwr === '1' ? family.on : family.off};
    if (values.cl != null && family.lock) return {[family.lock]: Number(values.cl)};
    if (values.mode === 'P') return model.auto ?? {[family.mode]: family.auto};
    const step = model.steps[values.om == null ? lastStep : Number(values.om) - 1];
    if (values.mode == null || !step) throw Error('Unsupported command');
    return step;
  };
  return {
    ...client,
    status: async signal => read(await client.status(signal)),
    observe: client.observe && async function* (signal) {
      for await (const raw of client.observe!(signal)) yield read(raw);
    },
    async write(values, signal) {
      // Before the first reading it is unknown which commands the purifier understands.
      if (!seen) read(await client.status(signal));
      await client.write(encode(values), signal);
    }
  };
}
