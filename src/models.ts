import {setTimeout as delay} from 'node:timers/promises';
import type {Client, Values} from './client';
import type {Status} from './readings';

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
  allergen?: Values;
  manualOnly?: boolean;
  // Changes to another mode only from allergy or manual mode.
  viaAllergen?: boolean;
  // These report a pre-filter value that never changes.
  fixedPreFilter?: boolean;
}

const words = (...modes: string[]) => modes.map(mode => ({'D03-12': mode}));
const numbers = (...modes: number[]) => modes.map(mode => ({D0310C: mode}));
const withAirflow = (airflow: number, mode: number) => ({D0310A: airflow, D0310C: mode});
const small: Model = {steps: numbers(17, 19, 18), fixedPreFilter: true};
const large: Model = {steps: numbers(17, 1, 2, 3, 4, 5, 18)};
const basic: Model = {steps: numbers(17, 1, 18)};
const tower: Model = {steps: numbers(17, 1, 2, 3, 4, 5)};

const families: Family[] = [{
  power: 'D03-02', on: 'ON', off: 'OFF', mode: 'D03-12', auto: 'Auto General',
  fields: {modelid: 'D01-05', swversion: 'D01-21', iaql: 'D03-32', pm25: 'D03-33',
    fltsts0: 'D05-13', flttotal0: 'D05-07', fltsts1: 'D05-14', flttotal1: 'D05-08'},
  models: {
    AC0650: {steps: words('Sleep', 'Turbo'), manualOnly: true},
    AC0850: {steps: words('Sleep', 'Turbo'), fixedPreFilter: true},
    AC1715: {steps: words('Sleep', 'Gentle/Speed 1', 'Speed 2', 'Turbo')}
  }
}, {
  power: 'D03102', on: 1, off: 0, mode: 'D0310C', auto: 0, lock: 'D03103',
  fields: {modelid: 'D01S05', swversion: 'D01S12', iaql: 'D03120', pm25: 'D03221', rh: 'D03125', cl: 'D03103',
    fltsts0: 'D0520D', flttotal0: 'D05207', fltsts1: 'D0540E', flttotal1: 'D05408'},
  models: {
    AC0650: {...basic, manualOnly: true}, AC0651: basic,
    AC0850: {steps: [withAirflow(2, 17), withAirflow(2, 18)], auto: withAirflow(2, 0), fixedPreFilter: true},
    AC0950: small, AC0951: small,
    AC1715: {steps: numbers(17, 1, 2, 18)},
    AC2210: large, AC2220: large, AC2221: large,
    AC3210: large, AC3220: large, AC3221: large,
    AC3420: small, AC3421: small,
    AC3737: {steps: [withAirflow(2, 17), withAirflow(2, 1), withAirflow(2, 2), withAirflow(3, 18)], auto: withAirflow(2, 0)},
    AC4220: tower, AC4221: tower,
    AMF765: {steps: numbers(17, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 18)}
  }
}];

// Models with the original field names that differ from the AC2729 and AC3829.
const om = (mode: string, ...speeds: string[]) => speeds.map(speed => ({mode, om: speed}));
const allergy = {auto: {mode: 'P'}, allergen: {mode: 'A'}};
const sleepInManual: Model = {steps: om('M', 's', '1', '2', '3', 't'), ...allergy};
const gentle: Model = {steps: [{mode: 'S'}, {mode: 'GT'}, {mode: 'T'}], auto: {mode: 'AG'}};
const twoSpeeds: Model = {steps: [...om('S', 's'), ...om('M', '1', '2'), ...om('T', 't')], auto: {mode: 'AG'}};
const speedOnly: Model = {steps: [{om: 's'}, {om: '1'}, {om: '2'}, {om: 't'}],
  auto: {mode: 'AG', om: 'a'}, allergen: {mode: 'A', om: 'a'}};
const original: Record<string, Model> = {
  AC1214: {steps: [{mode: 'N'}, ...om('M', '1', '2', '3', 't')], ...allergy, viaAllergen: true},
  AC2889: sleepInManual, AC3259: sleepInManual, AC5659: sleepInManual, AC5660: sleepInManual,
  AC2936: gentle, AC2939: gentle, AC2958: gentle, AC2959: gentle,
  AC3033: twoSpeeds, AC3036: twoSpeeds, AC3039: twoSpeeds, AC3055: twoSpeeds, AC3059: twoSpeeds,
  AC3854: twoSpeeds, AC3858: twoSpeeds, AC4236: twoSpeeds,
  AC3836: {steps: [...om('S', 's'), ...om('T', 't')], auto: {mode: 'AG', om: '1'}},
  AC4550: speedOnly, AC4558: speedOnly
};
// Automatic, pollution, bacteria and gas mode. The purifier chooses the speed in each.
const automatic = ['AG', 'P', 'B', 'F'];

type Raw = Record<string, unknown>;

function identify(raw: Raw): {family?: Family; model?: Model} | undefined {
  const family = raw.pwr == null ? families.find(f => raw[f.power] != null) : undefined;
  const id = /^(AC\d{4}|AMF\d{3})/.exec(String(raw[family?.fields.modelid ?? 'modelid']))?.[0] ?? '';
  const models = family?.models ?? original;
  const model = Object.hasOwn(models, id) ? models[id] : undefined;
  return family || model ? {family, model} : undefined;
}

// Only manual mode has several speeds. In every other mode, the mode alone says which step it is.
const matches = (raw: Raw, step: Values) => step.mode == null || step.mode === 'M'
  ? Object.entries(step).every(([name, value]) => String(raw[name]) === value)
  : raw.mode === step.mode;

// Give every purifier the original field names. "steps" is the number of fan speeds of a
// model with its own commands, or 0 when the commands of a newer model are not known.
export function translate(input: unknown): Status {
  const raw = (input ?? {}) as Raw;
  const found = identify(raw);
  if (!found) return raw as Status;
  const {family, model} = found;
  const step = model?.steps.findIndex(s => family ? s[family.mode] === raw[family.mode] : matches(raw, s)) ?? -1;
  const common = {
    // Any name that is not a step keeps the last known fan speed.
    om: step < 0 ? 'other' : String(step + 1),
    steps: model?.steps.length ?? 0,
    ...model?.manualOnly && {manualOnly: 1}
  };
  if (!family) {
    const mode = step < 0 && automatic.includes(String(raw.mode)) ? 'P' : 'M';
    return {...raw, ...common, mode: raw.mode == null ? undefined : mode} as Status;
  }
  const power = raw[family.power];
  const status: Raw = {
    pwr: power === family.on ? 1 : power === family.off ? 0 : undefined,
    mode: raw[family.mode] === family.auto ? 'P' : 'M',
    ...common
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
  let lastMode: unknown;
  // Over HTTP, only the firmware details name the model.
  let modelid: unknown;
  let asked = false;
  const firmware = client.firmware && (async (signal: AbortSignal) => {
    asked = true;
    const details = await client.firmware!(signal);
    modelid = details?.modelid ?? modelid;
    return details;
  });
  const read = (input: Status) => {
    const raw = (input?.pwr != null && input.modelid == null && modelid ? {...input, modelid} : input) as Raw;
    seen = true;
    found = identify(raw);
    lastMode = raw?.mode;
    const status = translate(raw);
    if (found && Number(status.om)) lastStep = Number(status.om) - 1;
    return status;
  };
  const status = async (signal: AbortSignal) => {
    const raw = await client.status(signal);
    if (firmware && !asked && raw?.pwr != null && raw.modelid == null) await firmware(signal).catch(() => {});
    return read(raw);
  };
  const encode = (values: Values): Values => {
    if (!found) return values;
    const {family, model} = found;
    if (!model) throw Error('Unknown model');
    if (family) {
      if (values.pwr != null) return {[family.power]: values.pwr === '1' ? family.on : family.off};
      if (values.cl != null && family.lock) return {[family.lock]: Number(values.cl)};
    } else if (values.mode == null) return values;
    if (values.mode === 'P' && !model.manualOnly) return model.auto ?? {[family!.mode]: family!.auto};
    if (values.mode === 'A' && model.allergen) return model.allergen;
    const step = model.steps[values.om == null ? lastStep : Number(values.om) - 1];
    if (values.mode == null || values.mode === 'P' || !step) throw Error('Unsupported command');
    return step;
  };
  return {
    ...client,
    firmware,
    status,
    observe: client.observe && async function* (signal) {
      for await (const raw of client.observe!(signal)) yield read(raw);
    },
    async write(values, signal) {
      // Before the first reading it is unknown which commands the purifier understands.
      if (!seen) await status(signal);
      const command = encode(values);
      const model = found?.model;
      if (model?.viaAllergen && command.mode && command.mode !== 'A' && lastMode !== 'M') {
        await client.write(model.allergen!, signal);
        await delay(1000, undefined, {signal});
      }
      await client.write(command, signal);
      if (command.mode) lastMode = command.mode;
      // It also ignores a mode that arrives right after it is switched on.
      if (model?.viaAllergen && command.pwr === '1') await delay(1000, undefined, {signal});
    }
  };
}
